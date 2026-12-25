// 治理侧本体化：规则 / 特征 / 场景 / 标签 / 模型 / 策略 / 实验七类实体与治理边
// （规则/模型→使用→特征、规则/模型→覆盖→场景、规则→命中→交易、交易→确认→标签、
//  模型→打分→交易、策略→包含→规则/模型、实验→比对→策略）。
// 全部为脱敏构造样例；阈值、延迟、成本参数均为 PoC 建议值，需真实数据标定。
// 规则关联指标由命中日志与标签对齐后集合运算真算（见 computeRuleMetrics），
// point-in-time 口径：统计截止日之后确认、或未满成熟窗口的标签不计入。

import { EDGES, NODES, type Field, type GEdge, type GNode } from "./data";

export const fmtMoney = (n: number) => `¥${Math.round(n).toLocaleString("zh-CN")}`;
export const fmtPct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 共享规则引擎（实时流 / 规则实验室 / 治理指标同一口径） ----------

export interface TxnFeatures {
  amount: number;
  hour: number;
  newDevice: boolean;
  remoteIp: boolean;
  merchantRisk: "低" | "中" | "高";
  graphScore: number;
  fastInOut: boolean;
}

export interface RuleConfig {
  r1Enabled: boolean;
  r1Amount: number;
  r1NightEnd: number;
  r2Enabled: boolean;
  r3Enabled: boolean;
  r3Low: number;
  r3High: number;
  r4Enabled: boolean;
  r4Level: "中" | "高";
  r5Enabled: boolean;
  r5Graph: number;
  r6Enabled: boolean;
  threshold: number;
}

export const DEFAULT_RULES: RuleConfig = {
  r1Enabled: true,
  r1Amount: 30000,
  r1NightEnd: 5,
  r2Enabled: true,
  r3Enabled: true,
  r3Low: 45000,
  r3High: 50000,
  r4Enabled: true,
  r4Level: "中",
  r5Enabled: true,
  r5Graph: 70,
  r6Enabled: true,
  threshold: 45,
};

export interface RuleHit {
  id: string;
  name: string;
  points: number;
}

export function scoreTxn(f: TxnFeatures, cfg: RuleConfig): { score: number; hits: RuleHit[] } {
  const hits: RuleHit[] = [];
  if (cfg.r1Enabled && f.hour < cfg.r1NightEnd && f.amount >= cfg.r1Amount)
    hits.push({ id: "R1", name: `夜间大额（0–${cfg.r1NightEnd} 点且 ≥${fmtMoney(cfg.r1Amount)}）`, points: 30 });
  if (cfg.r2Enabled && f.newDevice && f.remoteIp)
    hits.push({ id: "R2", name: "新设备 + 异地 IP", points: 25 });
  if (cfg.r3Enabled && f.amount >= cfg.r3Low && f.amount <= cfg.r3High)
    hits.push({ id: "R3", name: `贴近限额区间（${fmtMoney(cfg.r3Low)}–${fmtMoney(cfg.r3High)}）`, points: 20 });
  if (cfg.r4Enabled) {
    if (f.merchantRisk === "高") hits.push({ id: "R4", name: "高风险收款方", points: 20 });
    else if (f.merchantRisk === "中" && cfg.r4Level === "中")
      hits.push({ id: "R4", name: "中风险收款方", points: 10 });
  }
  if (cfg.r5Enabled) {
    if (f.graphScore >= cfg.r5Graph)
      hits.push({ id: "R5", name: `图特征团伙关联度 ${f.graphScore} ≥ ${cfg.r5Graph}`, points: 20 });
    else if (f.graphScore >= 40)
      hits.push({ id: "R5", name: `图特征团伙关联度 ${f.graphScore}（40–${cfg.r5Graph} 部分计分）`, points: 10 });
  }
  if (cfg.r6Enabled && f.fastInOut)
    hits.push({ id: "R6", name: "账户快进快出（留存 <2 小时）", points: 15 });
  return { score: Math.min(100, hits.reduce((s, h) => s + h.points, 0)), hits };
}

// ---------- 治理侧实体定义 ----------

export interface ScenarioRef {
  scenarioId: string;
  featureName: string; // 场景库特征清单中的特征名
  relation: "同一特征" | "同源派生";
}

export interface FeatureMeta {
  id: string;
  name: string;
  short: string;
  definition: string;
  source: string;
  window: string;
  disc: "高" | "中" | "低";
  thresholdText: string;
  latencyMs: number; // 取数延迟样例测量值（PoC）
  x: number;
  y: number;
  scenarioRefs: ScenarioRef[];
}

export const FEATURES: FeatureMeta[] = [
  {
    id: "F1", name: "交易时段（小时）", short: "时段", x: 80, y: 772,
    definition: "本笔交易发生的小时（0–23），规则取 0–5 点夜间窗口标记",
    source: "核心账务", window: "实时", disc: "中", thresholdText: "0–5 点", latencyMs: 1,
    scenarioRefs: [
      { scenarioId: "laundering", featureName: "夜间交易占比", relation: "同源派生" },
      { scenarioId: "ato", featureName: "夜间登录占比", relation: "同源派生" },
      { scenarioId: "telecom", featureName: "夜间转出占比", relation: "同源派生" },
      { scenarioId: "merchant-cashout", featureName: "非营业时段交易占比", relation: "同源派生" },
    ],
  },
  {
    id: "F2", name: "交易金额", short: "金额", x: 165, y: 828,
    definition: "本笔交易金额（元），规则 R1 取下限、R3 取贴近限额区间",
    source: "核心账务", window: "实时", disc: "中", thresholdText: "≥ ¥30,000（R1）", latencyMs: 1,
    scenarioRefs: [
      { scenarioId: "ato", featureName: "金额偏离倍数", relation: "同源派生" },
      { scenarioId: "laundering", featureName: "整数金额占比", relation: "同源派生" },
      { scenarioId: "telecom", featureName: "大额整数转入占比", relation: "同源派生" },
    ],
  },
  {
    id: "F3", name: "新设备登录标记", short: "新设备", x: 255, y: 772,
    definition: "本次登录设备指纹不在客户近90天常用设备集内",
    source: "设备指纹平台", window: "实时", disc: "高", thresholdText: "= 1", latencyMs: 4,
    scenarioRefs: [
      { scenarioId: "ato", featureName: "新设备登录标记", relation: "同一特征" },
      { scenarioId: "card-theft", featureName: "设备指纹不匹配", relation: "同源派生" },
      { scenarioId: "credential-stuffing", featureName: "设备指纹伪造标记", relation: "同源派生" },
    ],
  },
  {
    id: "F4", name: "登录IP异地距离", short: "IP距离", x: 340, y: 828,
    definition: "登录IP归属地与客户常驻地直线距离（km），规则以 ≥500km 判异地",
    source: "外部IP库", window: "实时", disc: "高", thresholdText: "≥ 500km", latencyMs: 6,
    scenarioRefs: [
      { scenarioId: "ato", featureName: "登录IP异地距离", relation: "同一特征" },
      { scenarioId: "credential-stuffing", featureName: "成功登录异地标记", relation: "同源派生" },
      { scenarioId: "card-theft", featureName: "交易地距离", relation: "同源派生" },
    ],
  },
  {
    id: "F5", name: "金额贴近限额比", short: "贴限额比", x: 430, y: 772,
    definition: "本笔金额 / 单笔限额（¥50,000），0.90–1.00 为贴近限额拆分疑似带",
    source: "核心账务（派生）", window: "实时", disc: "中", thresholdText: "0.90–1.00", latencyMs: 2,
    scenarioRefs: [
      { scenarioId: "laundering", featureName: "整数金额占比", relation: "同源派生" },
      { scenarioId: "ato", featureName: "金额偏离倍数", relation: "同源派生" },
    ],
  },
  {
    id: "F6", name: "收款方风险等级", short: "收款风险", x: 515, y: 828,
    definition: "收款账户/商户风险分级（低/中/高），由类目、入网时长、历史处置合成",
    source: "商户收单 + 风险名单", window: "实时（分级日更）", disc: "高", thresholdText: "中及以上", latencyMs: 5,
    scenarioRefs: [
      { scenarioId: "card-theft", featureName: "商户类目偏离分", relation: "同源派生" },
      { scenarioId: "merchant-cashout", featureName: "客单价偏离倍数", relation: "同源派生" },
    ],
  },
  {
    id: "F7", name: "高风险商户往来金额", short: "商户往来额", x: 605, y: 772,
    definition: "近30天与高风险类目商户往来总额（元），收款方风险分级的合成输入",
    source: "商户收单", window: "30天", disc: "高", thresholdText: "≥ ¥20,000", latencyMs: 7,
    scenarioRefs: [{ scenarioId: "laundering", featureName: "高风险商户往来金额", relation: "同一特征" }],
  },
  {
    id: "F8", name: "图特征团伙关联度", short: "图关联度", x: 690, y: 828,
    definition: "图计算合成的团伙关联分（0–100）：共享基础设施、推断边、社区风险加权",
    source: "图计算平台", window: "实时（图查询）", disc: "高", thresholdText: "≥ 70（40 起部分计分）", latencyMs: 12,
    scenarioRefs: [
      { scenarioId: "gang", featureName: "社区平均风险分", relation: "同源派生" },
      { scenarioId: "gang", featureName: "设备模拟器特征分", relation: "同源派生" },
      { scenarioId: "telecom", featureName: "涉案账户图距离", relation: "同源派生" },
    ],
  },
  {
    id: "F9", name: "共享设备客户数", short: "共享设备数", x: 780, y: 772,
    definition: "同一设备指纹近7天关联的不同客户数，图关联度的合成输入",
    source: "图计算平台", window: "7天", disc: "高", thresholdText: "≥ 3人", latencyMs: 6,
    scenarioRefs: [
      { scenarioId: "gang", featureName: "共享设备客户数", relation: "同一特征" },
      { scenarioId: "gang", featureName: "共享手机号客户数", relation: "同源派生" },
    ],
  },
  {
    id: "F10", name: "推断边最高置信度", short: "推断置信度", x: 865, y: 828,
    definition: "该客户全部推断边中的最高置信度，图关联度的合成输入（只建边不合并）",
    source: "图计算平台", window: "实时", disc: "高", thresholdText: "≥ 0.75", latencyMs: 5,
    scenarioRefs: [{ scenarioId: "gang", featureName: "推断边最高置信度", relation: "同一特征" }],
  },
  {
    id: "F11", name: "资金留存时长", short: "留存时长", x: 955, y: 772,
    definition: "大额入账到转出的中位分钟数，规则以 <120 分钟判快进快出",
    source: "核心账务", window: "7天", disc: "高", thresholdText: "≤ 120分钟", latencyMs: 6,
    scenarioRefs: [
      { scenarioId: "laundering", featureName: "资金留存时长", relation: "同一特征" },
      { scenarioId: "telecom", featureName: "转入后转出间隔", relation: "同源派生" },
    ],
  },
  {
    id: "F12", name: "入出金额比", short: "入出比", x: 995, y: 828,
    definition: "近7天转出总额/转入总额，接近 1 为过桥式快进快出，R6 的合成输入",
    source: "核心账务", window: "7天", disc: "高", thresholdText: "≥ 0.90", latencyMs: 5,
    scenarioRefs: [{ scenarioId: "laundering", featureName: "入出金额比", relation: "同一特征" }],
  },
];

export interface RuleMeta {
  id: string;
  name: string;
  condition: string;
  pointsText: string;
  version: string;
  status: string;
  owner: string;
  x: number;
  features: { featureId: string; role: "主条件" | "合成输入" }[];
  scenarios: string[]; // 覆盖的场景 id（与 scenarios.tsx 的 SCENARIOS 对齐）
}

export const RULES: RuleMeta[] = [
  {
    id: "R1", name: "夜间大额", condition: "0–5 点且金额 ≥ ¥30,000", pointsText: "+30", x: 105,
    version: "v3.2 · 2026-09-01 上线", status: "已上线", owner: "风控策略组（样例）",
    features: [
      { featureId: "F1", role: "主条件" },
      { featureId: "F2", role: "主条件" },
    ],
    scenarios: ["ato", "telecom"],
  },
  {
    id: "R2", name: "新设备 + 异地 IP", condition: "新设备标记=1 且 IP异地距离 ≥ 500km", pointsText: "+25", x: 240,
    version: "v2.8 · 2026-08-15 上线", status: "已上线", owner: "渠道风控组（样例）",
    features: [
      { featureId: "F3", role: "主条件" },
      { featureId: "F4", role: "主条件" },
    ],
    scenarios: ["ato", "credential-stuffing", "card-theft"],
  },
  {
    id: "R3", name: "贴近限额拆分疑似", condition: "金额 ¥45,000–50,000（贴近限额比 0.90–1.00）", pointsText: "+20", x: 375,
    version: "v1.6 · 2026-10-09 上线", status: "已上线（衰减观察）", owner: "风控策略组（样例）",
    features: [
      { featureId: "F5", role: "主条件" },
      { featureId: "F2", role: "主条件" },
    ],
    scenarios: ["gang", "laundering"],
  },
  {
    id: "R4", name: "风险收款方", condition: "收款方风险等级中及以上（高 +20 / 中 +10）", pointsText: "高 +20 / 中 +10", x: 510,
    version: "v2.1 · 2026-07-20 上线", status: "已上线", owner: "商户风控组（样例）",
    features: [
      { featureId: "F6", role: "主条件" },
      { featureId: "F7", role: "合成输入" },
    ],
    scenarios: ["laundering", "merchant-cashout"],
  },
  {
    id: "R5", name: "图特征团伙关联度", condition: "团伙关联度 ≥ 70（40–70 部分计分 +10）", pointsText: "达标 +20 / 40 起 +10", x: 645,
    version: "v2.3 · 2026-12-14 上线", status: "已上线", owner: "图计算组（样例）",
    features: [
      { featureId: "F8", role: "主条件" },
      { featureId: "F9", role: "合成输入" },
      { featureId: "F10", role: "合成输入" },
    ],
    scenarios: ["gang", "fake-account"],
  },
  {
    id: "R6", name: "快进快出", condition: "资金留存时长 < 2 小时", pointsText: "+15", x: 780,
    version: "v1.9 · 2026-06-11 上线", status: "已上线", owner: "资金监测组（样例）",
    features: [
      { featureId: "F11", role: "主条件" },
      { featureId: "F12", role: "合成输入" },
    ],
    scenarios: ["laundering", "telecom", "gang"],
  },
];

// 场景实体最小元数据（id/名称与 scenarios.tsx 的 SCENARIOS 对齐，详情在场景库）
export interface ScenarioMeta {
  id: string;
  name: string;
  short: string;
  category: string;
  level: "高" | "中";
  x: number;
}
export const SCENARIO_META: ScenarioMeta[] = [
  { id: "ato", name: "账号盗用", short: "账号盗用", category: "账户安全", level: "高", x: 70 },
  { id: "gang", name: "团伙作案", short: "团伙作案", category: "团伙识别", level: "高", x: 175 },
  { id: "laundering", name: "资金链/洗钱", short: "资金链洗钱", category: "资金监测", level: "高", x: 280 },
  { id: "wool", name: "薅羊毛", short: "薅羊毛", category: "营销风控", level: "中", x: 385 },
  { id: "telecom", name: "电信诈骗资金归集", short: "电诈归集", category: "电信诈骗", level: "高", x: 490 },
  { id: "credential-stuffing", name: "撞库/凭证填充", short: "撞库", category: "渠道攻击", level: "高", x: 595 },
  { id: "merchant-cashout", name: "商户套现", short: "商户套现", category: "商户风控", level: "中", x: 700 },
  { id: "fake-account", name: "虚假开户", short: "虚假开户", category: "开户风控", level: "高", x: 805 },
  { id: "insider", name: "内部欺诈", short: "内部欺诈", category: "内控风控", level: "高", x: 910 },
  { id: "card-theft", name: "盗刷", short: "盗刷", category: "卡支付", level: "高", x: 1005 },
];

export interface LabelMeta {
  id: string;
  name: string;
  short: string;
  meaning: string;
  source: string;
  x: number;
}
export const LABELS: LabelMeta[] = [
  {
    id: "LB-FRAUD", name: "标签·真欺诈", short: "真欺诈", x: 895,
    meaning: "交易经处置结论/外呼核实/公安反馈确认确为欺诈，是查准率与查全率的分子来源",
    source: "处置结论 · 外呼确认 · 公安反馈",
  },
  {
    id: "LB-FP", name: "标签·误报（良性确认）", short: "误报", x: 1000,
    meaning: "被规则命中/进入观察名单的交易经复核确认良性，回流后用于降误报与算误报成本",
    source: "审核复核 · 客户申诉 · 处置放行",
  },
];

export const ruleById = (id: string) => RULES.find((r) => r.id === id);
export const featureById = (id: string) => FEATURES.find((f) => f.id === id);
export const scenarioMetaById = (id: string) => SCENARIO_META.find((s) => s.id === id);
export const scenarioNodeId = (scenarioId: string) => `SC-${scenarioId}`;

export const rulesUsingFeature = (featureId: string) =>
  RULES.filter((r) => r.features.some((f) => f.featureId === featureId));
export const rulesCoveringScenario = (scenarioId: string) =>
  RULES.filter((r) => r.scenarios.includes(scenarioId));

/** 场景库特征清单 → 使用它的规则（同一特征直连，同源派生经基础特征关联）。 */
export function scenarioFeatureRules(featureName: string): { rule: RuleMeta; via: FeatureMeta; relation: ScenarioRef["relation"] }[] {
  const out: { rule: RuleMeta; via: FeatureMeta; relation: ScenarioRef["relation"] }[] = [];
  for (const feat of FEATURES) {
    const ref = feat.scenarioRefs.find((r) => r.featureName === featureName);
    if (!ref) continue;
    for (const rule of rulesUsingFeature(feat.id)) out.push({ rule, via: feat, relation: ref.relation });
  }
  return out;
}


// ---------- 模型 / 策略 / 实验治理实体 ----------
// 模型版本是独立实体：模型→使用→特征、模型→覆盖→场景、模型→打分→交易；
// 策略实体可追溯组成（哪版规则 + 哪版模型 + 哪套阈值）；实验实体挂在
// 策略版本上比对，影子对账与自我进化小流量结果沉淀为实验历史。
// 全部为脱敏构造样例；权重、阈值均为 PoC 建议值，指标在命中日志上真算。

export interface ModelMeta {
  id: string;
  family: string; // 模型族
  name: string;
  short: string;
  version: string;
  status: "在线" | "历史" | "影子候选";
  scenarioId: string; // 主场景（打分权重口径）
  scenarios: string[]; // 覆盖场景
  features: { featureId: string; role: "主条件" | "合成输入" }[];
  threshold: number; // 模型分处置参考线（PoC）
  weightScale: number; // 版本权重缩放（构造口径：旧版区分度略低）
  bias: number; // 版本校准偏移（构造口径）
  trainWindow: string;
  onlineSince: string;
  owner: string;
  x: number;
}

export const MODELS: ModelMeta[] = [
  {
    id: "MD-ATO-23", family: "账号盗用模型", name: "盗用模型 v2.3", short: "盗用v2.3", version: "v2.3",
    status: "在线", scenarioId: "ato", scenarios: ["ato", "credential-stuffing"],
    features: [
      { featureId: "F1", role: "主条件" },
      { featureId: "F3", role: "主条件" },
      { featureId: "F4", role: "主条件" },
      { featureId: "F8", role: "合成输入" },
    ],
    threshold: 60, weightScale: 1.0, bias: 0, trainWindow: "近 90 天标注样本（构造）",
    onlineSince: "2026-12-14 上线", owner: "模型组（样例）", x: 70,
  },
  {
    id: "MD-ATO-22", family: "账号盗用模型", name: "盗用模型 v2.2", short: "盗用v2.2", version: "v2.2",
    status: "历史", scenarioId: "ato", scenarios: ["ato"],
    features: [
      { featureId: "F1", role: "主条件" },
      { featureId: "F3", role: "主条件" },
      { featureId: "F4", role: "主条件" },
    ],
    threshold: 60, weightScale: 0.92, bias: -4, trainWindow: "近 90 天标注样本（构造，未含图特征）",
    onlineSince: "2026-11-02 上线 · 2026-12-14 被 v2.3 替代", owner: "模型组（样例）", x: 158,
  },
  {
    id: "MD-GANG-18", family: "团伙识别模型", name: "团伙模型 v1.8", short: "团伙v1.8", version: "v1.8",
    status: "在线", scenarioId: "gang", scenarios: ["gang", "fake-account"],
    features: [
      { featureId: "F8", role: "主条件" },
      { featureId: "F9", role: "主条件" },
      { featureId: "F10", role: "主条件" },
      { featureId: "F3", role: "合成输入" },
    ],
    threshold: 55, weightScale: 1.0, bias: 0, trainWindow: "近 180 天团伙案件标注（构造）",
    onlineSince: "2026-12-14 上线", owner: "图计算组（样例）", x: 246,
  },
  {
    id: "MD-AML-30", family: "资金链模型", name: "资金链模型 v3.0", short: "资金链v3.0", version: "v3.0",
    status: "在线", scenarioId: "laundering", scenarios: ["laundering", "telecom"],
    features: [
      { featureId: "F11", role: "主条件" },
      { featureId: "F12", role: "主条件" },
      { featureId: "F6", role: "主条件" },
      { featureId: "F7", role: "合成输入" },
      { featureId: "F2", role: "合成输入" },
    ],
    threshold: 58, weightScale: 1.0, bias: 2, trainWindow: "近 180 天可疑交易标注（构造）",
    onlineSince: "2026-10-20 上线", owner: "资金监测组（样例）", x: 334,
  },
  {
    id: "MD-DEC-09", family: "决策模型（候选）", name: "决策模型候选 v0.9", short: "决策v0.9", version: "v0.9",
    status: "影子候选", scenarioId: "telecom", scenarios: ["telecom", "ato"],
    features: [
      { featureId: "F2", role: "主条件" },
      { featureId: "F8", role: "主条件" },
      { featureId: "F3", role: "合成输入" },
      { featureId: "F11", role: "合成输入" },
    ],
    threshold: 62, weightScale: 0.97, bias: 5, trainWindow: "候选决策模型影子评估样本（构造）",
    onlineSince: "影子双跑中，未上线", owner: "模型组（样例）", x: 422,
  },
];

export const modelById = (id: string) => MODELS.find((m) => m.id === id);
export const modelsUsingFeature = (featureId: string) =>
  MODELS.filter((m) => m.features.some((f) => f.featureId === featureId));
export const modelsCoveringScenario = (scenarioId: string) =>
  MODELS.filter((m) => m.scenarios.includes(scenarioId));

// 分场景模型分：同一特征集按场景权重打分（PoC 建议权重，构造口径）。
// 决策引擎与模型治理共用同一口径，避免两处权重漂移。
const SCENARIO_MODEL_W: Record<string, { night: number; device: number; ip: number; merchant: number; graph: number; fast: number; amount: number }> = {
  ato: { night: 14, device: 26, ip: 24, merchant: 6, graph: 0.18, fast: 4, amount: 10 },
  gang: { night: 8, device: 14, ip: 10, merchant: 8, graph: 0.42, fast: 10, amount: 6 },
  laundering: { night: 10, device: 4, ip: 6, merchant: 16, graph: 0.2, fast: 24, amount: 12 },
  telecom: { night: 12, device: 8, ip: 8, merchant: 10, graph: 0.24, fast: 18, amount: 14 },
  "credential-stuffing": { night: 16, device: 22, ip: 26, merchant: 2, graph: 0.12, fast: 2, amount: 2 },
  "merchant-cashout": { night: 12, device: 4, ip: 4, merchant: 28, graph: 0.14, fast: 12, amount: 8 },
  "fake-account": { night: 6, device: 20, ip: 14, merchant: 4, graph: 0.3, fast: 6, amount: 2 },
  "card-theft": { night: 14, device: 18, ip: 20, merchant: 14, graph: 0.1, fast: 4, amount: 8 },
  wool: { night: 4, device: 12, ip: 8, merchant: 6, graph: 0.22, fast: 8, amount: 0 },
  insider: { night: 10, device: 6, ip: 6, merchant: 8, graph: 0.16, fast: 14, amount: 16 },
};

export function modelScoreFor(f: TxnFeatures, scenarioId: string): number {
  const w = SCENARIO_MODEL_W[scenarioId] ?? SCENARIO_MODEL_W.ato;
  if (!w) return 0;
  const raw =
    (f.hour < 5 ? w.night : 0) +
    (f.newDevice ? w.device : 0) +
    (f.remoteIp ? w.ip : 0) +
    (f.merchantRisk === "高" ? w.merchant : f.merchantRisk === "中" ? w.merchant / 2 : 0) +
    f.graphScore * w.graph +
    (f.fastInOut ? w.fast : 0) +
    Math.min(1, f.amount / 50000) * w.amount;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/** 模型版本打分：场景权重分经版本缩放与校准偏移（构造口径，版本间可比）。 */
export function modelVersionScore(model: ModelMeta, f: TxnFeatures): number {
  const base = modelScoreFor(f, model.scenarioId);
  return Math.max(0, Math.min(100, Math.round(base * model.weightScale + model.bias)));
}

export interface StrategyMeta {
  id: string;
  name: string;
  short: string;
  version: string;
  status: "现行" | "历史" | "候选（影子）";
  effective: string;
  rules: { ruleId: string; ruleVersion: string; note: string }[];
  models: { modelId: string; weight: number; note: string }[];
  thresholds: { intercept: number; review: number; limit: number; captcha: number };
  thresholdNote: string;
  changeNote: string;
  x: number;
}

export const STRATEGIES: StrategyMeta[] = [
  {
    id: "STG-V11", name: "反欺诈策略 v11", short: "策略v11", version: "v11", status: "历史",
    effective: "2026-11-02 生效 · 2026-12-14 被 v12 替代",
    rules: [
      { ruleId: "R1", ruleVersion: "v3.2", note: "夜间大额" },
      { ruleId: "R2", ruleVersion: "v2.8", note: "新设备+异地IP" },
      { ruleId: "R3", ruleVersion: "v1.6", note: "贴近限额" },
      { ruleId: "R4", ruleVersion: "v2.1", note: "风险收款方" },
      { ruleId: "R6", ruleVersion: "v1.9", note: "快进快出" },
    ],
    models: [
      { modelId: "MD-ATO-22", weight: 0.35, note: "盗用模型旧版（无图特征）" },
      { modelId: "MD-AML-30", weight: 0.25, note: "资金链模型" },
    ],
    thresholds: { intercept: 50, review: 40, limit: 30, captcha: 20 },
    thresholdNote: "拦截线 50（合成风险分），图特征未入策略",
    changeNote: "基线策略：五条规则 + 两模型，无 R5 图特征规则、无团伙模型。",
    x: 510,
  },
  {
    id: "STG-V12", name: "反欺诈策略 v12", short: "策略v12", version: "v12", status: "现行",
    effective: "2026-12-14 生效（现行）",
    rules: [
      { ruleId: "R1", ruleVersion: "v3.2", note: "夜间大额" },
      { ruleId: "R2", ruleVersion: "v2.8", note: "新设备+异地IP" },
      { ruleId: "R3", ruleVersion: "v1.6", note: "贴近限额（衰减观察）" },
      { ruleId: "R4", ruleVersion: "v2.1", note: "风险收款方" },
      { ruleId: "R5", ruleVersion: "v2.3", note: "图特征团伙关联度（本版新增）" },
      { ruleId: "R6", ruleVersion: "v1.9", note: "快进快出" },
    ],
    models: [
      { modelId: "MD-ATO-23", weight: 0.4, note: "盗用模型（含图特征）" },
      { modelId: "MD-GANG-18", weight: 0.35, note: "团伙模型（本版新增）" },
      { modelId: "MD-AML-30", weight: 0.25, note: "资金链模型" },
    ],
    thresholds: { intercept: 45, review: 35, limit: 25, captcha: 15 },
    thresholdNote: "拦截线 45 / 转人工 35 / 限额 25 / 验证码 15（PoC 建议值）",
    changeNote: "相对 v11：新增 R5 图特征规则与团伙模型，盗用模型升 v2.3，拦截线 50→45。",
    x: 598,
  },
  {
    id: "STG-V13", name: "反欺诈策略 v13（候选）", short: "策略v13候选", version: "v13", status: "候选（影子）",
    effective: "影子双跑中，未生效",
    rules: [
      { ruleId: "R1", ruleVersion: "v3.2", note: "夜间大额" },
      { ruleId: "R2", ruleVersion: "v2.8", note: "新设备+异地IP" },
      { ruleId: "R4", ruleVersion: "v2.1", note: "风险收款方" },
      { ruleId: "R5", ruleVersion: "v2.4候选", note: "图关联度阈值 70→60" },
      { ruleId: "R6", ruleVersion: "v1.9", note: "快进快出" },
    ],
    models: [
      { modelId: "MD-ATO-23", weight: 0.35, note: "盗用模型" },
      { modelId: "MD-GANG-18", weight: 0.35, note: "团伙模型" },
      { modelId: "MD-AML-30", weight: 0.2, note: "资金链模型" },
      { modelId: "MD-DEC-09", weight: 0.1, note: "决策模型候选（影子权重）" },
    ],
    thresholds: { intercept: 42, review: 32, limit: 22, captcha: 15 },
    thresholdNote: "拦截线 42（候选），其余档位同步下移",
    changeNote: "相对 v12：下线衰减中的 R3，R5 阈值下调补位，决策模型候选以 0.1 权重影子接入，拦截线 45→42。",
    x: 686,
  },
];

export const strategyById = (id: string) => STRATEGIES.find((s) => s.id === id);
export const strategiesIncludingRule = (ruleId: string) =>
  STRATEGIES.filter((s) => s.rules.some((r) => r.ruleId === ruleId));
export const strategiesIncludingModel = (modelId: string) =>
  STRATEGIES.filter((s) => s.models.some((m) => m.modelId === modelId));

export interface ExperimentMeta {
  id: string;
  name: string;
  short: string;
  kind: "影子对账" | "小流量实验";
  strategyId: string; // 挂在哪个策略版本上比对
  baselineStrategyId: string;
  period: string;
  status: "已沉淀" | "进行中";
  verdict: string;
  cfg: RuleConfig; // 候选侧规则参数（与现网默认参数双跑真算）
  source: string;
  x: number;
}

export const EXPERIMENTS: ExperimentMeta[] = [
  {
    id: "EXP-SH-A", name: "影子对账 A · 图特征增强", short: "影子A", kind: "影子对账",
    strategyId: "STG-V13", baselineStrategyId: "STG-V12", period: "样本 6 周回放（构造）",
    status: "已沉淀", verdict: "查全增益明确，误报与审核量需在灰度期复核",
    cfg: { ...DEFAULT_RULES, r5Graph: 55, threshold: 40 },
    source: "影子模式对账模块候选 A 沉淀", x: 774,
  },
  {
    id: "EXP-SH-B", name: "影子对账 B · R3 衰减退役", short: "影子B", kind: "影子对账",
    strategyId: "STG-V13", baselineStrategyId: "STG-V12", period: "样本 6 周回放（构造）",
    status: "已沉淀", verdict: "R3 下线由 R5 阈值下调补位，支撑 v13 候选组成",
    cfg: { ...DEFAULT_RULES, r3Enabled: false, r5Graph: 60 },
    source: "影子模式对账模块候选 B 沉淀", x: 862,
  },
  {
    id: "EXP-EV-01", name: "小流量 EV-01 · R5 阈值 70→62", short: "进化EV-01", kind: "小流量实验",
    strategyId: "STG-V12", baselineStrategyId: "STG-V12", period: "5% 流量（构造实验样本）",
    status: "已沉淀", verdict: "达标自动申请上线，待人工批准（进化模块同口径）",
    cfg: { ...DEFAULT_RULES, r5Graph: 62 },
    source: "自我进化建议 EV-01 小流量实验沉淀", x: 950,
  },
  {
    id: "EXP-EV-05", name: "小流量 EV-05 · 拦截线 45→42", short: "进化EV-05", kind: "小流量实验",
    strategyId: "STG-V13", baselineStrategyId: "STG-V12", period: "5% 流量（构造实验样本）",
    status: "进行中", verdict: "误报增幅接近容忍上限，影子验证裁决中",
    cfg: { ...DEFAULT_RULES, threshold: 42 },
    source: "自我进化建议 EV-05 小流量实验沉淀", x: 1022,
  },
];

export const experimentById = (id: string) => EXPERIMENTS.find((e) => e.id === id);
export const experimentsOnStrategy = (strategyId: string) =>
  EXPERIMENTS.filter((e) => e.strategyId === strategyId);

// ---------- 规则生命周期（草稿/影子/上线/下线） ----------

export type LifecycleState = "草稿" | "影子" | "上线" | "下线";
export const LIFECYCLE_STATES: LifecycleState[] = ["草稿", "影子", "上线", "下线"];
export const LIFECYCLE_NEXT: Record<LifecycleState, LifecycleState[]> = {
  草稿: ["影子"],
  影子: ["上线", "草稿"],
  上线: ["下线"],
  下线: ["影子", "草稿"],
};
export const LIFECYCLE_GATE: Record<string, string> = {
  "草稿→影子": "进入影子双跑：只记命中不处置，与现网对账",
  "影子→上线": "影子判据达标 + 人工批准后生效，保留回滚点",
  "影子→草稿": "影子不达标退回修改，现网不受影响",
  "上线→下线": "下线前确认独占/边际贡献与覆盖场景缺口，处置队列同步",
  "下线→影子": "重新影子验证后再谈复活上线",
  "下线→草稿": "回到草稿重构条件与阈值",
};

export interface LifecycleRule {
  id: string;
  name: string;
  condition: string;
  initialState: LifecycleState;
  version: string;
  note: string;
  inGraph: boolean;
}

export const LIFECYCLE_RULES: LifecycleRule[] = [
  ...RULES.map((r): LifecycleRule => ({
    id: r.id,
    name: r.name,
    condition: r.condition,
    initialState: "上线",
    version: r.version,
    note: r.status,
    inGraph: true,
  })),
  {
    id: "R7", name: "改密后短时转账", condition: "改密后 1 小时内大额转账（AL-006 模式）",
    initialState: "草稿", version: "v0.1 草稿", note: "草稿规则未入图：影子验证达标上线后才建实体与命中边",
    inGraph: false,
  },
  {
    id: "R8", name: "同IP+同设备组合建边", condition: "同 IP 且同设备但手机号不同，组合推断边置信度 0.80",
    initialState: "影子", version: "v0.3 影子", note: "进化建议 EV-03 候选：影子双跑中，只建边不合并",
    inGraph: false,
  },
];

const MODEL_ROW_Y = 990;

function modelFields(m: ModelMeta): Field[] {
  return [
    { k: "模型", v: `${m.family} ${m.version}`, cat: "basic" },
    { k: "状态", v: m.status, cat: "risk" },
    { k: "使用特征", v: m.features.map((f) => featureById(f.featureId)?.name ?? f.featureId).join("、"), cat: "graph" },
    { k: "覆盖场景", v: m.scenarios.map((s) => scenarioMetaById(s)?.name ?? s).join("、"), cat: "graph" },
    { k: "处置参考线", v: `模型分 ≥ ${m.threshold}（PoC 建议值）`, cat: "risk" },
    { k: "训练窗口", v: m.trainWindow, cat: "basic" },
    { k: "上线记录", v: m.onlineSince, cat: "basic" },
    { k: "负责人", v: m.owner, m: "模型组（脱敏）", cat: "basic" },
  ];
}

function strategyFields(s: StrategyMeta): Field[] {
  return [
    { k: "策略版本", v: `${s.name}（${s.status}）`, cat: "basic" },
    { k: "生效记录", v: s.effective, cat: "basic" },
    { k: "组成规则", v: s.rules.map((r) => `${r.ruleId} ${r.ruleVersion}`).join("、"), cat: "graph" },
    { k: "组成模型", v: s.models.map((m) => `${modelById(m.modelId)?.name ?? m.modelId}（权重 ${m.weight}）`).join("、"), cat: "graph" },
    { k: "阈值套", v: s.thresholdNote, cat: "risk" },
    { k: "版本变更", v: s.changeNote, cat: "graph" },
  ];
}

function experimentFields(e: ExperimentMeta): Field[] {
  return [
    { k: "实验", v: e.name, cat: "basic" },
    { k: "类型", v: e.kind, cat: "basic" },
    { k: "比对策略", v: `${strategyById(e.strategyId)?.name ?? e.strategyId} vs 基线 ${strategyById(e.baselineStrategyId)?.name ?? e.baselineStrategyId}`, cat: "graph" },
    { k: "周期/样本", v: e.period, cat: "basic" },
    { k: "状态", v: e.status, cat: "risk" },
    { k: "结论", v: e.verdict, cat: "risk" },
    { k: "来源", v: e.source, cat: "graph" },
  ];
}


// ---------- 治理侧图节点与边（与业务侧同图，位于图谱下半区） ----------

const RULE_Y = 682;
const SCENARIO_Y = 905;

function ruleFields(r: RuleMeta): Field[] {
  return [
    { k: "规则ID", v: r.id, cat: "basic" },
    { k: "命中条件", v: r.condition, cat: "risk" },
    { k: "合成计分", v: r.pointsText, cat: "risk" },
    { k: "使用特征", v: r.features.map((f) => featureById(f.featureId)?.name ?? f.featureId).join("、"), cat: "graph" },
    { k: "覆盖场景", v: r.scenarios.map((s) => scenarioMetaById(s)?.name ?? s).join("、"), cat: "graph" },
    { k: "版本", v: r.version, cat: "basic" },
    { k: "状态", v: r.status, cat: "risk" },
    { k: "负责人", v: r.owner, m: "策略组（脱敏）", cat: "basic" },
  ];
}

export const GOV_NODES: GNode[] = [
  ...RULES.map((r): GNode => ({
    id: r.id, type: "rule", label: `${r.id} ${r.name}`, sub: r.condition.length > 18 ? `${r.condition.slice(0, 18)}…` : r.condition,
    x: r.x, y: RULE_Y, risk: 50, cluster: "gov", fields: ruleFields(r),
  })),
  ...LABELS.map((l): GNode => ({
    id: l.id, type: "label", label: l.short, sub: l.id === "LB-FRAUD" ? "标签·已确认" : "标签·良性确认",
    x: l.x, y: RULE_Y, risk: l.id === "LB-FRAUD" ? 95 : 15, cluster: "gov",
    fields: [
      { k: "标签", v: l.name, cat: "risk" },
      { k: "含义", v: l.meaning, cat: "risk" },
      { k: "确认来源", v: l.source, cat: "graph" },
      { k: "成熟窗口", v: "T+7（PoC 建议值）：交易后满 7 天且已确认，指标才计入", cat: "basic" },
      { k: "point-in-time 口径", v: "统计截止日之后确认的标签不回填历史指标，防未来信息泄漏", cat: "graph" },
    ],
  })),
  ...FEATURES.map((f): GNode => ({
    id: f.id, type: "feature", label: f.short, sub: f.name,
    x: f.x, y: f.y, risk: f.disc === "高" ? 80 : f.disc === "中" ? 50 : 25, cluster: "gov",
    fields: [
      { k: "特征名", v: f.name, cat: "basic" },
      { k: "定义/口径", v: f.definition, cat: "graph" },
      { k: "数据来源", v: f.source, cat: "graph" },
      { k: "时间窗", v: f.window, cat: "graph" },
      { k: "预期区分度", v: `${f.disc}（预期，PoC）`, cat: "risk" },
      { k: "阈值建议", v: f.thresholdText, cat: "risk" },
      { k: "取数延迟", v: `${f.latencyMs}ms（样例测量值）`, cat: "graph" },
      { k: "被规则使用", v: rulesUsingFeature(f.id).map((r) => `${r.id} ${r.name}`).join("、") || "暂无", cat: "graph" },
    ],
  })),
  ...SCENARIO_META.map((s): GNode => {
    const covering = rulesCoveringScenario(s.id);
    return {
      id: scenarioNodeId(s.id), type: "scenario", label: s.short,
      sub: covering.length ? `${covering.map((r) => r.id).join("·")} 覆盖` : "暂无规则覆盖",
      x: s.x, y: SCENARIO_Y, risk: s.level === "高" ? 85 : 55, cluster: "gov",
      fields: [
        { k: "场景", v: s.name, cat: "basic" },
        { k: "类别", v: s.category, cat: "basic" },
        { k: "风险等级", v: `${s.level}风险场景`, cat: "risk" },
        { k: "覆盖规则", v: covering.length ? covering.map((r) => `${r.id} ${r.name}`).join("、") : "暂无规则覆盖（治理缺口）", cat: "graph" },
        { k: "特征清单", v: "7 个特征（见场景库）", cat: "graph" },
      ],
    };
  }),
  ...MODELS.map((m): GNode => ({
    id: m.id, type: "model", label: m.short, sub: `${m.family} · ${m.status}`,
    x: m.x, y: MODEL_ROW_Y, risk: m.status === "在线" ? 70 : m.status === "影子候选" ? 55 : 30,
    cluster: "gov", fields: modelFields(m),
  })),
  ...STRATEGIES.map((st): GNode => ({
    id: st.id, type: "strategy", label: st.short, sub: `策略 · ${st.status}`,
    x: st.x, y: MODEL_ROW_Y, risk: st.status === "现行" ? 75 : st.status === "候选（影子）" ? 55 : 30,
    cluster: "gov", fields: strategyFields(st),
  })),
  ...EXPERIMENTS.map((e): GNode => ({
    id: e.id, type: "experiment", label: e.short, sub: `${e.kind} · ${e.status}`,
    x: e.x, y: MODEL_ROW_Y, risk: e.status === "进行中" ? 60 : 40,
    cluster: "gov", fields: experimentFields(e),
  })),
];

const hitEdge = (
  ruleId: string, txnId: string, hitTime: string, snapshot: string, action: string,
): GEdge => ({
  id: `hit-${ruleId}-${txnId}`, from: ruleId, to: txnId, label: "命中", kind: "gov", rel: "hits",
  attrs: [
    { k: "命中时间", v: hitTime },
    { k: "特征值快照", v: snapshot },
    { k: "处置动作", v: action },
  ],
});

export const GOV_EDGES: GEdge[] = [
  // 规则 →（使用）特征
  ...RULES.flatMap((r) =>
    r.features.map((f): GEdge => ({
      id: `use-${r.id}-${f.featureId}`, from: r.id, to: f.featureId, label: "使用", kind: "gov", rel: "uses",
      attrs: [
        { k: "用途", v: f.role },
        { k: "特征阈值", v: featureById(f.featureId)?.thresholdText ?? "—" },
        { k: "取数延迟", v: `${featureById(f.featureId)?.latencyMs ?? "—"}ms（样例测量值）` },
      ],
    })),
  ),
  // 规则 →（覆盖）场景
  ...RULES.flatMap((r) =>
    r.scenarios.map((s): GEdge => ({
      id: `cover-${r.id}-${s}`, from: r.id, to: scenarioNodeId(s), label: "覆盖", kind: "gov", rel: "covers",
      attrs: [{ k: "覆盖说明", v: `${r.id} ${r.name} 为「${scenarioMetaById(s)?.name}」场景的在网规则之一` }],
    })),
  ),
  // 规则 →（命中）交易（图上样例交易；完整命中日志见规则治理指标）
  hitEdge("R1", "T1", "2026-12-21 03:12", "时段=03:12；金额=¥48,000", "拦截（合成风险分 94）→ 冻结付款账户"),
  hitEdge("R2", "T1", "2026-12-21 03:12", "新设备=1；IP异地距离≈820km", "拦截（合成风险分 94）→ 冻结付款账户"),
  hitEdge("R5", "T1", "2026-12-21 03:12", "图关联度=92；共享设备客户数=3；推断边最高置信度=0.86", "拦截（合成风险分 94）→ 冻结付款账户"),
  hitEdge("R1", "T2", "2026-12-21 03:26", "时段=03:26；金额=¥49,500", "拦截（合成风险分 89）→ 冻结付款账户"),
  hitEdge("R2", "T2", "2026-12-21 03:26", "新设备=1；IP异地距离≈815km", "拦截（合成风险分 89）→ 冻结付款账户"),
  hitEdge("R3", "T2", "2026-12-21 03:26", "贴近限额比=0.99（¥49,500/¥50,000）", "拦截（合成风险分 89）→ 冻结付款账户"),
  hitEdge("R4", "T2", "2026-12-21 03:26", "收款方风险=中（归集账户）；高风险商户往来额≈¥96,000/30天", "拦截（合成风险分 89）→ 冻结付款账户"),
  // 交易 →（确认）标签
  {
    id: "confirm-T1-LB-FRAUD", from: "T1", to: "LB-FRAUD", label: "确认", kind: "gov", rel: "confirms",
    attrs: [
      { k: "确认结论", v: "真欺诈" },
      { k: "确认时间", v: "2026-12-23（T+2）" },
      { k: "成熟窗口", v: "T+7：2026-12-28 后计入规则指标" },
      { k: "确认来源", v: "处置结论 + 外呼核实（样例）" },
    ],
  },
  {
    id: "confirm-T2-LB-FRAUD", from: "T2", to: "LB-FRAUD", label: "确认", kind: "gov", rel: "confirms",
    attrs: [
      { k: "确认结论", v: "真欺诈" },
      { k: "确认时间", v: "2026-12-24（T+3）" },
      { k: "成熟窗口", v: "T+7：2026-12-28 后计入规则指标" },
      { k: "确认来源", v: "处置结论 + 团伙案件合并确认（样例）" },
    ],
  },
  {
    id: "confirm-T3-LB-FP", from: "T3", to: "LB-FP", label: "确认", kind: "gov", rel: "confirms",
    attrs: [
      { k: "确认结论", v: "误报（良性确认）" },
      { k: "确认时间", v: "2026-12-21（T+1）" },
      { k: "成熟窗口", v: "T+7：2026-12-27 后计入规则指标" },
      { k: "确认来源", v: "家庭共享告警 AL-005 复核放行，良性标签回流（样例）" },
    ],
  },
  // 模型 →（使用）特征
  ...MODELS.flatMap((m) =>
    m.features.map((f): GEdge => ({
      id: `use-${m.id}-${f.featureId}`, from: m.id, to: f.featureId, label: "使用", kind: "gov", rel: "uses",
      attrs: [
        { k: "用途", v: f.role },
        { k: "模型版本", v: `${m.family} ${m.version}（${m.status}）` },
        { k: "取数延迟", v: `${featureById(f.featureId)?.latencyMs ?? "—"}ms（样例测量值）` },
      ],
    })),
  ),
  // 模型 →（覆盖）场景
  ...MODELS.flatMap((m) =>
    m.scenarios.map((sc): GEdge => ({
      id: `cover-${m.id}-${sc}`, from: m.id, to: scenarioNodeId(sc), label: "覆盖", kind: "gov", rel: "covers",
      attrs: [{ k: "覆盖说明", v: `${m.name} 为「${scenarioMetaById(sc)?.name}」场景的${m.status === "在线" ? "在网" : m.status}模型` }],
    })),
  ),
  // 模型 →（打分）交易（图上样例交易；完整打分日志在模型治理模块按版本累积）
  ...(
    [
      ["MD-ATO-23", "T1", { amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false }, "2026-12-21 03:12"],
      ["MD-ATO-23", "T2", { amount: 49500, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 89, fastInOut: false }, "2026-12-21 03:26"],
      ["MD-GANG-18", "T1", { amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false }, "2026-12-21 03:12"],
      ["MD-GANG-18", "T2", { amount: 49500, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 89, fastInOut: false }, "2026-12-21 03:26"],
      ["MD-ATO-23", "T3", { amount: 6800, hour: 8, newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 10, fastInOut: false }, "2026-12-20 08:00"],
      ["MD-DEC-09", "T1", { amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false }, "2026-12-21 03:12（影子）"],
    ] as [string, string, TxnFeatures, string][]
  ).map(([modelId, txnId, feats, time]): GEdge => {
    const m = modelById(modelId);
    const score = m ? modelVersionScore(m, feats) : 0;
    return {
      id: `score-${modelId}-${txnId}`, from: modelId, to: txnId, label: "打分", kind: "gov", rel: "scores",
      attrs: [
        { k: "模型分", v: `${score}（处置参考线 ${m?.threshold ?? "—"}，${score >= (m?.threshold ?? 100) ? "达线" : "未达线"}）` },
        { k: "模型版本", v: m ? `${m.family} ${m.version}（${m.status}）` : modelId },
        { k: "打分时间", v: time },
        { k: "特征快照", v: `金额=${fmtMoney(feats.amount)}；时段=${String(feats.hour).padStart(2, "0")}:00；新设备=${feats.newDevice ? 1 : 0}；异地IP=${feats.remoteIp ? 1 : 0}；图关联度=${feats.graphScore}` },
      ],
    };
  }),
  // 策略 →（包含）规则 / 模型（组成可追溯：哪版规则 + 哪版模型 + 阈值套在策略字段）
  ...STRATEGIES.flatMap((st) => [
    ...st.rules.map((r): GEdge => ({
      id: `inc-${st.id}-${r.ruleId}`, from: st.id, to: r.ruleId, label: "包含", kind: "gov", rel: "includes",
      attrs: [
        { k: "规则版本", v: `${r.ruleId} ${ruleById(r.ruleId)?.name ?? ""} ${r.ruleVersion}` },
        { k: "说明", v: r.note },
        { k: "策略状态", v: `${st.name}（${st.status}）` },
      ],
    })),
    ...st.models.map((m): GEdge => ({
      id: `inc-${st.id}-${m.modelId}`, from: st.id, to: m.modelId, label: "包含", kind: "gov", rel: "includes",
      attrs: [
        { k: "模型版本", v: modelById(m.modelId)?.name ?? m.modelId },
        { k: "合成权重", v: `${m.weight}（PoC 建议值）` },
        { k: "说明", v: m.note },
      ],
    })),
  ]),
  // 实验 →（比对）策略版本
  ...EXPERIMENTS.map((e): GEdge => ({
    id: `cmp-${e.id}-${e.strategyId}`, from: e.id, to: e.strategyId, label: "比对", kind: "gov", rel: "compares",
    attrs: [
      { k: "实验类型", v: e.kind },
      { k: "基线策略", v: strategyById(e.baselineStrategyId)?.name ?? e.baselineStrategyId },
      { k: "结论", v: e.verdict },
      { k: "来源", v: e.source },
    ],
  })),
];

export const ALL_NODES: GNode[] = [...NODES, ...GOV_NODES];
export const ALL_EDGES: GEdge[] = [...EDGES, ...GOV_EDGES];
export const allNodeById = (id: string): GNode | undefined => ALL_NODES.find((n) => n.id === id);
export const edgesOfNode = (id: string): GEdge[] => ALL_EDGES.filter((e) => e.from === id || e.to === id);

// ---------- 命中日志 + 标签回流（脱敏构造，固定种子） ----------
// 6 周 × 每周 400 笔。欺诈占比为构造样本口径（高于真实环境），只用于比较
// 规则相对贡献。R3 贴近限额随周次衰减：欺诈金额逐渐避开 4.5–5 万带，
// 良性大额支出落入该带的比例上升——衰减趋势由此真算而非写死。

export interface GovTxn extends TxnFeatures {
  id: string;
  week: number; // 1–6
  dayOffset: number; // 距样本首日天数 0–41
  dateLabel: string;
  hits: RuleHit[];
  score: number;
  label: "真欺诈" | "良性";
  confirmDelayDays: number | null; // null=未回流标签（未命中的良性交易）
  confirmSource: string;
  ipDistanceKm: number;
  stayMinutes: number;
  sharedDeviceCustomers: number;
  inferConf: number;
}

const BASE_DATE = new Date(2026, 10, 9); // 2026-11-09，样本首日（构造）
export const dateOfOffset = (dayOffset: number): string => {
  const d = new Date(BASE_DATE.getTime() + dayOffset * 86400000);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
export const fullDateOfOffset = (dayOffset: number): string => {
  const d = new Date(BASE_DATE.getTime() + dayOffset * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function buildHitLog(): GovTxn[] {
  const rnd = mulberry32(20261221);
  const list: GovTxn[] = [];
  let seq = 0;
  for (let week = 1; week <= 6; week++) {
    const w = week - 1;
    for (let i = 0; i < 400; i++) {
      seq++;
      const fraud = rnd() < 0.09;
      const dayOffset = w * 7 + Math.floor(rnd() * 7);
      let f: TxnFeatures;
      if (fraud) {
        const night = rnd() < 0.68 - 0.02 * w;
        const inBand = rnd() < 0.38 - 0.055 * w;
        f = {
          amount: inBand ? Math.round(45000 + rnd() * 5000) : Math.round(8000 + rnd() * 52000),
          hour: night ? Math.floor(rnd() * 5) : 6 + Math.floor(rnd() * 17),
          newDevice: rnd() < 0.65,
          remoteIp: rnd() < 0.55,
          merchantRisk: rnd() < 0.45 ? "高" : rnd() < 0.55 ? "中" : "低",
          graphScore: Math.round(28 + rnd() * 70),
          fastInOut: rnd() < 0.45,
        };
      } else {
        const big = rnd() < 0.07 + 0.008 * w;
        const inBand = big && rnd() < 0.25 + 0.06 * w;
        const familyShared = rnd() < 0.12;
        f = {
          amount: inBand
            ? Math.round(45000 + rnd() * 5000)
            : big
              ? Math.round(30000 + rnd() * 50000)
              : Math.round(50 + rnd() * 19950),
          hour: rnd() < 0.05 ? Math.floor(rnd() * 5) : 7 + Math.floor(rnd() * 16),
          newDevice: rnd() < 0.08,
          remoteIp: rnd() < 0.06,
          merchantRisk: rnd() < 0.85 ? "低" : rnd() < 0.67 ? "中" : "高",
          graphScore: familyShared ? Math.round(35 + rnd() * 20) : Math.round(rnd() * 35),
          fastInOut: rnd() < 0.04,
        };
      }
      const { score, hits } = scoreTxn(f, DEFAULT_RULES);
      const flagged = hits.length > 0;
      let confirmDelayDays: number | null;
      let confirmSource: string;
      if (fraud && flagged) {
        confirmDelayDays = 1 + Math.floor(rnd() * 9); // T+1..T+9
        confirmSource = rnd() < 0.6 ? "处置结论" : "外呼核实";
      } else if (fraud) {
        confirmDelayDays = 10 + Math.floor(rnd() * 16); // 漏检事后确认更慢
        confirmSource = rnd() < 0.5 ? "客户报案" : "公安反馈";
      } else if (flagged) {
        confirmDelayDays = Math.floor(rnd() * 4); // 误报复核 T+0..T+3
        confirmSource = rnd() < 0.7 ? "审核复核" : "客户申诉";
      } else {
        confirmDelayDays = null;
        confirmSource = "未回流（未命中良性）";
      }
      list.push({
        ...f,
        id: `GT-${String(seq).padStart(4, "0")}`,
        week,
        dayOffset,
        dateLabel: `${dateOfOffset(dayOffset)} ${String(f.hour).padStart(2, "0")}:00`,
        hits,
        score,
        label: fraud ? "真欺诈" : "良性",
        confirmDelayDays,
        confirmSource,
        ipDistanceKm: f.remoteIp ? 550 + Math.floor(rnd() * 900) : Math.floor(rnd() * 200),
        stayMinutes: f.fastInOut ? 25 + Math.floor(rnd() * 90) : 300 + Math.floor(rnd() * 3000),
        sharedDeviceCustomers: f.graphScore >= 70 ? 3 : f.graphScore >= 40 ? 2 : 1,
        inferConf: Math.round((f.graphScore / 100) * 0.95 * 100) / 100,
      });
    }
  }
  return list.sort((a, b) => a.dayOffset - b.dayOffset || a.hour - b.hour);
}

export const HIT_TXNS: GovTxn[] = buildHitLog();
export const HIT_LOG_ENTRIES = HIT_TXNS.reduce((s, t) => s + t.hits.length, 0);
export const DATA_END_DAY = 42; // 6 周样本结束（dayOffset 上限 41）
export const DEFAULT_CUTOFF_DAY = 49; // 样本结束 + 成熟窗口 7 天

/** point-in-time 成熟判定：已确认且交易后满成熟窗口，且都在统计截止日之前。 */
export function isMatured(t: GovTxn, cutoffDay: number, maturityDays: number): boolean {
  if (t.confirmDelayDays === null) return false;
  return t.dayOffset + t.confirmDelayDays <= cutoffDay && t.dayOffset + maturityDays <= cutoffDay;
}

export function decisionOf(t: GovTxn): "拦截" | "转人工" | "观察放行" | "放行" {
  if (t.score >= 70) return "拦截";
  if (t.score >= DEFAULT_RULES.threshold) return "转人工";
  return t.hits.length > 0 ? "观察放行" : "放行";
}

/** 命中边特征值快照（按规则取其使用特征的当时值）。 */
export function snapshotFor(t: GovTxn, ruleId: string): string {
  switch (ruleId) {
    case "R1":
      return `时段=${String(t.hour).padStart(2, "0")}:00；金额=${fmtMoney(t.amount)}`;
    case "R2":
      return `新设备=${t.newDevice ? 1 : 0}；IP异地距离≈${t.ipDistanceKm}km`;
    case "R3":
      return `贴近限额比=${(t.amount / 50000).toFixed(2)}（${fmtMoney(t.amount)}/¥50,000）`;
    case "R4":
      return `收款方风险=${t.merchantRisk}`;
    case "R5":
      return `图关联度=${t.graphScore}；共享设备客户数=${t.sharedDeviceCustomers}；推断边最高置信度=${t.inferConf.toFixed(2)}`;
    case "R6":
      return `留存时长=${t.stayMinutes}分钟`;
    default:
      return "—";
  }
}

// ---------- 规则关联指标（集合运算真算） ----------

export interface RuleMetric {
  rule: RuleMeta;
  hits: number; // 命中量（窗口内全部命中）
  hitRate: number; // 命中率 = 命中量 / 窗口交易总量
  maturedHits: number; // 标签已成熟的命中
  pendingHits: number; // 标签未成熟（不计入查准率）
  tp: number;
  fp: number;
  precision: number; // 查准率 = TP / 已成熟命中
  exclusiveFraud: number; // 独占贡献：仅被本规则命中的已成熟真欺诈
  exclusiveShare: number; // 独占欺诈 / 全部已成熟真欺诈
  overlapRate: number; // 重叠度：与其它规则共同命中的占比
  topOverlapRule: string | null;
  topOverlapCount: number;
  marginalRecallDrop: number; // 边际贡献：假想下线后查全率（拦截线口径）下降
  fpCostYuan: number; // 误报成本 = 已成熟 FP × 单笔成本
  reviewHours: number; // 误报审核工时（12 分钟/笔，PoC）
  latencyMs: number; // 延迟贡献 = 使用特征取数延迟之和 + 判定 1ms
  latencyShare: number; // 占 70ms 决策预算
  weeklyPrecision: (number | null)[]; // 逐周查准率（已成熟口径）
  weeklyHitRate: number[];
  decayDelta: number | null; // 后两周 vs 前两周查准率变化
  tags: string[];
}

export interface GovernanceTotals {
  windowTxns: number;
  maturedFraud: number;
  caughtFraud: number; // 合成风险分 ≥ 拦截线 45 的已成熟真欺诈
  recall: number;
  flaggedTxns: number;
  maturedLabels: number;
  pendingLabels: number;
  serialLatencyMs: number; // 六条规则串行延迟合计
  parallelLatencyMs: number; // 并行取最慢一条
}

export function computeRuleMetrics(opts: {
  cutoffDay: number;
  maturityDays: number;
  fpUnitCostYuan: number;
  // 调查员工作台回流标签（交易 id → 标注结论）：标注即确认，不受成熟窗口
  // 限制立即计入；与构造标签不一致时以标注为准（真实系统里标注就是标签源）。
  labelOverrides?: ReadonlyMap<string, "真欺诈" | "良性">;
}): { rules: RuleMetric[]; totals: GovernanceTotals } {
  const { cutoffDay, maturityDays, fpUnitCostYuan, labelOverrides } = opts;
  const effective = labelOverrides?.size
    ? HIT_TXNS.map((t) => {
        const o = labelOverrides.get(t.id);
        return o ? { ...t, label: o, confirmDelayDays: 0, confirmSource: "调查员标注" } : t;
      })
    : HIT_TXNS;
  const matured = (t: GovTxn) =>
    labelOverrides?.has(t.id) ? t.dayOffset < cutoffDay : isMatured(t, cutoffDay, maturityDays);
  const windowTxns = effective.filter((t) => t.dayOffset < cutoffDay);
  const maturedFraudTxns = windowTxns.filter((t) => t.label === "真欺诈" && matured(t));
  const caught = maturedFraudTxns.filter((t) => t.score >= DEFAULT_RULES.threshold);
  const recall = maturedFraudTxns.length ? caught.length / maturedFraudTxns.length : 0;

  const rules = RULES.map((rule): RuleMetric => {
    const hitTxns = windowTxns.filter((t) => t.hits.some((h) => h.id === rule.id));
    const maturedHitTxns = hitTxns.filter((t) => matured(t));
    const tp = maturedHitTxns.filter((t) => t.label === "真欺诈").length;
    const fp = maturedHitTxns.length - tp;
    const precision = maturedHitTxns.length ? tp / maturedHitTxns.length : 0;
    const exclusiveFraud = maturedFraudTxns.filter(
      (t) => t.hits.length === 1 && t.hits[0]?.id === rule.id,
    ).length;
    const overlapped = hitTxns.filter((t) => t.hits.length > 1).length;
    const coHit = new Map<string, number>();
    for (const t of hitTxns)
      for (const h of t.hits) if (h.id !== rule.id) coHit.set(h.id, (coHit.get(h.id) ?? 0) + 1);
    const topOverlap = [...coHit.entries()].sort((a, b) => b[1] - a[1])[0];
    // 边际贡献：假想下线本规则，逐笔扣除其计分后重算拦截线查全率
    const caughtWithout = maturedFraudTxns.filter((t) => {
      const pts = t.hits.find((h) => h.id === rule.id)?.points ?? 0;
      return t.score - pts >= DEFAULT_RULES.threshold;
    }).length;
    const recallWithout = maturedFraudTxns.length ? caughtWithout / maturedFraudTxns.length : 0;
    const latencyMs =
      rule.features.reduce((s, f) => s + (featureById(f.featureId)?.latencyMs ?? 0), 0) + 1;
    // 逐周查准率只算整周标签已成熟的周：未成熟周的已确认样本有选择偏差
    // （误报确认快、真欺诈确认慢），画进趋势会误导治理判断。
    const weeklyPrecision = [1, 2, 3, 4, 5, 6].map((week) => {
      if (week * 7 + maturityDays - 1 > cutoffDay) return null;
      const wk = maturedHitTxns.filter((t) => t.week === week);
      return wk.length >= 5 ? wk.filter((t) => t.label === "真欺诈").length / wk.length : null;
    });
    const weeklyHitRate = [1, 2, 3, 4, 5, 6].map((week) => {
      const wkTxns = windowTxns.filter((t) => t.week === week);
      return wkTxns.length ? hitTxns.filter((t) => t.week === week).length / wkTxns.length : 0;
    });
    const avg = (xs: (number | null)[]) => {
      const valid = xs.filter((x): x is number => x !== null);
      return valid.length ? valid.reduce((s, x) => s + x, 0) / valid.length : null;
    };
    const early = avg(weeklyPrecision.slice(0, 2));
    const late = avg(weeklyPrecision.slice(4, 6));
    const decayDelta = early !== null && late !== null ? late - early : null;

    const tags: string[] = [];
    if (decayDelta !== null && decayDelta <= -0.1) tags.push("衰减告警");
    if (precision > 0 && precision < 0.35) tags.push("低查准");
    if (hitTxns.length > 0 && overlapped / hitTxns.length >= 0.75) tags.push("高重叠");
    if (recall - recallWithout >= 0.05) tags.push("骨干规则");
    if (exclusiveFraud === 0 && hitTxns.length > 0) tags.push("无独占贡献");

    return {
      rule,
      hits: hitTxns.length,
      hitRate: windowTxns.length ? hitTxns.length / windowTxns.length : 0,
      maturedHits: maturedHitTxns.length,
      pendingHits: hitTxns.length - maturedHitTxns.length,
      tp,
      fp,
      precision,
      exclusiveFraud,
      exclusiveShare: maturedFraudTxns.length ? exclusiveFraud / maturedFraudTxns.length : 0,
      overlapRate: hitTxns.length ? overlapped / hitTxns.length : 0,
      topOverlapRule: topOverlap?.[0] ?? null,
      topOverlapCount: topOverlap?.[1] ?? 0,
      marginalRecallDrop: recall - recallWithout,
      fpCostYuan: fp * fpUnitCostYuan,
      reviewHours: (fp * 12) / 60,
      latencyMs,
      latencyShare: latencyMs / 70,
      weeklyPrecision,
      weeklyHitRate,
      decayDelta,
      tags,
    };
  });

  const labeled = windowTxns.filter((t) => t.confirmDelayDays !== null);
  return {
    rules,
    totals: {
      windowTxns: windowTxns.length,
      maturedFraud: maturedFraudTxns.length,
      caughtFraud: caught.length,
      recall,
      flaggedTxns: windowTxns.filter((t) => t.hits.length > 0).length,
      maturedLabels: labeled.filter((t) => matured(t)).length,
      pendingLabels: labeled.filter((t) => !matured(t)).length,
      serialLatencyMs: rules.reduce((s, r) => s + r.latencyMs, 0),
      parallelLatencyMs: Math.max(...rules.map((r) => r.latencyMs)),
    },
  };
}

// ---------- 跨模块跳转与图谱高亮 ----------

export type GraphSide = "all" | "business" | "governance";
export type JumpGraphFn = (nodes: string[], edges: string[], selectId?: string, side?: GraphSide) => void;

export function ruleGraphHighlight(ruleId: string): { nodes: string[]; edges: string[] } {
  const rule = ruleById(ruleId);
  if (!rule) return { nodes: [ruleId], edges: [] };
  const hitEdges = GOV_EDGES.filter((e) => e.rel === "hits" && e.from === ruleId);
  return {
    nodes: [
      ruleId,
      ...rule.features.map((f) => f.featureId),
      ...rule.scenarios.map(scenarioNodeId),
      ...hitEdges.map((e) => e.to),
    ],
    edges: [
      ...rule.features.map((f) => `use-${ruleId}-${f.featureId}`),
      ...rule.scenarios.map((s) => `cover-${ruleId}-${s}`),
      ...hitEdges.map((e) => e.id),
    ],
  };
}

export function featureGraphHighlight(featureId: string): { nodes: string[]; edges: string[] } {
  const rules = rulesUsingFeature(featureId);
  return {
    nodes: [featureId, ...rules.map((r) => r.id)],
    edges: rules.map((r) => `use-${r.id}-${featureId}`),
  };
}

export function scenarioGraphHighlight(scenarioId: string): { nodes: string[]; edges: string[] } {
  const rules = rulesCoveringScenario(scenarioId);
  return {
    nodes: [scenarioNodeId(scenarioId), ...rules.map((r) => r.id)],
    edges: rules.map((r) => `cover-${r.id}-${scenarioId}`),
  };
}

export function modelGraphHighlight(modelId: string): { nodes: string[]; edges: string[] } {
  const m = modelById(modelId);
  if (!m) return { nodes: [modelId], edges: [] };
  const scoreEdges = GOV_EDGES.filter((e) => e.rel === "scores" && e.from === modelId);
  const strategies = strategiesIncludingModel(modelId);
  return {
    nodes: [
      modelId,
      ...m.features.map((f) => f.featureId),
      ...m.scenarios.map(scenarioNodeId),
      ...scoreEdges.map((e) => e.to),
      ...strategies.map((st) => st.id),
    ],
    edges: [
      ...m.features.map((f) => `use-${modelId}-${f.featureId}`),
      ...m.scenarios.map((sc) => `cover-${modelId}-${sc}`),
      ...scoreEdges.map((e) => e.id),
      ...strategies.map((st) => `inc-${st.id}-${modelId}`),
    ],
  };
}

export function strategyGraphHighlight(strategyId: string): { nodes: string[]; edges: string[] } {
  const st = strategyById(strategyId);
  if (!st) return { nodes: [strategyId], edges: [] };
  const exps = experimentsOnStrategy(strategyId);
  return {
    nodes: [
      strategyId,
      ...st.rules.map((r) => r.ruleId),
      ...st.models.map((m) => m.modelId),
      ...exps.map((e) => e.id),
    ],
    edges: [
      ...st.rules.map((r) => `inc-${strategyId}-${r.ruleId}`),
      ...st.models.map((m) => `inc-${strategyId}-${m.modelId}`),
      ...exps.map((e) => `cmp-${e.id}-${strategyId}`),
    ],
  };
}

export function experimentGraphHighlight(experimentId: string): { nodes: string[]; edges: string[] } {
  const e = experimentById(experimentId);
  if (!e) return { nodes: [experimentId], edges: [] };
  return {
    nodes: [experimentId, e.strategyId, e.baselineStrategyId],
    edges: [`cmp-${experimentId}-${e.strategyId}`],
  };
}

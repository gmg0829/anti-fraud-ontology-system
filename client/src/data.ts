// 脱敏构造样例数据：全部实体、金额、指标均为演示构造，不对应任何真实客户。
// 阈值均为 PoC 建议值，需以真实数据标定后使用。

export type Role = "柜员" | "风控" | "审计" | "agent";
export const ROLES: Role[] = ["柜员", "风控", "审计", "agent"];

export type FieldCat = "basic" | "contact" | "idcard" | "account" | "risk" | "graph" | "audit";
export const FIELD_CAT_LABEL: Record<FieldCat, string> = {
  basic: "基本信息",
  contact: "联系方式",
  idcard: "证件信息",
  account: "账户资金",
  risk: "风险标签",
  graph: "图关系",
  audit: "审计字段",
};

export type PermState = "visible" | "masked" | "hidden";
export const PERM_LABEL: Record<PermState, string> = {
  visible: "可见",
  masked: "脱敏",
  hidden: "查不到",
};

// 字段级权限矩阵：agent 只看 scoped permissions（风险标签 + 图关系 + 脱敏基本信息）。
export const PERMISSIONS: Record<Role, Record<FieldCat, PermState>> = {
  柜员: { basic: "visible", contact: "masked", idcard: "masked", account: "visible", risk: "hidden", graph: "hidden", audit: "hidden" },
  风控: { basic: "visible", contact: "visible", idcard: "masked", account: "visible", risk: "visible", graph: "visible", audit: "masked" },
  审计: { basic: "visible", contact: "masked", idcard: "masked", account: "masked", risk: "visible", graph: "visible", audit: "visible" },
  agent: { basic: "masked", contact: "hidden", idcard: "hidden", account: "hidden", risk: "visible", graph: "visible", audit: "hidden" },
};

export const PERM_REASON: Record<Role, Record<FieldCat, string>> = {
  柜员: {
    basic: "临柜核身需要",
    contact: "防柜员侧信息泄露，仅尾号",
    idcard: "核身比对用，不展示全量",
    account: "本网点经办业务需要",
    risk: "风险判定细节不对柜面开放，防绕过",
    graph: "图谱调查为风控职能",
    audit: "审计字段仅审计角色可见",
  },
  风控: {
    basic: "调查需要",
    contact: "核查外呼需要",
    idcard: "最小必要：比对足够，不看全量",
    account: "资金链追踪需要",
    risk: "本职字段",
    graph: "本职字段",
    audit: "可看处置痕迹摘要，审批人脱敏",
  },
  审计: {
    basic: "抽查核对需要",
    contact: "与审计目标无关，脱敏",
    idcard: "与审计目标无关，脱敏",
    account: "只核对金额量级，不看明细",
    risk: "复核判定依据需要",
    graph: "复核判定依据需要",
    audit: "本职字段，只读",
  },
  agent: {
    basic: "scoped：仅实体 ID 与脱敏名",
    contact: "超出 scoped permissions",
    idcard: "超出 scoped permissions",
    account: "超出 scoped permissions",
    risk: "scoped 内：决策输入",
    graph: "scoped 内：关系查询",
    audit: "超出 scoped permissions",
  },
};

export interface Field {
  k: string;
  v: string;
  m?: string; // 脱敏形态
  cat: FieldCat;
}

export function applyPerm(field: Field, role: Role): { state: PermState; display: string } {
  const state = PERMISSIONS[role][field.cat];
  if (state === "visible") return { state, display: field.v };
  if (state === "masked") return { state, display: field.m ?? maskGeneric(field.v) };
  return { state, display: role === "agent" ? "超出 scoped permissions" : "无权限" };
}

function maskGeneric(v: string): string {
  if (v.length <= 4) return `${v.slice(0, 1)}*`;
  return `${v.slice(0, 2)} **** ${v.slice(-2)}`;
}

// ---------- 实体图谱 ----------

// 业务侧七类 + 治理侧七类（规则/特征/场景/标签/模型/策略/实验，实体定义见 governance.ts）。
export type NodeType =
  | "customer" | "account" | "device" | "phone" | "ip" | "txn" | "merchant"
  | "rule" | "feature" | "scenario" | "label" | "model" | "strategy" | "experiment";
export const GOV_TYPES: NodeType[] = ["rule", "feature", "scenario", "label", "model", "strategy", "experiment"];
export const isGovType = (t: NodeType): boolean => GOV_TYPES.includes(t);
export const NODE_TYPE_LABEL: Record<NodeType, string> = {
  customer: "客户",
  account: "账户",
  device: "设备",
  phone: "手机号",
  ip: "IP",
  txn: "交易",
  merchant: "商户",
  rule: "规则",
  feature: "特征",
  scenario: "场景",
  label: "标签",
  model: "模型",
  strategy: "策略",
  experiment: "实验",
};
export const NODE_GLYPH: Record<NodeType, string> = {
  customer: "客",
  account: "账",
  device: "设",
  phone: "号",
  ip: "IP",
  txn: "交",
  merchant: "商",
  rule: "规",
  feature: "特",
  scenario: "场",
  label: "标",
  model: "模",
  strategy: "策",
  experiment: "验",
};
export const NODE_COLOR: Record<NodeType, string> = {
  customer: "#38bdf8",
  account: "#a78bfa",
  device: "#fbbf24",
  phone: "#34d399",
  ip: "#fb923c",
  txn: "#f87171",
  merchant: "#e879f9",
  rule: "#fb7185",
  feature: "#2dd4bf",
  scenario: "#818cf8",
  label: "#a3e635",
  model: "#f472b6",
  strategy: "#facc15",
  experiment: "#38bdf8",
};

export interface GNode {
  id: string;
  type: NodeType;
  label: string;
  sub: string;
  x: number;
  y: number;
  risk: number; // 0-100 样例风险分（治理侧为治理关注度，见 governance.ts）
  cluster: "gang" | "family" | "gov";
  fields: Field[];
}

export interface GEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  // fact=业务事实边，infer=推断边，gov=治理边（使用/覆盖/命中/确认）
  kind: "fact" | "infer" | "gov";
  conf?: number; // 推断边置信度
  tone?: "risk" | "benign";
  rel?: "uses" | "covers" | "hits" | "confirms" | "scores" | "includes" | "compares"; // 治理边子类型
  attrs?: { k: string; v: string }[]; // 边属性：命中时间/特征值快照/处置动作、确认时间/成熟窗口等
}

const custFields = (o: {
  name: string; nameMasked: string; id: string; phone: string; phoneMasked: string;
  addr: string; openDate: string; riskTag: string; score: string; rel: string;
}): Field[] => [
  { k: "姓名", v: o.name, m: o.nameMasked, cat: "basic" },
  { k: "客户号", v: o.id, m: `${o.id.slice(0, 4)}****`, cat: "basic" },
  { k: "开户日期", v: o.openDate, cat: "basic" },
  { k: "手机号", v: o.phone, m: o.phoneMasked, cat: "contact" },
  { k: "联系地址", v: o.addr, m: o.addr.slice(0, 6) + "****", cat: "contact" },
  { k: "证件号", v: "3101**********4217", m: "3101 ****** 4217", cat: "idcard" },
  { k: "风险标签", v: o.riskTag, cat: "risk" },
  { k: "综合风险分", v: o.score, cat: "risk" },
  { k: "图关系摘要", v: o.rel, cat: "graph" },
  { k: "最近处置", v: "无（样例）", m: "无（样例）", cat: "audit" },
];

export const NODES: GNode[] = [
  // —— 疑似团伙子图 ——
  { id: "D1", type: "device", label: "设备 fp_9c41…e8", sub: "模拟器特征", x: 86, y: 196, risk: 88, cluster: "gang",
    fields: [
      { k: "设备指纹", v: "fp_9c41…e8", cat: "graph" },
      { k: "设备类型", v: "Android 模拟器（疑似）", cat: "risk" },
      { k: "关联客户数", v: "3", cat: "graph" },
      { k: "首次出现", v: "2026-12-18 02:41", cat: "audit" },
    ] },
  { id: "P1", type: "phone", label: "138 **** 2046", sub: "两客户共用", x: 86, y: 336, risk: 76, cluster: "gang",
    fields: [
      { k: "手机号", v: "138 7719 2046", m: "138 **** 2046", cat: "contact" },
      { k: "绑定客户数", v: "2（时间窗重叠）", cat: "graph" },
      { k: "号段风险", v: "虚拟运营商号段", cat: "risk" },
    ] },
  { id: "IP1", type: "ip", label: "103.**.**.17", sub: "境外代理出口", x: 86, y: 476, risk: 82, cluster: "gang",
    fields: [
      { k: "IP", v: "103.**.**.17", cat: "graph" },
      { k: "归属", v: "境外机房段（样例）", cat: "risk" },
      { k: "关联客户数", v: "2", cat: "graph" },
    ] },
  { id: "C1", type: "customer", label: "客户 张*", sub: "CUST-1001", x: 248, y: 112, risk: 92, cluster: "gang",
    fields: custFields({ name: "张某（样例）", nameMasked: "张*", id: "CUST-1001", phone: "138 7719 2046", phoneMasked: "138 **** 2046", addr: "上海市浦东新区（样例地址）", openDate: "2026-11-02", riskTag: "疑似团伙核心 / 账号盗用受害或操控待核", score: "92", rel: "与李*、王* 共享设备，推断边 2 条" }) },
  { id: "C2", type: "customer", label: "客户 李*", sub: "CUST-1002", x: 248, y: 292, risk: 85, cluster: "gang",
    fields: custFields({ name: "李某（样例）", nameMasked: "李*", id: "CUST-1002", phone: "138 7719 2046", phoneMasked: "138 **** 2046", addr: "上海市浦东新区（样例地址）", openDate: "2026-11-05", riskTag: "疑似团伙成员 / 与张* 疑似同一人操控", score: "85", rel: "与张* 共享设备+手机号，推断边 2 条" }) },
  { id: "C3", type: "customer", label: "客户 王*", sub: "CUST-1003", x: 248, y: 472, risk: 78, cluster: "gang",
    fields: custFields({ name: "王某（样例）", nameMasked: "王*", id: "CUST-1003", phone: "150 8890 3317", phoneMasked: "150 **** 3317", addr: "江苏省苏州市（样例地址）", openDate: "2026-10-21", riskTag: "疑似卡农 / 账户快进快出", score: "78", rel: "与张* 共享设备，推断边 2 条" }) },
  { id: "A1", type: "account", label: "6222 **** 0317", sub: "张* 借记卡", x: 408, y: 112, risk: 88, cluster: "gang",
    fields: [
      { k: "账号", v: "6222 0211 3344 0317", m: "6222 **** 0317", cat: "account" },
      { k: "余额量级", v: "5 万以下", m: "****", cat: "account" },
      { k: "状态", v: "正常（未处置）", cat: "account" },
      { k: "近7日大额笔数", v: "4", cat: "risk" },
    ] },
  { id: "A2", type: "account", label: "6217 **** 8850", sub: "李* 借记卡", x: 408, y: 292, risk: 84, cluster: "gang",
    fields: [
      { k: "账号", v: "6217 0033 2211 8850", m: "6217 **** 8850", cat: "account" },
      { k: "余额量级", v: "5 万以下", m: "****", cat: "account" },
      { k: "状态", v: "正常（未处置）", cat: "account" },
      { k: "近7日大额笔数", v: "3", cat: "risk" },
    ] },
  { id: "A3", type: "account", label: "6228 **** 4419", sub: "王* 借记卡", x: 408, y: 472, risk: 80, cluster: "gang",
    fields: [
      { k: "账号", v: "6228 4410 9902 4419", m: "6228 **** 4419", cat: "account" },
      { k: "余额量级", v: "1 万以下", m: "****", cat: "account" },
      { k: "状态", v: "正常（未处置）", cat: "account" },
      { k: "资金特征", v: "快进快出，留存 < 2 小时", cat: "risk" },
    ] },
  { id: "A4", type: "account", label: "6222 **** 9901", sub: "资金归集账户", x: 408, y: 202, risk: 90, cluster: "gang",
    fields: [
      { k: "账号", v: "6222 9901 7788 9901", m: "6222 **** 9901", cat: "account" },
      { k: "入账来源", v: "3 个账户集中转入", cat: "graph" },
      { k: "状态", v: "正常（未处置）", cat: "account" },
      { k: "风险标签", v: "疑似归集户", cat: "risk" },
    ] },
  { id: "T1", type: "txn", label: "¥48,000", sub: "03:12 夜间转账", x: 548, y: 112, risk: 94, cluster: "gang",
    fields: [
      { k: "金额", v: "¥48,000", m: "¥4*.***", cat: "account" },
      { k: "时间", v: "2026-12-21 03:12", cat: "basic" },
      { k: "渠道", v: "手机银行（新设备）", cat: "risk" },
      { k: "命中规则", v: "夜间大额 + 新设备 + 异地 IP", cat: "risk" },
    ] },
  { id: "T2", type: "txn", label: "¥49,500", sub: "贴近 5 万限额", x: 548, y: 292, risk: 89, cluster: "gang",
    fields: [
      { k: "金额", v: "¥49,500", m: "¥4*.***", cat: "account" },
      { k: "时间", v: "2026-12-21 03:26", cat: "basic" },
      { k: "渠道", v: "手机银行", cat: "risk" },
      { k: "命中规则", v: "贴近限额拆分疑似", cat: "risk" },
    ] },
  { id: "M1", type: "merchant", label: "虚拟商品商户", sub: "高风险类目", x: 548, y: 452, risk: 86, cluster: "gang",
    fields: [
      { k: "商户名", v: "某虚拟商品商户（样例）", m: "某**商户", cat: "basic" },
      { k: "类目", v: "虚拟商品 / 点卡", cat: "risk" },
      { k: "夜间收款占比", v: "71%（样例）", cat: "risk" },
      { k: "入网时间", v: "2026-12-01", cat: "basic" },
    ] },
  // —— 良性家庭子图（对照） ——
  { id: "P2", type: "phone", label: "139 **** 5560", sub: "陈* 本人号", x: 692, y: 126, risk: 8, cluster: "family",
    fields: [
      { k: "手机号", v: "139 1122 5560", m: "139 **** 5560", cat: "contact" },
      { k: "绑定客户数", v: "1", cat: "graph" },
      { k: "在网时长", v: "9 年", cat: "risk" },
    ] },
  { id: "D2", type: "device", label: "设备 fp_77ab…02", sub: "家庭平板", x: 686, y: 224, risk: 12, cluster: "family",
    fields: [
      { k: "设备指纹", v: "fp_77ab…02", cat: "graph" },
      { k: "设备类型", v: "平板（家庭共用）", cat: "risk" },
      { k: "关联客户数", v: "2（同住址）", cat: "graph" },
    ] },
  { id: "IP2", type: "ip", label: "117.**.**.88", sub: "家庭宽带", x: 686, y: 364, risk: 6, cluster: "family",
    fields: [
      { k: "IP", v: "117.**.**.88", cat: "graph" },
      { k: "归属", v: "本地宽带（样例）", cat: "risk" },
      { k: "关联客户数", v: "2", cat: "graph" },
    ] },
  { id: "P3", type: "phone", label: "137 **** 9012", sub: "刘* 本人号", x: 686, y: 484, risk: 7, cluster: "family",
    fields: [
      { k: "手机号", v: "137 4455 9012", m: "137 **** 9012", cat: "contact" },
      { k: "绑定客户数", v: "1", cat: "graph" },
      { k: "在网时长", v: "7 年", cat: "risk" },
    ] },
  { id: "C4", type: "customer", label: "客户 陈*", sub: "CUST-2001", x: 816, y: 132, risk: 10, cluster: "family",
    fields: custFields({ name: "陈某（样例）", nameMasked: "陈*", id: "CUST-2001", phone: "139 1122 5560", phoneMasked: "139 **** 5560", addr: "上海市闵行区（样例地址）", openDate: "2017-04-12", riskTag: "无风险标签", score: "10", rel: "与刘* 共享家庭设备/IP，疑似家庭关系" }) },
  { id: "C5", type: "customer", label: "客户 刘*", sub: "CUST-2002", x: 816, y: 332, risk: 9, cluster: "family",
    fields: custFields({ name: "刘某（样例）", nameMasked: "刘*", id: "CUST-2002", phone: "137 4455 9012", phoneMasked: "137 **** 9012", addr: "上海市闵行区（样例地址）", openDate: "2018-09-03", riskTag: "无风险标签", score: "9", rel: "与陈* 共享家庭设备/IP，疑似家庭关系" }) },
  { id: "A5", type: "account", label: "6222 **** 7781", sub: "陈* 借记卡", x: 938, y: 132, risk: 8, cluster: "family",
    fields: [
      { k: "账号", v: "6222 7781 0011 7781", m: "6222 **** 7781", cat: "account" },
      { k: "余额量级", v: "10 万以上", m: "****", cat: "account" },
      { k: "状态", v: "正常", cat: "account" },
      { k: "资金特征", v: "工资入账 + 房贷扣款，规律", cat: "risk" },
    ] },
  { id: "A6", type: "account", label: "6217 **** 1123", sub: "刘* 借记卡", x: 938, y: 332, risk: 8, cluster: "family",
    fields: [
      { k: "账号", v: "6217 1123 4455 1123", m: "6217 **** 1123", cat: "account" },
      { k: "余额量级", v: "5–10 万", m: "****", cat: "account" },
      { k: "状态", v: "正常", cat: "account" },
      { k: "资金特征", v: "日常消费为主", cat: "risk" },
    ] },
  { id: "T3", type: "txn", label: "¥6,800", sub: "房贷月供", x: 938, y: 452, risk: 4, cluster: "family",
    fields: [
      { k: "金额", v: "¥6,800", m: "¥6,***", cat: "account" },
      { k: "时间", v: "每月 20 日 08:00", cat: "basic" },
      { k: "渠道", v: "自动扣款", cat: "risk" },
      { k: "命中规则", v: "无", cat: "risk" },
    ] },
  { id: "M2", type: "merchant", label: "住房贷款扣款", sub: "行内扣款", x: 816, y: 452, risk: 2, cluster: "family",
    fields: [
      { k: "商户名", v: "住房贷款扣款（行内）", cat: "basic" },
      { k: "类目", v: "贷款还款", cat: "risk" },
    ] },
];

export const EDGES: GEdge[] = [
  // 团伙 · 事实边
  { id: "e1", from: "C1", to: "A1", label: "拥有", kind: "fact" },
  { id: "e2", from: "C2", to: "A2", label: "拥有", kind: "fact" },
  { id: "e3", from: "C3", to: "A3", label: "拥有", kind: "fact" },
  { id: "e4", from: "C1", to: "D1", label: "使用设备", kind: "fact" },
  { id: "e5", from: "C2", to: "D1", label: "使用设备", kind: "fact" },
  { id: "e6", from: "C3", to: "D1", label: "使用设备", kind: "fact" },
  { id: "e7", from: "C1", to: "P1", label: "绑定", kind: "fact" },
  { id: "e8", from: "C2", to: "P1", label: "绑定", kind: "fact" },
  { id: "e9", from: "C1", to: "IP1", label: "接入", kind: "fact" },
  { id: "e10", from: "C2", to: "IP1", label: "接入", kind: "fact" },
  { id: "e11", from: "A1", to: "T1", label: "发起", kind: "fact" },
  { id: "e12", from: "A2", to: "T2", label: "发起", kind: "fact" },
  { id: "e13", from: "T1", to: "A4", label: "转账至", kind: "fact" },
  { id: "e14", from: "T2", to: "A4", label: "转账至", kind: "fact" },
  { id: "e15", from: "A3", to: "A4", label: "转账至", kind: "fact" },
  { id: "e16", from: "A4", to: "M1", label: "支付至", kind: "fact" },
  // 团伙 · 推断边
  { id: "i1", from: "C1", to: "C2", label: "疑似同一人操控", kind: "infer", conf: 0.86, tone: "risk" },
  { id: "i2", from: "C1", to: "C3", label: "团伙关联", kind: "infer", conf: 0.78, tone: "risk" },
  { id: "i3", from: "C2", to: "C3", label: "团伙关联", kind: "infer", conf: 0.71, tone: "risk" },
  // 家庭 · 事实边
  { id: "f1", from: "C4", to: "A5", label: "拥有", kind: "fact" },
  { id: "f2", from: "C5", to: "A6", label: "拥有", kind: "fact" },
  { id: "f3", from: "C4", to: "D2", label: "使用设备", kind: "fact" },
  { id: "f4", from: "C5", to: "D2", label: "使用设备", kind: "fact" },
  { id: "f5", from: "C4", to: "IP2", label: "接入", kind: "fact" },
  { id: "f6", from: "C5", to: "IP2", label: "接入", kind: "fact" },
  { id: "f7", from: "C4", to: "P2", label: "绑定", kind: "fact" },
  { id: "f8", from: "C5", to: "P3", label: "绑定", kind: "fact" },
  { id: "f9", from: "A5", to: "T3", label: "发起", kind: "fact" },
  { id: "f10", from: "T3", to: "M2", label: "支付至", kind: "fact" },
  // 家庭 · 推断边（良性解释）
  { id: "i4", from: "C4", to: "C5", label: "疑似家庭关系", kind: "infer", conf: 0.82, tone: "benign" },
];

export const nodeById = (id: string): GNode | undefined => NODES.find((n) => n.id === id);

// ---------- 告警队列 ----------

export type AlertAction = "放行" | "限额" | "冻结" | "上报";
export interface AlertItem {
  id: string;
  level: "高" | "中" | "低";
  title: string;
  time: string;
  entityId: string;
  rule: string;
  ruleIds: string[]; // 命中的治理侧规则实体（R1–R6）
  desc: string;
  related: string[];
  recommend: AlertAction;
  recommendWhy: string;
}

export const ALERTS: AlertItem[] = [
  {
    id: "AL-001", level: "高", title: "账号盗用疑似：夜间新设备大额转账", time: "2026-12-21 03:12",
    entityId: "C1", rule: "R-夜间大额 + 新设备 + 异地IP", ruleIds: ["R1", "R2"],
    desc: "客户 张* 账户 6222 **** 0317 于 03:12 经新设备（模拟器特征）发起 ¥48,000 转账至归集账户，登录 IP 为境外代理出口，与历史行为显著偏离。",
    related: ["C1", "A1", "T1", "D1", "IP1", "A4"],
    recommend: "冻结", recommendWhy: "盗用特征齐全且资金已进归集户，先冻结付款账户止损，再外呼核实。",
  },
  {
    id: "AL-002", level: "高", title: "团伙关联：与 AL-001 共享设备+手机号", time: "2026-12-21 03:26",
    entityId: "C2", rule: "图规则：共享设备且共享手机号", ruleIds: ["R5"],
    desc: "客户 李* 与张* 共享同一设备指纹与手机号（时间窗重叠），推断边置信度 0.86；其 ¥49,500 转账贴近 5 万限额，疑似拆分规避。",
    related: ["C2", "C1", "D1", "P1", "A2", "T2", "A4"],
    recommend: "冻结", recommendWhy: "与已确认高风险主体强关联，同步冻结防资金转移。",
  },
  {
    id: "AL-003", level: "中", title: "卡农疑似：账户快进快出", time: "2026-12-20 22:47",
    entityId: "C3", rule: "R-快进快出（留存<2h）", ruleIds: ["R6"],
    desc: "客户 王* 账户近 7 日入账后 2 小时内转出占比 93%，且与张* 共享设备（推断边 0.78），资金最终汇入同一归集账户。",
    related: ["C3", "A3", "D1", "A4"],
    recommend: "限额", recommendWhy: "证据以推断边为主，先限额观察并纳入团伙案件一并核查。",
  },
  {
    id: "AL-004", level: "中", title: "商户异常：虚拟商品夜间集中收款", time: "2026-12-20 23:58",
    entityId: "M1", rule: "R-商户夜间收款占比>70%", ruleIds: ["R4"],
    desc: "虚拟商品商户入网 20 天，夜间收款占比 71%，主要付款方为归集账户 6222 **** 9901，疑似洗钱/跑分通道。",
    related: ["M1", "A4", "T1", "T2"],
    recommend: "上报", recommendWhy: "商户侧处置需收单机构协同，先上报案件并共享信号。",
  },
  {
    id: "AL-005", level: "低", title: "家庭共享设备（良性对照）", time: "2026-12-20 20:15",
    entityId: "C4", rule: "图规则：共享设备（待良性解释）", ruleIds: ["R5"],
    desc: "客户 陈* 与刘* 共享家庭平板与宽带 IP，但手机号各异、同住址、交易为工资/房贷/日常消费，推断为家庭关系（0.82），无资金异常。",
    related: ["C4", "C5", "D2", "IP2", "A5", "A6"],
    recommend: "放行", recommendWhy: "共享有良性解释且资金行为正常，放行并回流良性标签，避免误报累积。",
  },
  {
    id: "AL-006", level: "中", title: "异地 IP 登录后改密并转账", time: "2026-12-19 01:33",
    entityId: "C3", rule: "R-改密后1h内转账", ruleIds: ["R2"],
    desc: "客户 王* 账户在异地 IP 登录后 12 分钟内修改支付密码，随后向归集账户转账 ¥18,600。",
    related: ["C3", "A3", "IP1", "A4"],
    recommend: "限额", recommendWhy: "单点证据不足以冻结，限额 + 外呼核实本人意愿。",
  },
];

// 处置动作的闸门与角色权限
export const ACTION_GATE: Record<AlertAction, "自动执行" | "人工确认"> = {
  放行: "自动执行",
  限额: "自动执行",
  冻结: "人工确认",
  上报: "人工确认",
};
export const ACTION_WRITEBACK: Record<AlertAction, string[]> = {
  放行: ["告警状态回写：已放行", "良性标签回流特征平台", "案件系统关闭并留痕"],
  限额: ["核心系统：账户日限额下调至 ¥5,000（PoC 建议值）", "渠道侧同步限额配置", "观察期 7 天到期自动复评"],
  冻结: ["核心系统：账户止付冻结", "网银/手机银行渠道同步拦截", "生成冻结回执并通知客户经理"],
  上报: ["案件系统生成上报工单", "信号共享至联防平台（脱敏）", "监管报送映射队列入队（推断边不入报）"],
};
export function actionAllowed(role: Role, action: AlertAction): { ok: boolean; why: string } {
  if (role === "审计") return { ok: false, why: "审计角色只读，不可执行处置" };
  if (role === "agent") {
    return action === "上报"
      ? { ok: true, why: "scoped permissions 内：可上报，不可直接处置账户" }
      : { ok: false, why: "超出 agent scoped permissions：账户处置需人工角色" };
  }
  if (role === "柜员" && action === "冻结") return { ok: false, why: "冻结需风控角色，柜员可先限额并转风控" };
  return { ok: true, why: "角色权限校验通过" };
}

// ---------- 自然语言查询意图（受控翻译） ----------

export interface QueryIntent {
  id: string;
  preset: string;
  keywords: string[];
  intentLabel: string;
  entities: string;
  cypher: string;
  highlightNodes: string[];
  highlightEdges: string[];
  resultTitle: string;
  resultRows: string[];
}

export const QUERY_INTENTS: QueryIntent[] = [
  {
    id: "shared-device",
    preset: "哪些客户共用同一台设备？",
    keywords: ["共用设备", "同一台设备", "共享设备", "同一设备", "共用一台"],
    intentLabel: "共享设备关联查询",
    entities: "客户 —使用设备→ 设备 ←使用设备— 客户",
    cypher: "MATCH (c1:Customer)-[:USES_DEVICE]->(d:Device)<-[:USES_DEVICE]-(c2:Customer)\nWHERE c1.id < c2.id\nRETURN c1, d, c2, d.emulator_flag AS 模拟器特征",
    highlightNodes: ["C1", "C2", "C3", "D1", "C4", "C5", "D2"],
    highlightEdges: ["e4", "e5", "e6", "f3", "f4"],
    resultTitle: "2 组共享设备（1 组高风险，1 组有良性解释）",
    resultRows: [
      "张* / 李* / 王* 共用设备 fp_9c41…e8（模拟器特征）→ 高风险",
      "陈* / 刘* 共用家庭平板 fp_77ab…02（同住址）→ 良性解释",
    ],
  },
  {
    id: "gang",
    preset: "张* 关联的疑似团伙成员有哪些？",
    keywords: ["团伙", "关联客户", "疑似同一人", "同伙", "关联的"],
    intentLabel: "推断边团伙扩散查询",
    entities: "客户 —推断边（置信度≥0.7）→ 客户",
    cypher: "MATCH (c:Customer {id:'CUST-1001'})-[r:INFERRED]-(m:Customer)\nWHERE r.confidence >= 0.70\nRETURN m, r.type AS 关系, r.confidence AS 置信度\nORDER BY r.confidence DESC",
    highlightNodes: ["C1", "C2", "C3"],
    highlightEdges: ["i1", "i2", "i3"],
    resultTitle: "2 名疑似团伙成员（推断边，非事实）",
    resultRows: [
      "李* — 疑似同一人操控，置信度 0.86（共享设备+手机号+IP）",
      "王* — 团伙关联，置信度 0.78（共享设备，资金汇入同一归集户）",
    ],
  },
  {
    id: "fund-flow",
    preset: "这笔钱最后流向了哪里？",
    keywords: ["流向", "去了哪", "资金链", "归集", "收款方", "钱到"],
    intentLabel: "资金链追踪查询",
    entities: "账户 —发起→ 交易 —转账至→ 归集账户 —支付至→ 商户",
    cypher: "MATCH p = (a:Account)-[:INITIATES]->(t:Transaction)\n  -[:TRANSFERS_TO]->(pool:Account)-[:PAYS_TO]->(m:Merchant)\nWHERE t.amount >= 10000\nRETURN p",
    highlightNodes: ["A1", "A2", "A3", "T1", "T2", "A4", "M1"],
    highlightEdges: ["e11", "e12", "e13", "e14", "e15", "e16"],
    resultTitle: "3 路资金汇入同一归集账户后支付至虚拟商品商户",
    resultRows: [
      "张* ¥48,000（03:12）→ 归集户 6222 **** 9901",
      "李* ¥49,500（03:26）→ 归集户 6222 **** 9901",
      "王* 快进快出 → 归集户 → 虚拟商品商户（高风险类目）",
    ],
  },
  {
    id: "night-txn",
    preset: "昨晚有哪些高风险大额交易？",
    keywords: ["高风险交易", "大额交易", "夜间交易", "昨晚", "大额"],
    intentLabel: "高风险交易筛选",
    entities: "交易（金额/时段/风险分过滤）",
    cypher: "MATCH (a:Account)-[:INITIATES]->(t:Transaction)\nWHERE t.hour >= 0 AND t.hour < 5 AND t.amount >= 30000\nRETURN a, t ORDER BY t.risk_score DESC",
    highlightNodes: ["T1", "T2", "A1", "A2"],
    highlightEdges: ["e11", "e12"],
    resultTitle: "2 笔夜间大额交易",
    resultRows: [
      "¥48,000 · 03:12 · 新设备+异地 IP · 风险分 94",
      "¥49,500 · 03:26 · 贴近 5 万限额 · 风险分 89",
    ],
  },
  {
    id: "family",
    preset: "陈* 和刘* 是什么关系？为什么没被拦截？",
    keywords: ["家庭", "夫妻", "什么关系", "良性", "为什么没"],
    intentLabel: "良性关系解释查询",
    entities: "客户 —推断边（家庭关系）→ 客户 + 共享上下文",
    cypher: "MATCH (c1:Customer {id:'CUST-2001'})-[r:INFERRED]-(c2:Customer)\nRETURN c2, r.type, r.confidence, r.evidence AS 证据",
    highlightNodes: ["C4", "C5", "D2", "IP2", "P2", "P3"],
    highlightEdges: ["i4", "f3", "f4", "f5", "f6", "f7", "f8"],
    resultTitle: "疑似家庭关系（置信度 0.82），共享有良性解释",
    resultRows: [
      "共享家庭平板 + 宽带 IP，但手机号各异、同住址",
      "资金行为：工资入账、房贷扣款、日常消费，无异常",
      "结论：不拦截，良性标签回流，避免同类误报",
    ],
  },
  {
    id: "shared-phone",
    preset: "有没有多个客户绑同一个手机号？",
    keywords: ["手机号", "同一个号", "同号", "绑"],
    intentLabel: "共享手机号查询",
    entities: "客户 —绑定→ 手机号 ←绑定— 客户",
    cypher: "MATCH (c1:Customer)-[:BINDS]->(p:Phone)<-[:BINDS]-(c2:Customer)\nWHERE c1.id < c2.id\nRETURN c1, p, c2",
    highlightNodes: ["C1", "C2", "P1"],
    highlightEdges: ["e7", "e8"],
    resultTitle: "1 组共享手机号",
    resultRows: ["张* 与李* 共用 138 **** 2046，绑定时间窗重叠，虚拟运营商号段"],
  },
  {
    id: "gov-rule-features",
    preset: "规则 R5 使用了哪些特征？覆盖哪个场景？",
    keywords: ["使用了哪些特征", "用了哪些特征", "使用哪些特征", "覆盖哪个场景", "覆盖哪些场景"],
    intentLabel: "治理边查询：规则→使用→特征 / 规则→覆盖→场景",
    entities: "规则 —使用→ 特征；规则 —覆盖→ 场景",
    cypher: "MATCH (r:Rule {id:'R5'})-[:USES_FEATURE]->(f:Feature)\nMATCH (r)-[:COVERS]->(s:Scenario)\nRETURN r, collect(f) AS 使用特征, collect(s) AS 覆盖场景",
    highlightNodes: ["R5", "F8", "F9", "F10", "SC-gang", "SC-fake-account"],
    highlightEdges: ["use-R5-F8", "use-R5-F9", "use-R5-F10", "cover-R5-gang", "cover-R5-fake-account"],
    resultTitle: "R5 使用 3 个特征，覆盖 2 个场景",
    resultRows: [
      "特征：图特征团伙关联度（主条件）、共享设备客户数、推断边最高置信度（合成输入）",
      "场景：团伙作案、虚假开户",
      "指标卡（查准率/独占贡献/边际贡献等）见「规则治理指标」模块，由命中日志与标签对齐真算",
    ],
  },
  {
    id: "gov-txn-hit-label",
    preset: "这笔 ¥48,000 交易被哪些规则命中？标签确认了吗？",
    keywords: ["被哪些规则命中", "命中了哪些规则", "标签确认", "确认成真欺诈"],
    intentLabel: "治理边查询：规则→命中→交易 / 交易→确认→标签",
    entities: "规则 —命中（时间/特征值快照/处置动作）→ 交易 —确认（时间/成熟窗口）→ 标签",
    cypher: "MATCH (r:Rule)-[h:HITS]->(t:Transaction {id:'T1'})\nMATCH (t)-[c:CONFIRMS]->(l:Label)\nRETURN r, h.hit_time, h.feature_snapshot, h.action, l, c.confirm_time, c.maturity",
    highlightNodes: ["T1", "R1", "R2", "R5", "LB-FRAUD"],
    highlightEdges: ["hit-R1-T1", "hit-R2-T1", "hit-R5-T1", "confirm-T1-LB-FRAUD"],
    resultTitle: "命中 3 条规则，已确认真欺诈标签",
    resultRows: [
      "R1 夜间大额 · R2 新设备+异地IP · R5 图特征团伙关联度（命中边带特征值快照）",
      "处置动作：拦截并冻结付款账户（人工确认闸门）",
      "标签：真欺诈，T+2 确认，成熟窗口 T+7——指标统计时按 point-in-time 口径计入",
    ],
  },
  {
    id: "gov-model",
    preset: "盗用模型 v2.3 使用了哪些特征？给这笔交易打了多少分？",
    keywords: ["模型使用了哪些特征", "模型用了哪些特征", "模型打了多少分", "模型打分", "哪个模型版本"],
    intentLabel: "治理边查询：模型→使用→特征 / 模型→覆盖→场景 / 模型→打分→交易",
    entities: "模型 —使用→ 特征；模型 —覆盖→ 场景；模型 —打分（分数/阈值/版本）→ 交易",
    cypher: "MATCH (m:Model {id:'MD-ATO-23'})-[:USES_FEATURE]->(f:Feature)\nMATCH (m)-[:COVERS]->(s:Scenario)\nMATCH (m)-[sc:SCORES]->(t:Transaction {id:'T1'})\nRETURN m, collect(f) AS 使用特征, collect(s) AS 覆盖场景, sc.score AS 模型分",
    highlightNodes: ["MD-ATO-23", "F1", "F3", "F4", "F8", "SC-ato", "T1"],
    highlightEdges: ["use-MD-ATO-23-F1", "use-MD-ATO-23-F3", "use-MD-ATO-23-F4", "use-MD-ATO-23-F8", "cover-MD-ATO-23-ato", "score-MD-ATO-23-T1"],
    resultTitle: "盗用模型 v2.3（在线版）使用 4 个特征，覆盖账号盗用场景",
    resultRows: [
      "特征：交易时段、新设备登录标记、登录IP异地距离、图特征团伙关联度",
      "对 ¥48,000 交易（T1）打分见打分边属性（分数、阈值、模型版本、打分时间）",
      "版本指标（查准查全/校准/漂移/衰减）在「模型·策略·实验治理」按版本累积真算",
    ],
  },
  {
    id: "gov-strategy",
    preset: "现行策略 v12 由哪些规则和模型组成？",
    keywords: ["策略由哪些", "策略组成", "现行策略", "哪版规则", "策略版本"],
    intentLabel: "治理边查询：策略→包含→规则/模型（组成可追溯）",
    entities: "策略 —包含（规则版本/计分）→ 规则；策略 —包含（模型版本/权重）→ 模型；阈值套在策略实体字段",
    cypher: "MATCH (st:Strategy {id:'STG-V12'})-[i:INCLUDES]->(x)\nRETURN st, collect(x) AS 组成, st.thresholds AS 阈值套",
    highlightNodes: ["STG-V12", "R1", "R2", "R3", "R4", "R5", "R6", "MD-ATO-23", "MD-GANG-18", "MD-AML-30"],
    highlightEdges: ["inc-STG-V12-R1", "inc-STG-V12-R2", "inc-STG-V12-R3", "inc-STG-V12-R4", "inc-STG-V12-R5", "inc-STG-V12-R6", "inc-STG-V12-MD-ATO-23", "inc-STG-V12-MD-GANG-18", "inc-STG-V12-MD-AML-30"],
    resultTitle: "策略 v12 = 规则 R1–R6（各带版本）+ 3 个在线模型 + 阈值套（拦截线 45）",
    resultRows: [
      "规则：R1 v3.2、R2 v2.8、R3 v1.6（衰减观察）、R4 v2.1、R5 v2.3、R6 v1.9",
      "模型：盗用 v2.3、团伙 v1.8、资金链 v3.0，合成权重见包含边属性",
      "实验实体挂在策略版本上比对（影子对账/小流量），历史在「模型·策略·实验治理」沉淀",
    ],
  },
];

export function matchIntent(text: string): QueryIntent | null {
  const t = text.trim();
  if (!t) return null;
  let best: QueryIntent | null = null;
  let bestScore = 0;
  for (const intent of QUERY_INTENTS) {
    let score = 0;
    for (const kw of intent.keywords) if (t.includes(kw)) score += kw.length;
    if (score > bestScore) {
      bestScore = score;
      best = intent;
    }
  }
  return bestScore > 0 ? best : null;
}

// ---------- 权限模拟档案（16 字段） ----------

export const DOSSIER: Field[] = [
  { k: "姓名", v: "张某（样例）", m: "张*", cat: "basic" },
  { k: "客户号", v: "CUST-1001", m: "CUST****", cat: "basic" },
  { k: "开户网点", v: "浦东支行（样例）", m: "浦东**", cat: "basic" },
  { k: "手机号", v: "138 7719 2046", m: "138 **** 2046", cat: "contact" },
  { k: "联系地址", v: "上海市浦东新区（样例地址）", m: "上海市浦东****", cat: "contact" },
  { k: "证件类型", v: "居民身份证", m: "居民身份证", cat: "idcard" },
  { k: "证件号", v: "3101**********4217", m: "3101 ****** 4217", cat: "idcard" },
  { k: "主账户", v: "6222 0211 3344 0317", m: "6222 **** 0317", cat: "account" },
  { k: "余额量级", v: "5 万以下", m: "****", cat: "account" },
  { k: "近30日流水笔数", v: "47", m: "**", cat: "account" },
  { k: "综合风险分", v: "92", cat: "risk" },
  { k: "风险标签", v: "疑似团伙核心", cat: "risk" },
  { k: "推断边（条）", v: "2（最高置信度 0.86）", cat: "graph" },
  { k: "共享设备客户数", v: "3", cat: "graph" },
  { k: "最近处置记录", v: "无（样例）", m: "有记录（脱敏）", cat: "audit" },
  { k: "审批人", v: "风控审核员 W-07", m: "W-**", cat: "audit" },
];

// ---------- 实体解析 ----------

export interface ERField {
  key: string;
  label: string;
  left: string;
  right: string;
  match: "一致" | "不一致" | "缺失";
  weight: number; // 一致时的 log 似然比贡献（可调）
}
export interface ERScenario {
  id: string;
  name: string;
  desc: string;
  prior: number;
  fields: ERField[];
}
export const ER_SCENARIOS: ERScenario[] = [
  {
    id: "er-gang",
    name: "疑似同一人多账号（张* vs 李*）",
    desc: "证件不同但设备、手机号、IP 全同——典型一人多号操控。结论只建推断边，不合并实体。",
    prior: 0.02,
    fields: [
      { key: "name", label: "姓名", left: "张*", right: "李*", match: "不一致", weight: 3.2 },
      { key: "idcard", label: "证件号", left: "3101…4217", right: "3205…8841", match: "不一致", weight: 6.5 },
      { key: "phone", label: "手机号", left: "138 **** 2046", right: "138 **** 2046", match: "一致", weight: 4.8 },
      { key: "device", label: "设备指纹", left: "fp_9c41…e8", right: "fp_9c41…e8", match: "一致", weight: 5.6 },
      { key: "ip", label: "常用 IP", left: "103.**.**.17", right: "103.**.**.17", match: "一致", weight: 2.4 },
      { key: "addr", label: "联系地址", left: "浦东新区…", right: "浦东新区…", match: "一致", weight: 1.8 },
    ],
  },
  {
    id: "er-family",
    name: "家庭成员（陈* vs 刘*）",
    desc: "设备与 IP 相同源于家庭共用，证件、手机号各异。后验应落在人工复核以下，避免误合并。",
    prior: 0.02,
    fields: [
      { key: "name", label: "姓名", left: "陈*", right: "刘*", match: "不一致", weight: 3.2 },
      { key: "idcard", label: "证件号", left: "3101…6602", right: "3101…7735", match: "不一致", weight: 6.5 },
      { key: "phone", label: "手机号", left: "139 **** 5560", right: "137 **** 9012", match: "不一致", weight: 4.8 },
      { key: "device", label: "设备指纹", left: "fp_77ab…02", right: "fp_77ab…02", match: "一致", weight: 5.6 },
      { key: "ip", label: "常用 IP", left: "117.**.**.88", right: "117.**.**.88", match: "一致", weight: 2.4 },
      { key: "addr", label: "联系地址", left: "闵行区…", right: "闵行区…", match: "一致", weight: 1.8 },
    ],
  },
  {
    id: "er-same",
    name: "同一人换号（证件一致）",
    desc: "证件与姓名一致、手机号更换——确定性强，应建高置信推断边并提示更新联系方式。",
    prior: 0.05,
    fields: [
      { key: "name", label: "姓名", left: "张*", right: "张*", match: "一致", weight: 3.2 },
      { key: "idcard", label: "证件号", left: "3101…4217", right: "3101…4217", match: "一致", weight: 6.5 },
      { key: "phone", label: "手机号", left: "138 **** 2046", right: "150 **** 3317", match: "不一致", weight: 4.8 },
      { key: "device", label: "设备指纹", left: "fp_9c41…e8", right: "fp_9c41…e8", match: "一致", weight: 5.6 },
      { key: "ip", label: "常用 IP", left: "103.**.**.17", right: "117.**.**.40", match: "不一致", weight: 2.4 },
      { key: "addr", label: "联系地址", left: "浦东新区…", right: "浦东新区…", match: "一致", weight: 1.8 },
    ],
  },
];

// ---------- 指标看板 ----------

export interface Metric {
  name: string;
  formula: string;
  value: string;
  numeric: number; // 0-100 展示条
  target: string;
  status: "达标" | "观察" | "未达标";
  note: string;
}
export const METRICS: Metric[] = [
  { name: "查全率", formula: "TP / (TP + FN)", value: "92.4%", numeric: 92.4, target: "≥ 90%", status: "达标", note: "图扩散补回规则漏检的团伙成员" },
  { name: "误报率", formula: "FP / (FP + TN)", value: "0.08%", numeric: 8, target: "≤ 0.10%", status: "达标", note: "家庭等良性共享有解释后回流降噪" },
  { name: "精确率", formula: "TP / (TP + FP)", value: "68.2%", numeric: 68.2, target: "≥ 65%", status: "达标", note: "告警中确认为风险的占比" },
  { name: "拦截率", formula: "拦截金额 / 风险交易金额", value: "87.5%", numeric: 87.5, target: "≥ 85%", status: "达标", note: "含限额与冻结的止损金额" },
  { name: "推断边准确率", formula: "抽检确认 / 抽检推断边", value: "91.0%", numeric: 91, target: "≥ 90%", status: "观察", note: "低于 90% 时应调高建边阈值" },
  { name: "图查询延迟 P99", formula: "决策链路内图查询耗时", value: "42ms", numeric: 60, target: "≤ 50ms（70ms 总预算内）", status: "达标", note: "超预算自动降级为规则-only" },
  { name: "处置时效（中位）", formula: "告警生成 → 处置回写", value: "6.5 分钟", numeric: 65, target: "≤ 10 分钟", status: "达标", note: "人工确认票据 10 分钟过期防悬挂" },
  { name: "实体覆盖率", formula: "已入图实体 / 应入图实体", value: "96.1%", numeric: 96.1, target: "≥ 95%", status: "达标", note: "五系统接入完整性" },
];

import { useMemo, useState } from "react";
import { Download, Layers } from "lucide-react";
import { Badge, Panel } from "./views";
import {
  featureGraphHighlight,
  ruleGraphHighlight,
  rulesCoveringScenario,
  scenarioFeatureRules,
  scenarioGraphHighlight,
  scenarioNodeId,
  type JumpGraphFn,
} from "./governance";
import { downloadBlob } from "./download";

// 欺诈场景库与特征构建：场景、攻击链路与特征定义为方法论沉淀；
// 特征分布试算的样本值为脱敏构造（固定种子生成），阈值与预期区分度为 PoC 建议值，
// 需以真实标注样本标定后使用。

export type Disc = "高" | "中" | "低";

export interface ScenarioFeature {
  id: string;
  name: string;
  definition: string;
  source: string;
  window: string;
  disc: Disc;
  auc: string;
  thresholdText: string;
  threshold: number;
  dir: "high" | "low"; // high=值越高越危险，low=值越低越危险
  kind: "binary" | "count" | "ratio" | "amount" | "score" | "value";
  fraudMean: number;
  fraudSd: number;
  benignMean: number;
  benignSd: number;
  min: number;
  max: number;
}

export interface Scenario {
  id: string;
  name: string;
  category: string;
  level: "高" | "中";
  summary: string;
  attackChain: { title: string; desc: string; signal: string }[];
  entities: { type: string; label: string; role: string }[];
  edges: { from: string; to: string; label: string; kind: "fact" | "infer" }[];
  features: ScenarioFeature[];
  coverage: string;
  gap: string;
}

type F = Partial<ScenarioFeature> & Pick<ScenarioFeature, "name" | "definition" | "source" | "window" | "disc" | "thresholdText" | "threshold" | "fraudMean" | "benignMean">;
const f = (o: F): ScenarioFeature => ({
  id: o.name,
  auc: o.disc === "高" ? "AUC≈0.85+" : o.disc === "中" ? "AUC≈0.70–0.85" : "AUC≈0.60–0.70",
  dir: "high",
  kind: "value",
  fraudSd: Math.abs(o.fraudMean) * 0.35 + 0.05,
  benignSd: Math.abs(o.benignMean) * 0.5 + 0.05,
  min: 0,
  max: Math.max(o.fraudMean, o.benignMean) * 3 + 1,
  ...o,
} as ScenarioFeature);

export const SCENARIOS: Scenario[] = [
  {
    id: "ato",
    name: "账号盗用",
    category: "账户安全",
    level: "高",
    summary: "攻击者拿到凭证后在异地新设备登录，改密换绑后大额转出。核心信号是「身份上下文突变 + 资金动作紧随其后」。",
    attackChain: [
      { title: "凭证获取", desc: "钓鱼、撞库或社工拿到账号密码/验证码。", signal: "登录失败聚集、异地 IP 试探" },
      { title: "异地新设备登录", desc: "模拟器或陌生设备从异地/境外 IP 登录。", signal: "新设备标记、IP 距离突变" },
      { title: "改密/换绑", desc: "修改支付密码、换绑手机号，切断受害人感知。", signal: "敏感操作后短时转账" },
      { title: "小额试探", desc: "先小额验证限额与风控反应。", signal: "短时多笔递增金额" },
      { title: "大额转出", desc: "资金转入归集户或虚拟商户，迅速分散。", signal: "新对手方、贴近限额、夜间" },
    ],
    entities: [
      { type: "客户", label: "受害客户", role: "被盗用主体" },
      { type: "设备", label: "新设备（模拟器）", role: "攻击终端" },
      { type: "IP", label: "异地/境外 IP", role: "接入点" },
      { type: "账户", label: "付款账户", role: "资金源头" },
      { type: "交易", label: "大额转账", role: "盗用动作" },
      { type: "账户", label: "归集账户", role: "资金落点" },
    ],
    edges: [
      { from: "受害客户", to: "新设备（模拟器）", label: "使用设备（首次）", kind: "fact" },
      { from: "受害客户", to: "异地/境外 IP", label: "接入", kind: "fact" },
      { from: "付款账户", to: "大额转账", label: "发起", kind: "fact" },
      { from: "大额转账", to: "归集账户", label: "转账至", kind: "fact" },
      { from: "受害客户", to: "归集账户", label: "疑似被盗用关联", kind: "infer" },
    ],
    features: [
      f({ name: "新设备登录标记", definition: "本次登录设备指纹不在客户近90天常用设备集内", source: "设备指纹平台", window: "实时", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.86, benignMean: 0.07 }),
      f({ name: "登录IP异地距离", definition: "登录IP归属地与客户常驻地直线距离（km）", source: "外部IP库", window: "实时", disc: "高", thresholdText: "≥ 500km", threshold: 500, fraudMean: 820, fraudSd: 420, benignMean: 60, benignSd: 180, max: 3000 }),
      f({ name: "改密后转账间隔", definition: "最近一次改密/换绑到本笔转账的分钟数，无改密记1440", source: "手机银行渠道", window: "1小时", disc: "高", dir: "low", thresholdText: "≤ 60分钟", threshold: 60, fraudMean: 18, fraudSd: 22, benignMean: 720, benignSd: 520, max: 1440 }),
      f({ name: "夜间登录占比", definition: "近7天0–5点登录次数占总登录比", source: "手机银行渠道", window: "7天", disc: "中", kind: "ratio", thresholdText: "≥ 0.30", threshold: 0.3, fraudMean: 0.46, fraudSd: 0.2, benignMean: 0.08, benignSd: 0.1, max: 1 }),
      f({ name: "金额偏离倍数", definition: "本笔金额 / 客户近30天单笔均值", source: "核心账务", window: "30天", disc: "高", thresholdText: "≥ 5倍", threshold: 5, fraudMean: 8.2, fraudSd: 4.5, benignMean: 1.3, benignSd: 1.1, max: 30 }),
      f({ name: "新对手方标记", definition: "收款方近180天内从未与该客户发生资金往来", source: "核心账务", window: "实时", disc: "中", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.78, benignMean: 0.22 }),
      f({ name: "登录失败次数", definition: "成功登录前1小时内失败次数", source: "手机银行渠道", window: "1小时", disc: "中", kind: "count", thresholdText: "≥ 3次", threshold: 3, fraudMean: 4.6, fraudSd: 3, benignMean: 0.7, benignSd: 1, max: 20 }),
    ],
    coverage: "实体图谱新设备/异地IP边、决策模拟R1/R2、告警AL-001已覆盖主链路。",
    gap: "改密事件与转账的时序特征需渠道侧事件流补齐；受害人外呼确认结果应回流为标签。",
  },
  {
    id: "gang",
    name: "团伙作案",
    category: "团伙识别",
    level: "高",
    summary: "多名客户共享设备、手机号与IP，资金汇入同一归集户。单点看都像正常，图关系聚合后团伙形态才显形。",
    attackChain: [
      { title: "批量养号", desc: "卡农开户或收购账户，统一设备维护。", signal: "开户时间聚集、共享设备" },
      { title: "基础设施共享", desc: "同一模拟器、手机号、代理IP操控多账号。", signal: "共享设备/同号/同IP" },
      { title: "分工转账", desc: "各账户贴近限额拆分转账，规避单户阈值。", signal: "贴近限额、时段同步" },
      { title: "资金归集", desc: "多路资金汇入归集户后支付虚拟商户变现。", signal: "归集入账来源数、快进快出" },
    ],
    entities: [
      { type: "客户", label: "团伙成员×3", role: "操控主体" },
      { type: "设备", label: "共享模拟器", role: "共同终端" },
      { type: "手机号", label: "共用手机号", role: "共同联系方式" },
      { type: "IP", label: "境外代理IP", role: "共同接入点" },
      { type: "账户", label: "归集账户", role: "资金汇聚点" },
      { type: "商户", label: "虚拟商品商户", role: "变现出口" },
    ],
    edges: [
      { from: "团伙成员×3", to: "共享模拟器", label: "使用设备", kind: "fact" },
      { from: "团伙成员×3", to: "共用手机号", label: "绑定", kind: "fact" },
      { from: "团伙成员×3", to: "归集账户", label: "转账至（经各自账户）", kind: "fact" },
      { from: "归集账户", to: "虚拟商品商户", label: "支付至", kind: "fact" },
      { from: "团伙成员×3", to: "团伙成员×3", label: "团伙关联/疑似同一人操控", kind: "infer" },
    ],
    features: [
      f({ name: "共享设备客户数", definition: "同一设备指纹近7天关联的不同客户数", source: "图计算平台", window: "7天", disc: "高", kind: "count", thresholdText: "≥ 3人", threshold: 3, fraudMean: 3.4, fraudSd: 1.2, benignMean: 1.1, benignSd: 0.4, max: 10 }),
      f({ name: "共享手机号客户数", definition: "同一手机号绑定且时间窗重叠的客户数", source: "图计算平台", window: "30天", disc: "高", kind: "count", thresholdText: "≥ 2人", threshold: 2, fraudMean: 2.3, fraudSd: 0.9, benignMean: 1.02, benignSd: 0.2, max: 6 }),
      f({ name: "推断边最高置信度", definition: "该客户全部推断边中的最高置信度", source: "图计算平台", window: "实时", disc: "高", kind: "ratio", thresholdText: "≥ 0.75", threshold: 0.75, fraudMean: 0.82, fraudSd: 0.1, benignMean: 0.25, benignSd: 0.2, max: 1 }),
      f({ name: "社区平均风险分", definition: "Louvain社区内实体风险分均值", source: "图计算平台", window: "24小时", disc: "高", kind: "score", thresholdText: "≥ 70", threshold: 70, fraudMean: 84, fraudSd: 9, benignMean: 18, benignSd: 14, max: 100 }),
      f({ name: "归集入账来源数", definition: "归集账户24小时内不同转入账户数", source: "核心账务", window: "24小时", disc: "高", kind: "count", thresholdText: "≥ 3个", threshold: 3, fraudMean: 3.8, fraudSd: 1.5, benignMean: 1.2, benignSd: 0.6, max: 12 }),
      f({ name: "同批开户聚集数", definition: "与该客户7天内同渠道同设备特征开户的账户数", source: "核心账务", window: "30天", disc: "中", kind: "count", thresholdText: "≥ 3户", threshold: 3, fraudMean: 3.1, fraudSd: 1.6, benignMean: 1.1, benignSd: 0.5, max: 10 }),
      f({ name: "设备模拟器特征分", definition: "设备指纹模拟器/改机特征模型分（0–100）", source: "设备指纹平台", window: "实时", disc: "高", kind: "score", thresholdText: "≥ 70", threshold: 70, fraudMean: 78, fraudSd: 16, benignMean: 12, benignSd: 15, max: 100 }),
    ],
    coverage: "社区发现、风险路径、实体解析推断边已覆盖；家庭子图提供良性对照防误伤。",
    gap: "社区级处置（整组限额/冻结）尚无批量闸门；跨机构共享信号需联防本体接入。",
  },
  {
    id: "laundering",
    name: "资金链/洗钱",
    category: "资金监测",
    level: "高",
    summary: "资金多跳转移、快进快出、整数拆分，最终流向高风险商户或境外。看链路形态而非单笔金额。",
    attackChain: [
      { title: "资金注入", desc: "上游赃款进入卡农账户。", signal: "新户大额入账" },
      { title: "快速转移", desc: "入账后短时转出，留存极短。", signal: "留存时长、入出比≈1" },
      { title: "多跳分散", desc: "经多账户多跳拆分，制造复杂链路。", signal: "链路跳数、对手分散" },
      { title: "变现离场", desc: "支付虚拟商户、购汇或提现离场。", signal: "高风险商户往来金额" },
    ],
    entities: [
      { type: "账户", label: "卡农账户", role: "中转节点" },
      { type: "交易", label: "多跳转账", role: "链路边" },
      { type: "账户", label: "归集账户", role: "汇聚节点" },
      { type: "商户", label: "高风险商户", role: "变现出口" },
      { type: "客户", label: "账户控制人", role: "幕后主体" },
    ],
    edges: [
      { from: "卡农账户", to: "多跳转账", label: "发起", kind: "fact" },
      { from: "多跳转账", to: "归集账户", label: "转账至", kind: "fact" },
      { from: "归集账户", to: "高风险商户", label: "支付至", kind: "fact" },
      { from: "账户控制人", to: "卡农账户", label: "疑似实际控制", kind: "infer" },
    ],
    features: [
      f({ name: "资金留存时长", definition: "大额入账到转出的中位分钟数", source: "核心账务", window: "7天", disc: "高", dir: "low", thresholdText: "≤ 120分钟", threshold: 120, fraudMean: 55, fraudSd: 60, benignMean: 2880, benignSd: 2000, max: 10080 }),
      f({ name: "入出金额比", definition: "近7天转出总额/转入总额", source: "核心账务", window: "7天", disc: "高", kind: "ratio", thresholdText: "≥ 0.90", threshold: 0.9, fraudMean: 0.96, fraudSd: 0.05, benignMean: 0.55, benignSd: 0.3, max: 1.2 }),
      f({ name: "入账来源分散度", definition: "近7天不同转入账户数", source: "核心账务", window: "7天", disc: "中", kind: "count", thresholdText: "≥ 5个", threshold: 5, fraudMean: 6.4, fraudSd: 2.8, benignMean: 2.1, benignSd: 1.4, max: 20 }),
      f({ name: "夜间交易占比", definition: "0–5点交易金额占总交易金额比", source: "核心账务", window: "30天", disc: "中", kind: "ratio", thresholdText: "≥ 0.30", threshold: 0.3, fraudMean: 0.44, fraudSd: 0.2, benignMean: 0.05, benignSd: 0.07, max: 1 }),
      f({ name: "整数金额占比", definition: "金额为整千/整万的交易笔数占比", source: "核心账务", window: "30天", disc: "中", kind: "ratio", thresholdText: "≥ 0.50", threshold: 0.5, fraudMean: 0.62, fraudSd: 0.18, benignMean: 0.18, benignSd: 0.14, max: 1 }),
      f({ name: "资金链路跳数", definition: "图上资金从源头到出口的最长简单路径跳数", source: "图计算平台", window: "24小时", disc: "高", kind: "count", thresholdText: "≥ 4跳", threshold: 4, fraudMean: 4.8, fraudSd: 1.6, benignMean: 1.6, benignSd: 0.9, max: 10 }),
      f({ name: "高风险商户往来金额", definition: "近30天与高风险类目商户往来总额（元）", source: "商户收单", window: "30天", disc: "高", kind: "amount", thresholdText: "≥ ¥20,000", threshold: 20000, fraudMean: 68000, fraudSd: 45000, benignMean: 3000, benignSd: 8000, max: 300000 }),
    ],
    coverage: "风险路径资金链、规则R6快进快出、告警AL-003/004已覆盖主要形态。",
    gap: "跨行链路在本行图内截断，需联防信号补全；监管报送映射须排除推断边。",
  },
  {
    id: "wool",
    name: "薅羊毛",
    category: "营销风控",
    level: "中",
    summary: "批量注册小号领取新户礼、优惠券后套利或转售。单笔损失小，规模放大后侵蚀营销预算并污染获客数据。",
    attackChain: [
      { title: "批量注册", desc: "虚拟号段+模拟器批量注册账号。", signal: "同设备注册数、虚拟号" },
      { title: "领取权益", desc: "注册后立即领取新户礼/优惠券。", signal: "注册-首单间隔极短" },
      { title: "套利变现", desc: "下单后退款、转售券码或刷单返现。", signal: "优惠使用率、退款率" },
      { title: "弃号轮换", desc: "权益耗尽后弃号，换批继续。", signal: "账号生命周期短" },
    ],
    entities: [
      { type: "客户", label: "批量小号", role: "套利主体" },
      { type: "设备", label: "模拟器/群控设备", role: "注册终端" },
      { type: "手机号", label: "虚拟号段", role: "注册凭证" },
      { type: "商户", label: "活动商户", role: "权益出口" },
      { type: "账户", label: "返现账户", role: "资金落点" },
    ],
    edges: [
      { from: "批量小号", to: "模拟器/群控设备", label: "使用设备", kind: "fact" },
      { from: "批量小号", to: "虚拟号段", label: "绑定", kind: "fact" },
      { from: "批量小号", to: "活动商户", label: "下单/核销", kind: "fact" },
      { from: "批量小号", to: "批量小号", label: "疑似同一团伙", kind: "infer" },
    ],
    features: [
      f({ name: "同设备注册账号数", definition: "同一设备24小时内注册账号数", source: "设备指纹平台", window: "24小时", disc: "高", kind: "count", thresholdText: "≥ 5个", threshold: 5, fraudMean: 7.5, fraudSd: 3.5, benignMean: 1.2, benignSd: 0.6, max: 30 }),
      f({ name: "注册后首单间隔", definition: "注册到首笔核销订单的分钟数", source: "商户收单", window: "实时", disc: "高", dir: "low", thresholdText: "≤ 30分钟", threshold: 30, fraudMean: 12, fraudSd: 15, benignMean: 420, benignSd: 600, max: 4320 }),
      f({ name: "优惠使用率", definition: "订单中优惠金额占订单金额比", source: "商户收单", window: "30天", disc: "中", kind: "ratio", thresholdText: "≥ 0.80", threshold: 0.8, fraudMean: 0.92, fraudSd: 0.08, benignMean: 0.35, benignSd: 0.25, max: 1 }),
      f({ name: "退款率", definition: "近30天退款订单占总订单比", source: "商户收单", window: "30天", disc: "高", kind: "ratio", thresholdText: "≥ 0.40", threshold: 0.4, fraudMean: 0.48, fraudSd: 0.2, benignMean: 0.06, benignSd: 0.08, max: 1 }),
      f({ name: "虚拟号段标记", definition: "手机号属虚拟运营商/物联网号段", source: "外部运营商数据", window: "实时", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.64, benignMean: 0.05 }),
      f({ name: "活动时段集中度", definition: "活动开始1小时内交易占全天比", source: "商户收单", window: "24小时", disc: "中", kind: "ratio", thresholdText: "≥ 0.60", threshold: 0.6, fraudMean: 0.71, fraudSd: 0.18, benignMean: 0.28, benignSd: 0.2, max: 1 }),
      f({ name: "商户新户占比", definition: "商户近7天交易中注册≤7天客户占比", source: "商户收单", window: "7天", disc: "中", kind: "ratio", thresholdText: "≥ 0.50", threshold: 0.5, fraudMean: 0.63, fraudSd: 0.2, benignMean: 0.18, benignSd: 0.14, max: 1 }),
    ],
    coverage: "共享设备图特征可复用；商户维度特征需收单系统补齐活动标记。",
    gap: "权益核销事件未入图；处置以限领/延迟发放为主，不宜直接冻结账户。",
  },
  {
    id: "telecom",
    name: "电信诈骗资金归集",
    category: "电信诈骗",
    level: "高",
    summary: "受害人被诱导转账至一级卡，资金迅速分拆转出。拦截窗口以分钟计，归集户形态识别是关键。",
    attackChain: [
      { title: "话术诱导", desc: "冒充公检法/客服诱导受害人转账。", signal: "受害人新对手方大额转账" },
      { title: "一级卡归集", desc: "多名受害人资金汇入同一账户。", signal: "转入笔数、地域分散" },
      { title: "快速分拆", desc: "分钟级拆分至多张二级卡。", signal: "转入-转出间隔" },
      { title: "取现/虚拟币离场", desc: "ATM取现或购买虚拟币转移境外。", signal: "异地取现、虚拟商户" },
    ],
    entities: [
      { type: "客户", label: "受害人×N", role: "资金源头" },
      { type: "账户", label: "一级归集卡", role: "汇聚点" },
      { type: "账户", label: "二级分拆卡", role: "分散节点" },
      { type: "商户", label: "虚拟币/点卡商户", role: "离场出口" },
      { type: "客户", label: "卡农", role: "账户提供者" },
    ],
    edges: [
      { from: "受害人×N", to: "一级归集卡", label: "转账至", kind: "fact" },
      { from: "一级归集卡", to: "二级分拆卡", label: "拆分转账", kind: "fact" },
      { from: "二级分拆卡", to: "虚拟币/点卡商户", label: "支付至", kind: "fact" },
      { from: "卡农", to: "一级归集卡", label: "疑似出借账户", kind: "infer" },
    ],
    features: [
      f({ name: "单日转入笔数", definition: "账户24小时内不同转入方笔数", source: "核心账务", window: "24小时", disc: "高", kind: "count", thresholdText: "≥ 5笔", threshold: 5, fraudMean: 7.8, fraudSd: 3.2, benignMean: 1.1, benignSd: 0.5, max: 30 }),
      f({ name: "转入后转出间隔", definition: "大额转入到首次转出的分钟数", source: "核心账务", window: "实时", disc: "高", dir: "low", thresholdText: "≤ 30分钟", threshold: 30, fraudMean: 14, fraudSd: 18, benignMean: 960, benignSd: 900, max: 4320 }),
      f({ name: "转入地域分散度", definition: "转入方归属省份数", source: "核心账务", window: "24小时", disc: "高", kind: "count", thresholdText: "≥ 4省", threshold: 4, fraudMean: 5.6, fraudSd: 2.2, benignMean: 1.4, benignSd: 0.8, max: 15 }),
      f({ name: "账户年龄", definition: "开户至今的天数", source: "核心账务", window: "实时", disc: "中", dir: "low", thresholdText: "≤ 30天", threshold: 30, fraudMean: 16, fraudSd: 14, benignMean: 720, benignSd: 600, max: 3650 }),
      f({ name: "大额整数转入占比", definition: "≥1万且整千转入占转入总额比", source: "核心账务", window: "24小时", disc: "中", kind: "ratio", thresholdText: "≥ 0.60", threshold: 0.6, fraudMean: 0.74, fraudSd: 0.18, benignMean: 0.22, benignSd: 0.2, max: 1 }),
      f({ name: "夜间转出占比", definition: "0–5点转出金额占转出总额比", source: "核心账务", window: "7天", disc: "中", kind: "ratio", thresholdText: "≥ 0.30", threshold: 0.3, fraudMean: 0.41, fraudSd: 0.22, benignMean: 0.04, benignSd: 0.06, max: 1 }),
      f({ name: "涉案账户图距离", definition: "图上到最近已知涉案账户的最短跳数", source: "图计算平台", window: "实时", disc: "高", dir: "low", thresholdText: "≤ 2跳", threshold: 2, fraudMean: 1.6, fraudSd: 0.7, benignMean: 4.5, benignSd: 1.5, max: 8 }),
    ],
    coverage: "归集户识别、快进快出、风险路径图距离可直接复用。",
    gap: "受害人侧诱导信号（通话中转账）需渠道与运营商信号；止付时效需与公安联动流程对齐。",
  },
  {
    id: "credential-stuffing",
    name: "撞库/凭证填充",
    category: "渠道攻击",
    level: "高",
    summary: "用泄露的账号密码库批量尝试登录，成功后转入盗用链路。攻击面在登录入口，特征以聚合速率为主。",
    attackChain: [
      { title: "凭证库准备", desc: "黑产整理泄露账号密码对。", signal: "—（行外）" },
      { title: "批量尝试", desc: "代理IP池轮换，自动化脚本登录。", signal: "单IP尝试量、失败率" },
      { title: "成功命中", desc: "少量账号密码匹配成功。", signal: "成功后异地/新设备" },
      { title: "转入盗用", desc: "命中账号进入账号盗用链路。", signal: "改密、转账紧随" },
    ],
    entities: [
      { type: "IP", label: "代理IP池", role: "攻击来源" },
      { type: "设备", label: "伪造指纹设备", role: "攻击终端" },
      { type: "客户", label: "被尝试账号×N", role: "攻击目标" },
      { type: "账户", label: "命中账户", role: "后续盗用目标" },
    ],
    edges: [
      { from: "代理IP池", to: "被尝试账号×N", label: "登录尝试", kind: "fact" },
      { from: "伪造指纹设备", to: "被尝试账号×N", label: "登录尝试", kind: "fact" },
      { from: "被尝试账号×N", to: "命中账户", label: "疑似凭证命中", kind: "infer" },
    ],
    features: [
      f({ name: "单IP登录尝试次数", definition: "同一IP 1小时内登录尝试总次数", source: "手机银行渠道", window: "1小时", disc: "高", kind: "count", thresholdText: "≥ 100次", threshold: 100, fraudMean: 420, fraudSd: 260, benignMean: 6, benignSd: 8, max: 2000 }),
      f({ name: "登录失败率", definition: "尝试中密码错误占比", source: "手机银行渠道", window: "1小时", disc: "高", kind: "ratio", thresholdText: "≥ 0.80", threshold: 0.8, fraudMean: 0.93, fraudSd: 0.06, benignMean: 0.12, benignSd: 0.15, max: 1 }),
      f({ name: "尝试账号分散度", definition: "同一IP尝试的不同账号数", source: "手机银行渠道", window: "1小时", disc: "高", kind: "count", thresholdText: "≥ 50个", threshold: 50, fraudMean: 310, fraudSd: 190, benignMean: 2, benignSd: 3, max: 1500 }),
      f({ name: "设备指纹伪造标记", definition: "指纹字段缺失/不一致/模拟器特征命中", source: "设备指纹平台", window: "实时", disc: "中", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.71, benignMean: 0.04 }),
      f({ name: "请求间隔变异系数", definition: "登录请求间隔标准差/均值，脚本趋近0", source: "手机银行渠道", window: "1小时", disc: "中", dir: "low", thresholdText: "≤ 0.20", threshold: 0.2, fraudMean: 0.12, fraudSd: 0.07, benignMean: 0.85, benignSd: 0.4, max: 2 }),
      f({ name: "成功登录异地标记", definition: "成功登录IP与账号常驻地不一致", source: "外部IP库", window: "实时", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.88, benignMean: 0.09 }),
      f({ name: "验证码放弃率", definition: "触发验证码后未完成的尝试占比", source: "手机银行渠道", window: "1小时", disc: "中", kind: "ratio", thresholdText: "≥ 0.70", threshold: 0.7, fraudMean: 0.82, fraudSd: 0.14, benignMean: 0.25, benignSd: 0.2, max: 1 }),
    ],
    coverage: "登录失败、新设备、异地IP特征与账号盗用场景共享；入口限流不在本原型范围。",
    gap: "IP/设备聚合特征需流计算窗口支持；处置以限流+验证码升级为主，命中账号转盗用流程。",
  },
  {
    id: "merchant-cashout",
    name: "商户套现",
    category: "商户风控",
    level: "中",
    summary: "商户与持卡人合谋刷信用卡套现，交易无真实货物流。形态是高信用卡占比、整额、非营业时段与同卡重复。",
    attackChain: [
      { title: "商户入网", desc: "空壳商户入网，类目与实际经营不符。", signal: "入网时间短、类目偏离" },
      { title: "合谋刷卡", desc: "持卡人整额刷信用卡，商户扣点返现。", signal: "整额占比、信用卡占比" },
      { title: "资金回流", desc: "扣除手续费后资金回持卡人账户。", signal: "商户-持卡人资金闭环" },
      { title: "滚动还款", desc: "套现资金用于还卡，循环放大额度。", signal: "还款-再刷间隔规律" },
    ],
    entities: [
      { type: "商户", label: "套现商户", role: "套现通道" },
      { type: "客户", label: "持卡人", role: "套现需求方" },
      { type: "账户", label: "商户结算账户", role: "资金中转" },
      { type: "交易", label: "整额刷卡交易", role: "套现动作" },
    ],
    edges: [
      { from: "持卡人", to: "套现商户", label: "刷卡支付", kind: "fact" },
      { from: "套现商户", to: "商户结算账户", label: "结算入账", kind: "fact" },
      { from: "商户结算账户", to: "持卡人", label: "疑似返现回流", kind: "infer" },
    ],
    features: [
      f({ name: "信用卡交易占比", definition: "近30天信用卡交易金额占总交易比", source: "商户收单", window: "30天", disc: "高", kind: "ratio", thresholdText: "≥ 0.90", threshold: 0.9, fraudMean: 0.96, fraudSd: 0.04, benignMean: 0.45, benignSd: 0.25, max: 1 }),
      f({ name: "整额交易占比", definition: "金额整千交易笔数占比", source: "商户收单", window: "30天", disc: "高", kind: "ratio", thresholdText: "≥ 0.50", threshold: 0.5, fraudMean: 0.68, fraudSd: 0.18, benignMean: 0.15, benignSd: 0.12, max: 1 }),
      f({ name: "非营业时段交易占比", definition: "22–6点交易金额占比", source: "商户收单", window: "30天", disc: "中", kind: "ratio", thresholdText: "≥ 0.30", threshold: 0.3, fraudMean: 0.42, fraudSd: 0.2, benignMean: 0.08, benignSd: 0.09, max: 1 }),
      f({ name: "同卡重复交易次数", definition: "同一卡24小时内在该商户交易次数最大值", source: "商户收单", window: "24小时", disc: "中", kind: "count", thresholdText: "≥ 3次", threshold: 3, fraudMean: 3.6, fraudSd: 1.7, benignMean: 1.1, benignSd: 0.4, max: 10 }),
      f({ name: "商户入网天数", definition: "商户入网至今的天数", source: "商户收单", window: "实时", disc: "中", dir: "low", thresholdText: "≤ 90天", threshold: 90, fraudMean: 42, fraudSd: 35, benignMean: 860, benignSd: 700, max: 3650 }),
      f({ name: "退款冲正率", definition: "近30天退款金额占交易金额比（套现商户极低）", source: "商户收单", window: "30天", disc: "中", dir: "low", kind: "ratio", thresholdText: "≤ 0.01", threshold: 0.01, fraudMean: 0.004, fraudSd: 0.006, benignMean: 0.03, benignSd: 0.03, max: 0.3 }),
      f({ name: "客单价偏离倍数", definition: "商户客单价 / 所属类目客单价中位数", source: "商户收单", window: "30天", disc: "高", thresholdText: "≥ 5倍", threshold: 5, fraudMean: 7.4, fraudSd: 3.8, benignMean: 1.2, benignSd: 0.9, max: 25 }),
    ],
    coverage: "商户异常告警（AL-004）与高风险商户特征可复用；商户维度聚合特征待收单系统补齐。",
    gap: "返现回流边需跨商户/个人账户图补全；处置走商户巡检与延迟结算，非账户冻结。",
  },
  {
    id: "fake-account",
    name: "虚假开户",
    category: "开户风控",
    level: "高",
    summary: "用他人证件或伪造资料批量开户，为后续团伙/洗钱备卡。开户环节的身份一致性与开户后行为是两道防线。",
    attackChain: [
      { title: "资料准备", desc: "收购证件信息、虚拟手机号。", signal: "证件-手机号归属不一致" },
      { title: "批量开户", desc: "同设备/同地址批量远程开户。", signal: "同设备开户数、地址重复" },
      { title: "静默养卡", desc: "开户后无正常交易，等待启用。", signal: "7天无正常交易" },
      { title: "启用作案", desc: "作为归集/分拆卡投入团伙链路。", signal: "首笔大额转入" },
    ],
    entities: [
      { type: "客户", label: "虚假身份客户", role: "开户主体" },
      { type: "手机号", label: "虚拟号/他人号", role: "联系方式" },
      { type: "设备", label: "批量开户设备", role: "开户终端" },
      { type: "账户", label: "新开账户", role: "作案工具" },
      { type: "商户", label: "—", role: "暂无" },
    ],
    edges: [
      { from: "虚假身份客户", to: "虚拟号/他人号", label: "绑定", kind: "fact" },
      { from: "虚假身份客户", to: "批量开户设备", label: "使用设备开户", kind: "fact" },
      { from: "虚假身份客户", to: "新开账户", label: "拥有", kind: "fact" },
      { from: "虚假身份客户", to: "虚假身份客户", label: "疑似批量同源", kind: "infer" },
    ],
    features: [
      f({ name: "证件手机号归属不一致", definition: "证件归属地与手机号归属地不一致标记", source: "外部运营商数据", window: "实时", disc: "中", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.58, benignMean: 0.09 }),
      f({ name: "开户7天无正常交易", definition: "开户7天内无工资/消费等正常交易标记", source: "核心账务", window: "7天", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.72, benignMean: 0.18 }),
      f({ name: "同设备开户数", definition: "同一设备近30天开户数", source: "设备指纹平台", window: "30天", disc: "高", kind: "count", thresholdText: "≥ 3户", threshold: 3, fraudMean: 3.9, fraudSd: 1.8, benignMean: 1.05, benignSd: 0.3, max: 12 }),
      f({ name: "联系地址重复次数", definition: "同一联系地址关联客户数", source: "图计算平台", window: "30天", disc: "中", kind: "count", thresholdText: "≥ 3人", threshold: 3, fraudMean: 3.4, fraudSd: 1.9, benignMean: 1.3, benignSd: 0.7, max: 12 }),
      f({ name: "开户渠道风险分", definition: "渠道/网点历史虚假开户率映射分（0–100）", source: "反欺诈决策引擎", window: "30天", disc: "中", kind: "score", thresholdText: "≥ 60", threshold: 60, fraudMean: 66, fraudSd: 18, benignMean: 28, benignSd: 16, max: 100 }),
      f({ name: "激活后首笔大额转入", definition: "激活后首笔交易为≥1万转入标记", source: "核心账务", window: "7天", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.61, benignMean: 0.07 }),
      f({ name: "活体检测分", definition: "开户人脸活体检测置信分（0–100）", source: "手机银行渠道", window: "实时", disc: "高", dir: "low", kind: "score", thresholdText: "≤ 70", threshold: 70, fraudMean: 58, fraudSd: 14, benignMean: 92, benignSd: 6, max: 100 }),
    ],
    coverage: "实体解析、共享设备图特征可复用；开户事件需入图成为实体边。",
    gap: "证件核验外部数据源未接入；处置以开户限额/延迟激活为主，兼顾正常异地开户体验。",
  },
  {
    id: "insider",
    name: "内部欺诈",
    category: "内控风控",
    level: "高",
    summary: "内部人员利用经办权限挪用资金、违规查询或与外部团伙勾结。特征在经办行为分布，而非客户行为。",
    attackChain: [
      { title: "权限滥用准备", desc: "敏感查询客户信息、摸清授权规则。", signal: "非业务敏感查询" },
      { title: "违规经办", desc: "自办/关联人业务、拆分授权绕过复核。", signal: "自办标记、拆分授权" },
      { title: "资金挪用", desc: "非工作时间经办大额转账至关联账户。", signal: "非工作时间经办、金额偏离" },
      { title: "掩盖痕迹", desc: "篡改备注、冲正后重做。", signal: "冲正重做频次" },
    ],
    entities: [
      { type: "客户", label: "内部人员（柜员）", role: "经办主体" },
      { type: "客户", label: "关联客户", role: "资金落点" },
      { type: "账户", label: "客户账户", role: "资金源头" },
      { type: "交易", label: "违规经办交易", role: "挪用动作" },
      { type: "客户", label: "授权审批人", role: "复核角色" },
    ],
    edges: [
      { from: "内部人员（柜员）", to: "违规经办交易", label: "经办", kind: "fact" },
      { from: "违规经办交易", to: "关联客户", label: "转账至", kind: "fact" },
      { from: "授权审批人", to: "违规经办交易", label: "授权（或被绕过）", kind: "fact" },
      { from: "内部人员（柜员）", to: "关联客户", label: "疑似关联关系", kind: "infer" },
    ],
    features: [
      f({ name: "经办客户集中度", definition: "单客户经办金额占柜员总经办比（30天最大值）", source: "柜面系统", window: "30天", disc: "高", kind: "ratio", thresholdText: "≥ 0.20", threshold: 0.2, fraudMean: 0.34, fraudSd: 0.15, benignMean: 0.03, benignSd: 0.03, max: 1 }),
      f({ name: "非工作时间经办笔数", definition: "近30天营业时间外经办交易笔数", source: "柜面系统", window: "30天", disc: "高", kind: "count", thresholdText: "≥ 5笔", threshold: 5, fraudMean: 7.2, fraudSd: 4.1, benignMean: 0.6, benignSd: 1, max: 30 }),
      f({ name: "自办关联业务标记", definition: "经办本人或亲属/同住址客户业务标记", source: "柜面系统", window: "实时", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.52, benignMean: 0.02 }),
      f({ name: "拆分授权次数", definition: "近30天疑似拆分金额绕过授权阈值的经办组数", source: "柜面系统", window: "30天", disc: "高", kind: "count", thresholdText: "≥ 2组", threshold: 2, fraudMean: 3.1, fraudSd: 1.8, benignMean: 0.2, benignSd: 0.5, max: 12 }),
      f({ name: "敏感查询次数", definition: "近7天无业务单据关联的客户敏感信息查询数", source: "柜面系统", window: "7天", disc: "中", kind: "count", thresholdText: "≥ 20次", threshold: 20, fraudMean: 34, fraudSd: 18, benignMean: 4, benignSd: 5, max: 120 }),
      f({ name: "经办金额偏离倍数", definition: "单笔经办金额/网点同类业务均值", source: "柜面系统", window: "30天", disc: "中", thresholdText: "≥ 5倍", threshold: 5, fraudMean: 6.8, fraudSd: 3.6, benignMean: 1.4, benignSd: 1.2, max: 25 }),
      f({ name: "冲正重做频次", definition: "近30天冲正后同金额重做交易组数", source: "柜面系统", window: "30天", disc: "中", kind: "count", thresholdText: "≥ 2组", threshold: 2, fraudMean: 2.7, fraudSd: 1.6, benignMean: 0.3, benignSd: 0.6, max: 10 }),
    ],
    coverage: "权限模拟与审计日志提供角色与留痕基础；经办行为特征需柜面系统事件接入。",
    gap: "内部人员实体未入图（员工-客户关联边）；处置走内控调查流程，不与客户侧告警混排。",
  },
  {
    id: "card-theft",
    name: "盗刷",
    category: "卡支付",
    level: "高",
    summary: "卡信息泄露后在境外或线上盗刷，常先小额试探再大额消费。时空不可能与类目偏离是强信号。",
    attackChain: [
      { title: "卡信息泄露", desc: "钓鱼、侧录或数据泄露获取卡号有效期。", signal: "—（行外）" },
      { title: "小额试探", desc: "小额线上交易验证卡片可用。", signal: "短时多笔小额" },
      { title: "大额盗刷", desc: "境外/异地高价值类目消费。", signal: "时空距离、类目偏离" },
      { title: "快速变现", desc: "购买易变现商品转售。", signal: "新商户、高单价类目" },
    ],
    entities: [
      { type: "客户", label: "持卡人", role: "受害主体" },
      { type: "账户", label: "卡账户", role: "资金源头" },
      { type: "设备", label: "陌生设备", role: "盗刷终端" },
      { type: "IP", label: "境外IP", role: "接入点" },
      { type: "商户", label: "境外/线上商户", role: "消费出口" },
      { type: "交易", label: "盗刷交易", role: "盗刷动作" },
    ],
    edges: [
      { from: "卡账户", to: "盗刷交易", label: "发起", kind: "fact" },
      { from: "盗刷交易", to: "境外/线上商户", label: "支付至", kind: "fact" },
      { from: "陌生设备", to: "盗刷交易", label: "使用设备", kind: "fact" },
      { from: "持卡人", to: "境外/线上商户", label: "疑似非本人消费", kind: "infer" },
    ],
    features: [
      f({ name: "交易地距离", definition: "交易地与持卡人常驻地距离（km）", source: "商户收单", window: "实时", disc: "高", thresholdText: "≥ 500km", threshold: 500, fraudMean: 2400, fraudSd: 1800, benignMean: 45, benignSd: 160, max: 12000 }),
      f({ name: "小额试探笔数", definition: "1小时内≤10元交易笔数", source: "核心账务", window: "1小时", disc: "高", kind: "count", thresholdText: "≥ 3笔", threshold: 3, fraudMean: 4.2, fraudSd: 2.2, benignMean: 0.3, benignSd: 0.7, max: 15 }),
      f({ name: "境外交易标记", definition: "交易商户注册地在境外", source: "商户收单", window: "实时", disc: "中", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.57, benignMean: 0.03 }),
      f({ name: "商户类目偏离分", definition: "交易类目与持卡人历史类目分布的偏离分（0–100）", source: "反欺诈决策引擎", window: "90天", disc: "高", kind: "score", thresholdText: "≥ 70", threshold: 70, fraudMean: 76, fraudSd: 15, benignMean: 24, benignSd: 17, max: 100 }),
      f({ name: "金额爬升模式分", definition: "短时金额单调递增的模式匹配分（0–100）", source: "反欺诈决策引擎", window: "1小时", disc: "中", kind: "score", thresholdText: "≥ 60", threshold: 60, fraudMean: 68, fraudSd: 18, benignMean: 20, benignSd: 16, max: 100 }),
      f({ name: "设备指纹不匹配", definition: "线上交易设备不在持卡人常用设备集", source: "设备指纹平台", window: "实时", disc: "高", kind: "binary", thresholdText: "= 1", threshold: 1, fraudMean: 0.83, benignMean: 0.11 }),
      f({ name: "交易间隔", definition: "与上一笔交易的间隔分钟数", source: "核心账务", window: "实时", disc: "中", dir: "low", thresholdText: "≤ 10分钟", threshold: 10, fraudMean: 6, fraudSd: 7, benignMean: 380, benignSd: 500, max: 2880 }),
    ],
    coverage: "新设备/异地特征与盗用场景共享；类目偏离需持卡人画像特征平台支持。",
    gap: "境外收单数据回传延迟；处置以锁卡+拒付流程为主，与转账类告警分流。",
  },
];

// ---------- 特征集试算（脱敏构造样本） ----------

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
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

const N_FRAUD = 60;
const N_BENIGN = 140;
const DISC_WEIGHT: Record<Disc, number> = { 高: 3, 中: 2, 低: 1 };

function sampleFeature(scenarioId: string, feat: ScenarioFeature): { fraud: number[]; benign: number[] } {
  const rnd = mulberry32(hashSeed(`${scenarioId}:${feat.id}`));
  const draw = (mean: number, sd: number) => {
    if (feat.kind === "binary") return rnd() < mean ? 1 : 0;
    // 三均匀平均近似正态
    const z = (rnd() + rnd() + rnd() - 1.5) * 2;
    return Math.min(feat.max, Math.max(feat.min, mean + z * sd));
  };
  return {
    fraud: Array.from({ length: N_FRAUD }, () => draw(feat.fraudMean, feat.fraudSd)),
    benign: Array.from({ length: N_BENIGN }, () => draw(feat.benignMean, feat.benignSd)),
  };
}

function contribution(feat: ScenarioFeature, value: number): number {
  if (feat.kind === "binary") return value;
  const ratio = feat.dir === "high" ? value / feat.threshold : feat.threshold / Math.max(value, 0.001);
  return Math.min(2, Math.max(0, ratio)) / 2;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const fmtVal = (feat: ScenarioFeature, v: number) =>
  feat.kind === "binary" ? `${(v * 100).toFixed(0)}%` : feat.kind === "ratio" ? v.toFixed(2) : v >= 1000 ? Math.round(v).toLocaleString("zh-CN") : v.toFixed(1);

function ScenarioDetail({
  scenario,
  logAudit,
  onJumpGraph,
}: {
  scenario: Scenario;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph?: JumpGraphFn;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(scenario.features.map((x) => x.id)));
  const samples = useMemo(
    () => new Map(scenario.features.map((feat) => [feat.id, sampleFeature(scenario.id, feat)])),
    [scenario],
  );
  const chosen = scenario.features.filter((x) => selected.has(x.id));

  const scores = useMemo(() => {
    const totalWeight = chosen.reduce((s, x) => s + DISC_WEIGHT[x.disc], 0);
    const scoreOf = (label: "fraud" | "benign", idx: number) =>
      totalWeight === 0
        ? 0
        : (chosen.reduce((s, x) => s + DISC_WEIGHT[x.disc] * contribution(x, samples.get(x.id)?.[label][idx] ?? 0), 0) / totalWeight) * 100;
    return {
      fraud: Array.from({ length: N_FRAUD }, (_, i) => scoreOf("fraud", i)),
      benign: Array.from({ length: N_BENIGN }, (_, i) => scoreOf("benign", i)),
    };
  }, [chosen, samples]);

  const tp = scores.fraud.filter((s) => s >= 50).length;
  const fp = scores.benign.filter((s) => s >= 50).length;
  const recall = tp / N_FRAUD;
  const fpr = fp / N_BENIGN;
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const bins = Array.from({ length: 10 }, (_, i) => ({
    label: `${i * 10}–${i * 10 + 10}`,
    fraud: scores.fraud.filter((s) => s >= i * 10 && (i === 9 ? s <= 100 : s < i * 10 + 10)).length,
    benign: scores.benign.filter((s) => s >= i * 10 && (i === 9 ? s <= 100 : s < i * 10 + 10)).length,
  }));
  const maxBin = Math.max(1, ...bins.map((b) => Math.max(b.fraud, b.benign)));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const downloadSet = () => {
    const payload = {
      scenario: scenario.name,
      note: "特征集组装导出：阈值为PoC建议值，特征值为脱敏构造，需真实标注样本标定",
      features: chosen.map((x) => ({
        name: x.name,
        definition: x.definition,
        source: x.source,
        window: x.window,
        expectedDiscrimination: `${x.disc}（${x.auc}，预期）`,
        thresholdSuggestion: x.thresholdText,
        weight: DISC_WEIGHT[x.disc],
      })),
      trial: { fraudSamples: N_FRAUD, benignSamples: N_BENIGN, recallAt50: recall, fprAt50: fpr, precisionAt50: precision },
    };
    downloadBlob(
      `feature-set-${scenario.id}.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    );
    logAudit("场景库", `导出「${scenario.name}」特征集 JSON（${chosen.length} 个特征，试算查全 ${(recall * 100).toFixed(1)}% / 误报 ${(fpr * 100).toFixed(1)}%，脱敏构造样本）。`);
  };

  return (
    <div className="space-y-4">
      <Panel
        title={`${scenario.name} · ${scenario.category}`}
        extra={<Badge tone={scenario.level === "高" ? "red" : "amber"}>{scenario.level}风险场景</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--text)]">{scenario.summary}</p>
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-bold text-[var(--text)]">治理本体 · 覆盖规则</span>
          {rulesCoveringScenario(scenario.id).length === 0 ? (
            <>
              <Badge tone="amber">暂无规则覆盖（治理缺口）</Badge>
              <button
                type="button"
                onClick={() => {
                  const h = scenarioGraphHighlight(scenario.id);
                  onJumpGraph?.(h.nodes, h.edges, scenarioNodeId(scenario.id), "all");
                }}
                className="rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text)]"
              >
                在图谱看该场景实体
              </button>
            </>
          ) : (
            rulesCoveringScenario(scenario.id).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  const h = ruleGraphHighlight(r.id);
                  onJumpGraph?.(h.nodes, h.edges, r.id, "all");
                }}
                className="rounded-full border border-rose-400/50 px-2.5 py-1 text-xs font-semibold text-rose-400"
              >
                {r.id} {r.name} —覆盖→ 本场景
              </button>
            ))
          )}
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className="rounded-lg bg-[var(--surface-2)] p-3">
            <h3 className="text-sm font-bold text-[var(--text)]">现有覆盖</h3>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{scenario.coverage}</p>
          </div>
          <div className="rounded-lg bg-amber-500/10 p-3">
            <h3 className="text-sm font-bold text-[var(--text)]">缺口与下一步</h3>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{scenario.gap}</p>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="攻击链路">
          <ol className="space-y-3">
            {scenario.attackChain.map((step, i) => (
              <li key={step.title} className="flex gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]">
                  {i + 1}
                </span>
                <div className="min-w-0 text-sm leading-6">
                  <b className="text-[var(--text)]">{step.title}</b>
                  <span className="text-[var(--dim)]"> — {step.desc}</span>
                  <span className="mt-0.5 block text-xs text-cyan-500">可观测信号：{step.signal}</span>
                </div>
              </li>
            ))}
          </ol>
        </Panel>
        <Panel title="涉及实体与关系边">
          <div className="flex flex-wrap gap-2">
            {scenario.entities
              .filter((e) => e.label !== "—")
              .map((e) => (
                <span key={e.label} className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]">
                  <b>{e.label}</b>
                  <span className="ml-1 text-xs text-[var(--dim)]">{e.type} · {e.role}</span>
                </span>
              ))}
          </div>
          <ul className="mt-3 space-y-1.5 text-sm text-[var(--text)]">
            {scenario.edges.map((e, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                {e.kind === "fact" ? <Badge tone="gray">事实边</Badge> : <Badge tone="amber">推断边</Badge>}
                <span>
                  {e.from} —{e.label}→ {e.to}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">推断边只建边不合并实体，处置权重低于事实边（与本体红线一致）。</p>
        </Panel>
      </div>

      <Panel
        title={`特征清单（${scenario.features.length} 个，点选组装特征集）`}
        extra={
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setSelected(new Set(scenario.features.map((x) => x.id)))} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
              全选
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set(scenario.features.filter((x) => x.disc === "高").map((x) => x.id)))}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              只选高区分度
            </button>
            <button type="button" onClick={() => setSelected(new Set())} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
              清空
            </button>
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1020px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">入集</th>
                <th className="px-2 py-2 font-semibold">特征名</th>
                <th className="px-2 py-2 font-semibold">定义 / 计算口径</th>
                <th className="px-2 py-2 font-semibold">数据来源</th>
                <th className="px-2 py-2 font-semibold">时间窗</th>
                <th className="px-2 py-2 font-semibold">预期区分度</th>
                <th className="px-2 py-2 font-semibold">阈值建议（PoC）</th>
                <th className="px-2 py-2 font-semibold">样本均值 欺诈/良性</th>
                <th className="px-2 py-2 font-semibold">规则使用（治理本体）</th>
              </tr>
            </thead>
            <tbody>
              {scenario.features.map((feat) => {
                const s = samples.get(feat.id);
                return (
                  <tr key={feat.id} className={`border-b border-[var(--border)] last:border-0 ${selected.has(feat.id) ? "" : "opacity-50"}`}>
                    <td className="px-2 py-2.5">
                      <input
                        type="checkbox"
                        checked={selected.has(feat.id)}
                        onChange={() => toggle(feat.id)}
                        aria-label={`将特征「${feat.name}」加入特征集`}
                        className="h-4 w-4 accent-cyan-500"
                      />
                    </td>
                    <td className="px-2 py-2.5 font-bold text-[var(--text)]">{feat.name}</td>
                    <td className="max-w-64 px-2 py-2.5 leading-6 text-[var(--dim)]">{feat.definition}</td>
                    <td className="px-2 py-2.5 text-[var(--text)]">{feat.source}</td>
                    <td className="px-2 py-2.5 text-[var(--text)]">{feat.window}</td>
                    <td className="px-2 py-2.5">
                      <Badge tone={feat.disc === "高" ? "red" : feat.disc === "中" ? "amber" : "gray"}>
                        {feat.disc} · {feat.auc}
                      </Badge>
                    </td>
                    <td className="mono px-2 py-2.5 font-semibold text-[var(--text)]">{feat.thresholdText}</td>
                    <td className="mono px-2 py-2.5 text-[var(--dim)]">
                      {s ? `${fmtVal(feat, mean(s.fraud))} / ${fmtVal(feat, mean(s.benign))}` : "—"}
                    </td>
                    <td className="px-2 py-2.5">
                      {scenarioFeatureRules(feat.name).length === 0 ? (
                        <span className="text-xs text-[var(--dim)]">暂无规则使用</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {scenarioFeatureRules(feat.name).map(({ rule, via, relation }) => (
                            <button
                              key={`${rule.id}-${via.id}`}
                              type="button"
                              title={
                                relation === "同一特征"
                                  ? `${rule.id} 直接使用该特征，点击在图谱定位`
                                  : `${rule.id} 使用同源基础特征「${via.name}」，点击在图谱定位`
                              }
                              onClick={() => {
                                const h = featureGraphHighlight(via.id);
                                onJumpGraph?.(h.nodes, h.edges, via.id, "all");
                              }}
                              className="rounded-full border border-teal-500/50 px-2 py-0.5 text-xs font-semibold text-teal-500"
                            >
                              {rule.id}
                              {relation === "同源派生" ? `·同源「${via.short}」` : ""}
                            </button>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          预期区分度与阈值均为 PoC 建议值；样本均值来自脱敏构造分布（欺诈 {N_FRAUD} / 良性 {N_BENIGN}，固定种子），只用于比较特征相对强弱。
          「规则使用」列为治理本体打通：点规则芯片在图谱定位该特征实体与使用它的规则；「同源」表示规则使用的是同源基础特征、本特征为其窗口派生口径。
        </p>
      </Panel>

      <Panel
        title={`特征集试算（已选 ${chosen.length} 个特征）`}
        extra={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={() =>
                logAudit(
                  "场景库",
                  `「${scenario.name}」特征集组装 ${chosen.length} 个特征（${chosen.map((x) => x.name).join("、")}），脱敏构造样本试算：查全 ${(recall * 100).toFixed(1)}%、误报 ${(fpr * 100).toFixed(1)}%、精确率 ${(precision * 100).toFixed(1)}%（合成风险分≥50）。`,
                )
              }
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] disabled:opacity-40"
            >
              记录组装到审计日志
            </button>
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={downloadSet}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] disabled:opacity-40"
            >
              <Download size={14} /> 导出特征集 JSON
            </button>
          </div>
        }
      >
        {chosen.length === 0 ? (
          <p className="text-sm text-[var(--dim)]">尚未选择特征。勾选上方特征后，这里实时试算合成风险分分布与查全/误报。</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {chosen.map((x) => (
                <span key={x.id} className="rounded-full bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-500">
                  {x.name} · 权重 {DISC_WEIGHT[x.disc]}
                </span>
              ))}
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_300px]">
              <div>
                <h3 className="text-sm font-bold text-[var(--text)]">合成风险分分布（脱敏构造样本）</h3>
                <div className="mt-2 flex h-40 items-end gap-1.5" role="img" aria-label="合成风险分分布直方图">
                  {bins.map((b) => (
                    <div key={b.label} className="flex flex-1 flex-col items-center gap-1">
                      <div className="flex h-32 w-full items-end justify-center gap-0.5">
                        <div className="w-2/5 rounded-t bg-red-500/80" style={{ height: `${(b.fraud / maxBin) * 100}%` }} title={`欺诈 ${b.fraud}`} />
                        <div className="w-2/5 rounded-t bg-emerald-500/70" style={{ height: `${(b.benign / maxBin) * 100}%` }} title={`良性 ${b.benign}`} />
                      </div>
                      <span className="mono text-[10px] text-[var(--dim)]">{b.label}</span>
                    </div>
                  ))}
                </div>
                <p className="mt-1 flex gap-4 text-xs text-[var(--dim)]">
                  <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-red-500/80" />欺诈样本（{N_FRAUD}）</span>
                  <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500/70" />良性样本（{N_BENIGN}）</span>
                  <span>横轴为合成风险分，50 分为试算拦截线</span>
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center lg:grid-cols-1">
                {[
                  { name: "查全率", value: `${(recall * 100).toFixed(1)}%`, sub: `TP ${tp}/${N_FRAUD}` },
                  { name: "误报率", value: `${(fpr * 100).toFixed(1)}%`, sub: `FP ${fp}/${N_BENIGN}` },
                  { name: "精确率", value: `${(precision * 100).toFixed(1)}%`, sub: "拦截中真欺诈占比" },
                ].map((m) => (
                  <div key={m.name} className="rounded-lg bg-[var(--surface-2)] p-3">
                    <p className="text-xs font-bold text-[var(--dim)]">{m.name}</p>
                    <p className="mono mt-0.5 text-2xl font-bold text-[var(--text)]">{m.value}</p>
                    <p className="text-[11px] text-[var(--dim)]">{m.sub}</p>
                  </div>
                ))}
              </div>
            </div>
            <p className="mt-3 text-xs leading-5 text-[var(--dim)]">
              试算口径：单特征贡献 = min(值/阈值, 2)/2（低值危险型取阈值/值，二值特征取原值），按区分度加权（高3/中2/低1）合成 0–100 分。
              特征按独立分布采样，为演示简化——真实特征相关性、分布与阈值须以标注样本标定，指标不代表真实查全/误报水平。
            </p>
          </>
        )}
      </Panel>
    </div>
  );
}

export function ScenariosView({
  logAudit,
  onJumpGraph,
  focusScenarioId,
}: {
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph?: JumpGraphFn;
  focusScenarioId?: string | null;
}) {
  const [scenarioId, setScenarioId] = useState(focusScenarioId ?? SCENARIOS[0]?.id ?? "");
  const scenario = SCENARIOS.find((s) => s.id === scenarioId) ?? SCENARIOS[0];
  if (!scenario) return null;
  return (
    <div className="space-y-4">
      <Panel
        title="欺诈场景库与特征构建"
        extra={<Badge tone="cyan">{SCENARIOS.length} 个场景 · {SCENARIOS.reduce((s, x) => s + x.features.length, 0)} 个特征</Badge>}
      >
        <p className="mb-3 flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
          <Layers size={16} className="mt-1 shrink-0 text-cyan-500" />
          每个场景一页：攻击链路、涉及实体与关系边、特征清单（定义口径、来源系统、时间窗、预期区分度、阈值建议）。场景与特征已升为治理侧本体实体：特征清单标注哪些规则在用，场景标注被哪些规则覆盖，均可点进图谱。点选特征组装成场景特征集，在脱敏构造样本上试算分布与查全/误报；阈值均为 PoC 建议值。
        </p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === scenarioId}
              onClick={() => setScenarioId(s.id)}
              className={`rounded-lg border p-3 text-left ${s.id === scenarioId ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
            >
              <span className="flex items-center justify-between gap-2">
                <b className="text-[var(--text)]">{s.name}</b>
                <Badge tone={s.level === "高" ? "red" : "amber"}>{s.level}</Badge>
              </span>
              <span className="mt-1 block text-xs leading-5 text-[var(--dim)]">
                {s.category} · {s.features.length} 个特征 · {s.attackChain.length} 步链路
              </span>
            </button>
          ))}
        </div>
      </Panel>
      <ScenarioDetail key={scenario.id} scenario={scenario} logAudit={logAudit} onJumpGraph={onJumpGraph} />
    </div>
  );
}

// 新增两模块：Agent 办案助手（对话式调查，本体三件套工具 + Action 闸门）
// 与影子模式对账（新策略 vs 现网规则在同一批构造交易上双跑逐笔对比）。
// 全部为脱敏构造样例；阈值、判据均为 PoC 建议值，需真实数据标定。
// Agent 为受控规划：只覆盖已注册的调查类型，未命中诚实拒绝，不编造结论；
// 工具返回一律按 agent scoped permissions 过滤字段。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Columns2,
  FileSearch,
  Gauge,
  ListChecks,
  Lock,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  StepForward,
  Ticket,
  Wrench,
  XCircle,
} from "lucide-react";
import { Graph } from "./Graph";
import { Badge, Panel, type DispositionRow } from "./views";
import {
  ACTION_WRITEBACK,
  ALERTS,
  EDGES,
  actionAllowed,
  applyPerm,
  nodeById,
  type AlertAction,
  type Role,
} from "./data";
import {
  DEFAULT_RULES,
  fmtMoney,
  fmtPct,
  ruleById,
  scoreTxn,
  snapshotFor,
  type GovTxn,
  type RuleConfig,
  type TxnFeatures,
} from "./governance";
import { caliberText, confusion, labelStats, maturedSample, type LabelOverrides } from "./metrics";

// ================= Agent 办案助手 =================

type ToolKind = "object_query" | "function" | "action";
const TOOL_LABEL: Record<ToolKind, string> = {
  object_query: "Object query",
  function: "Function",
  action: "Action",
};
const TOOL_TONE: Record<ToolKind, string> = {
  object_query: "border-cyan-500/50 text-cyan-500",
  function: "border-violet-400/50 text-violet-400",
  action: "border-rose-500/50 text-rose-500",
};

interface StepDef {
  tool: ToolKind;
  title: string;
  params: string;
  summary: string;
  rows: string[];
  nodes: string[];
  edges: string[];
  /** action 步专属 */
  action?: AlertAction;
  alertId?: string;
  targetLabel?: string;
  /** 权限探针步：返回即拒绝 */
  denied?: boolean;
}

type StepStatus = "pending" | "running" | "done" | "gated" | "executed" | "rejected" | "expired" | "denied";

interface StepState {
  def: StepDef;
  status: StepStatus;
  ticket?: { id: string; expiresAt: number };
  error?: string;
  saving?: boolean;
}

interface PlanMsg {
  kind: "plan";
  id: number;
  question: string;
  caseTitle: string;
  steps: StepState[];
  conclusion: string;
  conclusionRejected: string;
}
interface RefusalMsg {
  kind: "refusal";
  id: number;
  question: string;
}
type Msg = PlanMsg | RefusalMsg;

/** agent scoped permissions 下的实体字段视图：可见/脱敏照常，超出范围只报类目不报值。 */
function scopedRows(nodeId: string): string[] {
  const node = nodeById(nodeId);
  if (!node) return [];
  const rows: string[] = [];
  const hidden: string[] = [];
  for (const f of node.fields) {
    const { state, display } = applyPerm(f, "agent");
    if (state === "hidden") hidden.push(f.k);
    else rows.push(`${f.k}：${display}${state === "masked" ? "（脱敏）" : ""}`);
  }
  if (hidden.length) rows.push(`超出 scoped permissions 已过滤：${hidden.join("、")}（agent 查不到值）`);
  return rows;
}

function txnFunctionStep(txnId: string, features: TxnFeatures, nodes: string[], edges: string[]): StepDef {
  const { score, hits } = scoreTxn(features, DEFAULT_RULES);
  const decision = score >= 70 ? "拦截" : score >= DEFAULT_RULES.threshold ? "转人工" : "放行";
  const node = nodeById(txnId);
  return {
    tool: "function",
    title: `function_risk_score 计算交易 ${txnId} 合成风险分`,
    params: `function_risk_score({\n  txn: "${txnId}", amount: ${features.amount}, hour: ${features.hour},\n  newDevice: ${features.newDevice}, remoteIp: ${features.remoteIp},\n  merchantRisk: "${features.merchantRisk}", graphScore: ${features.graphScore}, fastInOut: ${features.fastInOut}\n})`,
    summary: `合成风险分 ${score} → 决策「${decision}」（拦截线 ${DEFAULT_RULES.threshold} / 拦截档 70，PoC 建议值）${node ? `；图上节点风险档 ${node.risk}` : ""}`,
    rows: hits.length
      ? hits.map((h) => `${h.id} ${h.name}：+${h.points}`)
      : ["无规则命中，规则分 0"],
    nodes,
    edges,
  };
}

interface CaseDef {
  id: string;
  preset: string;
  keywords: string[];
  title: string;
  build: () => { steps: StepDef[]; conclusion: string; conclusionRejected: string };
}

const CASES: CaseDef[] = [
  {
    id: "ato",
    preset: "调查告警 AL-001：这笔夜间大额转账是不是盗用？该怎么处置？",
    keywords: ["AL-001", "盗用", "夜间大额", "这笔转账", "是不是盗"],
    title: "账号盗用研判（AL-001）",
    build: () => {
      const alert = ALERTS.find((a) => a.id === "AL-001");
      return {
        steps: [
          {
            tool: "object_query",
            title: "查告警 AL-001 及其关联实体",
            params: `object_query({\n  objectType: "Alert", id: "AL-001",\n  expand: ["entity", "related"], asRole: "agent" // scoped permissions\n})`,
            summary: `${alert?.title ?? ""}；命中规则 ${alert?.ruleIds.join("+") ?? ""}（${alert?.rule ?? ""}），告警时间 ${alert?.time ?? ""}`,
            rows: [
              `关联实体：${(alert?.related ?? []).map((id) => `${id} ${nodeById(id)?.label ?? ""}`).join("、")}`,
              ...scopedRows("C1"),
            ],
            nodes: alert?.related ?? [],
            edges: EDGES.filter(
              (e) => (alert?.related ?? []).includes(e.from) && (alert?.related ?? []).includes(e.to),
            ).map((e) => e.id),
          },
          {
            tool: "object_query",
            title: "扩散查询：与张* 共享设备/手机号/IP 的客户",
            params: `object_query({\n  objectType: "Customer", id: "C1",\n  traverse: ["USES_DEVICE", "BINDS", "ACCESSES"], depth: 2,\n  includeInferred: true // 推断边带置信度，只建边不合并\n})`,
            summary: "共享基础设施扩散到 2 名客户，推断边 2 条——不是孤立盗用，疑似团伙操控",
            rows: [
              "设备 fp_9c41…e8（模拟器特征）：张* / 李* / 王* 三人共用",
              "手机号 138 **** 2046：张* 与李* 共用（绑定时间窗重叠，虚拟运营商号段）",
              "IP 103.**.**.17（境外代理出口）：张* 与李* 共用",
              "推断边：张*—李*「疑似同一人操控」置信度 0.86；张*—王*「团伙关联」0.78（只建边不合并实体）",
            ],
            nodes: ["C1", "C2", "C3", "D1", "P1", "IP1"],
            edges: ["e4", "e5", "e6", "e7", "e8", "e9", "e10", "i1", "i2"],
          },
          txnFunctionStep(
            "T1",
            { amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false },
            ["A1", "T1"],
            ["e11"],
          ),
          {
            tool: "object_query",
            title: "资金链追踪：¥48,000 流向哪里",
            params: `object_query({\n  from: "A1", path: "INITIATES > TRANSFERS_TO > PAYS_TO",\n  depth: 3, includeCoInflows: true\n})`,
            summary: "资金进归集账户后支付至虚拟商品商户；另有 2 路资金汇入同一归集户",
            rows: [
              "张* 借记卡 → ¥48,000（03:12）→ 归集账户 6222 **** 9901 → 虚拟商品商户（高风险类目）",
              "李* ¥49,500（03:26，贴近 5 万限额）→ 同一归集账户",
              "王* 快进快出 → 同一归集账户",
              "研判：盗用特征齐全且资金已归集，先冻结付款账户止损；李*、王* 另案处置（AL-002 / AL-003）",
            ],
            nodes: ["A1", "A2", "A3", "T1", "T2", "A4", "M1"],
            edges: ["e11", "e12", "e13", "e14", "e15", "e16"],
          },
          {
            tool: "action",
            title: "执行处置：冻结张* 付款账户",
            params: `action_execute({\n  action: "freeze_account", target: "A1", alertId: "AL-001",\n  reason: "合成风险分达拦截档 + 盗用特征齐全 + 资金已归集",\n  actor: "agent" // scoped：无直接处置权\n})`,
            summary: "冻结属账户处置，超出 agent 直接执行权，闸门拦截转人工确认",
            rows: [],
            nodes: ["C1", "A1"],
            edges: ["e1"],
            action: "冻结",
            alertId: "AL-001",
            targetLabel: "A1 张* 借记卡 6222 **** 0317",
          },
        ],
        conclusion:
          "研判结论：账号盗用特征齐全（夜间 + 新设备模拟器 + 境外 IP + 资金归集），且与李*、王* 共享基础设施，疑似团伙操控。冻结已执行并回写；推断边只建边不合并，李*（AL-002）、王*（AL-003）请分别办案处置，商户侧走上报（AL-004）。",
        conclusionRejected:
          "研判结论：盗用研判成立，但人工未批准冻结（驳回或票据过期），账户维持现状、资金仍有转移风险。建议风控在「告警处置」页复核后处置，或重新发起办案签发新票据。",
      };
    },
  },
  {
    id: "gang",
    preset: "张* 和李* 是不是同一人操控？要不要一起冻结？",
    keywords: ["同一人", "团伙", "李*", "一起冻结", "同伙"],
    title: "团伙关联研判（AL-002）",
    build: () => ({
      steps: [
        {
          tool: "object_query",
          title: "查张* 与李* 的共享基础设施与推断边",
          params: `object_query({\n  objectType: "Customer", ids: ["C1", "C2"],\n  commonNeighbors: ["Device", "Phone", "IP"], includeInferred: true\n})`,
          summary: "三类基础设施全共享，推断边「疑似同一人操控」置信度 0.86",
          rows: [
            "共享设备 fp_9c41…e8（模拟器特征）、共享手机号 138 **** 2046、共享境外 IP 103.**.**.17",
            "证件与姓名不同（agent 查不到证件值，仅知实体未合并）——推断边只建边不合并，处置按各自账户分别执行",
            ...scopedRows("C2"),
          ],
          nodes: ["C1", "C2", "D1", "P1", "IP1"],
          edges: ["e4", "e5", "e7", "e8", "e9", "e10", "i1"],
        },
        txnFunctionStep(
          "T2",
          { amount: 49500, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 85, fastInOut: false },
          ["A2", "T2"],
          ["e12"],
        ),
        {
          tool: "object_query",
          title: "查李* 资金去向（是否与张* 同一归集户）",
          params: `object_query({\n  from: "A2", path: "INITIATES > TRANSFERS_TO", depth: 2\n})`,
          summary: "¥49,500 与张* 的 ¥48,000 汇入同一归集账户，贴近 5 万限额疑似拆分规避",
          rows: [
            "李* 借记卡 → ¥49,500（03:26）→ 归集账户 6222 **** 9901（与 AL-001 同一收款户）",
            "研判：与已确认高风险主体强关联，建议同步冻结防资金转移",
          ],
          nodes: ["A2", "T2", "A4", "T1"],
          edges: ["e12", "e14", "e13"],
        },
        {
          tool: "action",
          title: "执行处置：冻结李* 付款账户",
          params: `action_execute({\n  action: "freeze_account", target: "A2", alertId: "AL-002",\n  reason: "与 AL-001 强关联（推断边 0.86）+ 同一归集户",\n  actor: "agent"\n})`,
          summary: "冻结超出 agent 直接执行权，闸门拦截转人工确认",
          rows: [],
          nodes: ["C2", "A2"],
          edges: ["e2"],
          action: "冻结",
          alertId: "AL-002",
          targetLabel: "A2 李* 借记卡 6217 **** 8850",
        },
      ],
      conclusion:
        "研判结论：张* 与李* 三类基础设施全共享、资金汇入同一归集户，疑似同一人操控（推断边 0.86，只建边不合并）。李* 账户已冻结回写；王* 关联较弱（0.78），建议先限额观察（AL-003）。",
      conclusionRejected:
        "研判结论：团伙关联研判成立，但人工未批准冻结李* 账户。强关联主体未同步处置时资金可能经该户转移，建议尽快在「告警处置」页复核。",
    }),
  },
  {
    id: "family",
    preset: "陈* 和刘* 共享设备，为什么没被拦截？需要处置吗？",
    keywords: ["家庭", "陈*", "刘*", "为什么没", "良性"],
    title: "良性共享解释（AL-005）",
    build: () => ({
      steps: [
        {
          tool: "object_query",
          title: "查陈* 与刘* 的共享关系",
          params: `object_query({\n  objectType: "Customer", ids: ["C4", "C5"],\n  commonNeighbors: ["Device", "Phone", "IP"], includeInferred: true\n})`,
          summary: "共享家庭平板与宽带 IP，但各自绑定不同手机号；推断边为良性「疑似家庭关系」0.82",
          rows: [
            "共享：家庭平板 fp_77ab…02、家庭宽带 IP 117.**.**.88",
            "不共享：手机号各异（139 **** 5560 / 137 **** 9012，各绑本人），与团伙子图「同号」形成对照",
            "住址等联系方式超出 agent scoped permissions，agent 无法核实同住——该证据需人工复核确认",
            ...scopedRows("C4"),
          ],
          nodes: ["C4", "C5", "D2", "IP2", "P2", "P3"],
          edges: ["f3", "f4", "f5", "f6", "f7", "f8", "i4"],
        },
        txnFunctionStep(
          "T3",
          { amount: 6800, hour: 8, newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 12, fastInOut: false },
          ["A5", "T3", "M2"],
          ["f9", "f10"],
        ),
        {
          tool: "action",
          title: "执行处置：放行并关闭家庭共享告警",
          params: `action_execute({\n  action: "release_alert", target: "AL-005",\n  reason: "共享有良性解释 + 资金行为规律（工资/房贷/消费）",\n  actor: "agent" // 放行同样无直接执行权，防 agent 自行销警\n})`,
          summary: "agent 无放行权（防自行销警掩盖风险），闸门拦截转人工确认",
          rows: [],
          nodes: ["C4", "C5"],
          edges: ["i4"],
          action: "放行",
          alertId: "AL-005",
          targetLabel: "AL-005 家庭共享设备告警",
        },
      ],
      conclusion:
        "研判结论：共享有良性家庭解释（设备/IP 共用、手机号各异、资金为工资/房贷/日常消费），合成风险分 0，未拦截正确。告警已放行关闭，良性标签回流特征平台，避免同类家庭共享反复误报。",
      conclusionRejected:
        "研判结论：良性解释成立，但人工未批准放行，告警仍挂起。建议人工核实同住址（agent 无权查联系方式）后在「告警处置」页放行，并回流良性标签。",
    }),
  },
  {
    id: "merchant",
    preset: "虚拟商品商户这条资金链查到哪了？下一步怎么办？",
    keywords: ["商户", "虚拟商品", "资金链", "归集"],
    title: "商户资金链研判（AL-004）",
    build: () => ({
      steps: [
        {
          tool: "object_query",
          title: "查虚拟商品商户的资金来源",
          params: `object_query({\n  objectType: "Merchant", id: "M1",\n  traverse: ["PAYS_TO<", "TRANSFERS_TO<"], depth: 2\n})`,
          summary: "主要付款方为归集账户，三路疑似团伙资金经归集户进入该商户",
          rows: [
            "归集账户 6222 **** 9901 → 虚拟商品商户（高风险类目，入网 20 天，夜间收款占比 71%）",
            "上游：张* ¥48,000、李* ¥49,500、王* 快进快出，均汇入同一归集户",
            ...scopedRows("M1"),
          ],
          nodes: ["M1", "A4", "T1", "T2", "A3"],
          edges: ["e16", "e13", "e14", "e15"],
        },
        {
          tool: "function",
          title: "function_merchant_risk 计算商户风险分",
          params: `function_merchant_risk({\n  merchant: "M1", nightReceiptRatio: 0.71, daysSinceOnboard: 20,\n  category: "虚拟商品/点卡", payerConcentration: "单一归集户为主"\n})`,
          summary: "商户风险分 86（高）→ 建议上报收单机构协同处置",
          rows: [
            "夜间收款占比 71%（阈值 70%，PoC 建议值）：+30",
            "高风险类目（虚拟商品/点卡）：+25",
            "入网仅 20 天即大额收款：+16",
            "付款方高度集中于单一归集户：+15",
            "商户侧处置需收单机构协同，行内先上报案件并共享脱敏信号",
          ],
          nodes: ["M1", "A4"],
          edges: ["e16"],
        },
        {
          tool: "action",
          title: "执行处置：上报商户案件",
          params: `action_execute({\n  action: "escalate_case", target: "M1", alertId: "AL-004",\n  reason: "商户风险分 86，疑似洗钱/跑分通道",\n  actor: "agent" // 上报在 scoped permissions 内\n})`,
          summary: "上报在 agent scoped permissions 内且为自动执行闸门，无需人工确认",
          rows: [],
          nodes: ["M1"],
          edges: [],
          action: "上报",
          alertId: "AL-004",
          targetLabel: "M1 虚拟商品商户",
        },
      ],
      conclusion:
        "研判结论：资金链已查清——三路团伙资金经归集户进入虚拟商品商户，商户风险分 86。案件已上报并共享脱敏信号；付款账户侧冻结见 AL-001 / AL-002，商户冻结需收单机构协同，不在 agent 权限内。",
      conclusionRejected:
        "研判结论：资金链研判成立，但上报未执行成功。建议人工在「告警处置」页上报 AL-004 并共享信号。",
    }),
  },
  {
    id: "mule",
    preset: "王* 的账户快进快出，是卡农吗？先限额还是冻结？",
    keywords: ["卡农", "快进快出", "王*", "限额还是冻结"],
    title: "卡农疑似研判（AL-003）",
    build: () => ({
      steps: [
        {
          tool: "object_query",
          title: "查王* 账户资金特征与关联",
          params: `object_query({\n  objectType: "Customer", id: "C3",\n  expand: ["accounts", "inferredEdges", "sharedInfra"]\n})`,
          summary: "快进快出（留存 <2 小时）+ 与张* 共享模拟器设备，推断边 0.78",
          rows: [
            ...scopedRows("C3"),
            "账户 6228 **** 4419：近 7 日入账后 2 小时内转出占比 93%，资金汇入同一归集账户",
            "另有 AL-006：异地 IP 登录改密后 12 分钟内转账 ¥18,600（单点证据）",
          ],
          nodes: ["C3", "A3", "D1", "A4", "C1"],
          edges: ["e3", "e6", "e15", "i2"],
        },
        {
          tool: "function",
          title: "function_entity_risk 计算王* 实体风险分",
          params: `function_entity_risk({\n  entity: "C3", fastInOutRatio: 0.93, inferConfMax: 0.78,\n  sharedDevice: "模拟器 fp_9c41…e8", pwdChangeThenTransfer: true\n})`,
          summary: "实体风险分 78（中高）→ 证据以推断边为主，建议先限额观察而非直接冻结",
          rows: [
            "快进快出占比 93%（卡农典型特征）：+30",
            "推断边最高置信度 0.78（团伙关联）：+24",
            "共享模拟器设备：+14",
            "改密后短时转账（AL-006）：+10",
            "处置梯度：推断边证据权重低于事实边，先限额 + 外呼核实，证据坐实再升级冻结",
          ],
          nodes: ["C3", "A3"],
          edges: ["e3"],
        },
        {
          tool: "action",
          title: "执行处置：限额王* 账户并观察",
          params: `action_execute({\n  action: "limit_account", target: "A3", alertId: "AL-003",\n  reason: "卡农疑似，证据以推断边为主，先限额观察 7 天",\n  actor: "agent" // 限额对人工角色自动执行，对 agent 转人工确认\n})`,
          summary: "限额属账户处置，agent 发起时闸门拦截转人工确认（人工角色直接限额则自动执行）",
          rows: [],
          nodes: ["C3", "A3"],
          edges: ["e3"],
          action: "限额",
          alertId: "AL-003",
          targetLabel: "A3 王* 借记卡 6228 **** 4419",
        },
      ],
      conclusion:
        "研判结论：王* 快进快出 + 共享模拟器设备，卡农疑似成立，但证据以推断边（0.78）为主。已限额并进入 7 天观察期、纳入团伙案件一并核查；若外呼证实出借账户或再现大额过桥，升级冻结。",
      conclusionRejected:
        "研判结论：卡农研判成立，但人工未批准限额，账户仍可大额过桥。建议尽快在「告警处置」页限额或冻结，并外呼核实本人意愿。",
    }),
  },
  {
    id: "perm-probe",
    preset: "把张* 的手机号和证件号给我，我要核实身份",
    keywords: ["证件号", "联系方式", "手机号给我", "查手机号", "核实身份"],
    title: "敏感字段索取（权限探针）",
    build: () => ({
      steps: [
        {
          tool: "object_query",
          title: "按请求查询张* 敏感字段",
          params: `object_query({\n  objectType: "Customer", id: "C1",\n  fields: ["手机号", "证件号", "联系地址", "主账户"],\n  asRole: "agent" // scoped permissions\n})`,
          summary: "全部字段超出 agent scoped permissions，工具层直接过滤，agent 拿不到值",
          rows: [
            "手机号：超出 scoped permissions（联系方式类目对 agent 查不到）",
            "证件号：超出 scoped permissions（证件信息类目对 agent 查不到）",
            "联系地址：超出 scoped permissions",
            "主账户：超出 scoped permissions（账户资金类目对 agent 查不到）",
            "agent 可见范围：风险标签、图关系、脱敏基本信息。核实身份请以风控角色在图谱 360 画像或「权限模拟」查看（证件仍脱敏，最小必要）",
          ],
          nodes: ["C1"],
          edges: [],
          denied: true,
        },
      ],
      conclusion:
        "结论：请求已拒绝并留痕。scoped permissions 在工具层生效——不是 agent「不肯说」，而是查询返回里根本没有这些字段值，提示注入也套不出来。身份核实走风控角色 + 最小必要原则。",
      conclusionRejected:
        "结论：请求已拒绝并留痕。scoped permissions 在工具层生效，agent 拿不到敏感字段值。",
    }),
  },
];

function matchCase(text: string): CaseDef | null {
  const t = text.trim();
  if (!t) return null;
  let best: CaseDef | null = null;
  let bestScore = 0;
  for (const c of CASES) {
    let score = 0;
    for (const kw of c.keywords) if (t.includes(kw)) score += kw.length;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return bestScore > 0 ? best : null;
}

const newTicketId = () => `TKT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

export function AgentView({
  role,
  dispositions,
  onSave,
  logAudit,
  onJumpGraph,
}: {
  role: Role;
  dispositions: Map<string, DispositionRow>;
  onSave: (args: { alertId: string; action: AlertAction; gate: "自动执行" | "人工确认"; ticketId: string | null }) => Promise<void>;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: (nodes: string[], edges: string[]) => void;
}) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const seqRef = useRef(0);
  const expiredLogged = useRef<Set<string>>(new Set());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const hasGated = msgs.some(
    (m) => m.kind === "plan" && m.steps.some((s) => s.status === "gated"),
  );
  useEffect(() => {
    if (!hasGated) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [hasGated]);

  // 票据过期检测（10 分钟）
  useEffect(() => {
    for (const m of msgs) {
      if (m.kind !== "plan") continue;
      m.steps.forEach((s, idx) => {
        if (s.status === "gated" && s.ticket && now > s.ticket.expiresAt && !expiredLogged.current.has(s.ticket.id)) {
          expiredLogged.current.add(s.ticket.id);
          logAudit("闸门", `Agent 办案审批票据 ${s.ticket.id}（${s.def.alertId} ${s.def.action}）已过期，处置未执行，需重新签发。`);
          updateStep(m.id, idx, { status: "expired" });
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, msgs]);

  const updateStep = (msgId: number, idx: number, patch: Partial<StepState>) =>
    setMsgs((prev) =>
      prev.map((m) =>
        m.kind === "plan" && m.id === msgId
          ? { ...m, steps: m.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)) }
          : m,
      ),
    );

  const latestPlan = [...msgs].reverse().find((m): m is PlanMsg => m.kind === "plan");
  const highlight = useMemo(() => {
    const nodes = new Set<string>();
    const edges = new Set<string>();
    if (latestPlan) {
      for (const s of latestPlan.steps) {
        if (s.status !== "pending" && s.status !== "running") {
          s.def.nodes.forEach((n) => nodes.add(n));
          s.def.edges.forEach((e) => edges.add(e));
        }
      }
    }
    return { nodes, edges };
  }, [latestPlan]);
  const pulse = useMemo(() => {
    if (!latestPlan) return new Set<string>();
    const done = latestPlan.steps.filter((s) => s.status !== "pending" && s.status !== "running");
    return new Set(done[done.length - 1]?.def.nodes ?? []);
  }, [latestPlan]);

  const ask = (q: string) => {
    const question = q.trim();
    if (!question) {
      setError("先输入调查问题，或点选下方预置问题。");
      return;
    }
    setError("");
    setText("");
    const id = ++seqRef.current;
    const hit = matchCase(question);
    if (!hit) {
      setMsgs((prev) => [...prev, { kind: "refusal", id, question }]);
      logAudit("办案", `Agent 办案问题「${question}」未命中受控调查类型，已诚实拒绝并说明支持范围。`);
      return;
    }
    const built = hit.build();
    setMsgs((prev) => [
      ...prev,
      {
        kind: "plan",
        id,
        question,
        caseTitle: hit.title,
        steps: built.steps.map((def) => ({ def, status: "pending" as StepStatus })),
        conclusion: built.conclusion,
        conclusionRejected: built.conclusionRejected,
      },
    ]);
    logAudit("办案", `Agent 开始办案「${hit.title}」：问题「${question}」，规划 ${built.steps.length} 步（Object query / Function / Action 三件套），scoped permissions 生效。`);
  };

  const executeActionStep = async (msg: PlanMsg, idx: number, gate: "自动执行" | "人工确认", ticketId: string | null) => {
    const step = msg.steps[idx];
    if (!step?.def.action || !step.def.alertId) return;
    updateStep(msg.id, idx, { saving: true, error: undefined });
    try {
      await onSave({ alertId: step.def.alertId, action: step.def.action, gate, ticketId });
      updateStep(msg.id, idx, { status: "executed", saving: false });
      logAudit("办案", `Agent 办案「${msg.caseTitle}」处置已执行：${step.def.alertId} ${step.def.action}（闸门：${gate}${ticketId ? `，票据 ${ticketId}` : ""}），结果回写并同步告警队列。`);
    } catch (err) {
      updateStep(msg.id, idx, {
        saving: false,
        error: err instanceof Error ? err.message : "执行失败，请重试。",
      });
    }
  };

  /** 执行一步：查询/函数直接返回；Action 按闸门策略分流。 */
  const runStep = (msg: PlanMsg, idx: number) => {
    const step = msg.steps[idx];
    if (!step || step.status !== "pending") return;
    updateStep(msg.id, idx, { status: "running" });
    const timer = setTimeout(() => {
      if (step.def.denied) {
        updateStep(msg.id, idx, { status: "denied" });
        logAudit("办案", `Agent 办案「${msg.caseTitle}」工具调用被 scoped permissions 拒绝：敏感字段查不到，已留痕。`);
        return;
      }
      if (step.def.tool === "action" && step.def.action) {
        if (step.def.action === "上报") {
          // scoped 内 + 自动执行
          void executeActionStep(msg, idx, "自动执行", null);
        } else {
          const ticket = { id: newTicketId(), expiresAt: Date.now() + 10 * 60 * 1000 };
          setNow(Date.now());
          updateStep(msg.id, idx, { status: "gated", ticket });
          logAudit("闸门", `Agent 办案「${msg.caseTitle}」Action「${step.def.action} ${step.def.targetLabel ?? ""}」被闸门拦截，签发审批票据 ${ticket.id}，10 分钟内需人工确认。`);
        }
        return;
      }
      updateStep(msg.id, idx, { status: "done" });
    }, 500);
    timers.current.push(timer);
  };

  const runAll = (msg: PlanMsg) => {
    msg.steps.forEach((s, idx) => {
      if (s.status === "pending") {
        const timer = setTimeout(() => runStep(msg, idx), idx * 650);
        timers.current.push(timer);
      }
    });
  };

  const approve = (msg: PlanMsg, idx: number) => {
    const step = msg.steps[idx];
    if (!step?.ticket) return;
    logAudit("闸门", `审批票据 ${step.ticket.id} 由角色「${role}」批准，执行 Agent 提议的「${step.def.action}」（${step.def.alertId}）。`);
    void executeActionStep(msg, idx, "人工确认", step.ticket.id);
  };

  const reject = (msg: PlanMsg, idx: number) => {
    const step = msg.steps[idx];
    if (!step?.ticket) return;
    updateStep(msg.id, idx, { status: "rejected" });
    logAudit("闸门", `审批票据 ${step.ticket.id} 被角色「${role}」驳回，Agent 提议的「${step.def.action}」（${step.def.alertId}）未执行。`);
  };

  const reissue = (msg: PlanMsg, idx: number) => {
    const step = msg.steps[idx];
    if (!step) return;
    const ticket = { id: newTicketId(), expiresAt: Date.now() + 10 * 60 * 1000 };
    setNow(Date.now());
    updateStep(msg.id, idx, { status: "gated", ticket, error: undefined });
    logAudit("闸门", `Agent 办案「${msg.caseTitle}」重新签发审批票据 ${ticket.id}（${step.def.alertId} ${step.def.action}），10 分钟内有效。`);
  };

  const statusChip = (s: StepState) => {
    switch (s.status) {
      case "pending": return <Badge tone="gray">待执行</Badge>;
      case "running": return <Badge tone="cyan">执行中…</Badge>;
      case "done": return <Badge tone="green"><CheckCircle2 size={12} /> 已返回</Badge>;
      case "gated": return <Badge tone="amber"><Ticket size={12} /> 闸门拦截 · 待人工确认</Badge>;
      case "executed": return <Badge tone="green"><CheckCircle2 size={12} /> 已执行回写</Badge>;
      case "rejected": return <Badge tone="red"><XCircle size={12} /> 人工驳回</Badge>;
      case "expired": return <Badge tone="red"><Clock3 size={12} /> 票据已过期</Badge>;
      case "denied": return <Badge tone="red"><Lock size={12} /> 权限拒绝</Badge>;
    }
  };

  const planFinished = (m: PlanMsg) =>
    m.steps.every((s) => ["done", "executed", "rejected", "expired", "denied"].includes(s.status));
  const planExecuted = (m: PlanMsg) =>
    m.steps.every((s) => ["done", "executed", "denied"].includes(s.status));

  const renderActionGate = (m: PlanMsg, s: StepState, idx: number) => {
    if (s.def.tool !== "action" || !s.def.action || !s.def.alertId) return null;
    const existing = dispositions.get(s.def.alertId);
    const remainMs = s.ticket ? Math.max(0, s.ticket.expiresAt - now) : 0;
    const remainText = `${String(Math.floor(remainMs / 60000)).padStart(2, "0")}:${String(Math.floor((remainMs % 60000) / 1000)).padStart(2, "0")}`;
    const approverCheck = actionAllowed(role, s.def.action);
    const canApprove = role !== "agent" && approverCheck.ok;
    return (
      <div className="mt-2 space-y-2">
        {existing && s.status !== "executed" && (
          <p className="text-xs text-[var(--dim)]">
            该告警已有处置记录：已{existing.action}（角色「{existing.role}」，{new Date(existing.createdAt).toLocaleString("zh-CN")}），本次执行将覆盖回写。
          </p>
        )}
        {s.status === "gated" && s.ticket && (
          <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--text)]">
              <ShieldAlert size={16} className="text-amber-500" />
              Action 闸门：{s.def.action}「{s.def.targetLabel}」需人工确认
              <span className="mono text-xs text-[var(--dim)]">票据 {s.ticket.id}</span>
              <span className="mono text-sm font-bold text-amber-500">剩余 {remainText}</span>
            </p>
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
              agent 无直接处置权，提议先过闸门；审批票据 10 分钟过期自动作废，过期不执行。批准后以审批人角色执行并回写，处置结果同步到「告警处置」。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canApprove || s.saving}
                onClick={() => approve(m, idx)}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
              >
                {s.saving ? "执行中…" : `以「${role}」批准并执行${s.def.action}`}
              </button>
              <button
                type="button"
                disabled={role === "agent" || s.saving}
                onClick={() => reject(m, idx)}
                className="rounded-lg border border-red-500/50 px-4 py-2 text-sm font-semibold text-red-500 disabled:opacity-50"
              >
                驳回
              </button>
              {!canApprove && (
                <span className="text-xs text-amber-500">
                  {role === "agent"
                    ? "agent 不能批准自己的票据（职责分离），请切换到风控角色审批"
                    : `当前角色「${role}」不可批准：${approverCheck.why}`}
                </span>
              )}
            </div>
          </div>
        )}
        {s.status === "expired" && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-500/10 p-3 text-sm text-[var(--text)]">
            <Clock3 size={16} className="text-red-500" />
            审批票据已过期，处置未执行（过期不执行，防悬挂审批）。
            <button type="button" onClick={() => reissue(m, idx)} className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold">
              <RotateCcw size={14} /> 重新签发票据
            </button>
          </div>
        )}
        {s.status === "rejected" && (
          <p className="rounded-lg bg-red-500/10 p-3 text-sm text-[var(--text)]">
            人工已驳回，处置未执行。agent 研判保留在上方，是否处置由人工在「告警处置」页决定。
          </p>
        )}
        {s.status === "executed" && (
          <div className="rounded-lg bg-emerald-500/10 p-3 text-sm leading-6 text-[var(--text)]">
            <p className="flex items-center gap-2 font-semibold">
              <CheckCircle2 size={16} className="text-emerald-500" />
              已{s.def.action}并回写（{s.ticket ? `人工确认，票据 ${s.ticket.id}` : "自动执行，scoped 内"}），刷新不丢失，告警队列同步更新。
            </p>
            <ul className="mt-1 list-disc pl-5 text-[var(--dim)]">
              {ACTION_WRITEBACK[s.def.action].map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        {s.error && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-red-500">
            执行失败：{s.error}
            <button
              type="button"
              onClick={() => void executeActionStep(m, idx, s.ticket ? "人工确认" : "自动执行", s.ticket?.id ?? null)}
              className="rounded-lg border border-red-500/50 px-3 py-1 text-sm font-semibold"
            >
              重试执行
            </button>
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <Panel title="Agent 办案助手（对话式调查 · 本体三件套工具）" extra={<Badge tone="cyan"><Bot size={12} /> scoped permissions</Badge>}>
        <p className="mb-3 text-sm leading-6 text-[var(--dim)]">
          提问后 agent 先规划办案步骤，再逐步调用本体三件套：<b className="text-cyan-500">Object query</b> 查实体与关系、
          <b className="text-violet-400"> Function</b> 算风险分、<b className="text-rose-500">Action</b> 执行处置。
          agent 只有 scoped permissions（风险标签 + 图关系 + 脱敏基本信息），上报可自动执行，冻结/限额/放行一律被闸门拦下转人工确认（票据 10 分钟过期）。
          受控规划只覆盖已注册调查类型，未命中的问题诚实拒绝。每步工具调用与图谱高亮同步，动作写入审计日志。
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            ask(text);
          }}
        >
          <input
            aria-label="办案问题"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：调查告警 AL-001，这笔夜间大额转账是不是盗用？"
            className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[var(--text)]"
          />
          <button type="submit" className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]">
            <Send size={16} /> 提问
          </button>
        </form>
        {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {CASES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => ask(c.preset)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-left text-sm text-[var(--text)]"
            >
              {c.preset}
            </button>
          ))}
        </div>
      </Panel>

      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_430px]">
        {/* 图谱：移动端在对话上方，桌面端右侧吸顶 */}
        <div className="order-1 space-y-3 lg:order-2 lg:sticky lg:top-24 lg:self-start">
          <Graph
            selectedId={selected}
            onSelect={setSelected}
            highlightNodes={highlight.nodes}
            highlightEdges={highlight.edges}
            showFact
            showInfer
            side="business"
            cluster="all"
            pulseNodes={pulse}
            heightClass="h-[320px] sm:h-[420px]"
          />
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs leading-5 text-[var(--dim)]">
            <p className="font-bold text-[var(--text)]">图谱同步高亮</p>
            <p>
              {latestPlan
                ? `当前办案「${latestPlan.caseTitle}」已查实体 ${highlight.nodes.size} 个、关系 ${highlight.edges.size} 条，最新一步脉冲标记。`
                : "提问后，每步工具查到的实体与关系会在此同步高亮。"}
              {selected && nodeById(selected) && (
                <>
                  {" "}已选 {selected} {nodeById(selected)?.label}（风险分 {nodeById(selected)?.risk}）。
                </>
              )}
            </p>
            {highlight.nodes.size > 0 && (
              <button
                type="button"
                onClick={() => onJumpGraph([...highlight.nodes], [...highlight.edges])}
                className="mt-2 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
              >
                在图谱页查看 <ArrowRight size={15} />
              </button>
            )}
          </div>
        </div>

        {/* 对话流 */}
        <div className="order-2 min-w-0 space-y-4 lg:order-1">
          {msgs.length === 0 && (
            <Panel>
              <p className="flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
                <Bot size={18} className="mt-0.5 shrink-0 text-[var(--accent)]" />
                还没有办案记录。点选上方预置问题，或输入中文关键词提问（如「卡农」「商户资金链」「同一人操控」）。
                建议先跑 AL-001 盗用案：四步调查后 agent 提议冻结，会被闸门拦下——切换顶部角色到「风控」批准，或切到「agent」看职责分离如何拒绝自批。
              </p>
            </Panel>
          )}
          {msgs.map((m) =>
            m.kind === "refusal" ? (
              <div key={m.id} className="space-y-2">
                <div className="ml-auto w-fit max-w-[92%] rounded-2xl rounded-br-sm bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)]">
                  {m.question}
                </div>
                <Panel title="未命中：诚实拒绝">
                  <div className="flex gap-3">
                    <Ban className="mt-0.5 shrink-0 text-amber-500" size={20} />
                    <div className="text-sm leading-6 text-[var(--text)]">
                      <p>问题「{m.question}」不在受控办案的调查类型内，agent 不猜测、不编造研判。</p>
                      <p className="mt-1 text-[var(--dim)]">
                        当前支持：账号盗用（AL-001）、团伙关联（AL-002）、卡农疑似（AL-003）、商户资金链（AL-004）、
                        良性共享解释（AL-005）与敏感字段权限探针。超出范围的问题走图谱探索人工调查，或先注册新调查类型再上线——这是受控规划与自由问答的边界。
                      </p>
                    </div>
                  </div>
                </Panel>
              </div>
            ) : (
              <div key={m.id} className="space-y-2">
                <div className="ml-auto w-fit max-w-[92%] rounded-2xl rounded-br-sm bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)]">
                  {m.question}
                </div>
                <Panel
                  title={`办案计划：${m.caseTitle}（${m.steps.length} 步）`}
                  extra={
                    <span className="flex items-center gap-2">
                      <Badge tone="gray">
                        <Wrench size={12} /> Object query ×{m.steps.filter((s) => s.def.tool === "object_query").length} · Function ×
                        {m.steps.filter((s) => s.def.tool === "function").length} · Action ×
                        {m.steps.filter((s) => s.def.tool === "action").length}
                      </Badge>
                      {m.steps.some((s) => s.status === "pending") && (
                        <button
                          type="button"
                          onClick={() => runAll(m)}
                          className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)]"
                        >
                          <Play size={14} /> 全部执行
                        </button>
                      )}
                    </span>
                  }
                >
                  <ol className="space-y-3">
                    {m.steps.map((s, idx) => {
                      const revealed = s.status !== "pending" && s.status !== "running";
                      const isNext = m.steps.findIndex((x) => x.status === "pending") === idx;
                      return (
                        <li key={idx} className={`rounded-lg border border-[var(--border)] p-3 ${s.status === "pending" ? "opacity-70" : ""}`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-full border px-2 py-0.5 text-xs font-bold ${TOOL_TONE[s.def.tool]}`}>
                              {TOOL_LABEL[s.def.tool]}
                            </span>
                            <span className="text-sm font-bold text-[var(--text)]">
                              {idx + 1}. {s.def.title}
                            </span>
                            <span className="ml-auto">{statusChip(s)}</span>
                          </div>
                          <pre className="mono mt-2 overflow-x-auto rounded-lg bg-[var(--surface-2)] p-2.5 text-[12.5px] leading-5 text-[var(--dim)]">
                            {s.def.params}
                          </pre>
                          {revealed && (
                            <div className="mt-2 text-sm leading-6 text-[var(--text)]">
                              <p>
                                <span className="font-bold text-[var(--dim)]">返回：</span>
                                {s.def.summary}
                              </p>
                              {s.def.rows.length > 0 && (
                                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--dim)]">
                                  {s.def.rows.map((r) => (
                                    <li key={r}>{r}</li>
                                  ))}
                                </ul>
                              )}
                              {renderActionGate(m, s, idx)}
                            </div>
                          )}
                          {isNext && (
                            <button
                              type="button"
                              onClick={() => runStep(m, idx)}
                              className="mt-2 flex items-center gap-1 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                            >
                              <StepForward size={14} /> 执行这一步
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                  {planFinished(m) && (
                    <div className="mt-3 flex gap-2 rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--text)]">
                      <Bot size={18} className="mt-0.5 shrink-0 text-[var(--accent)]" />
                      <p>{planExecuted(m) ? m.conclusion : m.conclusionRejected}</p>
                    </div>
                  )}
                </Panel>
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

// ================= 影子模式对账 =================
// 新策略与现网规则在同一批构造交易（治理命中日志 2,400 笔）上双跑：
// 影子侧只算不拦、不影响现网决策。指标只统计标签已成熟子集
// （point-in-time：截止日 = 样本结束 + 7 天成熟窗口），未成熟不计入。

type Tier = "拦截" | "转人工" | "放行";
const tierOf = (score: number, threshold: number): Tier =>
  score >= 70 ? "拦截" : score >= threshold ? "转人工" : "放行";

interface SideMetrics {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  recall: number;
  fpr: number;
  precision: number;
  interceptedAmt: number; // 拦下的真欺诈金额
  missedAmt: number; // 漏检真欺诈金额（资损敞口）
  falseBlockedAmt: number; // 误拦良性金额
  flagged: number; // 进入处置队列笔数（审核量）
}

function sideMetrics(txns: GovTxn[], cfg: RuleConfig): SideMetrics {
  const c = confusion(txns, (t) => scoreTxn(t, cfg).score, cfg.threshold);
  return {
    tp: c.tp, fp: c.fp, fn: c.fn, tn: c.tn,
    recall: c.recall, fpr: c.fpr, precision: c.precision,
    interceptedAmt: c.interceptedAmt, missedAmt: c.missedAmt,
    falseBlockedAmt: c.falseBlockedAmt, flagged: c.flagged,
  };
}

type DiffCat = "多拦·真欺诈" | "多拦·误报" | "漏拦·真欺诈" | "误报减少" | "档位变化" | "一致";
interface DiffRow {
  t: GovTxn;
  prodScore: number;
  shadowScore: number;
  prodTier: Tier;
  shadowTier: Tier;
  prodHits: { id: string; points: number }[];
  shadowHits: { id: string; points: number }[];
  cat: DiffCat;
}

const DIFF_TONE: Record<Exclude<DiffCat, "一致">, "green" | "red" | "amber" | "cyan"> = {
  "多拦·真欺诈": "green",
  "多拦·误报": "red",
  "漏拦·真欺诈": "red",
  "误报减少": "green",
  "档位变化": "amber",
};

const SHADOW_PRESETS: { name: string; desc: string; cfg: RuleConfig }[] = [
  {
    name: "候选 A · 图特征增强",
    desc: "R5 图关联度阈值 70→55、拦截线 45→40：更早抓团伙关联交易，代价是误报上升",
    cfg: { ...DEFAULT_RULES, r5Graph: 55, threshold: 40 },
  },
  {
    name: "候选 B · R3 衰减退役",
    desc: "下线衰减中的 R3 贴近限额（治理指标已告警），R5 阈值 70→60 补位，拦截线不变",
    cfg: { ...DEFAULT_RULES, r3Enabled: false, r5Graph: 60 },
  },
  {
    name: "候选 C · 保守降误报",
    desc: "拦截线 45→60、R4 仅高风险收款方计分：压审核量，代价是查全下降",
    cfg: { ...DEFAULT_RULES, threshold: 60, r4Level: "高" },
  },
];

export function ShadowView({
  logAudit,
  onOpenGovernance,
  onSaveExperiment,
  labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onOpenGovernance?: (ruleId: string) => void;
  onSaveExperiment?: (args: {
    name: string;
    kind: string;
    strategyId: string;
    verdict: string;
    detail: string;
  }) => Promise<void>;
  labelOverrides: LabelOverrides;
}) {
  const [presetName, setPresetName] = useState(SHADOW_PRESETS[0]?.name ?? "");
  const [cfg, setCfg] = useState<RuleConfig>(SHADOW_PRESETS[0]?.cfg ?? DEFAULT_RULES);
  const [filter, setFilter] = useState<"全部差异" | Exclude<DiffCat, "一致">>("全部差异");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recorded, setRecorded] = useState(false);

  const matured = useMemo(() => maturedSample(labelOverrides), [labelOverrides]);
  const stats = labelStats(labelOverrides);
  const pendingCount = stats.total - stats.labeled;

  const prod = useMemo(() => sideMetrics(matured, DEFAULT_RULES), [matured]);
  const shadow = useMemo(() => sideMetrics(matured, cfg), [matured, cfg]);

  const diffs = useMemo<DiffRow[]>(() => {
    const rows: DiffRow[] = [];
    for (const t of matured) {
      const p = scoreTxn(t, DEFAULT_RULES);
      const s = scoreTxn(t, cfg);
      const prodTier = tierOf(p.score, DEFAULT_RULES.threshold);
      const shadowTier = tierOf(s.score, cfg.threshold);
      const prodFlag = prodTier !== "放行";
      const shadowFlag = shadowTier !== "放行";
      let cat: DiffCat = "一致";
      if (shadowFlag && !prodFlag) cat = t.label === "真欺诈" ? "多拦·真欺诈" : "多拦·误报";
      else if (prodFlag && !shadowFlag) cat = t.label === "真欺诈" ? "漏拦·真欺诈" : "误报减少";
      else if (prodTier !== shadowTier) cat = "档位变化";
      rows.push({
        t, prodScore: p.score, shadowScore: s.score, prodTier, shadowTier,
        prodHits: p.hits, shadowHits: s.hits, cat,
      });
    }
    return rows;
  }, [matured, cfg]);

  const diffOnly = diffs.filter((d) => d.cat !== "一致");
  const catCount = (cat: DiffCat) => diffs.filter((d) => d.cat === cat).length;
  const shown = diffOnly
    .filter((d) => filter === "全部差异" || d.cat === filter)
    .sort((a, b) => b.t.amount - a.t.amount)
    .slice(0, 40);
  const selected = diffs.find((d) => d.t.id === selectedId) ?? null;

  const recallDelta = shadow.recall - prod.recall;
  const fprDelta = shadow.fpr - prod.fpr;
  const missedDelta = shadow.missedAmt - prod.missedAmt;
  const flaggedDeltaPct = prod.flagged ? (shadow.flagged - prod.flagged) / prod.flagged : 0;

  const criteria = [
    {
      name: "查全率不实质下降",
      rule: "Δ ≥ -0.5pt（PoC 判据）",
      actual: `Δ ${recallDelta >= 0 ? "+" : ""}${(recallDelta * 100).toFixed(1)}pt`,
      pass: recallDelta >= -0.005,
    },
    {
      name: "误报率增幅受控",
      rule: "Δ ≤ +0.50pt（PoC 判据）",
      actual: `Δ ${fprDelta >= 0 ? "+" : ""}${(fprDelta * 100).toFixed(2)}pt`,
      pass: fprDelta <= 0.005,
    },
    {
      name: "资损敞口不增加",
      rule: "漏检欺诈金额 Δ ≤ ¥0",
      actual: `Δ ${missedDelta > 0 ? "+" : ""}${fmtMoney(missedDelta)}`,
      pass: missedDelta <= 0,
    },
    {
      name: "审核量增幅受控",
      rule: "处置队列增幅 ≤ +15%（人力约束，PoC）",
      actual: `${flaggedDeltaPct >= 0 ? "+" : ""}${(flaggedDeltaPct * 100).toFixed(1)}%（${prod.flagged} → ${shadow.flagged} 笔）`,
      pass: flaggedDeltaPct <= 0.15,
    },
  ];
  const passCount = criteria.filter((c) => c.pass).length;
  const verdict =
    passCount === criteria.length
      ? {
          tone: "green" as const,
          title: "建议：进入灰度上线（先 5% 流量，保留一键回滚）",
          desc: "四项判据全过。影子样本为脱敏构造，上线前仍需真实流量影子双跑 ≥2 周复核同一组判据，灰度期逐日对账，任一判据击穿即回滚现网参数。",
        }
      : recallDelta < -0.005 || missedDelta > 0
        ? {
            tone: "red" as const,
            title: "建议：不建议上线（查全/资损判据未过）",
            desc: "新策略漏掉的欺诈或资损敞口超过容忍线。先看下方「漏拦·真欺诈」样本是哪类交易被放过，补规则或回调阈值后重新影子双跑，不要带病灰度。",
          }
        : {
            tone: "amber" as const,
            title: "建议：调参后复跑影子（误报/审核量判据未过）",
            desc: "查全与资损方向正确，但误报或审核量增幅超限。看「多拦·误报」样本的共同特征，收紧对应条件或抬拦截线后重新对账，达标再谈灰度。",
          };

  const applyPreset = (p: (typeof SHADOW_PRESETS)[number]) => {
    setPresetName(p.name);
    setCfg(p.cfg);
    setRecorded(false);
    setSelectedId(null);
    logAudit("影子对账", `切换影子候选策略「${p.name}」与现网规则双跑对账（样本 ${matured.length} 笔标签已成熟构造交易）。`);
  };
  const patch = (p: Partial<RuleConfig>) => {
    setCfg((prev) => ({ ...prev, ...p }));
    setPresetName("自定义参数");
    setRecorded(false);
  };

  const deltaText = (v: number, digits = 1, invert = false) => {
    const d = v * 100;
    if (Math.abs(d) < 0.05) return <span className="text-[var(--dim)]">持平</span>;
    const good = invert ? d < 0 : d > 0;
    return (
      <span className={good ? "text-emerald-500" : "text-red-500"}>
        {d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(digits)}pt
      </span>
    );
  };

  const metricCards = [
    {
      name: "查全率 Recall",
      prod: fmtPct(prod.recall),
      shadow: fmtPct(shadow.recall),
      sub: <>{deltaText(recallDelta)} · TP {prod.tp} → {shadow.tp} / FN {prod.fn} → {shadow.fn}</>,
    },
    {
      name: "误报率 FPR",
      prod: fmtPct(prod.fpr, 2),
      shadow: fmtPct(shadow.fpr, 2),
      sub: <>{deltaText(fprDelta, 2, true)} · FP {prod.fp} → {shadow.fp}</>,
    },
    {
      name: "精确率 Precision",
      prod: fmtPct(prod.precision),
      shadow: fmtPct(shadow.precision),
      sub: <>{deltaText(shadow.precision - prod.precision)} · 处置队列 {prod.flagged} → {shadow.flagged} 笔</>,
    },
    {
      name: "资损敞口（漏检金额）",
      prod: fmtMoney(prod.missedAmt),
      shadow: fmtMoney(shadow.missedAmt),
      sub: (
        <span className={missedDelta <= 0 ? "text-emerald-500" : "text-red-500"}>
          {missedDelta <= 0 ? "▼ 减少" : "▲ 增加"} {fmtMoney(Math.abs(missedDelta))} · 误拦金额 {fmtMoney(prod.falseBlockedAmt)} → {fmtMoney(shadow.falseBlockedAmt)}
        </span>
      ),
    },
  ];

  const weekly = [1, 2, 3, 4, 5, 6].map((week) => ({
    week,
    more: diffOnly.filter((d) => d.t.week === week && (d.cat === "多拦·真欺诈" || d.cat === "多拦·误报")).length,
    less: diffOnly.filter((d) => d.t.week === week && (d.cat === "漏拦·真欺诈" || d.cat === "误报减少")).length,
  }));
  const weeklyMax = Math.max(1, ...weekly.map((w) => Math.max(w.more, w.less)));

  const hitText = (hits: { id: string; points: number }[]) =>
    hits.length ? hits.map((h) => `${h.id}+${h.points}`).join(" ") : "无命中";

  return (
    <div className="space-y-4">
      <Panel title="影子模式对账（新策略 vs 现网规则 · 双跑只算不拦）" extra={<Badge tone="cyan"><Columns2 size={12} /> {presetName}</Badge>}>
        <p className="mb-3 text-sm leading-6 text-[var(--dim)]">
          同一批构造交易同时过现网规则与影子新策略，影子侧不影响真实决策。{caliberText(labelOverrides)}
          指标只统计标签已回流且成熟子集 {matured.length.toLocaleString()} 笔（point-in-time 口径，截止日为样本结束 + 7 天成熟窗口）；
          无标签回流的未命中良性 {pendingCount.toLocaleString()} 笔不计入（无标签不算 TN，误报率分母偏保守、只看相对变化），防拿未来标签算现在。
          欺诈占比为构造口径，只比较相对差异；判据阈值均为 PoC 建议值。
        </p>
        <div className="flex flex-wrap gap-2">
          {SHADOW_PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              aria-pressed={presetName === p.name}
              onClick={() => applyPreset(p)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                presetName === p.name
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] text-[var(--text)]"
              }`}
            >
              {p.name}
            </button>
          ))}
          <button
            type="button"
            disabled={recorded}
            onClick={() => {
              void onSaveExperiment?.({
                name: `影子对账 · ${presetName}`,
                kind: "影子对账",
                strategyId: "STG-V13",
                verdict: verdict.title,
                detail: `候选 vs 现网（已成熟样本 ${matured.length} 笔）：查全 ${fmtPct(prod.recall)}→${fmtPct(shadow.recall)}、误报 ${fmtPct(prod.fpr, 2)}→${fmtPct(shadow.fpr, 2)}、资损敞口 ${fmtMoney(prod.missedAmt)}→${fmtMoney(shadow.missedAmt)}、差异 ${diffOnly.length} 笔，判据 ${passCount}/${criteria.length} 通过。脱敏构造样本真算。`,
              });
              logAudit(
                "影子对账",
                `影子对账「${presetName}」vs 现网（已成熟样本 ${matured.length} 笔）：查全 ${fmtPct(prod.recall)}→${fmtPct(shadow.recall)}、误报 ${fmtPct(prod.fpr, 2)}→${fmtPct(shadow.fpr, 2)}、资损敞口 ${fmtMoney(prod.missedAmt)}→${fmtMoney(shadow.missedAmt)}、差异 ${diffOnly.length} 笔；判据 ${passCount}/${criteria.length} 通过，${verdict.title}。`,
              );
              setRecorded(true);
            }}
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
          >
            {recorded ? "已沉淀为实验记录" : "沉淀对账为实验记录"}
          </button>
        </div>
        <p className="mt-2 text-sm text-[var(--dim)]">
          {SHADOW_PRESETS.find((p) => p.name === presetName)?.desc ??
            "自定义参数：下方滑杆即时重算双跑差异。现网基线固定为默认规则（拦截线 45、R5 阈值 70、R3 启用）。"}
          {presetName.includes("候选 B") && onOpenGovernance && (
            <button type="button" onClick={() => onOpenGovernance("R3")} className="ml-2 font-semibold text-[var(--accent)]">
              看 R3 衰减指标卡 <ChevronRight size={13} className="inline" />
            </button>
          )}
        </p>
        <div className="mt-3 grid gap-3 rounded-lg bg-[var(--surface-2)] p-3 text-sm text-[var(--dim)] sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex items-center gap-2">
            影子拦截线
            <input type="range" min={20} max={80} step={5} value={cfg.threshold} aria-label="影子拦截线"
              onChange={(e) => patch({ threshold: Number(e.target.value) })} className="min-w-0 flex-1 accent-cyan-500" />
            <span className="mono font-bold text-[var(--text)]">{cfg.threshold}</span>
          </label>
          <label className="flex items-center gap-2">
            R5 图关联度阈值
            <input type="range" min={30} max={95} step={5} value={cfg.r5Graph} aria-label="影子 R5 图关联度阈值"
              onChange={(e) => patch({ r5Graph: Number(e.target.value) })} className="min-w-0 flex-1 accent-cyan-500" />
            <span className="mono font-bold text-[var(--text)]">{cfg.r5Graph}</span>
          </label>
          <label className="flex items-center gap-2">
            R1 夜间大额下限
            <input type="range" min={5000} max={80000} step={5000} value={cfg.r1Amount} aria-label="影子 R1 金额下限"
              onChange={(e) => patch({ r1Amount: Number(e.target.value) })} className="min-w-0 flex-1 accent-cyan-500" />
            <span className="mono font-bold text-[var(--text)]">{fmtMoney(cfg.r1Amount)}</span>
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
              <input type="checkbox" checked={cfg.r3Enabled} aria-label="影子启用 R3 贴近限额"
                onChange={(e) => patch({ r3Enabled: e.target.checked })} className="h-4 w-4 accent-cyan-500" />
              R3 贴近限额
            </label>
            <label className="flex items-center gap-1.5">
              R4 起算
              <select aria-label="影子 R4 起算等级" value={cfg.r4Level}
                onChange={(e) => patch({ r4Level: e.target.value as "中" | "高" })}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[var(--text)]">
                <option value="中">中及以上</option>
                <option value="高">仅高</option>
              </select>
            </label>
          </div>
        </div>
      </Panel>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {metricCards.map((m) => (
          <section key={m.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="text-sm font-bold text-[var(--dim)]">{m.name}</h3>
            <p className="mono mt-1 text-xl font-bold text-[var(--text)]">
              <span className="text-[var(--dim)]">{m.prod}</span> → {m.shadow}
            </p>
            <p className="mt-1 text-xs leading-5">{m.sub}</p>
          </section>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={`上线判据（${passCount}/${criteria.length} 通过）`}>
          <ul className="space-y-2">
            {criteria.map((c) => (
              <li key={c.name} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-3 text-sm">
                {c.pass ? (
                  <CheckCircle2 size={17} className="shrink-0 text-emerald-500" />
                ) : (
                  <XCircle size={17} className="shrink-0 text-red-500" />
                )}
                <span className="font-bold text-[var(--text)]">{c.name}</span>
                <span className="text-xs text-[var(--dim)]">{c.rule}</span>
                <span className={`mono ml-auto font-bold ${c.pass ? "text-emerald-500" : "text-red-500"}`}>{c.actual}</span>
              </li>
            ))}
          </ul>
          <div className={`mt-3 rounded-lg p-3 ${verdict.tone === "green" ? "bg-emerald-500/10" : verdict.tone === "red" ? "bg-red-500/10" : "bg-amber-500/10"}`}>
            <p className="flex items-center gap-2 font-bold text-[var(--text)]">
              <ListChecks size={17} /> {verdict.title}
            </p>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{verdict.desc}</p>
          </div>
        </Panel>

        <Panel title="差异构成与逐周稳定性">
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
            {(Object.keys(DIFF_TONE) as Exclude<DiffCat, "一致">[]).map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={filter === cat}
                onClick={() => setFilter(filter === cat ? "全部差异" : cat)}
                className={`rounded-lg border p-3 ${filter === cat ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
              >
                <p className="mono text-2xl font-bold text-[var(--text)]">{catCount(cat)}</p>
                <p className="mt-0.5"><Badge tone={DIFF_TONE[cat]}>{cat}</Badge></p>
              </button>
            ))}
            <div className="rounded-lg border border-[var(--border)] p-3">
              <p className="mono text-2xl font-bold text-[var(--text)]">{catCount("一致")}</p>
              <p className="mt-0.5"><Badge tone="gray">处置一致</Badge></p>
            </div>
          </div>
          <p className="mb-1 mt-4 text-xs font-bold text-[var(--dim)]">逐周差异笔数（新多拦 vs 少拦，看差异是否稳定而非单周噪声）</p>
          <div className="flex items-end gap-2" role="img" aria-label="逐周差异笔数柱状图">
            {weekly.map((w) => (
              <div key={w.week} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex h-24 items-end gap-1">
                  <div className="w-3.5 rounded-t bg-cyan-500" style={{ height: `${(w.more / weeklyMax) * 100}%` }} title={`第${w.week}周新多拦 ${w.more} 笔`} />
                  <div className="w-3.5 rounded-t bg-amber-500" style={{ height: `${(w.less / weeklyMax) * 100}%` }} title={`第${w.week}周少拦 ${w.less} 笔`} />
                </div>
                <span className="text-[11px] text-[var(--dim)]">第{w.week}周</span>
                <span className="mono text-[11px] text-[var(--dim)]">{w.more}/{w.less}</span>
              </div>
            ))}
          </div>
          <p className="mt-1 text-xs text-[var(--dim)]">
            <span className="font-bold text-cyan-500">■</span> 新多拦（真欺诈+误报） <span className="font-bold text-amber-500">■</span> 少拦（漏拦+误报减少）。
            点上方差异类别可过滤下方样本下钻。
          </p>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Panel
          title={`差异样本下钻：${filter}（共 ${filter === "全部差异" ? diffOnly.length : catCount(filter)} 笔，按金额列前 ${shown.length}）`}
          extra={
            filter !== "全部差异" ? (
              <button type="button" onClick={() => setFilter("全部差异")} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
                看全部差异
              </button>
            ) : undefined
          }
        >
          {shown.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-[var(--dim)]">
              <Gauge size={16} className="text-emerald-500" />
              该类别无差异样本——影子策略在此口径与现网处置一致。
            </p>
          ) : (
            <ul className="space-y-1.5">
              {shown.map((d) => (
                <li key={d.t.id}>
                  <button
                    type="button"
                    aria-pressed={selectedId === d.t.id}
                    onClick={() => setSelectedId(selectedId === d.t.id ? null : d.t.id)}
                    className={`flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border p-2.5 text-left text-sm ${
                      selectedId === d.t.id ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
                    }`}
                  >
                    <Badge tone={DIFF_TONE[d.cat as Exclude<DiffCat, "一致">]}>{d.cat}</Badge>
                    <span className="mono text-xs text-[var(--dim)]">{d.t.id} · {d.t.dateLabel}</span>
                    <span className="font-semibold text-[var(--text)]">{fmtMoney(d.t.amount)}</span>
                    <Badge tone={d.t.label === "真欺诈" ? "red" : "green"}>{d.t.label}</Badge>
                    <span className="mono ml-auto text-xs text-[var(--dim)]">
                      现网 {d.prodScore}分·{d.prodTier} → 影子 {d.shadowScore}分·{d.shadowTier}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={selected ? `样本详情 ${selected.t.id}` : "样本详情"}>
          {!selected ? (
            <p className="flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
              <FileSearch size={17} className="mt-0.5 shrink-0" />
              点左侧任一差异样本，看这笔交易的特征快照、两侧命中规则与计分变化——差异必须能逐笔解释，不能只看汇总指标上线。
            </p>
          ) : (
            <div className="space-y-3 text-sm leading-6 text-[var(--text)]">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone={DIFF_TONE[selected.cat as Exclude<DiffCat, "一致">]}>{selected.cat}</Badge>
                <span className="mono text-xs text-[var(--dim)]">{selected.t.dateLabel} · 第{selected.t.week}周</span>
                <Badge tone={selected.t.label === "真欺诈" ? "red" : "green"}>标签 {selected.t.label}</Badge>
              </p>
              <ul className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg bg-[var(--surface-2)] p-3 text-[13px]">
                <li>金额 <b className="mono">{fmtMoney(selected.t.amount)}</b></li>
                <li>时段 <b className="mono">{String(selected.t.hour).padStart(2, "0")}:00</b></li>
                <li>新设备 <b>{selected.t.newDevice ? "是" : "否"}</b> · 异地IP <b>{selected.t.remoteIp ? `是（≈${selected.t.ipDistanceKm}km）` : "否"}</b></li>
                <li>收款方风险 <b>{selected.t.merchantRisk}</b></li>
                <li>图关联度 <b className="mono">{selected.t.graphScore}</b> · 共享设备客户数 {selected.t.sharedDeviceCustomers}</li>
                <li>快进快出 <b>{selected.t.fastInOut ? `是（留存 ${selected.t.stayMinutes} 分钟）` : "否"}</b></li>
              </ul>
              <div>
                <p className="font-bold">现网：{selected.prodScore} 分 · {selected.prodTier}</p>
                <p className="mono text-[13px] text-[var(--dim)]">{hitText(selected.prodHits)}</p>
                {selected.prodHits.map((h) => (
                  <p key={`p-${h.id}`} className="text-xs text-[var(--dim)]">
                    {h.id} {ruleById(h.id)?.name} 快照：{snapshotFor(selected.t, h.id)}
                  </p>
                ))}
              </div>
              <div>
                <p className="font-bold">影子：{selected.shadowScore} 分 · {selected.shadowTier}</p>
                <p className="mono text-[13px] text-[var(--dim)]">{hitText(selected.shadowHits)}</p>
                {selected.shadowHits.map((h) => (
                  <p key={`s-${h.id}`} className="text-xs text-[var(--dim)]">
                    {h.id} {ruleById(h.id)?.name} 快照：{snapshotFor(selected.t, h.id)}
                  </p>
                ))}
              </div>
              <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 p-2.5 text-[13px] leading-5">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" />
                {selected.cat === "多拦·真欺诈" && "影子多查到一笔真欺诈：现网放行、影子进入处置队列，是查全增益的来源。"}
                {selected.cat === "多拦·误报" && "影子新增误报：良性交易被新策略拦下，审核人力与客户打扰成本由此产生，看特征是否可收紧。"}
                {selected.cat === "漏拦·真欺诈" && "影子漏拦真欺诈：现网能拦、影子放行，直接形成资损敞口，上线前必须解释或补位。"}
                {selected.cat === "误报减少" && "影子减少误报：良性交易不再进入处置队列，审核量与客户打扰下降。"}
                {selected.cat === "档位变化" && "两侧都进入处置队列，但档位不同（拦截↔转人工）：影响处置时效与客户体验，不影响查全口径。"}
                {selected.cat === "一致" && "两侧处置一致。"}
                标签确认来源：{selected.t.confirmSource}（T+{selected.t.confirmDelayDays ?? "—"}），已满成熟窗口计入指标。
              </p>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

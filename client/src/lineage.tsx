import { useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, GitBranch, Network, Search, ShieldAlert } from "lucide-react";
import { Badge, Panel } from "./views";
import {
  FEATURES,
  MODELS,
  RULES,
  featureById,
  fmtPct,
  modelById,
  modelsUsingFeature,
  ruleById,
  rulesUsingFeature,
  type JumpGraphFn,
} from "./governance";
import { canonicalRuleMetrics, type LabelOverrides } from "./metrics";

// 数据血缘：五类业务系统字段 → 本体实体属性 → 特征 → 规则/模型 → 决策处置
// 全链路。字段与映射为脱敏构造样例（字段名/口径为演示口径）；特征→规则/模型
// 边与治理本体同源真算，上下游与影响分析由血缘图可达性真算。

type Layer = 0 | 1 | 2 | 3 | 4;
const LAYER_LABEL = ["业务系统字段", "本体实体属性", "特征", "规则 / 模型", "决策处置"] as const;
const LAYER_COLOR = ["#38bdf8", "#a78bfa", "#2dd4bf", "#fb7185", "#fbbf24"] as const;
const SYSTEMS = ["手机银行", "企业网银", "企业掌银", "柜面", "司库"] as const;
type SystemName = (typeof SYSTEMS)[number];

interface LineageNode {
  id: string;
  layer: Layer;
  label: string;
  sub: string;
  system?: SystemName;
  detail: string;
  sensitivity?: "高" | "中" | "低";
}

const FIELD_NODES: LineageNode[] = [
  { id: "fld-mb-amount", layer: 0, system: "手机银行", label: "txn_amount", sub: "手机银行 · 交易金额", sensitivity: "中", detail: "手机银行转账金额（元），实时入决策链。" },
  { id: "fld-mb-time", layer: 0, system: "手机银行", label: "txn_time", sub: "手机银行 · 交易时间", sensitivity: "低", detail: "手机银行交易发起时间戳，夜间窗口判定来源。" },
  { id: "fld-mb-device", layer: 0, system: "手机银行", label: "device_fingerprint", sub: "手机银行 · 设备指纹", sensitivity: "高", detail: "登录设备指纹（SDK 采集），新设备与共享设备识别来源。" },
  { id: "fld-mb-ip", layer: 0, system: "手机银行", label: "login_ip", sub: "手机银行 · 登录IP", sensitivity: "中", detail: "登录出口 IP，异地距离计算来源。" },
  { id: "fld-mb-payee", layer: 0, system: "手机银行", label: "payee_account", sub: "手机银行 · 收款账号", sensitivity: "高", detail: "收款账号，收款方风险分级与资金链追踪来源。" },
  { id: "fld-eb-amount", layer: 0, system: "企业网银", label: "corp_txn_amount", sub: "企业网银 · 企业交易金额", sensitivity: "中", detail: "企业网银付款金额，大额与贴近限额判定来源。" },
  { id: "fld-eb-approver", layer: 0, system: "企业网银", label: "approver_id", sub: "企业网银 · 审批人", sensitivity: "高", detail: "企业付款审批人标识，内部欺诈与越权审批信号来源（样例）。" },
  { id: "fld-em-device", layer: 0, system: "企业掌银", label: "approver_device", sub: "企业掌银 · 审批设备", sensitivity: "高", detail: "企业掌银审批设备指纹，与网银审批人交叉核验。" },
  { id: "fld-em-ip", layer: 0, system: "企业掌银", label: "approver_ip", sub: "企业掌银 · 审批IP", sensitivity: "中", detail: "企业掌银审批出口 IP，异地审批信号来源。" },
  { id: "fld-counter-idcard", layer: 0, system: "柜面", label: "id_card_no", sub: "柜面 · 证件号", sensitivity: "高", detail: "柜面开户/核身证件号，客户实体对齐主键来源（脱敏存储）。" },
  { id: "fld-counter-account", layer: 0, system: "柜面", label: "account_no", sub: "柜面 · 账号", sensitivity: "高", detail: "柜面开立账号，账户实体与资金留存计算来源。" },
  { id: "fld-counter-phone", layer: 0, system: "柜面", label: "mobile_no", sub: "柜面 · 预留手机号", sensitivity: "高", detail: "开户预留手机号，绑定关系与共享手机号识别来源。" },
  { id: "fld-treasury-amount", layer: 0, system: "司库", label: "treasury_payment_amount", sub: "司库 · 司库付款金额", sensitivity: "中", detail: "司库对外付款金额，大额资金监测来源。" },
  { id: "fld-treasury-counterparty", layer: 0, system: "司库", label: "counterparty_account", sub: "司库 · 交易对手账号", sensitivity: "高", detail: "司库交易对手账号，高风险商户往来与归集识别来源。" },
  { id: "fld-treasury-valuedate", layer: 0, system: "司库", label: "value_date", sub: "司库 · 起息日", sensitivity: "低", detail: "司库付款起息日，资金留存时长计算的时间锚点。" },
];

const ATTR_NODES: LineageNode[] = [
  { id: "attr-txn-amount", layer: 1, label: "交易.金额", sub: "本体属性 · Transaction.amount", detail: "五系统金额字段统一口径（元）后写入交易实体。" },
  { id: "attr-txn-time", layer: 1, label: "交易.时间", sub: "本体属性 · Transaction.time", detail: "交易时间统一时区与格式后写入交易实体。" },
  { id: "attr-device-fp", layer: 1, label: "设备.指纹", sub: "本体属性 · Device.fingerprint", detail: "设备指纹归一后写入设备实体，共享关系由此建边。" },
  { id: "attr-ip-addr", layer: 1, label: "IP.地址", sub: "本体属性 · IP.address", detail: "登录/审批 IP 写入 IP 实体，归属地由外部 IP 库补齐（构造口径）。" },
  { id: "attr-account-no", layer: 1, label: "账户.账号", sub: "本体属性 · Account.number", detail: "账号写入账户实体，收款方与归集户识别来源。" },
  { id: "attr-customer-id", layer: 1, label: "客户.证件号", sub: "本体属性 · Customer.idCard", detail: "证件号脱敏后写入客户实体，实体对齐强键（只建推断边不合并）。" },
  { id: "attr-phone-no", layer: 1, label: "手机号.号码", sub: "本体属性 · Phone.number", detail: "预留手机号写入手机号实体，绑定边由此生成。" },
  { id: "attr-merchant-risk", layer: 1, label: "商户.风险等级", sub: "本体属性 · Merchant.riskLevel", detail: "收款方/交易对手经类目与历史处置分级后写入商户实体。" },
  { id: "attr-account-flow", layer: 1, label: "账户.资金流水", sub: "本体属性 · Account.flow", detail: "入账/转出流水聚合写入账户实体，留存与入出比来源。" },
];

const DECISION_NODES: LineageNode[] = [
  { id: "dec-score", layer: 4, label: "合成风险分", sub: "决策 · 规则计分+模型分合成", detail: "规则计分、图特征、模型分按策略权重合成（策略 v12）。" },
  { id: "dec-route", layer: 4, label: "分流处置", sub: "决策 · 拦截/转人工/限额/验证码/放行", detail: "按阈值套分流，冻结/上报走人工确认闸门（票据 10 分钟过期）。" },
  { id: "dec-alert", layer: 4, label: "告警工单", sub: "决策 · 告警队列与处置回写", detail: "告警生成、处置结论回写核心与案件系统。" },
  { id: "dec-label", layer: 4, label: "标签确认回流", sub: "决策 · 真欺诈/误报标签", detail: "处置结论与调查员标注回流为标签实体，驱动规则/模型指标重算。" },
];

const FEATURE_NODES: LineageNode[] = FEATURES.map((f) => ({
  id: `feat-${f.id}`,
  layer: 2 as Layer,
  label: `${f.id} ${f.short}`,
  sub: `特征 · ${f.name}`,
  detail: `${f.definition}（来源：${f.source}，窗口：${f.window}，取数延迟 ${f.latencyMs}ms 样例测量值）`,
}));

const RULE_MODEL_NODES: LineageNode[] = [
  ...RULES.map((r): LineageNode => ({
    id: `rule-${r.id}`,
    layer: 3,
    label: `${r.id} ${r.name}`,
    sub: `规则 · ${r.version}`,
    detail: `条件：${r.condition}，计分 ${r.pointsText}，${r.status}。`,
  })),
  ...MODELS.map((m): LineageNode => ({
    id: `model-${m.id}`,
    layer: 3,
    label: m.name,
    sub: `模型 · ${m.status}`,
    detail: `${m.family} ${m.version}，处置参考线 ≥${m.threshold}，${m.onlineSince}。`,
  })),
];

export const LINEAGE_NODES: LineageNode[] = [
  ...FIELD_NODES,
  ...ATTR_NODES,
  ...FEATURE_NODES,
  ...RULE_MODEL_NODES,
  ...DECISION_NODES,
];

// 血缘边：字段→属性、属性→特征为构造映射；特征→规则/模型与治理本体同源；
// 规则/模型→决策为策略合成关系。
const FIELD_TO_ATTR: [string, string][] = [
  ["fld-mb-amount", "attr-txn-amount"],
  ["fld-eb-amount", "attr-txn-amount"],
  ["fld-treasury-amount", "attr-txn-amount"],
  ["fld-mb-time", "attr-txn-time"],
  ["fld-treasury-valuedate", "attr-txn-time"],
  ["fld-mb-device", "attr-device-fp"],
  ["fld-em-device", "attr-device-fp"],
  ["fld-mb-ip", "attr-ip-addr"],
  ["fld-em-ip", "attr-ip-addr"],
  ["fld-mb-payee", "attr-account-no"],
  ["fld-counter-account", "attr-account-no"],
  ["fld-treasury-counterparty", "attr-account-no"],
  ["fld-counter-idcard", "attr-customer-id"],
  ["fld-eb-approver", "attr-customer-id"],
  ["fld-counter-phone", "attr-phone-no"],
  ["fld-mb-payee", "attr-merchant-risk"],
  ["fld-treasury-counterparty", "attr-merchant-risk"],
  ["fld-counter-account", "attr-account-flow"],
  ["fld-mb-amount", "attr-account-flow"],
  ["fld-treasury-amount", "attr-account-flow"],
];

const ATTR_TO_FEATURE: [string, string][] = [
  ["attr-txn-time", "feat-F1"],
  ["attr-txn-amount", "feat-F2"],
  ["attr-device-fp", "feat-F3"],
  ["attr-ip-addr", "feat-F4"],
  ["attr-txn-amount", "feat-F5"],
  ["attr-merchant-risk", "feat-F6"],
  ["attr-account-flow", "feat-F7"],
  ["attr-device-fp", "feat-F8"],
  ["attr-phone-no", "feat-F8"],
  ["attr-customer-id", "feat-F8"],
  ["attr-device-fp", "feat-F9"],
  ["attr-customer-id", "feat-F10"],
  ["attr-phone-no", "feat-F10"],
  ["attr-account-flow", "feat-F11"],
  ["attr-account-flow", "feat-F12"],
  ["attr-txn-amount", "feat-F12"],
];

export const LINEAGE_EDGES: [string, string][] = [
  ...FIELD_TO_ATTR,
  ...ATTR_TO_FEATURE,
  ...FEATURES.flatMap((f) => [
    ...rulesUsingFeature(f.id).map((r): [string, string] => [`feat-${f.id}`, `rule-${r.id}`]),
    ...modelsUsingFeature(f.id).map((m): [string, string] => [`feat-${f.id}`, `model-${m.id}`]),
  ]),
  ...RULES.map((r): [string, string] => [`rule-${r.id}`, "dec-score"]),
  ...MODELS.map((m): [string, string] => [`model-${m.id}`, "dec-score"]),
  ["dec-score", "dec-route"],
  ["dec-route", "dec-alert"],
  ["dec-alert", "dec-label"],
];

const nodeById = new Map(LINEAGE_NODES.map((n) => [n.id, n]));
const DOWN = new Map<string, string[]>();
const UP = new Map<string, string[]>();
for (const [a, b] of LINEAGE_EDGES) {
  DOWN.set(a, [...(DOWN.get(a) ?? []), b]);
  UP.set(b, [...(UP.get(b) ?? []), a]);
}

function reachable(start: string, adj: Map<string, string[]>): Set<string> {
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift() ?? "";
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

const COL_X = [110, 330, 540, 760, 970];
const ROW_H = 46;

function layoutNodes(): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  for (let layer = 0 as Layer; layer <= 4; layer = (layer + 1) as Layer) {
    const list = LINEAGE_NODES.filter((n) => n.layer === layer);
    const totalH = list.length * ROW_H;
    list.forEach((n, i) => {
      pos.set(n.id, { x: COL_X[layer] ?? 0, y: 60 + (760 - totalH) / 2 + i * ROW_H });
    });
  }
  return pos;
}
const POS = layoutNodes();

type ChangeKind = "口径变更" | "字段下线" | "延迟上升" | "质量下降";
const CHANGE_DESC: Record<ChangeKind, string> = {
  口径变更: "字段定义/枚举口径变化：下游特征需重新标定，规则阈值与模型权重可能失效。",
  字段下线: "字段停止供数：下游特征断供，相关规则/模型需降级或下线，决策链路需兜底。",
  延迟上升: "供数延迟上升：特征取数可能超 70ms 决策预算，触发规则-only 降级。",
  质量下降: "缺失率/错误率上升：特征区分度下降，误报与漏检同步恶化，需质量监控告警。",
};

export function LineageView({
  logAudit,
  onJumpGraph,
  labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  labelOverrides: LabelOverrides;
}) {
  const [selectedId, setSelectedId] = useState("fld-mb-device");
  const [systemFilter, setSystemFilter] = useState<"全部" | SystemName>("全部");
  const [search, setSearch] = useState("");
  const [changeKind, setChangeKind] = useState<ChangeKind>("口径变更");
  const [recorded, setRecorded] = useState(false);

  const selected = nodeById.get(selectedId) ?? LINEAGE_NODES[0];
  const upstream = useMemo(() => (selected ? reachable(selected.id, UP) : new Set<string>()), [selected]);
  const downstream = useMemo(() => (selected ? reachable(selected.id, DOWN) : new Set<string>()), [selected]);
  const directUp = selected ? (UP.get(selected.id) ?? []) : [];
  const directDown = selected ? (DOWN.get(selected.id) ?? []) : [];

  const impact = useMemo(() => {
    const byLayer = (layer: Layer) =>
      [...downstream].map((id) => nodeById.get(id)).filter((n): n is LineageNode => !!n && n.layer === layer);
    return {
      attrs: byLayer(1),
      features: byLayer(2),
      rulesModels: byLayer(3),
      decisions: byLayer(4),
    };
  }, [downstream]);

  const ruleMetrics = useMemo(
    () => canonicalRuleMetrics(labelOverrides).rules,
    [labelOverrides],
  );
  const affectedRuleImpact = impact.rulesModels
    .filter((n) => n.id.startsWith("rule-"))
    .map((n) => ruleMetrics.find((m) => `rule-${m.rule.id}` === n.id))
    .filter((m): m is NonNullable<typeof m> => !!m);
  const totalMarginal = affectedRuleImpact.reduce((s, m) => s + m.marginalRecallDrop, 0);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return LINEAGE_NODES.filter(
      (n) => n.label.toLowerCase().includes(q) || n.sub.includes(q) || (n.system ?? "").includes(q),
    ).slice(0, 8);
  }, [search]);

  if (!selected) return null;
  const highlighted = new Set([selected.id, ...upstream, ...downstream]);
  const isField = selected.layer === 0;

  const nodeList = (ids: string[], empty: string) =>
    ids.length === 0 ? (
      <p className="text-sm text-[var(--dim)]">{empty}</p>
    ) : (
      <ul className="space-y-1.5">
        {ids.map((id) => {
          const n = nodeById.get(id);
          if (!n) return null;
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => { setSelectedId(id); setRecorded(false); }}
                className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] px-2.5 py-2 text-left text-sm hover:bg-[var(--surface-2)]"
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: LAYER_COLOR[n.layer] }} />
                <span className="font-semibold text-[var(--text)]">{n.label}</span>
                <span className="text-xs text-[var(--dim)]">{n.sub}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );

  const jumpToOntology = () => {
    if (selected.id.startsWith("feat-")) {
      const fid = selected.id.slice(5);
      onJumpGraph([fid, ...rulesUsingFeature(fid).map((r) => r.id), ...modelsUsingFeature(fid).map((m) => m.id)],
        [...rulesUsingFeature(fid).map((r) => `use-${r.id}-${fid}`), ...modelsUsingFeature(fid).map((m) => `use-${m.id}-${fid}`)], fid, "all");
    } else if (selected.id.startsWith("rule-")) {
      const rid = selected.id.slice(5);
      const rule = ruleById(rid);
      onJumpGraph([rid, ...(rule?.features.map((f) => f.featureId) ?? [])],
        rule?.features.map((f) => `use-${rid}-${f.featureId}`) ?? [], rid, "all");
    } else if (selected.id.startsWith("model-")) {
      const mid = selected.id.slice(6);
      const model = modelById(mid);
      onJumpGraph([mid, ...(model?.features.map((f) => f.featureId) ?? [])],
        model?.features.map((f) => `use-${mid}-${f.featureId}`) ?? [], mid, "all");
    }
  };
  const canJump = selected.layer === 2 || selected.layer === 3;

  return (
    <div className="space-y-4">
      <Panel
        title="数据血缘（五系统字段 → 本体属性 → 特征 → 规则/模型 → 决策处置）"
        extra={<Badge tone="cyan"><GitBranch size={12} /> {LINEAGE_NODES.length} 节点 · {LINEAGE_EDGES.length} 条血缘边</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          字段从手机银行、企业网银、企业掌银、柜面、司库五类业务系统进入本体实体属性，再派生特征、喂给规则与模型、最终落到决策处置与标签回流。
          点任意节点看上下游（上游青色链、下游琥珀链）；选源头字段做变更影响分析。字段与映射为脱敏构造样例，特征→规则/模型边与治理本体同源，上下游与影响范围由血缘图可达性真算。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-72">
            <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
            <input
              aria-label="搜索血缘节点"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜字段/特征/规则：device / F8 / R5…"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] py-2 pl-8 pr-3 text-sm text-[var(--text)]"
            />
            {searchResults.length > 0 && (
              <ul className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg">
                {searchResults.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => { setSelectedId(n.id); setSearch(""); setRecorded(false); }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface-2)]"
                    >
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: LAYER_COLOR[n.layer] }} />
                      <span className="font-semibold">{n.label}</span>
                      <span className="text-xs text-[var(--dim)]">{LAYER_LABEL[n.layer]} · {n.sub}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="按业务系统过滤源头字段">
            {(["全部", ...SYSTEMS] as const).map((sys) => (
              <button
                key={sys}
                type="button"
                aria-pressed={systemFilter === sys}
                onClick={() => setSystemFilter(sys)}
                className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                  systemFilter === sys ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--dim)]"
                }`}
              >
                {sys}
              </button>
            ))}
          </div>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
            {LAYER_LABEL.map((label, i) => (
              <span key={label} className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: LAYER_COLOR[i] }} />
                {label}
              </span>
            ))}
          </span>
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--graph-bg)]">
          <div className="overflow-x-auto">
            <svg viewBox="0 0 1080 820" className="h-[560px] min-w-[760px] w-full sm:h-[680px]" role="img" aria-label="数据血缘图：五层从左到右">
              {LAYER_LABEL.map((label, i) => (
                <text key={label} x={COL_X[i]} y={30} textAnchor="middle" fontSize={15} fontWeight={700} style={{ fill: LAYER_COLOR[i] }}>
                  {label}
                </text>
              ))}
              {LINEAGE_EDGES.map(([a, b]) => {
                const pa = POS.get(a);
                const pb = POS.get(b);
                const na = nodeById.get(a);
                if (!pa || !pb || !na) return null;
                if (systemFilter !== "全部" && na.layer === 0 && na.system !== systemFilter) return null;
                const inUp = upstream.has(a) && (upstream.has(b) || b === selected.id);
                const inDown = (a === selected.id || downstream.has(a)) && downstream.has(b);
                const active = inUp || inDown;
                return (
                  <path
                    key={`${a}-${b}`}
                    d={`M ${pa.x + 78} ${pa.y} C ${pa.x + 130} ${pa.y}, ${pb.x - 130} ${pb.y}, ${pb.x - 78} ${pb.y}`}
                    fill="none"
                    stroke={inUp ? "#22d3ee" : inDown ? "#fbbf24" : "var(--edge)"}
                    strokeWidth={active ? 2.6 : 1.1}
                    opacity={highlighted.size > 1 && !active ? 0.14 : 0.85}
                  />
                );
              })}
              {LINEAGE_NODES.map((n) => {
                const p = POS.get(n.id);
                if (!p) return null;
                if (systemFilter !== "全部" && n.layer === 0 && n.system !== systemFilter) return null;
                const isSel = n.id === selected.id;
                const dimmed = !highlighted.has(n.id);
                return (
                  <g
                    key={n.id}
                    opacity={dimmed ? 0.3 : 1}
                    className="cursor-pointer"
                    onClick={() => { setSelectedId(n.id); setRecorded(false); }}
                  >
                    <rect
                      x={p.x - 78}
                      y={p.y - 19}
                      width={156}
                      height={38}
                      rx={9}
                      style={{ fill: "var(--surface)", stroke: isSel ? "#22d3ee" : LAYER_COLOR[n.layer] }}
                      strokeWidth={isSel ? 3 : 1.8}
                    />
                    <text x={p.x} y={p.y - 1} textAnchor="middle" fontSize={12.5} fontWeight={700} style={{ fill: "var(--text)" }}>
                      {n.label.length > 16 ? `${n.label.slice(0, 15)}…` : n.label}
                    </text>
                    <text x={p.x} y={p.y + 13} textAnchor="middle" fontSize={10} style={{ fill: "var(--dim)" }}>
                      {n.layer === 0 ? `${n.system} · 敏感${n.sensitivity}` : LAYER_LABEL[n.layer]}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <p className="border-t border-[var(--border)] px-3 py-2 text-xs text-[var(--dim)]">
            青色链 = 所选节点的上游来源，琥珀链 = 下游影响；按系统过滤只隐藏其他系统的源头字段。手机端可横向滑动看全五层。
          </p>
        </section>

        <div className="space-y-4">
          <Panel
            title={`${LAYER_LABEL[selected.layer]} · ${selected.label}`}
            extra={selected.system ? <Badge tone="cyan">{selected.system}</Badge> : undefined}
          >
            <p className="text-sm leading-6 text-[var(--text)]">{selected.detail}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">
              {selected.sub}
              {selected.sensitivity ? ` · 敏感等级 ${selected.sensitivity}` : ""}
              {" "}· 上游共 {upstream.size} 个节点 · 下游共 {downstream.size} 个节点
            </p>
            {canJump && (
              <button
                type="button"
                onClick={jumpToOntology}
                className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
              >
                <Network size={14} /> 在实体图谱定位
              </button>
            )}
            <h3 className="mt-4 font-bold text-[var(--text)]">直接上游（{directUp.length}）</h3>
            <div className="mt-1.5">{nodeList(directUp, "无上游：这是源头节点。")}</div>
            <h3 className="mt-4 font-bold text-[var(--text)]">直接下游（{directDown.length}）</h3>
            <div className="mt-1.5">{nodeList(directDown, "无下游：这是链路末端。")}</div>
          </Panel>

          <Panel title={isField ? "字段变更影响分析" : "下游影响范围"}>
            {isField && (
              <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label="变更类型">
                {(Object.keys(CHANGE_DESC) as ChangeKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={changeKind === kind}
                    onClick={() => { setChangeKind(kind); setRecorded(false); }}
                    className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                      changeKind === kind ? "border-amber-500 bg-amber-500/15 text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)]"
                    }`}
                  >
                    {kind}
                  </button>
                ))}
              </div>
            )}
            {isField && (
              <p className="mb-3 flex items-start gap-2 rounded-lg bg-amber-500/10 p-2.5 text-sm leading-6 text-[var(--text)]">
                <ShieldAlert size={16} className="mt-1 shrink-0 text-amber-500" />
                {selected.system} 字段 {selected.label} 发生「{changeKind}」：{CHANGE_DESC[changeKind]}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 text-center">
              {[
                ["受影响实体属性", impact.attrs.length],
                ["受影响特征", impact.features.length],
                ["受影响规则/模型", impact.rulesModels.length],
                ["受影响决策环节", impact.decisions.length],
              ].map(([label, count]) => (
                <div key={label as string} className="rounded-lg bg-[var(--surface-2)] p-3">
                  <p className="mono text-2xl font-bold text-[var(--text)]">{count}</p>
                  <p className="text-xs font-semibold text-[var(--dim)]">{label}</p>
                </div>
              ))}
            </div>
            {impact.features.length > 0 && (
              <>
                <h3 className="mt-3 text-sm font-bold text-[var(--text)]">受影响特征</h3>
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {impact.features.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => { setSelectedId(n.id); setRecorded(false); }}
                      className="rounded-full border border-teal-500/50 px-2.5 py-1 text-xs font-semibold text-teal-500"
                    >
                      {n.label} {featureById(n.id.slice(5))?.name}
                    </button>
                  ))}
                </p>
              </>
            )}
            {impact.rulesModels.length > 0 && (
              <>
                <h3 className="mt-3 text-sm font-bold text-[var(--text)]">受影响规则 / 模型</h3>
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {impact.rulesModels.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => { setSelectedId(n.id); setRecorded(false); }}
                      className="rounded-full border border-rose-400/50 px-2.5 py-1 text-xs font-semibold text-rose-400"
                    >
                      {n.label}
                    </button>
                  ))}
                </p>
              </>
            )}
            {affectedRuleImpact.length > 0 && (
              <p className="mt-3 flex items-start gap-2 rounded-lg bg-red-500/10 p-2.5 text-sm leading-6 text-[var(--text)]">
                <AlertTriangle size={16} className="mt-1 shrink-0 text-red-500" />
                量化敞口：受影响规则的边际贡献合计约 {(totalMarginal * 100).toFixed(1)}pt 查全率
                （{affectedRuleImpact.map((m) => `${m.rule.id} -${(m.marginalRecallDrop * 100).toFixed(1)}pt`).join("、")}，
                治理指标集合运算真算）。字段变更前应影子双跑受影响规则/模型，确认查全与误报无实质劣化再切换。
              </p>
            )}
            {impact.decisions.length > 0 && (
              <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-[var(--dim)]">
                决策链路：
                {impact.decisions.map((n, i) => (
                  <span key={n.id} className="flex items-center gap-1.5">
                    {i > 0 && <ArrowRight size={13} />}
                    <span className="font-semibold text-[var(--text)]">{n.label}</span>
                  </span>
                ))}
              </p>
            )}
            <button
              type="button"
              disabled={recorded}
              onClick={() => {
                logAudit(
                  "数据血缘",
                  `血缘影响分析：${selected.system ? `${selected.system} ` : ""}${selected.label}（${LAYER_LABEL[selected.layer]}）${isField ? `发生「${changeKind}」` : "下游影响"}，波及实体属性 ${impact.attrs.length}、特征 ${impact.features.length}（${impact.features.map((n) => n.label).join("、") || "无"}）、规则/模型 ${impact.rulesModels.length}（${impact.rulesModels.map((n) => n.label).join("、") || "无"}）、决策环节 ${impact.decisions.length}；受影响规则边际贡献合计约 ${fmtPct(totalMarginal)} 查全率。`,
                );
                setRecorded(true);
              }}
              className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
            >
              {recorded ? "已记录影响分析到审计日志" : "记录影响分析到审计日志"}
            </button>
          </Panel>
        </div>
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import { Gauge, ListTree, ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge, Panel } from "./views";
import type { Role } from "./data";
import {
  DEFAULT_RULES,
  HIT_TXNS,
  SCENARIO_META,
  fmtMoney,
  fmtPct,
  modelScoreFor,
  scoreTxn,
  type GovTxn,
  type TxnFeatures,
} from "./governance";
import type { TraceInput } from "./trace";

// 六层决策引擎：硬规则（一票否决）→ 图特征 → 分场景模型 → 策略差异化阈值
// → 五档分流 → 逐层解释。单笔可调权重看分层瀑布；配套指标（分层命中/拦截/
// 误报/贡献、分流分布与趋势、各层延迟 P50/P99 与 70ms 预算、策略组合对照）
// 全部在 2,400 笔脱敏构造交易上真算。权重、阈值、延迟均为 PoC 建议值。

type Tier = "放行" | "验证码" | "限额" | "转人工" | "拦截";
const TIERS: Tier[] = ["放行", "验证码", "限额", "转人工", "拦截"];
const TIER_COLOR: Record<Tier, string> = {
  放行: "#34d399",
  验证码: "#38bdf8",
  限额: "#fbbf24",
  转人工: "#fb923c",
  拦截: "#f87171",
};
const CHANNELS = ["手机银行", "网上银行", "柜面", "ATM"] as const;
type Channel = (typeof CHANNELS)[number];
const CHANNEL_ADJ: Record<Channel, number> = { 手机银行: 0, 网上银行: 5, 柜面: 15, ATM: -5 };
const CUST_TIERS = ["贵宾客户", "普通客户", "新开户"] as const;
type CustTier = (typeof CUST_TIERS)[number];
const CUST_ADJ: Record<CustTier, number> = { 贵宾客户: 10, 普通客户: 0, 新开户: -10 };

interface EngineParams {
  wRule: number;
  wGraph: number;
  wModel: number;
  baseThresholds: [number, number, number, number]; // 验证码/限额/转人工/拦截 线
}
const DEFAULT_PARAMS: EngineParams = {
  wRule: 0.35,
  wGraph: 0.25,
  wModel: 0.4,
  baseThresholds: [25, 40, 55, 70],
};

interface EngineInput extends TxnFeatures {
  scenarioId: string;
  channel: Channel;
  custTier: CustTier;
  blacklist: boolean;
  freqPerHour: number;
}

// 分场景模型分口径与模型治理共用（governance.modelScoreFor），此处转出保持兼容。
export { modelScoreFor };

interface LayerResult {
  veto: string[];
  ruleScore: number;
  ruleHits: { id: string; name: string; points: number }[];
  graphScore: number;
  modelScore: number;
  composite: number;
  contrib: { rule: number; graph: number; model: number };
  thresholdAdj: number;
  adjReasons: string[];
  thresholds: [number, number, number, number];
  tier: Tier;
  tierReason: string;
}

function runEngine(input: EngineInput, params: EngineParams): LayerResult {
  const veto: string[] = [];
  if (input.blacklist) veto.push("黑名单命中（涉案账户/设备黑名单）");
  if (input.amount > 200000) veto.push(`单笔金额 ${fmtMoney(input.amount)} 超硬限额 ¥200,000`);
  if (input.freqPerHour >= 10) veto.push(`近 1 小时交易 ${input.freqPerHour} 笔，超频次硬限 10 笔/小时`);

  const { score: ruleScore, hits: ruleHits } = scoreTxn(input, DEFAULT_RULES);
  const modelScore = modelScoreFor(input, input.scenarioId);
  const wSum = params.wRule + params.wGraph + params.wModel || 1;
  const contrib = {
    rule: (params.wRule / wSum) * ruleScore,
    graph: (params.wGraph / wSum) * input.graphScore,
    model: (params.wModel / wSum) * modelScore,
  };
  const composite = Math.round(contrib.rule + contrib.graph + contrib.model);

  const adjReasons: string[] = [];
  let adj = CHANNEL_ADJ[input.channel] + CUST_ADJ[input.custTier];
  if (CHANNEL_ADJ[input.channel] !== 0)
    adjReasons.push(`渠道「${input.channel}」${CHANNEL_ADJ[input.channel] > 0 ? "+" : ""}${CHANNEL_ADJ[input.channel]}`);
  if (CUST_ADJ[input.custTier] !== 0)
    adjReasons.push(`客户等级「${input.custTier}」${CUST_ADJ[input.custTier] > 0 ? "+" : ""}${CUST_ADJ[input.custTier]}`);
  if (input.amount >= 50000) {
    adj -= 10;
    adjReasons.push("金额 ≥5 万 −10（大额收紧）");
  } else if (input.amount < 1000) {
    adj += 10;
    adjReasons.push("金额 <1 千 +10（小额放松）");
  }
  const thresholds = params.baseThresholds.map((t) =>
    Math.max(5, Math.min(95, t + adj)),
  ) as [number, number, number, number];

  let tier: Tier;
  let tierReason: string;
  if (veto.length > 0) {
    tier = "拦截";
    tierReason = `硬规则一票否决：${veto.join("；")}，不进入打分分流。`;
  } else if (composite >= thresholds[3]) {
    tier = "拦截";
    tierReason = `合成风险分 ${composite} ≥ 拦截线 ${thresholds[3]}，拦截并生成告警。`;
  } else if (composite >= thresholds[2]) {
    tier = "转人工";
    tierReason = `合成风险分 ${composite} 落在转人工带 [${thresholds[2]}, ${thresholds[3]})，挂起转调查员审核（票据 10 分钟过期）。`;
  } else if (composite >= thresholds[1]) {
    tier = "限额";
    tierReason = `合成风险分 ${composite} 落在限额带 [${thresholds[1]}, ${thresholds[2]})，下调日限额后放行并观察。`;
  } else if (composite >= thresholds[0]) {
    tier = "验证码";
    tierReason = `合成风险分 ${composite} 落在验证码带 [${thresholds[0]}, ${thresholds[1]})，追加短信/人脸核验后放行。`;
  } else {
    tier = "放行";
    tierReason = `合成风险分 ${composite} < 验证码线 ${thresholds[0]}，直接放行，仅记录决策日志。`;
  }

  return {
    veto,
    ruleScore,
    ruleHits,
    graphScore: input.graphScore,
    modelScore,
    composite,
    contrib,
    thresholdAdj: adj,
    adjReasons,
    thresholds,
    tier,
    tierReason,
  };
}

// 批量口径：渠道/客户等级/黑名单/频次由交易特征确定性映射（构造口径，页面标注）。
function batchInputOf(t: GovTxn): EngineInput {
  const seq = Number(t.id.slice(3)) || 0;
  const channel = CHANNELS[seq % 10 < 6 ? 0 : seq % 10 < 8 ? 1 : seq % 10 === 8 ? 2 : 3] ?? "手机银行";
  const custTier = CUST_TIERS[seq % 10 === 0 ? 0 : seq % 10 === 1 ? 2 : 1] ?? "普通客户";
  const topRule = [...t.hits].sort((a, b) => b.points - a.points)[0];
  const scenarioId =
    topRule?.id === "R5" ? "gang" : topRule?.id === "R6" ? "laundering" : topRule?.id === "R4" ? "merchant-cashout" : "ato";
  return {
    amount: t.amount,
    hour: t.hour,
    newDevice: t.newDevice,
    remoteIp: t.remoteIp,
    merchantRisk: t.merchantRisk,
    graphScore: t.graphScore,
    fastInOut: t.fastInOut,
    scenarioId,
    channel,
    custTier,
    blacklist: t.graphScore >= 95 && t.newDevice,
    freqPerHour: t.fastInOut ? 6 + (seq % 7) : seq % 4,
  };
}

// 各层延迟（ms）：基础值 + 按交易号确定性抖动，构造测量口径。
const LAYER_LATENCY_BASE = [
  { name: "L1 硬规则", base: 3, spread: 3 },
  { name: "L2 图特征", base: 10, spread: 12 },
  { name: "L3 模型推理", base: 14, spread: 10 },
  { name: "L4 策略合成", base: 2, spread: 2 },
  { name: "L5 分流执行", base: 3, spread: 3 },
  { name: "L6 解释生成", base: 3, spread: 3 },
];
function latencyOf(t: GovTxn, layerIdx: number): number {
  const seq = Number(t.id.slice(3)) || 0;
  const cfg = LAYER_LATENCY_BASE[layerIdx];
  if (!cfg) return 0;
  const jitter = ((seq * (layerIdx + 7) * 2654435761) % 1000) / 1000;
  return cfg.base + jitter * cfg.spread;
}
const percentile = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0) : 0;

interface BatchResult {
  tier: Tier;
  label: "真欺诈" | "良性";
  amount: number;
  week: number;
  veto: boolean;
  ruleHit: boolean;
  graphHigh: boolean;
  modelHigh: boolean;
  strategyTightened: boolean;
  contrib: { rule: number; graph: number; model: number };
  composite: number;
}

function runBatch(params: EngineParams): BatchResult[] {
  return HIT_TXNS.map((t) => {
    const input = batchInputOf(t);
    const r = runEngine(input, params);
    return {
      tier: r.tier,
      label: t.label,
      amount: t.amount,
      week: t.week,
      veto: r.veto.length > 0,
      ruleHit: r.ruleHits.length > 0,
      graphHigh: r.graphScore >= 70,
      modelHigh: r.modelScore >= 60,
      strategyTightened: r.thresholdAdj < 0,
      contrib: r.contrib,
      composite: r.composite,
    };
  });
}

function strategyMetrics(rows: BatchResult[]) {
  const fraud = rows.filter((r) => r.label === "真欺诈");
  const benign = rows.filter((r) => r.label === "良性");
  const intervened = (r: BatchResult) => r.tier === "限额" || r.tier === "转人工" || r.tier === "拦截";
  const reviewOrBlock = (r: BatchResult) => r.tier === "转人工" || r.tier === "拦截";
  return {
    recall: fraud.length ? fraud.filter(intervened).length / fraud.length : 0,
    fpr: benign.length ? benign.filter(reviewOrBlock).length / benign.length : 0,
    loss: fraud.filter((r) => !intervened(r)).reduce((s, r) => s + r.amount, 0),
    review: rows.filter((r) => r.tier === "转人工").length,
  };
}

const STRATEGY_PRESETS: { name: string; desc: string; params: EngineParams }[] = [
  { name: "A 现行", desc: "规则 .35 / 图 .25 / 模型 .40，线 25/40/55/70", params: DEFAULT_PARAMS },
  { name: "B 图权重↑", desc: "图 .45，模型 .30", params: { ...DEFAULT_PARAMS, wGraph: 0.45, wModel: 0.3 } },
  { name: "C 模型权重↑", desc: "模型 .55，图 .15", params: { ...DEFAULT_PARAMS, wModel: 0.55, wGraph: 0.15 } },
  { name: "D 阈值收紧", desc: "四线各 −8", params: { ...DEFAULT_PARAMS, baseThresholds: [17, 32, 47, 62] } },
  { name: "E 阈值放松", desc: "四线各 +8", params: { ...DEFAULT_PARAMS, baseThresholds: [33, 48, 63, 78] } },
];

export function DecisionEngineView({
  role,
  logAudit,
  onOpenTrace,
}: {
  role: Role;
  logAudit: (kind: string, detail: string) => void;
  onOpenTrace: (input: TraceInput) => void;
}) {
  const [input, setInput] = useState<EngineInput>({
    amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "高",
    graphScore: 86, fastInOut: false, scenarioId: "ato", channel: "手机银行",
    custTier: "普通客户", blacklist: false, freqPerHour: 2,
  });
  const [params, setParams] = useState<EngineParams>(DEFAULT_PARAMS);
  const [logged, setLogged] = useState(false);
  const patch = (p: Partial<EngineInput>) => {
    setInput((prev) => ({ ...prev, ...p }));
    setLogged(false);
  };

  const result = useMemo(() => runEngine(input, params), [input, params]);
  const batch = useMemo(() => runBatch(params), [params]);
  const presetRows = useMemo(
    () => STRATEGY_PRESETS.map((s) => ({ ...s, metrics: strategyMetrics(runBatch(s.params)) })),
    [],
  );
  const customMetrics = useMemo(() => strategyMetrics(batch), [batch]);

  const layerStats = useMemo(() => {
    const totalContrib = batch.reduce(
      (s, r) => s + r.contrib.rule + r.contrib.graph + r.contrib.model,
      0,
    );
    const stat = (
      name: string,
      hit: (r: BatchResult) => boolean,
      contribShare: number | null,
    ) => {
      const rows = batch.filter(hit);
      return {
        name,
        hits: rows.length,
        blocked: rows.filter((r) => r.tier === "拦截").length,
        fp: rows.filter((r) => r.label === "良性" && r.tier === "拦截").length,
        share: contribShare,
      };
    };
    return [
      stat("L1 硬规则（否决或规则命中）", (r) => r.veto || r.ruleHit,
        totalContrib ? batch.reduce((s, r) => s + r.contrib.rule, 0) / totalContrib : 0),
      stat("L2 图特征（关联度 ≥70）", (r) => r.graphHigh,
        totalContrib ? batch.reduce((s, r) => s + r.contrib.graph, 0) / totalContrib : 0),
      stat("L3 模型（场景分 ≥60）", (r) => r.modelHigh,
        totalContrib ? batch.reduce((s, r) => s + r.contrib.model, 0) / totalContrib : 0),
      stat("L4 策略（阈值被收紧）", (r) => r.strategyTightened, null),
      stat("L5 分流（转人工及以上）", (r) => r.tier === "转人工" || r.tier === "拦截", null),
      stat("L6 解释（逐层理由生成）", () => true, null),
    ];
  }, [batch]);

  const tierDist = TIERS.map((tier) => ({
    tier,
    count: batch.filter((r) => r.tier === tier).length,
  }));
  const weeklyTier = [1, 2, 3, 4, 5, 6].map((week) => {
    const rows = batch.filter((r) => r.week === week);
    return {
      week,
      total: rows.length,
      parts: TIERS.map((tier) => ({
        tier,
        pct: rows.length ? rows.filter((r) => r.tier === tier).length / rows.length : 0,
      })),
    };
  });

  const latencyStats = useMemo(() => {
    const perLayer = LAYER_LATENCY_BASE.map((cfg, i) => {
      const values = HIT_TXNS.map((t) => latencyOf(t, i)).sort((a, b) => a - b);
      return {
        name: cfg.name,
        p50: percentile(values, 0.5),
        p99: percentile(values, 0.99),
        avg: values.reduce((s, v) => s + v, 0) / values.length,
      };
    });
    const totals = HIT_TXNS.map((t) =>
      LAYER_LATENCY_BASE.reduce((s, _c, i) => s + latencyOf(t, i), 0),
    ).sort((a, b) => a - b);
    return {
      perLayer,
      totalP50: percentile(totals, 0.5),
      totalP99: percentile(totals, 0.99),
      overRate: totals.filter((v) => v > 70).length / totals.length,
    };
  }, []);

  const preset = (name: "gang" | "family" | "edge" | "blacklist") => {
    setLogged(false);
    if (name === "gang")
      setInput({ amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "高", graphScore: 86, fastInOut: false, scenarioId: "ato", channel: "手机银行", custTier: "普通客户", blacklist: false, freqPerHour: 2 });
    else if (name === "family")
      setInput({ amount: 6800, hour: 8, newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 12, fastInOut: false, scenarioId: "ato", channel: "手机银行", custTier: "贵宾客户", blacklist: false, freqPerHour: 1 });
    else if (name === "blacklist")
      setInput({ amount: 3000, hour: 10, newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 20, fastInOut: false, scenarioId: "gang", channel: "网上银行", custTier: "普通客户", blacklist: true, freqPerHour: 1 });
    else
      setInput({ amount: 20000, hour: 14, newDevice: true, remoteIp: false, merchantRisk: "中", graphScore: 45, fastInOut: false, scenarioId: "telecom", channel: "手机银行", custTier: "新开户", blacklist: false, freqPerHour: 3 });
  };

  const toggle = (label: string, value: boolean, onClick: () => void) => (
    <button
      type="button"
      aria-pressed={value}
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${value ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--text)]"}`}
    >
      {label}
    </button>
  );

  const waterfall = [
    { name: "L1 规则分贡献", value: result.contrib.rule, color: "#fb7185", detail: `规则分 ${result.ruleScore}（命中 ${result.ruleHits.map((h) => h.id).join("、") || "无"}）× 权重` },
    { name: "L2 图特征贡献", value: result.contrib.graph, color: "#38bdf8", detail: `团伙关联度 ${result.graphScore} × 权重` },
    { name: "L3 模型分贡献", value: result.contrib.model, color: "#a78bfa", detail: `场景「${SCENARIO_META.find((s) => s.id === input.scenarioId)?.name}」模型分 ${result.modelScore} × 权重` },
  ];
  let cumulative = 0;

  return (
    <div className="space-y-4">
      <Panel title="六层决策引擎（硬规则 → 图特征 → 模型 → 策略 → 分流 → 解释）" extra={<Badge tone="cyan">70ms 预算内</Badge>}>
        <ol className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--text)]" aria-label="决策引擎六层">
          {["L1 硬规则一票否决", "L2 图特征", "L3 分场景模型", "L4 策略差异化阈值", "L5 五档分流", "L6 逐层解释"].map((s, i, arr) => (
            <li key={s} className="flex items-center gap-1.5">
              <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1">{s}</span>
              {i < arr.length - 1 && <span className="text-[var(--dim)]">→</span>}
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => preset("gang")} className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">预置：团伙夜间转账</button>
          <button type="button" onClick={() => preset("family")} className="rounded-full border border-emerald-500/50 px-3 py-1.5 text-sm font-semibold text-emerald-500">预置：家庭日常消费</button>
          <button type="button" onClick={() => preset("edge")} className="rounded-full border border-amber-500/50 px-3 py-1.5 text-sm font-semibold text-amber-500">预置：边界案例</button>
          <button type="button" onClick={() => preset("blacklist")} className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">预置：黑名单一票否决</button>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-[var(--dim)]">
            交易金额 <span className="mono font-bold text-[var(--text)]">{fmtMoney(input.amount)}</span>
            <input type="range" min={100} max={300000} step={100} value={input.amount} aria-label="交易金额"
              onChange={(e) => patch({ amount: Number(e.target.value) })} className="mt-1 w-full accent-cyan-500" />
          </label>
          <label className="text-sm text-[var(--dim)]">
            图特征：团伙关联度 <span className="mono font-bold text-[var(--text)]">{input.graphScore}</span>
            <input type="range" min={0} max={100} value={input.graphScore} aria-label="图特征团伙关联度"
              onChange={(e) => patch({ graphScore: Number(e.target.value) })} className="mt-1 w-full accent-cyan-500" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {toggle("夜间 0–5 点", input.hour < 5, () => patch({ hour: input.hour < 5 ? 14 : 3 }))}
            {toggle("新设备", input.newDevice, () => patch({ newDevice: !input.newDevice }))}
            {toggle("异地 IP", input.remoteIp, () => patch({ remoteIp: !input.remoteIp }))}
            {toggle("快进快出", input.fastInOut, () => patch({ fastInOut: !input.fastInOut }))}
            {toggle("黑名单命中", input.blacklist, () => patch({ blacklist: !input.blacklist }))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              收款方风险
              <select aria-label="收款方风险" value={input.merchantRisk}
                onChange={(e) => patch({ merchantRisk: e.target.value as EngineInput["merchantRisk"] })}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]">
                <option>低</option><option>中</option><option>高</option>
              </select>
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              场景模型
              <select aria-label="场景模型" value={input.scenarioId}
                onChange={(e) => patch({ scenarioId: e.target.value })}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]">
                {SCENARIO_META.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              渠道
              <select aria-label="渠道" value={input.channel}
                onChange={(e) => patch({ channel: e.target.value as Channel })}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]">
                {CHANNELS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              客户等级
              <select aria-label="客户等级" value={input.custTier}
                onChange={(e) => patch({ custTier: e.target.value as CustTier })}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]">
                {CUST_TIERS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              近1h笔数
              <input type="number" min={0} max={30} value={input.freqPerHour} aria-label="近1小时交易笔数"
                onChange={(e) => patch({ freqPerHour: Math.max(0, Number(e.target.value) || 0) })}
                className="mono w-16 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[var(--text)]" />
            </label>
          </div>
        </div>

        <div className="mt-4 grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-3">
          {(
            [
              ["wRule", "L1 规则权重"],
              ["wGraph", "L2 图特征权重"],
              ["wModel", "L3 模型权重"],
            ] as [keyof EngineParams, string][]
          ).map(([key, label]) => (
            <label key={key} className="text-sm text-[var(--dim)]">
              {label} <span className="mono font-bold text-[var(--text)]">{(params[key] as number).toFixed(2)}</span>
              <input type="range" min={0} max={0.8} step={0.05} value={params[key] as number} aria-label={label}
                onChange={(e) => { setParams((p) => ({ ...p, [key]: Number(e.target.value) })); setLogged(false); }}
                className="mt-1 w-full accent-cyan-500" />
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-[var(--dim)]">权重自动归一化；改权重后下方分层指标、分流分布与策略对照（当前组合行）同步在 2,400 笔构造交易上重算。</p>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="分层瀑布与五档分流" extra={<Badge tone={result.tier === "拦截" ? "red" : result.tier === "放行" ? "green" : "amber"}>{result.tier}</Badge>}>
          {result.veto.length > 0 ? (
            <p className="flex items-start gap-2 rounded-lg bg-red-500/10 p-3 text-sm leading-6 text-red-500">
              <ShieldAlert size={17} className="mt-0.5 shrink-0" />
              L1 硬规则一票否决：{result.veto.join("；")}。不进入打分，合成分为参考值 {result.composite}。
            </p>
          ) : (
            <p className="flex items-center gap-2 text-sm text-[var(--dim)]">
              <ShieldCheck size={16} className="text-emerald-500" /> L1 硬规则通过（黑名单/限额/频次均未触发），进入打分分流。
            </p>
          )}
          <div className="mt-3 space-y-2.5">
            {waterfall.map((w) => {
              const start = cumulative;
              cumulative += w.value;
              return (
                <div key={w.name}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="font-semibold text-[var(--text)]">{w.name}</span>
                    <span className="mono text-[var(--dim)]">+{w.value.toFixed(1)} → 累计 {cumulative.toFixed(1)}</span>
                  </div>
                  <div className="relative mt-1 h-4 rounded bg-[var(--surface-2)]">
                    <div className="absolute top-0 h-full rounded" style={{ left: `${start}%`, width: `${Math.max(0, w.value)}%`, background: w.color }} />
                    {result.thresholds.map((t, i) => (
                      <span key={i} className="absolute top-[-2px] h-5 w-0.5 bg-[var(--dim)]" style={{ left: `${t}%` }} title={`${TIERS[i + 1]}线 ${t}`} />
                    ))}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">{w.detail}</p>
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex h-8 overflow-hidden rounded-lg" role="img" aria-label="五档分流带">
            {[0, ...result.thresholds, 100].slice(0, 5).map((from, i) => {
              const to = [0, ...result.thresholds, 100][i + 1] ?? 100;
              const tier = TIERS[i] ?? "放行";
              const active = result.tier === tier && result.veto.length === 0;
              return (
                <div key={tier} className="flex items-center justify-center text-xs font-bold"
                  style={{ width: `${Math.max(0, to - from)}%`, background: `${TIER_COLOR[tier]}${active ? "" : "33"}`, color: active ? "#fff" : "var(--dim)" }}>
                  {tier} {from}–{to}
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-sm leading-6 text-[var(--text)]">
            合成风险分 <b className="mono text-lg">{result.composite}</b> · L4 策略调整 {result.thresholdAdj >= 0 ? "+" : ""}
            {result.thresholdAdj}（{result.adjReasons.join("；") || "无调整"}）→ 四线 {result.thresholds.join(" / ")}
          </p>
          <p className="mt-1 text-sm leading-6 text-[var(--dim)]">L6 解释：{result.tierReason}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                onOpenTrace({
                  id: "engine-sim",
                  title: `决策引擎模拟 ${fmtMoney(input.amount)} · ${result.tier}`,
                  source: "六层决策引擎",
                  features: {
                    amount: input.amount, hour: input.hour, newDevice: input.newDevice,
                    remoteIp: input.remoteIp, merchantRisk: input.merchantRisk,
                    graphScore: input.graphScore, fastInOut: input.fastInOut,
                  },
                  ipDistanceKm: input.remoteIp ? 820 : 30,
                  stayMinutes: input.fastInOut ? 74 : 1440,
                  sharedDeviceCustomers: input.graphScore >= 70 ? 3 : input.graphScore >= 40 ? 2 : 1,
                  inferConf: Math.round(input.graphScore * 0.95) / 100,
                })
              }
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
            >
              <ListTree size={15} /> 决策追踪 trace（逐条规则）
            </button>
            <button
              type="button"
              disabled={logged}
              onClick={() => {
                logAudit("决策模拟", `角色「${role}」六层引擎模拟 ${fmtMoney(input.amount)}：合成风险分 ${result.composite}，分流「${result.tier}」${result.veto.length ? `（硬规则否决：${result.veto.join("；")}）` : ""}，权重 规则${params.wRule}/图${params.wGraph}/模型${params.wModel}。`);
                setLogged(true);
              }}
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
            >
              {logged ? "已留痕到审计日志" : "记录本次模拟到审计日志"}
            </button>
          </div>
        </Panel>

        <Panel title="分层指标（2,400 笔构造交易真算）">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">层</th>
                  <th className="px-2 py-2 font-semibold">命中量</th>
                  <th className="px-2 py-2 font-semibold">其中拦截</th>
                  <th className="px-2 py-2 font-semibold">误报拦截</th>
                  <th className="px-2 py-2 font-semibold">贡献占比</th>
                </tr>
              </thead>
              <tbody>
                {layerStats.map((s) => (
                  <tr key={s.name} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 font-semibold text-[var(--text)]">{s.name}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.hits}（{fmtPct(s.hits / batch.length)}）</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.blocked}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.fp}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.share === null ? "—" : fmtPct(s.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            口径：命中量为该层信号触发的交易数；误报拦截为良性交易最终被拦截数；贡献占比为该层贡献分占三层总贡献（L4–L6 不直接计分）。
            批量口径中渠道/客户等级/黑名单/频次由交易特征确定性映射（构造口径）；改上方权重实时重算。
          </p>
          <h3 className="mt-4 font-bold text-[var(--text)]">分流分布（当前权重）</h3>
          <div className="mt-2 flex h-7 overflow-hidden rounded-lg" role="img" aria-label="五档分流分布">
            {tierDist.map(({ tier, count }) => (
              <div key={tier} className="flex items-center justify-center text-xs font-bold text-white"
                style={{ width: `${(count / batch.length) * 100}%`, background: TIER_COLOR[tier] }}
                title={`${tier} ${count} 笔`}>
                {(count / batch.length) > 0.06 ? `${tier} ${fmtPct(count / batch.length, 0)}` : ""}
              </div>
            ))}
          </div>
          <p className="mono mt-1.5 text-xs text-[var(--dim)]">
            {tierDist.map(({ tier, count }) => `${tier} ${count}`).join(" · ")}
          </p>
          <h3 className="mt-4 font-bold text-[var(--text)]">分流趋势（逐周占比）</h3>
          <ul className="mt-2 space-y-1.5">
            {weeklyTier.map((w) => (
              <li key={w.week} className="flex items-center gap-2 text-xs">
                <span className="w-10 shrink-0 text-[var(--dim)]">第{w.week}周</span>
                <span className="flex h-4 flex-1 overflow-hidden rounded">
                  {w.parts.map((p) => (
                    <span key={p.tier} style={{ width: `${p.pct * 100}%`, background: TIER_COLOR[p.tier] }} title={`${p.tier} ${fmtPct(p.pct)}`} />
                  ))}
                </span>
                <span className="mono w-24 shrink-0 text-[var(--dim)]">
                  拦截 {fmtPct(w.parts.find((p) => p.tier === "拦截")?.pct ?? 0)} · 人工 {fmtPct(w.parts.find((p) => p.tier === "转人工")?.pct ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="延迟指标：各层耗时与 70ms 预算" extra={<Badge tone={latencyStats.overRate > 0.01 ? "amber" : "green"}>超限率 {fmtPct(latencyStats.overRate, 2)}</Badge>}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[400px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">层</th>
                  <th className="px-2 py-2 font-semibold">均值</th>
                  <th className="px-2 py-2 font-semibold">P50</th>
                  <th className="px-2 py-2 font-semibold">P99</th>
                  <th className="px-2 py-2 font-semibold">P99 预算占用</th>
                </tr>
              </thead>
              <tbody>
                {latencyStats.perLayer.map((s) => (
                  <tr key={s.name} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 font-semibold text-[var(--text)]">{s.name}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.avg.toFixed(1)}ms</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.p50.toFixed(1)}ms</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.p99.toFixed(1)}ms</td>
                    <td className="px-2 py-2">
                      <span className="block h-2 w-24 overflow-hidden rounded-full bg-[var(--surface-2)]">
                        <span className="block h-full bg-cyan-500" style={{ width: `${Math.min(100, (s.p99 / 70) * 100)}%` }} />
                      </span>
                    </td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="px-2 py-2 text-[var(--text)]">全链路合计</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">—</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{latencyStats.totalP50.toFixed(1)}ms</td>
                  <td className={`mono px-2 py-2 ${latencyStats.totalP99 > 70 ? "text-red-500" : "text-[var(--text)]"}`}>
                    {latencyStats.totalP99.toFixed(1)}ms
                  </td>
                  <td className="mono px-2 py-2 text-[var(--dim)]">{fmtPct(latencyStats.totalP99 / 70, 0)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-2 flex items-start gap-2 text-xs leading-5 text-[var(--dim)]">
            <Gauge size={14} className="mt-0.5 shrink-0 text-cyan-500" />
            各层耗时为构造测量口径（基础值 + 确定性抖动，PoC）。超 70ms 预算的交易自动降级为规则-only 决策并留痕；图特征与模型推理是预算大头，优化优先这两层（并行取数、特征预计算）。
          </p>
        </Panel>

        <Panel title="策略组合对照（查全 / 误报 / 资损 / 审核量）">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">组合</th>
                  <th className="px-2 py-2 font-semibold">查全率</th>
                  <th className="px-2 py-2 font-semibold">误报率</th>
                  <th className="px-2 py-2 font-semibold">未干预资损</th>
                  <th className="px-2 py-2 font-semibold">审核量</th>
                </tr>
              </thead>
              <tbody>
                {presetRows.map((s) => (
                  <tr key={s.name} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2">
                      <span className="font-semibold text-[var(--text)]">{s.name}</span>
                      <span className="block text-xs text-[var(--dim)]">{s.desc}</span>
                    </td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(s.metrics.recall)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(s.metrics.fpr, 2)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtMoney(s.metrics.loss)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{s.metrics.review} 笔</td>
                  </tr>
                ))}
                <tr className="bg-cyan-500/5 font-bold">
                  <td className="px-2 py-2">
                    <span className="text-[var(--text)]">当前滑杆组合</span>
                    <span className="block text-xs font-normal text-[var(--dim)]">
                      规则 {params.wRule.toFixed(2)} / 图 {params.wGraph.toFixed(2)} / 模型 {params.wModel.toFixed(2)}
                    </span>
                  </td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(customMetrics.recall)}</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(customMetrics.fpr, 2)}</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{fmtMoney(customMetrics.loss)}</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{customMetrics.review} 笔</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            口径（2,400 笔构造交易真算）：查全 = 真欺诈被干预（限额及以上）占比；误报率 = 良性被转人工/拦截占比；
            未干预资损 = 放行/验证码档真欺诈金额合计；审核量 = 转人工笔数。欺诈占比为构造样本口径，只用于组合间相对比较。
          </p>
        </Panel>
      </div>
    </div>
  );
}

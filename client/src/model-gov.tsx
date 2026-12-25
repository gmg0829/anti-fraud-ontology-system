import { useMemo, useState } from "react";
import {
  ArrowRight,
  Boxes,
  FlaskConical,
  Gauge,
  GitCompareArrows,
  History,
  Network,
  Save,
  Scale,
  SlidersHorizontal,
  TrendingDown,
} from "lucide-react";
import { Badge, Panel } from "./views";
import {
  REVIEW_MINUTES_PER_FP,
  aucOf,
  caliberText,
  confusion,
  maturedSample,
  type LabelOverrides,
} from "./metrics";
import {
  DEFAULT_RULES,
  EXPERIMENTS,
  HIT_TXNS,
  MODELS,
  STRATEGIES,
  experimentGraphHighlight,
  featureById,
  fmtMoney,
  fmtPct,
  modelById,
  modelGraphHighlight,
  modelVersionScore,
  ruleById,
  scenarioMetaById,
  scoreTxn,
  strategyById,
  strategyGraphHighlight,
  type ExperimentMeta,
  type GovTxn,
  type JumpGraphFn,
  type ModelMeta,
  type RuleConfig,
  type StrategyMeta,
} from "./governance";

// 模型 / 策略 / 实验治理 + 阈值联动模拟。
// 模型版本、策略版本、实验均为本体实体（图谱下半区最下行）；指标全部在
// 6 周脱敏构造命中日志的标签已成熟子集上真算（point-in-time 口径），
// 权重、阈值、成本均为 PoC 建议值。无标签回流的未命中良性不计入，
// 查准/误报只看版本间相对变化（与影子对账同一口径）。

export interface ExperimentRecordRow {
  id: number;
  name: string;
  kind: string;
  strategyId: string;
  verdict: string;
  detail: string;
  role: string;
  createdAt: string;
}

export type SaveExperimentFn = (args: {
  name: string;
  kind: string;
  strategyId: string;
  verdict: string;
  detail: string;
}) => Promise<void>;

// 已成熟标注子集走统一指标引擎（metrics.ts），含调查员标注回流。

// ---------- 模型版本指标（真算） ----------

function featureValue(t: GovTxn, featureId: string): number {
  switch (featureId) {
    case "F1": return t.hour;
    case "F2": return t.amount;
    case "F3": return t.newDevice ? 1 : 0;
    case "F4": return t.ipDistanceKm;
    case "F5": return t.amount / 50000;
    case "F6": return t.merchantRisk === "高" ? 2 : t.merchantRisk === "中" ? 1 : 0;
    case "F7": return t.merchantRisk === "高" ? t.amount : t.merchantRisk === "中" ? t.amount / 3 : 0;
    case "F8": return t.graphScore;
    case "F9": return t.sharedDeviceCustomers;
    case "F10": return t.inferConf;
    case "F11": return t.stayMinutes;
    case "F12": return t.fastInOut ? 0.95 : 0.4;
    default: return 0;
  }
}

/** PSI：早窗（第1–2周） vs 晚窗（第5–6周）分布漂移，10 分位箱真算。 */
function psiOf(featureId: string): number {
  const early = HIT_TXNS.filter((t) => t.week <= 2).map((t) => featureValue(t, featureId));
  const late = HIT_TXNS.filter((t) => t.week >= 5).map((t) => featureValue(t, featureId));
  const sorted = [...early].sort((a, b) => a - b);
  const cuts: number[] = [];
  for (let i = 1; i < 10; i++) cuts.push(sorted[Math.floor((i / 10) * sorted.length)] ?? 0);
  const binOf = (v: number) => cuts.filter((c) => v > c).length;
  const eCount = new Array(10).fill(0) as number[];
  const lCount = new Array(10).fill(0) as number[];
  for (const v of early) eCount[binOf(v)] = (eCount[binOf(v)] ?? 0) + 1;
  for (const v of late) lCount[binOf(v)] = (lCount[binOf(v)] ?? 0) + 1;
  let psi = 0;
  for (let i = 0; i < 10; i++) {
    const e = Math.max(0.0001, (eCount[i] ?? 0) / early.length);
    const l = Math.max(0.0001, (lCount[i] ?? 0) / late.length);
    psi += (l - e) * Math.log(l / e);
  }
  return psi;
}

interface ModelMetric {
  model: ModelMeta;
  scored: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  fpr: number;
  auc: number;
  ece: number;
  calibration: { bin: string; n: number; pred: number; actual: number }[];
  weeklyPrecision: (number | null)[];
  weeklyRecall: (number | null)[];
  decayDelta: number | null;
  drift: { featureId: string; psi: number }[];
  maxPsi: number;
}

function computeModelMetric(model: ModelMeta, sample: GovTxn[]): ModelMetric {
  const rows = sample.map((t) => ({ t, score: modelVersionScore(model, t) }));
  const fraud = rows.filter((r) => r.t.label === "真欺诈");
  const benign = rows.filter((r) => r.t.label === "良性");
  const tp = fraud.filter((r) => r.score >= model.threshold).length;
  const fp = benign.filter((r) => r.score >= model.threshold).length;
  const fn = fraud.length - tp;
  const auc = aucOf(sample, (t) => modelVersionScore(model, t));
  // 校准：10 个分数箱，预测概率取箱内平均分/100，实际为真欺诈占比
  const calibration = Array.from({ length: 10 }, (_, i) => {
    const inBin = rows.filter((r) => Math.min(9, Math.floor(r.score / 10)) === i);
    return {
      bin: `${i * 10}–${i * 10 + 10}`,
      n: inBin.length,
      pred: inBin.length ? inBin.reduce((s, r) => s + r.score, 0) / inBin.length / 100 : 0,
      actual: inBin.length ? inBin.filter((r) => r.t.label === "真欺诈").length / inBin.length : 0,
    };
  });
  const ece = calibration.reduce(
    (s, b) => s + (rows.length ? (b.n / rows.length) * Math.abs(b.pred - b.actual) : 0),
    0,
  );
  const weekly = (kind: "precision" | "recall") =>
    [1, 2, 3, 4, 5, 6].map((week) => {
      const wk = rows.filter((r) => r.t.week === week);
      if (kind === "precision") {
        const hit = wk.filter((r) => r.score >= model.threshold);
        return hit.length >= 5 ? hit.filter((r) => r.t.label === "真欺诈").length / hit.length : null;
      }
      const wkFraud = wk.filter((r) => r.t.label === "真欺诈");
      return wkFraud.length >= 5
        ? wkFraud.filter((r) => r.score >= model.threshold).length / wkFraud.length
        : null;
    });
  const weeklyPrecision = weekly("precision");
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  };
  const earlyP = avg(weeklyPrecision.slice(0, 2));
  const lateP = avg(weeklyPrecision.slice(4, 6));
  const drift = model.features.map((f) => ({ featureId: f.featureId, psi: psiOf(f.featureId) }));
  return {
    model,
    scored: rows.length,
    tp,
    fp,
    fn,
    precision: tp + fp ? tp / (tp + fp) : 0,
    recall: fraud.length ? tp / fraud.length : 0,
    fpr: benign.length ? fp / benign.length : 0,
    auc,
    ece,
    calibration,
    weeklyPrecision,
    weeklyRecall: weekly("recall"),
    decayDelta: earlyP !== null && lateP !== null ? lateP - earlyP : null,
    drift,
    maxPsi: Math.max(0, ...drift.map((d) => d.psi)),
  };
}

const psiLabel = (psi: number) => (psi >= 0.25 ? "显著漂移" : psi >= 0.1 ? "轻微漂移" : "稳定");
const psiTone = (psi: number): "red" | "amber" | "green" => (psi >= 0.25 ? "red" : psi >= 0.1 ? "amber" : "green");

// ---------- 策略 / 实验对照指标（真算） ----------

interface SideResult {
  recall: number;
  fpr: number;
  precision: number;
  review: number;
  loss: number;
  tp: number;
  fp: number;
}

function sideResult(cfg: RuleConfig, sample: GovTxn[]): SideResult {
  const c = confusion(sample, (t) => scoreTxn(t, cfg).score, cfg.threshold);
  return {
    recall: c.recall,
    fpr: c.fpr,
    precision: c.precision,
    review: c.flagged,
    loss: c.missedAmt,
    tp: c.tp,
    fp: c.fp,
  };
}

function strategyDiff(cur: StrategyMeta, prev: StrategyMeta | undefined): string[] {
  if (!prev) return ["首个沉淀的策略版本，无前版可比。"];
  const out: string[] = [];
  const prevRules = new Map(prev.rules.map((r) => [r.ruleId, r.ruleVersion]));
  const curRules = new Map(cur.rules.map((r) => [r.ruleId, r.ruleVersion]));
  for (const [id, v] of curRules) {
    if (!prevRules.has(id)) out.push(`新增规则 ${id} ${ruleById(id)?.name ?? ""} ${v}`);
    else if (prevRules.get(id) !== v) out.push(`规则 ${id} 版本 ${prevRules.get(id)} → ${v}`);
  }
  for (const id of prevRules.keys()) if (!curRules.has(id)) out.push(`下线规则 ${id} ${ruleById(id)?.name ?? ""}`);
  const prevModels = new Map(prev.models.map((m) => [m.modelId, m.weight]));
  const curModels = new Map(cur.models.map((m) => [m.modelId, m.weight]));
  for (const [id, w] of curModels) {
    if (!prevModels.has(id)) out.push(`新增模型 ${modelById(id)?.name ?? id}（权重 ${w}）`);
    else if (prevModels.get(id) !== w) out.push(`模型 ${modelById(id)?.name ?? id} 权重 ${prevModels.get(id)} → ${w}`);
  }
  for (const id of prevModels.keys()) if (!curModels.has(id)) out.push(`移除模型 ${modelById(id)?.name ?? id}`);
  if (cur.thresholds.intercept !== prev.thresholds.intercept)
    out.push(`拦截线 ${prev.thresholds.intercept} → ${cur.thresholds.intercept}`);
  return out.length ? out : ["组成与阈值与前版一致。"];
}

function MetricBox({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-[var(--surface-2)] p-2.5">
      <p className="text-[11px] font-bold text-[var(--dim)]">{label}</p>
      <p className="mono mt-0.5 text-lg font-bold leading-6 text-[var(--text)]">{value}</p>
      {sub && <p className="text-[11px] leading-4 text-[var(--dim)]">{sub}</p>}
    </div>
  );
}

function TrendLine({ values, color, label }: { values: (number | null)[]; color: string; label: string }) {
  const pts = values
    .map((v, i) => (v === null ? null : { x: 8 + i * 24, y: 38 - v * 32, v }))
    .filter((p): p is { x: number; y: number; v: number } => p !== null);
  return (
    <svg viewBox="0 0 136 46" className="h-11 w-[136px]" role="img" aria-label={label}>
      <line x1={4} y1={38} x2={132} y2={38} stroke="var(--border)" />
      {pts.length > 1 && (
        <polyline points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={color} strokeWidth={2} />
      )}
      {pts.map((p) => (
        <circle key={p.x} cx={p.x} cy={p.y} r={3} fill={color} stroke="var(--surface)" strokeWidth={1.2}>
          <title>{fmtPct(p.v, 0)}</title>
        </circle>
      ))}
    </svg>
  );
}

export function ModelGovView({
  logAudit,
  onJumpGraph,
  onOpenScenario,
  experimentRecords,
  onSaveExperiment,
  labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenScenario: (scenarioId: string) => void;
  experimentRecords: ExperimentRecordRow[];
  onSaveExperiment: SaveExperimentFn;
  labelOverrides: LabelOverrides;
}) {
  const sample = useMemo(() => maturedSample(labelOverrides), [labelOverrides]);
  const BASE_SIDE = useMemo(() => sideResult(DEFAULT_RULES, sample), [sample]);
  const metrics = useMemo(() => MODELS.map((m) => computeModelMetric(m, sample)), [sample]);
  const [focusModelId, setFocusModelId] = useState("MD-ATO-23");
  const [focusStrategyId, setFocusStrategyId] = useState("STG-V12");
  const [savedExpId, setSavedExpId] = useState<string | null>(null);
  const focus = metrics.find((m) => m.model.id === focusModelId) ?? metrics[0];
  const focusStrategy = strategyById(focusStrategyId) ?? STRATEGIES[1];
  const focusStrategyIdx = STRATEGIES.findIndex((s) => s.id === focusStrategy?.id);
  const prevStrategy = focusStrategyIdx > 0 ? STRATEGIES[focusStrategyIdx - 1] : undefined;

  const experimentRows = useMemo(
    () =>
      EXPERIMENTS.map((e) => {
        const cand = sideResult(e.cfg, sample);
        return { e, cand, dRecall: cand.recall - BASE_SIDE.recall, dFpr: cand.fpr - BASE_SIDE.fpr, dLoss: cand.loss - BASE_SIDE.loss, dReview: cand.review - BASE_SIDE.review };
      }),
    [sample, BASE_SIDE],
  );

  if (!focus || !focusStrategy) return null;
  const fm = focus.model;

  const saveExperiment = async (e: ExperimentMeta) => {
    const row = experimentRows.find((r) => r.e.id === e.id);
    if (!row) return;
    await onSaveExperiment({
      name: e.name,
      kind: e.kind,
      strategyId: e.strategyId,
      verdict: e.verdict,
      detail: `候选 vs 现网（已成熟样本 ${sample.length} 笔）：查全 ${fmtPct(BASE_SIDE.recall)}→${fmtPct(row.cand.recall)}，误报 ${fmtPct(BASE_SIDE.fpr, 2)}→${fmtPct(row.cand.fpr, 2)}，资损敞口 ${fmtMoney(BASE_SIDE.loss)}→${fmtMoney(row.cand.loss)}，处置队列 ${BASE_SIDE.review}→${row.cand.review} 笔。脱敏构造样本真算。`,
    });
    setSavedExpId(e.id);
  };

  return (
    <div className="space-y-4">
      <Panel
        title="模型 · 策略 · 实验治理（治理实体补全）"
        extra={<Badge tone="cyan">{MODELS.length} 个模型版本 · {STRATEGIES.length} 个策略版本 · {EXPERIMENTS.length} 个实验实体</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          模型版本、策略版本、实验已升为本体实体，与规则/特征/场景/标签同图（图谱最下行）：
          <b className="text-[var(--text)]">模型→使用→特征、模型→覆盖→场景、模型→打分→交易</b>（打分边带分数、参考线、版本、特征快照）；
          <b className="text-[var(--text)]">策略→包含→规则/模型</b>，组成可追溯到哪版规则、哪版模型、哪套阈值；
          <b className="text-[var(--text)]">实验→比对→策略版本</b>，影子对账与自我进化小流量结果沉淀为实验历史。
          {caliberText(labelOverrides)}下表指标在该子集上按版本累积真算；权重与阈值为 PoC 建议值。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {MODELS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={focusModelId === m.id}
              onClick={() => setFocusModelId(m.id)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                focusModelId === m.id ? "border-pink-400 bg-pink-400/15 text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)]"
              }`}
            >
              {m.name} · {m.status}
            </button>
          ))}
          <button
            type="button"
            onClick={() =>
              logAudit(
                "模型治理",
                `模型版本指标快照（已成熟样本 ${sample.length} 笔）：` +
                  metrics.map((m) => `${m.model.name} 查准 ${fmtPct(m.precision, 0)}/查全 ${fmtPct(m.recall, 0)}/AUC ${m.auc.toFixed(3)}/ECE ${m.ece.toFixed(3)}/最大PSI ${m.maxPsi.toFixed(2)}`).join("，") +
                  "（脱敏构造真算）。",
              )
            }
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            记录模型指标快照到审计日志
          </button>
        </div>
      </Panel>

      <Panel title="模型版本指标对照（按版本累积）">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">模型版本</th>
                <th className="px-2 py-2 font-semibold">查准率</th>
                <th className="px-2 py-2 font-semibold">查全率</th>
                <th className="px-2 py-2 font-semibold">误报率</th>
                <th className="px-2 py-2 font-semibold">AUC</th>
                <th className="px-2 py-2 font-semibold">校准 ECE</th>
                <th className="px-2 py-2 font-semibold">特征漂移 max PSI</th>
                <th className="px-2 py-2 font-semibold">衰减（查准后两周-前两周）</th>
                <th className="px-2 py-2 font-semibold">处置参考线</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((m) => (
                <tr
                  key={m.model.id}
                  className={`cursor-pointer border-b border-[var(--border)] last:border-0 ${m.model.id === focusModelId ? "bg-[var(--surface-2)]" : ""}`}
                  onClick={() => setFocusModelId(m.model.id)}
                >
                  <td className="px-2 py-2.5">
                    <span className="font-bold text-[var(--text)]">{m.model.name}</span>{" "}
                    <Badge tone={m.model.status === "在线" ? "green" : m.model.status === "影子候选" ? "amber" : "gray"}>{m.model.status}</Badge>
                    <span className="block text-xs text-[var(--dim)]">{m.model.family} · {m.model.onlineSince}</span>
                  </td>
                  <td className="mono px-2 py-2.5 text-[var(--text)]">{fmtPct(m.precision)}<span className="block text-xs text-[var(--dim)]">TP {m.tp}/FP {m.fp}</span></td>
                  <td className="mono px-2 py-2.5 text-[var(--text)]">{fmtPct(m.recall)}<span className="block text-xs text-[var(--dim)]">漏检 {m.fn}</span></td>
                  <td className="mono px-2 py-2.5 text-[var(--text)]">{fmtPct(m.fpr, 2)}</td>
                  <td className="mono px-2 py-2.5 font-bold text-[var(--text)]">{m.auc.toFixed(3)}</td>
                  <td className="mono px-2 py-2.5 text-[var(--text)]">{m.ece.toFixed(3)}</td>
                  <td className="px-2 py-2.5"><Badge tone={psiTone(m.maxPsi)}>{m.maxPsi.toFixed(2)} · {psiLabel(m.maxPsi)}</Badge></td>
                  <td className={`mono px-2 py-2.5 ${m.decayDelta !== null && m.decayDelta <= -0.05 ? "font-bold text-red-500" : "text-[var(--text)]"}`}>
                    {m.decayDelta === null ? "—" : `${m.decayDelta > 0 ? "+" : ""}${(m.decayDelta * 100).toFixed(1)}pt`}
                  </td>
                  <td className="mono px-2 py-2.5 text-[var(--text)]">≥ {m.model.threshold}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          同族版本对照看升级是否真有效：盗用 v2.2→v2.3 新增图特征输入，查准/查全/AUC 变化即版本收益；影子候选只打分不处置，指标达标也不自动上线。
          AUC 为 Mann-Whitney 秩和真算；ECE 为 10 箱校准误差加权平均；PSI 比较第1–2周与第5–6周特征分布（≥0.25 显著漂移、0.1–0.25 轻微，PoC 判据）。
        </p>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title={`${fm.name} · 校准与漂移`}
          extra={
            <button
              type="button"
              onClick={() => {
                const h = modelGraphHighlight(fm.id);
                onJumpGraph(h.nodes, h.edges, fm.id, "all");
              }}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              <Network size={14} /> 图谱定位（特征/场景/打分边）
            </button>
          }
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <MetricBox label="查准 / 查全" value={`${fmtPct(focus.precision, 0)} / ${fmtPct(focus.recall, 0)}`} sub={`参考线 ≥${fm.threshold}`} />
            <MetricBox label="AUC" value={focus.auc.toFixed(3)} sub="已成熟标注子集" />
            <MetricBox label="校准 ECE" value={focus.ece.toFixed(3)} sub="越小越可信" />
            <MetricBox label="打分样本" value={`${focus.scored.toLocaleString()} 笔`} sub="标签已成熟" />
          </div>
          <p className="mb-1 mt-4 text-xs font-bold text-[var(--dim)]">校准曲线（横轴预测概率，纵轴实际真欺诈占比；贴对角线为校准良好，点大小为箱内样本量）</p>
          <svg viewBox="0 0 320 190" className="w-full max-w-md" role="img" aria-label={`${fm.name} 校准曲线`}>
            <line x1={30} y1={160} x2={300} y2={160} stroke="var(--border)" />
            <line x1={30} y1={10} x2={30} y2={160} stroke="var(--border)" />
            <line x1={30} y1={160} x2={300} y2={10} stroke="var(--dim)" strokeDasharray="4 4" />
            {focus.calibration.filter((b) => b.n >= 5).map((b) => (
              <circle
                key={b.bin}
                cx={30 + b.pred * 270}
                cy={160 - Math.min(1, b.actual) * 150}
                r={Math.min(10, 3 + Math.sqrt(b.n) / 2)}
                fill="#f472b6"
                fillOpacity={0.75}
                stroke="var(--surface)"
              >
                <title>{`分数箱 ${b.bin}：${b.n} 笔，预测 ${fmtPct(b.pred, 0)}，实际 ${fmtPct(b.actual, 0)}`}</title>
              </circle>
            ))}
            <text x={300} y={178} textAnchor="end" fontSize={11} style={{ fill: "var(--dim)" }}>预测概率 →</text>
            <text x={34} y={20} fontSize={11} style={{ fill: "var(--dim)" }}>实际占比 ↑</text>
          </svg>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="text-xs font-bold text-[var(--dim)]">逐周查准率（衰减趋势）</p>
              <TrendLine values={focus.weeklyPrecision} color="#f472b6" label="逐周查准率" />
              <p className="text-xs text-[var(--dim)]">
                后两周 vs 前两周 {focus.decayDelta === null ? "—" : `${focus.decayDelta > 0 ? "+" : ""}${(focus.decayDelta * 100).toFixed(1)}pt`}
                {focus.decayDelta !== null && focus.decayDelta <= -0.05 ? " · 衰减告警，评估重训/阈值回调" : ""}
              </p>
            </div>
            <div>
              <p className="text-xs font-bold text-[var(--dim)]">逐周查全率</p>
              <TrendLine values={focus.weeklyRecall} color="#38bdf8" label="逐周查全率" />
              <p className="text-xs text-[var(--dim)]">样本周次为构造时间轴，趋势只作版本治理信号。</p>
            </div>
          </div>
          <h3 className="mt-4 font-bold text-[var(--text)]">使用特征漂移（PSI，早窗 vs 晚窗）</h3>
          <ul className="mt-2 space-y-1.5">
            {focus.drift.map((d) => (
              <li key={d.featureId} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-36 text-[var(--text)]">{featureById(d.featureId)?.name}</span>
                <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <span
                    className={`block h-full ${d.psi >= 0.25 ? "bg-red-500" : d.psi >= 0.1 ? "bg-amber-500" : "bg-emerald-500"}`}
                    style={{ width: `${Math.min(100, (d.psi / 0.4) * 100)}%` }}
                  />
                </span>
                <span className="mono font-bold text-[var(--text)]">{d.psi.toFixed(2)}</span>
                <Badge tone={psiTone(d.psi)}>{psiLabel(d.psi)}</Badge>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
            <span className="font-bold">覆盖场景</span>
            {fm.scenarios.map((sc) => (
              <button key={sc} type="button" onClick={() => onOpenScenario(sc)} className="rounded-full border border-indigo-400/50 px-2.5 py-1 font-semibold text-indigo-400">
                {scenarioMetaById(sc)?.name}
              </button>
            ))}
            <span className="ml-2">训练窗口：{fm.trainWindow} · {fm.onlineSince}</span>
          </div>
        </Panel>

        <Panel title="策略版本组成追溯">
          <div className="flex flex-wrap gap-2">
            {STRATEGIES.map((st) => (
              <button
                key={st.id}
                type="button"
                aria-pressed={focusStrategyId === st.id}
                onClick={() => setFocusStrategyId(st.id)}
                className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                  focusStrategyId === st.id ? "border-yellow-400 bg-yellow-400/15 text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)]"
                }`}
              >
                {st.name} · {st.status}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const h = strategyGraphHighlight(focusStrategy.id);
                onJumpGraph(h.nodes, h.edges, focusStrategy.id, "all");
              }}
              className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              <Network size={14} /> 图谱看组成
            </button>
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">{focusStrategy.effective} · {focusStrategy.changeNote}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-[var(--surface-2)] p-3">
              <h3 className="flex items-center gap-1.5 font-bold text-[var(--text)]"><Scale size={15} /> 组成规则（带版本）</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {focusStrategy.rules.map((r) => (
                  <li key={r.ruleId} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold text-[var(--text)]">{r.ruleId} {ruleById(r.ruleId)?.name}</span>
                    <span className="mono text-xs text-[var(--dim)]">{r.ruleVersion}</span>
                    <span className="text-xs text-[var(--dim)]">{r.note}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-lg bg-[var(--surface-2)] p-3">
              <h3 className="flex items-center gap-1.5 font-bold text-[var(--text)]"><Boxes size={15} /> 组成模型（带版本与权重）</h3>
              <ul className="mt-2 space-y-1.5 text-sm">
                {focusStrategy.models.map((m) => (
                  <li key={m.modelId} className="flex flex-wrap items-baseline gap-x-2">
                    <button type="button" onClick={() => setFocusModelId(m.modelId)} className="font-semibold text-pink-400">
                      {modelById(m.modelId)?.name}
                    </button>
                    <span className="mono text-xs text-[var(--dim)]">权重 {m.weight}</span>
                    <span className="text-xs text-[var(--dim)]">{m.note}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <MetricBox label="拦截线" value={`${focusStrategy.thresholds.intercept}`} sub="合成风险分" />
            <MetricBox label="转人工线" value={`${focusStrategy.thresholds.review}`} sub="审核队列" />
            <MetricBox label="限额线" value={`${focusStrategy.thresholds.limit}`} sub="下调日限额" />
            <MetricBox label="验证码线" value={`${focusStrategy.thresholds.captcha}`} sub="追加核验" />
          </div>
          <h3 className="mt-4 flex items-center gap-1.5 font-bold text-[var(--text)]">
            <GitCompareArrows size={16} /> 与前版 diff（组成真算）
          </h3>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--dim)]">
            {strategyDiff(focusStrategy, prevStrategy).map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            追溯口径：任一笔历史决策可由「策略版本 → 规则版本/模型版本/阈值套」还原当时口径；名字不变底下换版本（如模型别名静默换权重）会被版本实体暴露。
          </p>
        </Panel>
      </div>

      <Panel
        title="实验历史（挂策略版本比对 · 影子/小流量沉淀）"
        extra={<Badge tone="cyan"><History size={12} /> 实验实体 {EXPERIMENTS.length} · 已沉淀记录 {experimentRecords.length}</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          每个实验实体挂在策略版本上，与现网基线（策略 v12 默认参数）在同一批已成熟构造样本上双跑真算；结论沉淀后不随参数再变。
          点「沉淀为历史记录」把本次对照结果持久保存（刷新不丢，并写审计日志）。
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {experimentRows.map(({ e, cand, dRecall, dFpr, dLoss, dReview }) => (
            <section key={e.id} className="rounded-lg border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <FlaskConical size={16} className="text-sky-400" />
                <span className="font-bold text-[var(--text)]">{e.name}</span>
                <Badge tone={e.kind === "影子对账" ? "cyan" : "amber"}>{e.kind}</Badge>
                <Badge tone={e.status === "进行中" ? "amber" : "green"}>{e.status}</Badge>
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
                比对：{strategyById(e.strategyId)?.name} vs 基线 {strategyById(e.baselineStrategyId)?.name} · {e.period} · 来源：{e.source}
              </p>
              <div className="mono mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[13px] text-[var(--text)] sm:grid-cols-4">
                <span>查全 {fmtPct(BASE_SIDE.recall, 0)}→{fmtPct(cand.recall, 0)}<span className={dRecall >= 0 ? "text-emerald-500" : "text-red-500"}>（{dRecall >= 0 ? "+" : ""}{(dRecall * 100).toFixed(1)}pt）</span></span>
                <span>误报 {fmtPct(BASE_SIDE.fpr, 2)}→{fmtPct(cand.fpr, 2)}<span className={dFpr <= 0 ? "text-emerald-500" : "text-red-500"}>（{dFpr >= 0 ? "+" : ""}{(dFpr * 100).toFixed(2)}pt）</span></span>
                <span>资损 {fmtMoney(BASE_SIDE.loss)}→{fmtMoney(cand.loss)}</span>
                <span>队列 {BASE_SIDE.review}→{cand.review} 笔（{dReview >= 0 ? "+" : ""}{dReview}）</span>
              </div>
              <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">结论：{e.verdict}（资损变化 {dLoss <= 0 ? "减少" : "增加"} {fmtMoney(Math.abs(dLoss))}）</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const h = experimentGraphHighlight(e.id);
                    onJumpGraph(h.nodes, h.edges, e.id, "all");
                  }}
                  className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                >
                  <Network size={14} /> 图谱定位
                </button>
                <button
                  type="button"
                  disabled={savedExpId === e.id}
                  onClick={() => void saveExperiment(e)}
                  className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
                >
                  <Save size={14} /> {savedExpId === e.id ? "已沉淀为历史记录" : "沉淀为历史记录"}
                </button>
              </div>
            </section>
          ))}
        </div>
        {experimentRecords.length > 0 && (
          <>
            <h3 className="mt-4 font-bold text-[var(--text)]">已沉淀的实验记录（持久保存）</h3>
            <ul className="mt-2 space-y-2">
              {experimentRecords.map((r) => (
                <li key={r.id} className="rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6">
                  <span className="flex flex-wrap items-center gap-2">
                    <b className="text-[var(--text)]">{r.name}</b>
                    <Badge tone="cyan">{r.kind}</Badge>
                    <span className="text-xs text-[var(--dim)]">
                      挂 {strategyById(r.strategyId)?.name ?? r.strategyId} · {r.role} · {new Date(r.createdAt).toLocaleString("zh-CN")}
                    </span>
                  </span>
                  {r.verdict && <span className="block text-[var(--text)]">结论：{r.verdict}</span>}
                  {r.detail && <span className="block text-[var(--dim)]">{r.detail}</span>}
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
    </div>
  );
}

// ---------- 阈值联动模拟 ----------

interface LinkageResult {
  recall: number;
  fpr: number;
  precision: number;
  reviewQueue: number; // 转人工带笔数
  blocked: number; // 拦截笔数
  fp: number;
  fn: number;
  loss: number; // 漏检真欺诈金额（资损敞口）
  interceptedAmt: number;
  falseBlockedAmt: number;
  reviewHours: number;
}

function linkage(cfg: RuleConfig, sample: GovTxn[]): LinkageResult {
  const reviewLine = Math.max(5, cfg.threshold - 15);
  let tp = 0, fp = 0, fn = 0, tn = 0, reviewQueue = 0, blocked = 0;
  let loss = 0, interceptedAmt = 0, falseBlockedAmt = 0;
  for (const t of sample) {
    const score = scoreTxn(t, cfg).score;
    const isBlock = score >= cfg.threshold;
    const isReview = !isBlock && score >= reviewLine;
    if (isBlock) blocked++;
    if (isReview) reviewQueue++;
    const intervened = isBlock || isReview;
    if (t.label === "真欺诈") {
      if (intervened) { tp++; interceptedAmt += t.amount; }
      else { fn++; loss += t.amount; }
    } else if (intervened) { fp++; falseBlockedAmt += t.amount; }
    else tn++;
  }
  return {
    recall: tp + fn ? tp / (tp + fn) : 0,
    fpr: fp + tn ? fp / (fp + tn) : 0,
    precision: tp + fp ? tp / (tp + fp) : 0,
    reviewQueue,
    blocked,
    fp,
    fn,
    loss,
    interceptedAmt,
    falseBlockedAmt,
    reviewHours: (reviewQueue * REVIEW_MINUTES_PER_FP) / 60,
  };
}

export function ThresholdSimView({
  logAudit,
  onSaveExperiment,
  labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onSaveExperiment: SaveExperimentFn;
  labelOverrides: LabelOverrides;
}) {
  const sample = useMemo(() => maturedSample(labelOverrides), [labelOverrides]);
  const [cfg, setCfg] = useState<RuleConfig>(DEFAULT_RULES);
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<RuleConfig>) => {
    setCfg((prev) => ({ ...prev, ...patch }));
    setSaved(false);
  };
  const cur = useMemo(() => linkage(cfg, sample), [cfg, sample]);
  const base = useMemo(() => linkage(DEFAULT_RULES, sample), [sample]);
  const sweep = useMemo(
    () =>
      Array.from({ length: 15 }, (_, i) => 20 + i * 5).map((th) => ({
        th,
        ...linkage({ ...cfg, threshold: th }, sample),
      })),
    [cfg, sample],
  );
  const maxReview = Math.max(1, ...sweep.map((s) => s.reviewQueue + s.blocked));
  const maxLoss = Math.max(1, ...sweep.map((s) => s.loss));
  const line = (pick: (s: (typeof sweep)[number]) => number, max: number) =>
    sweep.map((s) => `${30 + ((s.th - 20) / 70) * 560},${190 - (pick(s) / max) * 165}`).join(" ");
  const curX = 30 + ((cfg.threshold - 20) / 70) * 560;

  const deltaPt = (v: number, b: number, invert = false, digits = 1) => {
    const d = (v - b) * 100;
    if (Math.abs(d) < 0.05) return <span className="text-[var(--dim)]">与现行持平</span>;
    const good = invert ? d < 0 : d > 0;
    return (
      <span className={good ? "text-emerald-500" : "text-red-500"}>
        {d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(digits)}pt vs 现行
      </span>
    );
  };
  const deltaNum = (v: number, b: number, unit: string, invert = false) => {
    const d = v - b;
    if (d === 0) return <span className="text-[var(--dim)]">与现行持平</span>;
    const good = invert ? d < 0 : d > 0;
    return (
      <span className={good ? "text-emerald-500" : "text-red-500"}>
        {d > 0 ? "▲" : "▼"} {Math.abs(Math.round(d)).toLocaleString()} {unit} vs 现行
      </span>
    );
  };

  const sliderRow = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    display: string,
    onChange: (v: number) => void,
    hint: string,
  ) => (
    <label className="block rounded-lg bg-[var(--surface-2)] p-3">
      <span className="flex flex-wrap items-baseline gap-2 text-sm font-bold text-[var(--text)]">
        {label}
        <span className="mono text-lg">{display}</span>
        <span className="text-xs font-normal text-[var(--dim)]">{hint}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full accent-cyan-500"
      />
    </label>
  );

  const summary = `拦截线 ${cfg.threshold}、R5 图关联度阈值 ${cfg.r5Graph}、R1 金额下限 ${fmtMoney(cfg.r1Amount)}：查全 ${fmtPct(cur.recall)}、误报 ${fmtPct(cur.fpr, 2)}、审核队列 ${cur.reviewQueue} 笔（约 ${cur.reviewHours.toFixed(1)} 小时）、资损敞口 ${fmtMoney(cur.loss)}（已成熟构造样本 ${sample.length} 笔真算，PoC 建议值）。`;

  return (
    <div className="space-y-4">
      <Panel title="阈值联动模拟（拖阈值，四指标实时联动）" extra={<Badge tone="cyan"><SlidersHorizontal size={12} /> 策略 v12 参数面</Badge>}>
        <p className="text-sm leading-6 text-[var(--dim)]">
          {caliberText(labelOverrides)}在同一批样本上拖动三个阈值，查全、误报、审核量、资损四指标同屏联动真算：
          合成风险分 ≥ 拦截线为拦截，[拦截线−15, 拦截线）为转人工审核带，带内真欺诈计入查全、良性计入误报与审核量；
          资损敞口 = 未被拦截/审核拦下的真欺诈金额。现行基线为策略 v12 默认参数（拦截线 45、R5 阈值 70、R1 下限 ¥30,000），阈值均为 PoC 建议值。
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {sliderRow("拦截线（合成风险分 ≥）", cfg.threshold, 20, 90, 1, `${cfg.threshold}`, (v) => set({ threshold: v }), "主工作点：下移查全↑误报/审核↑资损↓")}
          {sliderRow("R5 图关联度阈值", cfg.r5Graph, 30, 95, 1, `${cfg.r5Graph}`, (v) => set({ r5Graph: v }), "团伙图特征灵敏度（40 起部分计分）")}
          {sliderRow("R1 夜间大额金额下限", cfg.r1Amount, 5000, 80000, 1000, fmtMoney(cfg.r1Amount), (v) => set({ r1Amount: v }), "夜间大额规则触发门槛")}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => { setCfg(DEFAULT_RULES); setSaved(false); }} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            回到现行 v12
          </button>
          <button type="button" onClick={() => set({ threshold: 38, r5Graph: 55 })} className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">
            预置：激进（拦截线 38 + R5 55）
          </button>
          <button type="button" onClick={() => set({ threshold: 60, r5Graph: 85 })} className="rounded-full border border-emerald-500/50 px-3 py-1.5 text-sm font-semibold text-emerald-500">
            预置：保守（拦截线 60 + R5 85）
          </button>
          <button
            type="button"
            onClick={() => logAudit("阈值联动", `阈值联动模拟快照：${summary}`)}
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            记录快照到审计日志
          </button>
          <button
            type="button"
            disabled={saved}
            onClick={() => {
              void onSaveExperiment({
                name: `阈值联动模拟 · 拦截线 ${cfg.threshold}/R5 ${cfg.r5Graph}`,
                kind: "阈值联动模拟",
                strategyId: "STG-V12",
                verdict: `查全 ${fmtPct(cur.recall)}、误报 ${fmtPct(cur.fpr, 2)}、审核 ${cur.reviewQueue} 笔、资损 ${fmtMoney(cur.loss)}`,
                detail: summary,
              }).then(() => setSaved(true));
            }}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
          >
            <Save size={14} /> {saved ? "已沉淀为实验记录" : "沉淀为实验记录"}
          </button>
        </div>
      </Panel>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            name: "查全率 Recall",
            icon: <Gauge size={16} className="text-cyan-500" />,
            value: fmtPct(cur.recall),
            sub: <>{deltaPt(cur.recall, base.recall)} · 漏检 {cur.fn} 笔</>,
          },
          {
            name: "误报率 FPR",
            icon: <TrendingDown size={16} className="text-red-500" />,
            value: fmtPct(cur.fpr, 2),
            sub: <>{deltaPt(cur.fpr, base.fpr, true, 2)} · 误报 {cur.fp} 笔 · 精确率 {fmtPct(cur.precision, 0)}</>,
          },
          {
            name: "审核量（转人工带）",
            icon: <History size={16} className="text-amber-500" />,
            value: `${cur.reviewQueue.toLocaleString()} 笔`,
            sub: <>{deltaNum(cur.reviewQueue, base.reviewQueue, "笔", true)} · 约 {cur.reviewHours.toFixed(1)} 审核小时 · 拦截 {cur.blocked} 笔</>,
          },
          {
            name: "资损敞口（漏检金额）",
            icon: <Scale size={16} className="text-rose-500" />,
            value: fmtMoney(cur.loss),
            sub: (
              <span className={cur.loss <= base.loss ? "text-emerald-500" : "text-red-500"}>
                {cur.loss <= base.loss ? "▼ 减少" : "▲ 增加"} {fmtMoney(Math.abs(cur.loss - base.loss))} vs 现行 · 拦下 {fmtMoney(cur.interceptedAmt)}
              </span>
            ),
          },
        ].map((m) => (
          <section key={m.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--dim)]">{m.icon}{m.name}</h3>
            <p className="mono mt-1 text-3xl font-bold text-[var(--text)]">{m.value}</p>
            <p className="mt-1 text-xs leading-5">{m.sub}</p>
          </section>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Panel title="拦截线扫描：四指标联动曲线（R5/R1 保持当前值）">
          <svg viewBox="0 0 620 220" className="w-full" role="img" aria-label="拦截线扫描联动曲线">
            <line x1={30} y1={190} x2={590} y2={190} stroke="var(--border)" />
            <line x1={30} y1={25} x2={30} y2={190} stroke="var(--border)" />
            <line x1={curX} y1={25} x2={curX} y2={190} stroke="#f87171" strokeDasharray="4 4" />
            <polyline points={line((s) => s.recall, 1)} fill="none" stroke="#22d3ee" strokeWidth={2.5} />
            <polyline points={line((s) => s.fpr, Math.max(0.05, ...sweep.map((s) => s.fpr)))} fill="none" stroke="#f87171" strokeWidth={2.5} />
            <polyline points={line((s) => s.reviewQueue + s.blocked, maxReview)} fill="none" stroke="#fbbf24" strokeWidth={2.5} />
            <polyline points={line((s) => s.loss, maxLoss)} fill="none" stroke="#fb7185" strokeWidth={2.5} strokeDasharray="6 4" />
            {[20, 35, 45, 60, 75, 90].map((th) => (
              <text key={th} x={30 + ((th - 20) / 70) * 560} y={208} textAnchor="middle" fontSize={11} style={{ fill: "var(--dim)" }}>
                {th}
              </text>
            ))}
            <text x={590} y={208} textAnchor="end" fontSize={11} style={{ fill: "var(--dim)" }}>拦截线 →</text>
            <text x={curX} y={18} textAnchor="middle" fontSize={12} fontWeight={700} fill="#f87171">
              当前 {cfg.threshold}
            </text>
          </svg>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
            <span><b className="text-cyan-500">— 查全率</b>（左轴 0–100%）</span>
            <span><b className="text-red-500">— 误报率</b>（按最大值归一）</span>
            <span><b className="text-amber-500">— 处置量（审核+拦截）</b>（归一）</span>
            <span><b className="text-rose-400">┄ 资损敞口</b>（归一）</span>
            <span>红虚线为当前拦截线，拖动上方滑杆实时移动。</span>
          </p>
          <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
            读法：拦截线左移（更激进）查全与资损改善，但误报与审核量同步抬升；右移则相反。拐点通常在查全曲线变平、误报/审核曲线陡升之前——
            结合审核人力上限（PoC：单日队列增幅 ≤15%）选工作点，再走影子双跑验证，不要直接改现网。
          </p>
        </Panel>

        <Panel title="敏感性：拦截线 ±5 / ±10">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">拦截线</th>
                <th className="px-2 py-2 font-semibold">查全</th>
                <th className="px-2 py-2 font-semibold">误报</th>
                <th className="px-2 py-2 font-semibold">审核</th>
                <th className="px-2 py-2 font-semibold">资损</th>
              </tr>
            </thead>
            <tbody>
              {[-10, -5, 0, 5, 10].map((d) => {
                const th = Math.max(20, Math.min(90, cfg.threshold + d));
                const r = linkage({ ...cfg, threshold: th }, sample);
                return (
                  <tr key={d} className={`border-b border-[var(--border)] last:border-0 ${d === 0 ? "bg-[var(--surface-2)] font-bold" : ""}`}>
                    <td className="mono px-2 py-2 text-[var(--text)]">{th}{d === 0 ? "（当前）" : ""}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(r.recall, 0)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtPct(r.fpr, 2)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{r.reviewQueue} 笔</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{fmtMoney(r.loss)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-3 space-y-1.5 text-sm leading-6 text-[var(--dim)]">
            <p className="flex items-start gap-1.5">
              <ArrowRight size={15} className="mt-1 shrink-0 text-cyan-500" />
              当前工作点：查全 {fmtPct(cur.recall)}、误报 {fmtPct(cur.fpr, 2)}、审核 {cur.reviewQueue} 笔、资损 {fmtMoney(cur.loss)}；误拦良性金额 {fmtMoney(cur.falseBlockedAmt)}。
            </p>
            <p>
              审核人力按 12 分钟/笔（PoC）估算约 {cur.reviewHours.toFixed(1)} 小时；若队列增幅超人力上限，先收紧 R5/R1 条件再下移拦截线。
            </p>
            <p>模拟结论可沉淀为实验记录（挂策略 v12），在「模型·策略·实验治理」的实验历史中回看。</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}

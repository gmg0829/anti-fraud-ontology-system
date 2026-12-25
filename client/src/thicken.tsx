import { useMemo, useState, type ReactNode } from "react";
import {
  Calculator,
  GitCompareArrows,
  History,
  Network,
  RotateCcw,
  Save,
  Scale,
  TriangleAlert,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../server/src/actions";
import { Badge, Panel } from "./views";

const FIELDS = actionFields<typeof Actions>();
import { EDGES, NODE_TYPE_LABEL, NODES, type NodeType } from "./data";
import {
  ALL_EDGES,
  ALL_NODES,
  DEFAULT_RULES,
  fmtMoney,
  fmtPct,
  scoreTxn,
  type GovTxn,
  type JumpGraphFn,
} from "./governance";
import type { SaveExperimentFn } from "./model-gov";
import {
  aucOf,
  caliberText,
  confusion,
  maturedSample,
  type LabelOverrides as MetricLabelOverrides,
} from "./metrics";

// 本批做厚三模块：决策模型 A/B 面板 / 本体版本管理 / 成本收益计算器。
// 共同口径：同批 6 周脱敏构造样本（标签已成熟子集，point-in-time），
// 指标在样本上真算；Jev / Qwen 的分数由构造示意打分函数生成（权重 +
// 确定性噪声模拟模型输出分布），延迟与单价为可编辑示意参数，均非厂商
// 实测或报价。阈值、成本参数为 PoC 建议值，需真实数据标定。

type LabelOverrides = MetricLabelOverrides;

/** 已成熟标注子集（统一指标引擎，含调查员标注回流）。 */
export function maturedRows(labelOverrides?: LabelOverrides): GovTxn[] {
  return maturedSample(labelOverrides);
}

export function MetricBox({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="rounded-lg bg-[var(--surface-2)] p-3">
      <p className="text-xs font-semibold text-[var(--dim)]">{label}</p>
      <p className="mono mt-1 text-xl font-bold text-[var(--text)]">{value}</p>
      {sub && <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{sub}</p>}
    </div>
  );
}

export function SliderRow({
  label, value, min, max, step, display, hint, onChange,
}: {
  label: string; value: number; min: number; max: number; step: number;
  display: string; hint?: string; onChange: (v: number) => void;
}) {
  return (
    <label className="block rounded-lg bg-[var(--surface-2)] p-3">
      <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-[var(--text)]">
        {label}
        <span className="mono text-lg">{display}</span>
        {hint && <span className="text-xs font-normal text-[var(--dim)]">{hint}</span>}
      </span>
      <input
        type="range" min={min} max={max} step={step} value={value} aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full accent-cyan-500"
      />
    </label>
  );
}

export const fmtWan = (n: number): string => {
  const abs = Math.abs(n);
  if (abs >= 1e8) return `¥${(n / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `¥${(n / 1e4).toFixed(1)}万`;
  return fmtMoney(n);
};

// ================= 1. 决策模型 A/B 面板 =================

type ArmKey = "rules" | "jev" | "qwen";

interface ArmMeta {
  key: ArmKey;
  name: string;
  color: string;
  desc: string;
  defaultThreshold: number;
  p50: number; // 示意延迟 ms
  p99: number;
  costPerK: number; // 示意单价 元/千笔
}

const ARMS: ArmMeta[] = [
  {
    key: "rules", name: "纯规则（策略 v12）", color: "#22d3ee", defaultThreshold: 45,
    desc: "R1–R6 合成风险分，现行拦截线 45。确定性、可解释、零边际调用成本。",
    p50: 6, p99: 14, costPerK: 0.02,
  },
  {
    key: "jev", name: "Jev 决策模型（示意）", color: "#a78bfa", defaultThreshold: 38,
    desc: "结构化决策模型示意打分：重图关联与上下文交互，含良性共享解释压分。分数为构造示意，非 Jev 实测。",
    p50: 28, p99: 65, costPerK: 1.2,
  },
  {
    key: "qwen", name: "Qwen 大模型（示意）", color: "#fbbf24", defaultThreshold: 38,
    desc: "大模型语义判断示意打分：重金额/时段/商户语义，图信号权重低、输出方差大。分数为构造示意，非 Qwen 实测。",
    p50: 420, p99: 1100, costPerK: 18,
  },
];

const hash01 = (s: string): number => {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
};

/** 三臂示意打分（同一批样本、同一特征面；模型臂含确定性噪声模拟输出分布）。 */
function armScore(key: ArmKey, t: GovTxn): number {
  const ruleScore = scoreTxn(t, DEFAULT_RULES).score;
  if (key === "rules") return ruleScore;
  if (key === "jev") {
    const raw =
      0.38 * ruleScore + 0.3 * t.graphScore +
      (t.newDevice && t.remoteIp ? 8 : 0) +
      (t.hour < 5 && t.amount >= 30000 ? 5 : 0) +
      (t.merchantRisk === "高" ? 5 : t.merchantRisk === "中" ? 2 : 0) +
      (t.fastInOut ? 4 : 0) -
      (t.graphScore >= 35 && t.graphScore < 55 && !t.newDevice && t.merchantRisk === "低" ? 10 : 0) +
      (hash01(`${t.id}jev`) - 0.5) * 16;
    return Math.max(0, Math.min(100, Math.round(raw)));
  }
  const raw =
    0.26 * ruleScore + 0.14 * t.graphScore +
    Math.min(1, t.amount / 50000) * 12 +
    (t.hour < 5 ? 8 : 0) + (t.newDevice ? 8 : 0) + (t.remoteIp ? 6 : 0) +
    (t.merchantRisk === "高" ? 9 : t.merchantRisk === "中" ? 4 : 0) +
    (t.fastInOut ? 8 : 0) +
    (hash01(`${t.id}qwen`) - 0.5) * 24;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

interface ArmResult {
  tp: number; fp: number; fn: number; tn: number;
  precision: number; recall: number; fpr: number; f1: number; auc: number;
  flagged: number; interceptedAmt: number; missedAmt: number; falseBlockedAmt: number;
}

function evaluateArm(rows: GovTxn[], key: ArmKey, threshold: number): ArmResult {
  const c = confusion(rows, (t) => armScore(key, t), threshold);
  return {
    tp: c.tp, fp: c.fp, fn: c.fn, tn: c.tn,
    precision: c.precision, recall: c.recall, fpr: c.fpr, f1: c.f1,
    auc: aucOf(rows, (t) => armScore(key, t)),
    flagged: c.flagged,
    interceptedAmt: c.interceptedAmt,
    missedAmt: c.missedAmt,
    falseBlockedAmt: c.falseBlockedAmt,
  };
}

export function DecisionABView({
  logAudit, onSaveExperiment, labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onSaveExperiment: SaveExperimentFn;
  labelOverrides: LabelOverrides;
}) {
  const rows = useMemo(() => maturedRows(labelOverrides), [labelOverrides]);
  const [thresholds, setThresholds] = useState<Record<ArmKey, number>>({ rules: 45, jev: 38, qwen: 38 });
  const [params, setParams] = useState<Record<ArmKey, { p50: number; p99: number; costPerK: number }>>({
    rules: { p50: 6, p99: 14, costPerK: 0.02 },
    jev: { p50: 28, p99: 65, costPerK: 1.2 },
    qwen: { p50: 420, p99: 1100, costPerK: 18 },
  });
  const [saved, setSaved] = useState(false);
  const [alignNote, setAlignNote] = useState("");

  const results = useMemo(() => {
    const out = {} as Record<ArmKey, ArmResult>;
    for (const arm of ARMS) out[arm.key] = evaluateArm(rows, arm.key, thresholds[arm.key]);
    return out;
  }, [rows, thresholds]);

  const fraudN = rows.filter((t) => t.label === "真欺诈").length;
  // 标注回流影响：同一阈值下与「无回流」对照，标注改判直接体现在三臂指标差
  const baseRows = useMemo(() => maturedSample(), []);
  const baseResults = useMemo(() => {
    const out = {} as Record<ArmKey, ArmResult>;
    for (const arm of ARMS) out[arm.key] = evaluateArm(baseRows, arm.key, thresholds[arm.key]);
    return out;
  }, [baseRows, thresholds]);
  const baseFraudN = baseRows.filter((t) => t.label === "真欺诈").length;

  // 阈值扫描曲线（查全 vs 误报率）
  const curves = useMemo(() => {
    const out = {} as Record<ArmKey, { fpr: number; recall: number }[]>;
    for (const arm of ARMS) {
      out[arm.key] = [];
      for (let th = 95; th >= 5; th -= 3) {
        const r = evaluateArm(rows, arm.key, th);
        out[arm.key].push({ fpr: r.fpr, recall: r.recall });
      }
    }
    return out;
  }, [rows]);
  const maxFpr = Math.max(0.04, ...ARMS.flatMap((a) => curves[a.key].map((p) => p.fpr)));
  const curvePoints = (key: ArmKey) =>
    curves[key].map((p) => `${(p.fpr / maxFpr) * 290 + 25},${168 - p.recall * 150}`).join(" ");

  // 灰区路由混合方案：规则分 ≥65 直接拦截、<25 直接放行、[25,65) 才调用模型臂
  const grayRows = rows.filter((t) => {
    const s = armScore("rules", t);
    return s >= 25 && s < 65;
  });
  const grayShare = rows.length ? grayRows.length / rows.length : 0;
  const hybrid = (key: "jev" | "qwen"): ArmResult => {
    let tp = 0, fp = 0, fn = 0, tn = 0, interceptedAmt = 0, missedAmt = 0, falseBlockedAmt = 0;
    for (const t of rows) {
      const rs = armScore("rules", t);
      const flagged = rs >= 65 ? true : rs < 25 ? false : armScore(key, t) >= thresholds[key];
      if (t.label === "真欺诈") {
        if (flagged) { tp++; interceptedAmt += t.amount; }
        else { fn++; missedAmt += t.amount; }
      } else if (flagged) { fp++; falseBlockedAmt += t.amount; }
      else tn++;
    }
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    return {
      tp, fp, fn, tn, precision, recall,
      fpr: fp + tn ? fp / (fp + tn) : 0,
      f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
      auc: 0, flagged: tp + fp, interceptedAmt, missedAmt, falseBlockedAmt,
    };
  };
  const hybridJev = hybrid("jev");
  const hybridQwen = hybrid("qwen");

  // 分歧样本：三臂判定不一致，按金额降序
  const disagreements = useMemo(() => {
    return rows
      .map((t) => ({
        t,
        flags: {
          rules: armScore("rules", t) >= thresholds.rules,
          jev: armScore("jev", t) >= thresholds.jev,
          qwen: armScore("qwen", t) >= thresholds.qwen,
        },
        scores: { rules: armScore("rules", t), jev: armScore("jev", t), qwen: armScore("qwen", t) },
      }))
      .filter((r) => !(r.flags.rules === r.flags.jev && r.flags.jev === r.flags.qwen))
      .sort((a, b) => b.t.amount - a.t.amount);
  }, [rows, thresholds]);
  const onlyCatch = (key: ArmKey) =>
    disagreements.filter(
      (r) => r.t.label === "真欺诈" && r.flags[key] &&
        ARMS.filter((a) => a.key !== key).every((a) => !r.flags[a.key]),
    ).length;

  const align = (mode: "recall" | "fpr") => {
    const target = mode === "recall" ? results.rules.recall : results.rules.fpr;
    const next = { ...thresholds };
    for (const key of ["jev", "qwen"] as const) {
      let bestTh = thresholds[key];
      let bestDiff = Infinity;
      for (let th = 5; th <= 95; th++) {
        const r = evaluateArm(rows, key, th);
        const diff = Math.abs((mode === "recall" ? r.recall : r.fpr) - target);
        if (diff < bestDiff) { bestDiff = diff; bestTh = th; }
      }
      next[key] = bestTh;
    }
    setThresholds(next);
    setSaved(false);
    const note = mode === "recall"
      ? `已按纯规则当前查全 ${fmtPct(target)} 对齐 Jev/Qwen 阈值（Jev ${next.jev}、Qwen ${next.qwen}），此时比查准与误报。`
      : `已按纯规则当前误报率 ${fmtPct(target, 2)} 对齐 Jev/Qwen 阈值（Jev ${next.jev}、Qwen ${next.qwen}），此时比查全。`;
    setAlignNote(note);
    logAudit("决策A/B", `决策模型 A/B ${mode === "recall" ? "同查全" : "同误报"}对齐：${note}（同批已成熟构造样本 ${rows.length} 笔，模型分数为示意打分）。`);
  };

  const summary = ARMS.map((a) => {
    const r = results[a.key];
    return `${a.name} 阈值${thresholds[a.key]} 查准${fmtPct(r.precision)}/查全${fmtPct(r.recall)}/误报${fmtPct(r.fpr, 2)}/AUC ${r.auc.toFixed(3)}`;
  }).join("；") + `。同批已成熟构造样本 ${rows.length} 笔（真欺诈 ${fraudN}），Jev/Qwen 分数与延迟单价为示意口径，非实测。`;

  const bestF1 = ARMS.reduce((best, a) => (results[a.key].f1 > results[best.key].f1 ? a : best), ARMS[0] as ArmMeta);
  const withinBudget = ARMS.filter((a) => params[a.key].p99 <= 70);

  return (
    <div className="space-y-4">
      <Panel
        title="决策模型 A/B 面板（Jev / Qwen / 纯规则同批对照）"
        extra={<Badge tone="amber"><TriangleAlert size={12} /> 模型分数为示意打分，非实测</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          同一批已成熟构造样本（{rows.length.toLocaleString()} 笔，其中真欺诈 {fraudN} 笔，point-in-time 口径与规则治理一致）
          同时过三臂：纯规则为策略 v12 合成风险分；Jev / Qwen 为<b className="text-[var(--text)]">构造示意打分函数</b>
          （权重刻画各自信号偏好 + 确定性噪声模拟输出分布），<b className="text-[var(--text)]">不是 Jev / Qwen 的实测分数</b>，
          延迟与单价为可编辑示意参数、非厂商报价。本面板真算的是对照方法本身：同批样本、查准查全、延迟预算、成本与灰区路由的相对取舍。
          未命中良性无标签回流不计入，查准/误报只看臂间相对差异。
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {ARMS.map((arm) => (
            <SliderRow
              key={arm.key}
              label={`${arm.name} 阈值`}
              value={thresholds[arm.key]} min={5} max={95} step={1}
              display={`${thresholds[arm.key]}`}
              hint={arm.desc}
              onChange={(v) => { setThresholds({ ...thresholds, [arm.key]: v }); setSaved(false); }}
            />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => align("recall")} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            同查全对齐（比查准）
          </button>
          <button type="button" onClick={() => align("fpr")} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            同误报对齐（比查全）
          </button>
          <button
            type="button"
            onClick={() => { setThresholds({ rules: 45, jev: 38, qwen: 38 }); setAlignNote(""); setSaved(false); }}
            className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            回到默认工作点
          </button>
          <button
            type="button"
            onClick={() => logAudit("决策A/B", `决策模型 A/B 快照：${summary}`)}
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            记录快照到审计日志
          </button>
          <button
            type="button" disabled={saved}
            onClick={() => {
              void onSaveExperiment({
                name: `决策模型 A/B · 规则${thresholds.rules}/Jev${thresholds.jev}/Qwen${thresholds.qwen}`,
                kind: "决策模型A/B",
                strategyId: "STG-V12",
                verdict: `F1 最高 ${bestF1.name}（${results[bestF1.key].f1.toFixed(3)}）；70ms 预算内 ${withinBudget.map((a) => a.name).join("、") || "无"}`,
                detail: summary,
              }).then(() => setSaved(true));
            }}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
          >
            <Save size={14} /> {saved ? "已沉淀为实验记录" : "沉淀为实验记录"}
          </button>
        </div>
        {alignNote && <p className="mt-2 text-sm text-cyan-500">{alignNote}</p>}
        <div className="mt-3 rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--dim)]">
          <b className="text-[var(--text)]">标注回流闭环</b>：{caliberText(labelOverrides)}
          {labelOverrides.size === 0 ? (
            <>当前无调查员标注回流，三臂指标为构造标签口径；去「调查员工作台」标注命中交易（GT-*）后，本面板样本与查准/查全会立即重算。</>
          ) : (
            <>
              已回流 {labelOverrides.size} 条：真欺诈 {baseFraudN} → {fraudN} 笔。
              {ARMS.map((a) => {
                const dP = (results[a.key].precision - baseResults[a.key].precision) * 100;
                const dR = (results[a.key].recall - baseResults[a.key].recall) * 100;
                return (
                  <span key={a.key} className="ml-2 whitespace-nowrap">
                    {a.name} 查准 {dP >= 0 ? "+" : ""}{dP.toFixed(1)}pt / 查全 {dR >= 0 ? "+" : ""}{dR.toFixed(1)}pt
                  </span>
                );
              })}
              （与无回流同阈值对照；标注与构造标签一致时差值为 0，属正常。）
            </>
          )}
        </div>
      </Panel>

      <Panel title="三臂同屏对照（当前阈值）" extra={<Badge tone="cyan"><GitCompareArrows size={12} /> 同批样本真算</Badge>}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">指标</th>
                {ARMS.map((a) => (
                  <th key={a.key} className="px-2 py-2 font-semibold">
                    <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: a.color }} />
                    {a.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="mono">
              {(
                [
                  ["查准率 Precision", (r: ArmResult) => `${fmtPct(r.precision)}（TP ${r.tp}/FP ${r.fp}）`],
                  ["查全率 Recall", (r: ArmResult) => `${fmtPct(r.recall)}（漏检 ${r.fn}）`],
                  ["误报率 FPR", (r: ArmResult) => fmtPct(r.fpr, 2)],
                  ["F1", (r: ArmResult) => r.f1.toFixed(3)],
                  ["AUC（阈值无关）", (r: ArmResult) => r.auc.toFixed(3)],
                  ["处置队列（笔）", (r: ArmResult) => `${r.flagged}`],
                  ["拦截欺诈金额", (r: ArmResult) => fmtWan(r.interceptedAmt)],
                  ["漏检资损敞口", (r: ArmResult) => fmtWan(r.missedAmt)],
                  ["误拦良性金额", (r: ArmResult) => fmtWan(r.falseBlockedAmt)],
                ] as [string, (r: ArmResult) => string][]
              ).map(([label, fn]) => (
                <tr key={label} className="border-b border-[var(--border)]/60">
                  <td className="px-2 py-2 font-sans text-[var(--dim)]">{label}</td>
                  {ARMS.map((a) => (
                    <td key={a.key} className="px-2 py-2 text-[var(--text)]">{fn(results[a.key])}</td>
                  ))}
                </tr>
              ))}
              <tr className="border-b border-[var(--border)]/60">
                <td className="px-2 py-2 font-sans text-[var(--dim)]">延迟 P50 / P99（示意）</td>
                {ARMS.map((a) => (
                  <td key={a.key} className={`px-2 py-2 ${params[a.key].p99 > 70 ? "text-red-500" : "text-[var(--text)]"}`}>
                    {params[a.key].p50}ms / {params[a.key].p99}ms{params[a.key].p99 > 70 ? "（超 70ms 预算）" : ""}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-2 py-2 font-sans text-[var(--dim)]">调用成本（示意，元/千笔）</td>
                {ARMS.map((a) => (
                  <td key={a.key} className="px-2 py-2 text-[var(--text)]">
                    ¥{params[a.key].costPerK.toFixed(2)}
                    <span className="block text-xs text-[var(--dim)]">日均百万笔全量 ≈ {fmtWan(params[a.key].costPerK * 1000)}/日</span>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-sm font-bold text-[var(--text)]">查准 / 查全 / F1</p>
            <div className="space-y-2">
              {ARMS.map((a) => {
                const r = results[a.key];
                return (
                  <div key={a.key} className="space-y-1">
                    <p className="text-xs font-semibold" style={{ color: a.color }}>{a.name}</p>
                    {([["查准", r.precision], ["查全", r.recall], ["F1", r.f1]] as [string, number][]).map(([label, v]) => (
                      <div key={label} className="flex items-center gap-2 text-xs text-[var(--dim)]">
                        <span className="w-8 shrink-0">{label}</span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                          <div className="h-full" style={{ width: `${v * 100}%`, background: a.color }} />
                        </div>
                        <span className="mono w-14 shrink-0 text-right text-[var(--text)]">{fmtPct(v)}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-bold text-[var(--text)]">阈值扫描：查全 vs 误报率（圆点为当前工作点）</p>
            <svg viewBox="0 0 330 190" className="w-full rounded-lg bg-[var(--surface-2)]" role="img" aria-label="三臂查全率与误报率阈值扫描曲线">
              <line x1={25} y1={168} x2={315} y2={168} stroke="var(--border)" />
              <line x1={25} y1={18} x2={25} y2={168} stroke="var(--border)" />
              <text x={25} y={184} fontSize={10} fill="var(--dim)">误报率 0</text>
              <text x={272} y={184} fontSize={10} fill="var(--dim)">{fmtPct(maxFpr, 1)}</text>
              <text x={2} y={22} fontSize={10} fill="var(--dim)">查全</text>
              {ARMS.map((a) => (
                <g key={a.key}>
                  <polyline points={curvePoints(a.key)} fill="none" stroke={a.color} strokeWidth={2.5} />
                  <circle
                    cx={(results[a.key].fpr / maxFpr) * 290 + 25}
                    cy={168 - results[a.key].recall * 150}
                    r={5} fill={a.color} stroke="var(--surface)" strokeWidth={2}
                  />
                </g>
              ))}
            </svg>
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
              曲线越靠左上越好；AUC 已在上表真算。模型臂曲线为示意打分分布，不代表厂商模型真实 ROC。
            </p>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="延迟与成本参数（示意，可编辑）" extra={<Badge tone="amber">非厂商报价</Badge>}>
          <div className="space-y-3">
            {ARMS.map((a) => (
              <div key={a.key} className="rounded-lg bg-[var(--surface-2)] p-3">
                <p className="text-sm font-bold" style={{ color: a.color }}>{a.name}</p>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-[var(--dim)]">
                  {(
                    [
                      ["P50 ms", "p50", 1, 2000, 1],
                      ["P99 ms", "p99", 1, 3000, 1],
                      ["元/千笔", "costPerK", 0, 100, 0.01],
                    ] as [string, "p50" | "p99" | "costPerK", number, number, number][]
                  ).map(([label, field, min, max, step]) => (
                    <label key={field} className="block">
                      {label}
                      <input
                        type="number" min={min} max={max} step={step}
                        aria-label={`${a.name} ${label}`}
                        value={params[a.key][field]}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) setParams({ ...params, [a.key]: { ...params[a.key], [field]: v } });
                        }}
                        className="mono mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
                      />
                    </label>
                  ))}
                </div>
                <div className="mt-2 flex items-center gap-2 text-xs text-[var(--dim)]">
                  <span className="shrink-0">P99 对 70ms 预算</span>
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface)]">
                    <div
                      className={`h-full ${params[a.key].p99 > 70 ? "bg-red-500" : "bg-emerald-500"}`}
                      style={{ width: `${Math.min(100, (params[a.key].p99 / 70) * 100)}%` }}
                    />
                  </div>
                  <span className="mono shrink-0">{params[a.key].p99}ms</span>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--dim)]">
            判读（按当前示意参数真算）：F1 最高为 <b className="text-[var(--text)]">{bestF1.name}</b>；
            70ms 同步预算内仅 {withinBudget.map((a) => a.name).join("、") || "无"}，
            超预算臂只能走灰区异步或转人工前置，不能全量同步串行。
          </p>
        </Panel>

        <Panel title="灰区路由混合方案（规则定界 + 模型只判灰区）" extra={<Badge tone="cyan">真算</Badge>}>
          <p className="text-sm leading-6 text-[var(--dim)]">
            规则分 ≥65 直接拦截、&lt;25 直接放行，灰区 [25, 65) 共 {grayRows.length} 笔
            （占样本 {fmtPct(grayShare)}）才调用模型臂。混合指标在同批样本上真算；
            混合延迟/成本按灰区占比折算（示意参数）。
          </p>
          <div className="mt-3 space-y-3">
            {(
              [
                ["规则 + Jev 灰区", hybridJev, "jev" as const],
                ["规则 + Qwen 灰区", hybridQwen, "qwen" as const],
              ] as [string, ArmResult, "jev" | "qwen"][]
            ).map(([name, r, key]) => (
              <div key={key} className="rounded-lg bg-[var(--surface-2)] p-3 text-sm">
                <p className="font-bold text-[var(--text)]">{name}</p>
                <p className="mono mt-1 leading-6 text-[var(--dim)]">
                  查准 {fmtPct(r.precision)} · 查全 {fmtPct(r.recall)} · 误报 {fmtPct(r.fpr, 2)} · F1 {r.f1.toFixed(3)}
                  <br />
                  漏检敞口 {fmtWan(r.missedAmt)} · 处置队列 {r.flagged} 笔
                  <br />
                  折算 P50 ≈ {Math.round(params.rules.p50 + grayShare * params[key].p50)}ms ·
                  成本 ≈ ¥{(params.rules.costPerK + grayShare * params[key].costPerK).toFixed(2)}/千笔
                  （全量调用 ¥{params[key].costPerK.toFixed(2)}/千笔）
                </p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--dim)]">
            独占抓获（仅本臂拦下的真欺诈）：纯规则 {onlyCatch("rules")} 笔、Jev {onlyCatch("jev")} 笔、
            Qwen {onlyCatch("qwen")} 笔；三臂判定分歧共 {disagreements.length} 笔。
            混合方案的价值不在单臂最优，而在把昂贵/慢的模型调用压缩到灰区占比内。
          </p>
        </Panel>
      </div>

      <Panel title="分歧样本下钻（金额降序，前 8 笔）" extra={<Badge tone="gray">脱敏构造样本</Badge>}>
        {disagreements.length === 0 ? (
          <p className="text-sm text-[var(--dim)]">当前阈值下三臂判定完全一致，无分歧样本。</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {disagreements.slice(0, 8).map(({ t, flags, scores }) => (
              <li key={t.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-sm">
                <span className="mono font-bold text-[var(--text)]">{t.id}</span>
                <span className={t.label === "真欺诈" ? "font-semibold text-red-500" : "font-semibold text-emerald-500"}>{t.label}</span>
                <span className="mono text-[var(--dim)]">{fmtMoney(t.amount)} · {String(t.hour).padStart(2, "0")}:00 · 图关联 {t.graphScore}{t.newDevice ? " · 新设备" : ""}{t.remoteIp ? " · 异地IP" : ""}{t.fastInOut ? " · 快进快出" : ""} · 收款方{t.merchantRisk}风险</span>
                <span className="mono ml-auto text-xs text-[var(--dim)]">
                  {ARMS.map((a) => (
                    <span key={a.key} className="mr-2" style={{ color: a.color }}>
                      {a.key === "rules" ? "规则" : a.key === "jev" ? "Jev" : "Qwen"} {scores[a.key]}{flags[a.key] ? " 拦" : " 放"}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

// ================= 2. 本体版本管理 =================

export interface OntologyVersionRow {
  id: number;
  versionLabel: string;
  baseLabel: string;
  kind: "edit" | "rollback" | "branch" | "merge";
  changeNote: string;
  snapshotJson: string;
  role: string;
  createdAt: string;
}

export interface TypeDef {
  key: string;
  label: string;
  group: string;
  count: number; // 当前图谱实例数（定义变更不改变实例数）
  definition: string;
  attributes: string[];
  status: "启用" | "已弃用";
}

export interface OntologySnapshot {
  entityTypes: TypeDef[];
  edgeTypes: TypeDef[];
}

const countBy = <T,>(arr: T[], key: (x: T) => string): Map<string, number> => {
  const m = new Map<string, number>();
  for (const x of arr) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return m;
};
const NODE_COUNT = countBy(ALL_NODES, (n) => n.type);
const FACT_COUNT = countBy(EDGES.filter((e) => e.kind === "fact"), (e) => e.label);
const INFER_COUNT = countBy(EDGES.filter((e) => e.kind === "infer"), (e) => e.label);
const GOV_COUNT = countBy(ALL_EDGES.filter((e) => e.kind === "gov"), (e) => e.rel ?? "");

const ENTITY_DEF_META: { type: NodeType; group: string; definition: string; attributes: string[] }[] = [
  { type: "customer", group: "业务侧", definition: "银行客户主体，图谱调查的锚点实体；只建推断边不合并，疑似同一人操控以推断边表达。", attributes: ["客户号", "姓名（脱敏）", "开户日期", "风险标签", "综合风险分"] },
  { type: "account", group: "业务侧", definition: "客户名下账户，资金进出的载体；归集户以入账来源数与快进快出特征识别。", attributes: ["账号（脱敏）", "余额量级", "状态", "资金特征"] },
  { type: "device", group: "业务侧", definition: "登录设备指纹实体；多客户共享同一设备是团伙关联的核心证据，模拟器特征单独标记。", attributes: ["设备指纹", "设备类型", "关联客户数", "首次出现"] },
  { type: "phone", group: "业务侧", definition: "绑定手机号实体；多客户共用且时间窗重叠为强关联信号，虚拟运营商号段加权。", attributes: ["手机号（脱敏）", "绑定客户数", "号段风险", "在网时长"] },
  { type: "ip", group: "业务侧", definition: "登录 IP 实体；境外代理出口与异地距离用于盗用判定，家庭宽带共享有良性解释。", attributes: ["IP（脱敏）", "归属", "关联客户数"] },
  { type: "txn", group: "业务侧", definition: "单笔交易实体，规则命中边与模型打分边的落点；标签确认边由此回流。", attributes: ["金额", "时间", "渠道", "命中规则"] },
  { type: "merchant", group: "业务侧", definition: "收款商户实体；高风险类目与夜间收款占比用于商户侧异常判定。", attributes: ["商户名（脱敏）", "类目", "夜间收款占比", "入网时间"] },
  { type: "rule", group: "治理侧", definition: "风控规则实体：使用特征、覆盖场景、命中交易均以治理边表达，指标由命中日志与标签对齐真算。", attributes: ["规则ID", "命中条件", "合成计分", "版本", "状态", "负责人"] },
  { type: "feature", group: "治理侧", definition: "特征实体：定义口径、数据来源、时间窗与取数延迟可追溯，被规则/模型使用的关系以使用边表达。", attributes: ["特征名", "定义/口径", "数据来源", "时间窗", "预期区分度", "取数延迟"] },
  { type: "scenario", group: "治理侧", definition: "欺诈场景实体：规则与模型的覆盖关系以覆盖边表达，无覆盖场景即治理缺口。", attributes: ["场景", "类别", "风险等级", "覆盖规则", "特征清单"] },
  { type: "label", group: "治理侧", definition: "标签实体（真欺诈/误报）：交易确认边回流，成熟窗口 T+7 与 point-in-time 口径防未来信息泄漏。", attributes: ["标签", "含义", "确认来源", "成熟窗口", "point-in-time 口径"] },
  { type: "model", group: "治理侧", definition: "模型版本实体：使用特征、覆盖场景、打分交易以治理边表达，指标按版本累积。", attributes: ["模型", "状态", "使用特征", "覆盖场景", "处置参考线", "训练窗口"] },
  { type: "strategy", group: "治理侧", definition: "策略版本实体：包含边可追溯哪版规则加哪版模型，阈值套在策略字段，实验挂策略版本比对。", attributes: ["策略版本", "生效记录", "组成规则", "组成模型", "阈值套", "版本变更"] },
  { type: "experiment", group: "治理侧", definition: "实验实体：影子对账与小流量实验挂在策略版本上比对，结果沉淀为实验历史。", attributes: ["实验", "类型", "比对策略", "周期/样本", "状态", "结论"] },
];

const EDGE_DEF_META: { key: string; label: string; group: string; count: number; definition: string; attributes: string[] }[] = [
  ...["拥有", "绑定", "使用设备", "接入", "发起", "转账至", "支付至"].map((label) => ({
    key: `fact:${label}`, label: `事实边·${label}`, group: "事实边", count: FACT_COUNT.get(label) ?? 0,
    definition: `业务系统确定关系「${label}」，实线表达，处置权重最高。`, attributes: ["来源系统", "发生时间"],
  })),
  ...["疑似同一人操控", "团伙关联", "疑似家庭关系"].map((label) => ({
    key: `infer:${label}`, label: `推断边·${label}`, group: "推断边", count: INFER_COUNT.get(label) ?? 0,
    definition: `推断关系「${label}」：带置信度（0–1），只建边不合并实体，处置权重低于事实边；良性推断是压误报的关键。`,
    attributes: ["置信度", "证据摘要", "建边阈值"],
  })),
  { key: "gov:uses", label: "治理边·使用", group: "治理边", count: GOV_COUNT.get("uses") ?? 0, definition: "规则/模型 → 使用 → 特征，边属性带用途（主条件/合成输入）、特征阈值与取数延迟。", attributes: ["用途", "特征阈值", "取数延迟"] },
  { key: "gov:covers", label: "治理边·覆盖", group: "治理边", count: GOV_COUNT.get("covers") ?? 0, definition: "规则/模型 → 覆盖 → 场景，无覆盖边指向的场景即治理缺口。", attributes: ["覆盖说明"] },
  { key: "gov:hits", label: "治理边·命中", group: "治理边", count: GOV_COUNT.get("hits") ?? 0, definition: "规则 → 命中 → 交易，边属性带命中时间、特征值快照与处置动作，是规则指标的真算来源。", attributes: ["命中时间", "特征值快照", "处置动作"] },
  { key: "gov:confirms", label: "治理边·确认", group: "治理边", count: GOV_COUNT.get("confirms") ?? 0, definition: "交易 → 确认 → 标签，边属性带确认结论、确认时间与成熟窗口，point-in-time 口径计入指标。", attributes: ["确认结论", "确认时间", "成熟窗口", "确认来源"] },
  { key: "gov:scores", label: "治理边·打分", group: "治理边", count: GOV_COUNT.get("scores") ?? 0, definition: "模型 → 打分 → 交易，边属性带模型分、处置参考线、模型版本与特征快照。", attributes: ["模型分", "模型版本", "打分时间", "特征快照"] },
  { key: "gov:includes", label: "治理边·包含", group: "治理边", count: GOV_COUNT.get("includes") ?? 0, definition: "策略 → 包含 → 规则/模型，边属性带组成版本与合成权重，策略组成可追溯。", attributes: ["组成版本", "合成权重", "说明"] },
  { key: "gov:compares", label: "治理边·比对", group: "治理边", count: GOV_COUNT.get("compares") ?? 0, definition: "实验 → 比对 → 策略版本，边属性带实验类型、基线策略与结论。", attributes: ["实验类型", "基线策略", "结论", "来源"] },
];

function buildSnapshot(
  entityTypes: NodeType[],
  edgeKeys: string[],
  overrides: Record<string, { definition?: string; attributes?: string[] }> = {},
): OntologySnapshot {
  return {
    entityTypes: ENTITY_DEF_META.filter((m) => entityTypes.includes(m.type)).map((m) => ({
      key: m.type,
      label: `${NODE_TYPE_LABEL[m.type]}（${m.type}）`,
      group: m.group,
      count: NODE_COUNT.get(m.type) ?? 0,
      definition: overrides[m.type]?.definition ?? m.definition,
      attributes: overrides[m.type]?.attributes ?? m.attributes,
      status: "启用" as const,
    })),
    edgeTypes: EDGE_DEF_META.filter((m) => edgeKeys.includes(m.key)).map((m) => ({
      key: m.key, label: m.label, group: m.group, count: m.count,
      definition: overrides[m.key]?.definition ?? m.definition,
      attributes: overrides[m.key]?.attributes ?? m.attributes,
      status: "启用" as const,
    })),
  };
}

const BIZ_TYPES: NodeType[] = ["customer", "account", "device", "phone", "ip", "txn", "merchant"];
const FACT_INFER_KEYS = EDGE_DEF_META.filter((m) => m.group !== "治理边").map((m) => m.key);
const GOV_V2_KEYS = ["gov:uses", "gov:covers", "gov:hits", "gov:confirms"];
const ALL_EDGE_KEYS = EDGE_DEF_META.map((m) => m.key);

export interface OntologyVersion {
  label: string;
  kindLabel: string;
  baseLabel: string;
  note: string;
  timeLabel: string;
  role: string;
  snapshot: OntologySnapshot;
  persisted: boolean;
}

/** 内置基线版本（构造的版本历史样例，定义与当前图谱对齐）。 */
export const BASELINE_VERSIONS: OntologyVersion[] = [
  {
    label: "v1.0", kindLabel: "基线", baseLabel: "—", persisted: false, role: "本体组（样例）",
    timeLabel: "2026-11-09（构造）",
    note: "业务侧七类实体 + 事实边/推断边上线；推断边未引入置信度分级，客户无风险标签字段。",
    snapshot: buildSnapshot(BIZ_TYPES, FACT_INFER_KEYS, {
      customer: {
        definition: "银行客户主体，图谱调查的锚点实体。",
        attributes: ["客户号", "姓名（脱敏）", "开户日期"],
      },
      "infer:疑似同一人操控": { definition: "推断关系「疑似同一人操控」：共享基础设施推断关联，未引入置信度分级。", attributes: ["证据摘要"] },
      "infer:团伙关联": { definition: "推断关系「团伙关联」：共享基础设施推断关联，未引入置信度分级。", attributes: ["证据摘要"] },
      "infer:疑似家庭关系": { definition: "推断关系「疑似家庭关系」：共享设备/IP 推断关联，未引入置信度分级。", attributes: ["证据摘要"] },
    }),
  },
  {
    label: "v2.0", kindLabel: "基线", baseLabel: "v1.0", persisted: false, role: "本体组（样例）",
    timeLabel: "2026-12-14（构造）",
    note: "治理侧四类（规则/特征/场景/标签）入图：使用/覆盖/命中/确认四条治理边上线，推断边引入置信度与只建边不合并口径，客户补风险标签与综合风险分。",
    snapshot: buildSnapshot(
      [...BIZ_TYPES, "rule", "feature", "scenario", "label"],
      [...FACT_INFER_KEYS, ...GOV_V2_KEYS],
      {
        rule: {
          definition: "风控规则实体：使用特征、覆盖场景、命中交易均以治理边表达。",
          attributes: ["规则ID", "命中条件", "合成计分", "版本"],
        },
        feature: {
          definition: "特征实体：定义口径、数据来源与时间窗可追溯，被规则使用的关系以使用边表达。",
          attributes: ["特征名", "定义/口径", "数据来源", "时间窗"],
        },
      },
    ),
  },
  {
    label: "v3.0", kindLabel: "基线", baseLabel: "v2.0", persisted: false, role: "本体组（样例）",
    timeLabel: "2026-12-22（构造）",
    note: "模型/策略/实验三类治理实体入图：打分/包含/比对治理边上线，规则补状态与负责人、特征补区分度与取数延迟，业务与治理同图（65 实体 / 131 边）。",
    snapshot: buildSnapshot(ENTITY_DEF_META.map((m) => m.type), ALL_EDGE_KEYS),
  },
];

export function parseSnapshot(json: string): OntologySnapshot | null {
  try {
    const raw = JSON.parse(json) as OntologySnapshot;
    if (!Array.isArray(raw.entityTypes) || !Array.isArray(raw.edgeTypes)) return null;
    return raw;
  } catch {
    return null;
  }
}

export interface TypeDiff {
  key: string;
  label: string;
  change: "新增" | "移除" | "定义变更" | "属性变更" | "状态变更";
  detail: string;
}

export function diffSnapshots(a: OntologySnapshot, b: OntologySnapshot): TypeDiff[] {
  const out: TypeDiff[] = [];
  const compare = (listA: TypeDef[], listB: TypeDef[]) => {
    const mapA = new Map(listA.map((t) => [t.key, t]));
    const mapB = new Map(listB.map((t) => [t.key, t]));
    for (const t of listB) {
      const prev = mapA.get(t.key);
      if (!prev) {
        out.push({ key: t.key, label: t.label, change: "新增", detail: `新增定义：${t.definition}` });
        continue;
      }
      if (prev.definition !== t.definition)
        out.push({ key: t.key, label: t.label, change: "定义变更", detail: `「${prev.definition}」→「${t.definition}」` });
      const addedAttrs = t.attributes.filter((x) => !prev.attributes.includes(x));
      const removedAttrs = prev.attributes.filter((x) => !t.attributes.includes(x));
      if (addedAttrs.length || removedAttrs.length)
        out.push({
          key: t.key, label: t.label, change: "属性变更",
          detail: [addedAttrs.length ? `新增属性 ${addedAttrs.join("、")}` : "", removedAttrs.length ? `移除属性 ${removedAttrs.join("、")}` : ""].filter(Boolean).join("；"),
        });
      if (prev.status !== t.status)
        out.push({ key: t.key, label: t.label, change: "状态变更", detail: `${prev.status} → ${t.status}` });
    }
    for (const t of listA)
      if (!mapB.has(t.key))
        out.push({ key: t.key, label: t.label, change: "移除", detail: `移除定义：${t.definition}` });
  };
  compare(a.entityTypes, b.entityTypes);
  compare(a.edgeTypes, b.edgeTypes);
  return out;
}

export function OntologyVersionView({
  versions, onSaveVersion, onJumpGraph,
}: {
  versions: OntologyVersionRow[];
  onSaveVersion: (args: {
    versionLabel: string; baseLabel: string; kind: "edit" | "rollback" | "branch" | "merge";
    changeNote: string; snapshotJson: string;
  }) => Promise<void>;
  onJumpGraph: JumpGraphFn;
}) {
  const allVersions = useMemo<OntologyVersion[]>(() => {
    const persisted = [...versions].reverse().filter((v) => v.kind === "edit" || v.kind === "rollback").flatMap((v) => {
      const snapshot = parseSnapshot(v.snapshotJson);
      if (!snapshot) return [];
      return [{
        label: v.versionLabel,
        kindLabel: v.kind === "rollback" ? "回滚" : "定义编辑",
        baseLabel: v.baseLabel,
        note: v.changeNote || "（无说明）",
        timeLabel: new Date(v.createdAt).toLocaleString("zh-CN", { hour12: false }),
        role: v.role,
        snapshot,
        persisted: true,
      }];
    });
    return [...BASELINE_VERSIONS, ...persisted];
  }, [versions]);
  const current = allVersions[allVersions.length - 1] as OntologyVersion;

  const [compareA, setCompareA] = useState("v2.0");
  const [compareB, setCompareB] = useState("");
  const effB = compareB || current.label + (current.persisted ? `#${allVersions.length}` : "");
  const versionByKey = (key: string): OntologyVersion =>
    allVersions.find((v, i) => `${v.label}${v.persisted ? `#${i + 1}` : ""}` === key) ??
    allVersions.find((v) => v.label === key) ??
    current;
  const diffs = useMemo(
    () => diffSnapshots(versionByKey(compareA).snapshot, versionByKey(effB).snapshot),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compareA, effB, allVersions],
  );

  const [targetKey, setTargetKey] = useState("customer");
  const allDefs = [...current.snapshot.entityTypes, ...current.snapshot.edgeTypes];
  const target = allDefs.find((t) => t.key === targetKey) ?? allDefs[0] as TypeDef;
  const [definition, setDefinition] = useState("");
  const [newAttr, setNewAttr] = useState("");
  const [status, setStatus] = useState<"启用" | "已弃用">("启用");
  const [changeNote, setChangeNote] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [rollbackKey, setRollbackKey] = useState("");

  const pickTarget = (key: string) => {
    setTargetKey(key);
    const def = allDefs.find((t) => t.key === key);
    setDefinition(def?.definition ?? "");
    setStatus(def?.status ?? "启用");
    setError("");
    setNotice("");
  };

  const nextLabel = useMemo(() => {
    let maxMinor = 0;
    for (const v of allVersions) {
      const m = /^v3\.(\d+)$/.exec(v.label);
      if (m) maxMinor = Math.max(maxMinor, Number(m[1]));
    }
    return `v3.${maxMinor + 1}`;
  }, [allVersions]);

  const saveEdit = async () => {
    const def = definition.trim() || target.definition;
    if (!changeNote.trim()) { setError("请填写变更说明，定义变更必须留痕说明理由。"); return; }
    if (def === target.definition && !newAttr.trim() && status === target.status) {
      setError("定义、属性与状态均未变化，无需保存新版本。");
      return;
    }
    const apply = (list: TypeDef[]): TypeDef[] =>
      list.map((t) => t.key === target.key
        ? {
            ...t, definition: def, status,
            attributes: newAttr.trim() && !t.attributes.includes(newAttr.trim())
              ? [...t.attributes, newAttr.trim()] : t.attributes,
          }
        : t);
    const snapshot: OntologySnapshot = {
      entityTypes: apply(current.snapshot.entityTypes),
      edgeTypes: apply(current.snapshot.edgeTypes),
    };
    setSaving(true);
    setError("");
    try {
      await onSaveVersion({
        versionLabel: nextLabel,
        baseLabel: current.label,
        kind: "edit",
        changeNote: `${target.label}：${changeNote.trim()}`,
        snapshotJson: JSON.stringify(snapshot),
      });
      setNotice(`已保存本体定义 ${nextLabel}（基于 ${current.label}），变更已留痕并写入审计日志。`);
      setChangeNote("");
      setNewAttr("");
    } catch {
      setError("保存失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  };

  const rollback = async (v: OntologyVersion) => {
    setSaving(true);
    setError("");
    try {
      await onSaveVersion({
        versionLabel: v.label,
        baseLabel: current.label,
        kind: "rollback",
        changeNote: `回滚至 ${v.label} 定义快照（${v.kindLabel}，${v.timeLabel}）`,
        snapshotJson: JSON.stringify(v.snapshot),
      });
      setNotice(`已回滚到 ${v.label} 的定义快照；回滚以追加记录留痕，历史版本未删除，后续编辑仍生成新版本。`);
      setRollbackKey("");
    } catch {
      setError("回滚失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  };

  const instanceTotal = (s: OntologySnapshot) =>
    s.entityTypes.reduce((sum, t) => sum + t.count, 0);
  const edgeTotal = (s: OntologySnapshot) =>
    s.edgeTypes.reduce((sum, t) => sum + t.count, 0);

  return (
    <div className="space-y-4">
      <Panel
        title="本体版本管理（定义变更留痕 / 对比 / 回滚）"
        extra={<Badge tone="cyan"><History size={12} /> 当前版本 {current.label}{current.kindLabel === "回滚" ? "（回滚）" : ""}</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          实体与边的<b className="text-[var(--text)]">定义</b>（口径、属性、状态）按版本留痕：每次编辑或回滚都追加一条
          含完整定义快照的持久记录并写入审计日志，历史版本永不删除；回滚是把目标版本快照追加为当前版本，
          而不是抹掉中间历史。内置 v1.0–v3.0 为构造的版本历史样例，实例数与当前图谱对齐
          （{ALL_NODES.length} 实体 / {ALL_EDGES.length} 边，业务侧 {NODES.length} 实体）；定义变更不改变实例数据，
          影响的是口径解释与下游模块的字段引用。
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricBox label="当前版本" value={current.label} sub={`${current.kindLabel} · ${current.timeLabel}`} />
          <MetricBox label="实体类型" value={`${current.snapshot.entityTypes.length} 类`} sub={`实例 ${instanceTotal(current.snapshot)} 个（当前图谱）`} />
          <MetricBox label="边类型" value={`${current.snapshot.edgeTypes.length} 类`} sub={`实例 ${edgeTotal(current.snapshot)} 条（当前图谱）`} />
          <MetricBox label="版本记录" value={`${allVersions.length} 个`} sub={`内置基线 ${BASELINE_VERSIONS.length} + 持久留痕 ${allVersions.length - BASELINE_VERSIONS.length}`} />
        </div>
      </Panel>

      <Panel title="版本时间线">
        <ol className="space-y-2">
          {allVersions.map((v, i) => {
            const isCurrent = i === allVersions.length - 1;
            const key = `${v.label}${v.persisted ? `#${i + 1}` : ""}`;
            return (
              <li key={key} className={`rounded-lg border p-3 ${isCurrent ? "border-cyan-500/60 bg-cyan-500/5" : "border-[var(--border)] bg-[var(--surface-2)]"}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="mono text-base font-bold text-[var(--text)]">{v.label}</span>
                  <Badge tone={v.kindLabel === "回滚" ? "amber" : v.persisted ? "cyan" : "gray"}>{v.kindLabel}</Badge>
                  {isCurrent && <Badge tone="green">当前版本</Badge>}
                  <span className="text-xs text-[var(--dim)]">基于 {v.baseLabel} · {v.timeLabel} · {v.role}</span>
                  <span className="mono ml-auto text-xs text-[var(--dim)]">
                    {v.snapshot.entityTypes.length} 类实体 / {v.snapshot.edgeTypes.length} 类边
                  </span>
                  {!isCurrent && rollbackKey !== key && (
                    <button
                      type="button" disabled={saving}
                      onClick={() => setRollbackKey(key)}
                      className="flex items-center gap-1 rounded-full border border-amber-500/60 px-2.5 py-1 text-xs font-semibold text-amber-500 disabled:opacity-50"
                    >
                      <RotateCcw size={12} /> 回滚到此版
                    </button>
                  )}
                </div>
                <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{v.note}</p>
                {rollbackKey === key && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 p-2 text-sm text-[var(--text)]">
                    确认把当前定义回滚到 {v.label}？中间版本记录保留，后续编辑生成新版本。
                    <button type="button" disabled={saving} onClick={() => void rollback(v)} className="rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                      {saving ? "回滚中…" : "确认回滚"}
                    </button>
                    <button type="button" onClick={() => setRollbackKey("")} className="rounded-lg border border-[var(--border)] px-3 py-1.5 font-semibold">
                      取消
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="版本对比（定义差异真算）">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1">
              基准
              <select aria-label="对比基准版本" value={compareA} onChange={(e) => setCompareA(e.target.value)}
                className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 font-semibold text-[var(--text)]">
                {allVersions.map((v, i) => {
                  const key = `${v.label}${v.persisted ? `#${i + 1}` : ""}`;
                  return <option key={key} value={key}>{v.label}（{v.kindLabel}）</option>;
                })}
              </select>
            </label>
            <span className="text-[var(--dim)]">→</span>
            <label className="flex items-center gap-1">
              目标
              <select aria-label="对比目标版本" value={effB} onChange={(e) => setCompareB(e.target.value)}
                className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 font-semibold text-[var(--text)]">
                {allVersions.map((v, i) => {
                  const key = `${v.label}${v.persisted ? `#${i + 1}` : ""}`;
                  return <option key={key} value={key}>{v.label}（{v.kindLabel}）</option>;
                })}
              </select>
            </label>
            <Badge tone={diffs.length ? "amber" : "green"}>{diffs.length} 处差异</Badge>
          </div>
          {diffs.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">两个版本定义完全一致。</p>
          ) : (
            <ul className="mt-3 max-h-96 space-y-2 overflow-y-auto pr-1">
              {diffs.map((d, i) => (
                <li key={`${d.key}-${d.change}-${i}`} className="rounded-lg bg-[var(--surface-2)] p-2.5 text-sm">
                  <span className="font-bold text-[var(--text)]">{d.label}</span>
                  <Badge tone={d.change === "新增" ? "green" : d.change === "移除" ? "red" : "amber"}>{d.change}</Badge>
                  <p className="mt-1 leading-6 text-[var(--dim)]">{d.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={`编辑定义 → 保存为 ${nextLabel}`} extra={<Badge tone="cyan">持久留痕 + 审计</Badge>}>
          <label className="block text-sm font-semibold text-[var(--text)]">
            实体 / 边类型
            <select aria-label="选择要编辑定义的实体或边类型" value={targetKey} onChange={(e) => pickTarget(e.target.value)}
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-[var(--text)]">
              <optgroup label="实体类型">
                {current.snapshot.entityTypes.map((t) => (
                  <option key={t.key} value={t.key}>{t.label} · {t.group} · 实例 {t.count}{t.status === "已弃用" ? " · 已弃用" : ""}</option>
                ))}
              </optgroup>
              <optgroup label="边类型">
                {current.snapshot.edgeTypes.map((t) => (
                  <option key={t.key} value={t.key}>{t.label} · 实例 {t.count}{t.status === "已弃用" ? " · 已弃用" : ""}</option>
                ))}
              </optgroup>
            </select>
          </label>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            当前定义：{target.definition}
            <br />属性：{target.attributes.join("、")} · 状态：{target.status} · 实例 {target.count} 个
          </p>
          <label className="mt-3 block text-sm font-semibold text-[var(--text)]">
            新定义
            <textarea aria-label="新定义" rows={3}
              value={definition} placeholder={target.definition}
              onChange={(e) => setDefinition(e.target.value)}
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 font-normal text-[var(--text)]" />
          </label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-semibold text-[var(--text)]">
              新增属性（可选）
              <input aria-label="新增属性" value={newAttr}
                onChange={(e) => setNewAttr(e.target.value)} placeholder="如：最近处置时间"
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 font-normal text-[var(--text)]" />
            </label>
            <label className="block text-sm font-semibold text-[var(--text)]">
              状态
              <select aria-label="定义状态" value={status} onChange={(e) => setStatus(e.target.value as "启用" | "已弃用")}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 font-normal text-[var(--text)]">
                <option value="启用">启用</option>
                <option value="已弃用">已弃用（保留定义，禁止新建）</option>
              </select>
            </label>
          </div>
          <label className="mt-3 block text-sm font-semibold text-[var(--text)]">
            变更说明（必填，留痕理由）
            <input aria-label="变更说明" {...FIELDS.saveOntologyVersion.changeNote} value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)} placeholder="如：补齐处置回写字段口径，与告警处置模块对齐"
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 font-normal text-[var(--text)]" />
          </label>
          {error && <p className="mt-2 text-sm font-semibold text-red-500">{error}</p>}
          {notice && <p className="mt-2 text-sm font-semibold text-emerald-500">{notice}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={saving} onClick={() => void saveEdit()}
              className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
              <Save size={14} /> {saving ? "保存中…" : `保存为 ${nextLabel}`}
            </button>
            {current.snapshot.entityTypes.some((t) => t.key === target.key) && (
              <button
                type="button"
                onClick={() => {
                  const ids = ALL_NODES.filter((n) => n.type === target.key).map((n) => n.id);
                  onJumpGraph(ids, [], ids[0], "all");
                }}
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
              >
                <Network size={14} /> 在图谱中高亮该类实体
              </button>
            )}
          </div>
        </Panel>
      </div>

      <Panel title={`当前版本 ${current.label} 定义清单`}>
        <div className="grid gap-4 lg:grid-cols-2">
          {(
            [
              ["实体类型", current.snapshot.entityTypes],
              ["边类型", current.snapshot.edgeTypes],
            ] as [string, TypeDef[]][]
          ).map(([title, list]) => (
            <div key={title}>
              <p className="mb-2 text-sm font-bold text-[var(--text)]">{title}（{list.length} 类）</p>
              <ul className="divide-y divide-[var(--border)]">
                {list.map((t) => (
                  <li key={t.key} className="py-2 text-sm">
                    <span className="font-semibold text-[var(--text)]">{t.label}</span>
                    <span className="ml-2 text-xs text-[var(--dim)]">{t.group} · 实例 {t.count}</span>
                    {t.status === "已弃用" && <Badge tone="red">已弃用</Badge>}
                    <p className="mt-0.5 leading-6 text-[var(--dim)]">{t.definition}</p>
                    <p className="text-xs text-[var(--dim)]">属性：{t.attributes.join("、")}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

// ================= 3. 成本收益计算器 =================

interface CostParams {
  dailyVolumeWan: number; // 万笔/日
  fraudBp: number; // 欺诈率 bp（万分之几）
  avgFraudAmt: number; // 单笔欺诈金额 元
  recallPct: number; // 查全率 %
  alertRatePct: number; // 告警率 %（进入处置队列占比）
  recoveryPct: number; // 拦截挽回比例 %
  reviewMin: number; // 单笔审核分钟
  hourlyCost: number; // 审核人力 元/小时
  fpUnitLoss: number; // 单笔误报损失 元（摩擦/补偿/流失折算）
  runCostPerK: number; // 系统运行成本 元/千笔
  fixedMonthlyWan: number; // 固定成本 万元/月
}

const DEFAULT_COST: CostParams = {
  dailyVolumeWan: 100, fraudBp: 2, avgFraudAmt: 20000, recallPct: 73,
  alertRatePct: 0.05, recoveryPct: 85, reviewMin: 12, hourlyCost: 120,
  fpUnitLoss: 300, runCostPerK: 0.5, fixedMonthlyWan: 30,
};

interface CostResult {
  monthlyTxns: number;
  fraudCount: number;
  exposure: number;
  benefit: number; // 拦截挽回
  missedLoss: number; // 漏检资损
  unrecovered: number; // 拦截未挽回
  alerts: number;
  tp: number;
  fp: number;
  impliedPrecision: number;
  inconsistent: boolean;
  reviewHours: number;
  fte: number;
  laborCost: number;
  fpLoss: number;
  runCost: number;
  fixedCost: number;
  totalCost: number;
  net: number;
  roi: number;
  breakEvenRecallPct: number;
  maxFpUnitLoss: number;
}

function computeCost(p: CostParams): CostResult {
  const monthlyTxns = p.dailyVolumeWan * 10000 * 30;
  const fraudCount = monthlyTxns * (p.fraudBp / 10000);
  const exposure = fraudCount * p.avgFraudAmt;
  const recall = p.recallPct / 100;
  const recovery = p.recoveryPct / 100;
  const benefit = exposure * recall * recovery;
  const missedLoss = exposure * (1 - recall);
  const unrecovered = exposure * recall * (1 - recovery);
  const tp = fraudCount * recall;
  const rawAlerts = monthlyTxns * (p.alertRatePct / 100);
  const inconsistent = rawAlerts < tp;
  const alerts = Math.max(rawAlerts, tp);
  const fp = Math.max(0, alerts - tp);
  const reviewHours = (alerts * p.reviewMin) / 60;
  const laborCost = reviewHours * p.hourlyCost;
  const fpLoss = fp * p.fpUnitLoss;
  const runCost = (monthlyTxns / 1000) * p.runCostPerK;
  const fixedCost = p.fixedMonthlyWan * 10000;
  const totalCost = laborCost + fpLoss + runCost + fixedCost;
  const net = benefit - totalCost;
  return {
    monthlyTxns, fraudCount, exposure, benefit, missedLoss, unrecovered,
    alerts, tp, fp,
    impliedPrecision: alerts ? tp / alerts : 0,
    inconsistent, reviewHours, fte: reviewHours / 176,
    laborCost, fpLoss, runCost, fixedCost, totalCost, net,
    roi: totalCost ? net / totalCost : 0,
    breakEvenRecallPct: exposure * recovery ? (totalCost / (exposure * recovery)) * 100 : 0,
    maxFpUnitLoss: fp ? (benefit - laborCost - runCost - fixedCost) / fp : Infinity,
  };
}

export function CostBenefitView({
  logAudit, onSaveExperiment, labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onSaveExperiment: SaveExperimentFn;
  labelOverrides: LabelOverrides;
}) {
  const rows = useMemo(() => maturedRows(labelOverrides), [labelOverrides]);
  const [p, setP] = useState<CostParams>(DEFAULT_COST);
  const [saved, setSaved] = useState(false);
  const [presetNote, setPresetNote] = useState("");
  const set = (patch: Partial<CostParams>) => { setP({ ...p, ...patch }); setSaved(false); };
  const r = computeCost(p);

  // 样本真算锚点：纯规则当前工作点查全/查准、真欺诈均额
  const sample = useMemo(() => {
    const arm = evaluateArm(rows, "rules", DEFAULT_RULES.threshold);
    const fraud = rows.filter((t) => t.label === "真欺诈");
    const avgAmt = fraud.length ? fraud.reduce((s, t) => s + t.amount, 0) / fraud.length : 0;
    return { ...arm, avgAmt, fraudN: fraud.length };
  }, [rows]);

  // 样本口径阈值净收益曲线：净 = 拦截金额×挽回率 − FP×误报单损 − 队列×审核成本
  const thresholdCurve = useMemo(() => {
    const pts: { th: number; net: number; recall: number }[] = [];
    for (let th = 15; th <= 85; th += 5) {
      const arm = evaluateArm(rows, "rules", th);
      const net =
        arm.interceptedAmt * (p.recoveryPct / 100) -
        arm.fp * p.fpUnitLoss -
        arm.flagged * (p.reviewMin / 60) * p.hourlyCost;
      pts.push({ th, net, recall: arm.recall });
    }
    return pts;
  }, [rows, p.recoveryPct, p.fpUnitLoss, p.reviewMin, p.hourlyCost]);
  const bestTh = thresholdCurve.reduce((b, x) => (x.net > b.net ? x : b), thresholdCurve[0] as { th: number; net: number; recall: number });
  const maxNetAbs = Math.max(1, ...thresholdCurve.map((x) => Math.abs(x.net)));
  const curvePoints = thresholdCurve
    .map((x) => `${((x.th - 15) / 70) * 285 + 25},${95 - (x.net / maxNetAbs) * 78}`)
    .join(" ");

  // 敏感性：关键参数 ±20% 对月净收益的影响
  const sensitivity = useMemo(() => {
    const items: { label: string; low: number; high: number }[] = [
      { label: "查全率", low: computeCost({ ...p, recallPct: p.recallPct * 0.8 }).net, high: computeCost({ ...p, recallPct: Math.min(100, p.recallPct * 1.2) }).net },
      { label: "欺诈率", low: computeCost({ ...p, fraudBp: p.fraudBp * 0.8 }).net, high: computeCost({ ...p, fraudBp: p.fraudBp * 1.2 }).net },
      { label: "单笔欺诈金额", low: computeCost({ ...p, avgFraudAmt: p.avgFraudAmt * 0.8 }).net, high: computeCost({ ...p, avgFraudAmt: p.avgFraudAmt * 1.2 }).net },
      { label: "告警率", low: computeCost({ ...p, alertRatePct: p.alertRatePct * 0.8 }).net, high: computeCost({ ...p, alertRatePct: p.alertRatePct * 1.2 }).net },
      { label: "误报单笔损失", low: computeCost({ ...p, fpUnitLoss: p.fpUnitLoss * 0.8 }).net, high: computeCost({ ...p, fpUnitLoss: p.fpUnitLoss * 1.2 }).net },
      { label: "审核人力单价", low: computeCost({ ...p, hourlyCost: p.hourlyCost * 0.8 }).net, high: computeCost({ ...p, hourlyCost: p.hourlyCost * 1.2 }).net },
    ];
    return items.sort((a, b) => Math.abs(b.high - b.low) - Math.abs(a.high - a.low));
  }, [p]);
  const maxSwing = Math.max(1, ...sensitivity.map((s) => Math.max(Math.abs(s.low - r.net), Math.abs(s.high - r.net))));

  const summary =
    `月净收益 ${fmtWan(r.net)}（拦截挽回 ${fmtWan(r.benefit)} − 总成本 ${fmtWan(r.totalCost)}：审核人力 ${fmtWan(r.laborCost)}、误报损失 ${fmtWan(r.fpLoss)}、运行 ${fmtWan(r.runCost)}、固定 ${fmtWan(r.fixedCost)}）；` +
    `查全 ${p.recallPct}%、告警率 ${p.alertRatePct}%、隐含查准 ${fmtPct(r.impliedPrecision)}、审核 ${Math.round(r.reviewHours).toLocaleString()} 小时/月（约 ${r.fte.toFixed(1)} FTE）；` +
    `盈亏平衡查全 ${r.breakEvenRecallPct.toFixed(1)}%。参数为 PoC 建议值，脱敏构造口径。`;

  const loadSample = () => {
    set({
      recallPct: Math.round(sample.recall * 100),
      avgFraudAmt: Math.round(sample.avgAmt / 1000) * 1000,
    });
    setPresetNote(
      `已载入样本真算锚点：纯规则拦截线 45 查全 ${fmtPct(sample.recall)}、查准 ${fmtPct(sample.precision)}、真欺诈均额 ${fmtMoney(sample.avgAmt)}（已成熟样本 ${rows.length} 笔）。构造样本欺诈占比远高于真实环境，欺诈率与告警率请按真实量级另行调整。`,
    );
    logAudit("成本收益", `成本收益计算器载入样本锚点：查全 ${fmtPct(sample.recall)}、真欺诈均额 ${fmtMoney(sample.avgAmt)}（脱敏构造样本真算）。`);
  };

  return (
    <div className="space-y-4">
      <Panel
        title="成本收益计算器（拦截收益 vs 审核人力与误报损失）"
        extra={<Badge tone="cyan"><Calculator size={12} /> 月口径 · 参数可调</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          净收益 = 拦截挽回（欺诈敞口 × 查全率 × 挽回比例）− 审核人力 − 误报损失 − 运行成本 − 固定成本。
          全部参数为 PoC 建议值、脱敏构造口径；可一键载入同批样本真算锚点（查全/均额），
          欺诈率、告警率等量级参数需按真实环境标定。隐含查准 = 真阳性 / 告警量，由参数自洽推出。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={loadSample} className="rounded-full border border-cyan-500/60 px-3 py-1.5 text-sm font-semibold text-cyan-500">
            载入样本真算锚点（查全 {fmtPct(sample.recall, 0)} / 均额 {fmtWan(sample.avgAmt)}）
          </button>
          <button type="button" onClick={() => { set({ recallPct: 60, alertRatePct: 0.03 }); setPresetNote("保守预置：查全 60%、告警率 0.03%（少拦少扰）。"); }} className="rounded-full border border-emerald-500/50 px-3 py-1.5 text-sm font-semibold text-emerald-500">
            预置：保守
          </button>
          <button type="button" onClick={() => { set({ recallPct: 85, alertRatePct: 0.1 }); setPresetNote("激进预置：查全 85%、告警率 0.10%（多拦多审）。"); }} className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">
            预置：激进
          </button>
          <button type="button" onClick={() => { setP(DEFAULT_COST); setPresetNote(""); setSaved(false); }} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            回到默认参数
          </button>
          <button type="button" onClick={() => logAudit("成本收益", `成本收益快照：${summary}`)} className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            记录快照到审计日志
          </button>
          <button
            type="button" disabled={saved}
            onClick={() => {
              void onSaveExperiment({
                name: `成本收益测算 · 查全${p.recallPct}%/告警率${p.alertRatePct}%`,
                kind: "成本收益测算",
                strategyId: "STG-V12",
                verdict: `月净收益 ${fmtWan(r.net)}，ROI ${(r.roi * 100).toFixed(0)}%，盈亏平衡查全 ${r.breakEvenRecallPct.toFixed(1)}%`,
                detail: summary,
              }).then(() => setSaved(true));
            }}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
          >
            <Save size={14} /> {saved ? "已沉淀为实验记录" : "沉淀为实验记录"}
          </button>
        </div>
        {presetNote && <p className="mt-2 text-sm leading-6 text-cyan-500">{presetNote}</p>}
        {r.inconsistent && (
          <p className="mt-2 flex items-center gap-1 text-sm font-semibold text-amber-500">
            <TriangleAlert size={14} /> 参数不一致：告警量小于真阳性量（查全×欺诈量），已按真阳性量计告警，隐含查准 100%。请调高告警率或调低查全/欺诈率。
          </p>
        )}
      </Panel>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricBox label="月净收益" value={fmtWan(r.net)} sub={`ROI ${(r.roi * 100).toFixed(0)}%（净收益/总成本）`} />
        <MetricBox label="拦截挽回（收益）" value={fmtWan(r.benefit)} sub={`欺诈敞口 ${fmtWan(r.exposure)}/月 · 漏检资损 ${fmtWan(r.missedLoss)}`} />
        <MetricBox label="总成本" value={fmtWan(r.totalCost)} sub={`人力 ${fmtWan(r.laborCost)} · 误报 ${fmtWan(r.fpLoss)} · 运行+固定 ${fmtWan(r.runCost + r.fixedCost)}`} />
        <MetricBox label="盈亏平衡查全" value={`${r.breakEvenRecallPct.toFixed(1)}%`} sub={`当前查全 ${p.recallPct}% · 可承受误报单损上限 ${Number.isFinite(r.maxFpUnitLoss) ? fmtMoney(Math.max(0, r.maxFpUnitLoss)) : "—"}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="参数（PoC 建议值）">
          <div className="grid gap-3 sm:grid-cols-2">
            <SliderRow label="日均交易量" value={p.dailyVolumeWan} min={10} max={1000} step={10} display={`${p.dailyVolumeWan}万笔/日`} onChange={(v) => set({ dailyVolumeWan: v })} />
            <SliderRow label="欺诈率" value={p.fraudBp} min={0.2} max={20} step={0.2} display={`${p.fraudBp.toFixed(1)}bp`} hint="万分之几" onChange={(v) => set({ fraudBp: v })} />
            <SliderRow label="单笔欺诈金额" value={p.avgFraudAmt} min={1000} max={100000} step={1000} display={fmtMoney(p.avgFraudAmt)} onChange={(v) => set({ avgFraudAmt: v })} />
            <SliderRow label="查全率" value={p.recallPct} min={10} max={99} step={1} display={`${p.recallPct}%`} onChange={(v) => set({ recallPct: v })} />
            <SliderRow label="告警率（入队占比）" value={p.alertRatePct} min={0.01} max={1} step={0.01} display={`${p.alertRatePct.toFixed(2)}%`} hint={`约 ${Math.round(r.alerts / 30).toLocaleString()} 笔/日入队`} onChange={(v) => set({ alertRatePct: v })} />
            <SliderRow label="拦截挽回比例" value={p.recoveryPct} min={10} max={100} step={5} display={`${p.recoveryPct}%`} hint="拦截后实际止损占比" onChange={(v) => set({ recoveryPct: v })} />
            <SliderRow label="单笔审核时长" value={p.reviewMin} min={2} max={60} step={1} display={`${p.reviewMin}分钟`} onChange={(v) => set({ reviewMin: v })} />
            <SliderRow label="审核人力单价" value={p.hourlyCost} min={30} max={400} step={10} display={`¥${p.hourlyCost}/小时`} onChange={(v) => set({ hourlyCost: v })} />
            <SliderRow label="误报单笔损失" value={p.fpUnitLoss} min={0} max={5000} step={50} display={fmtMoney(p.fpUnitLoss)} hint="摩擦/补偿/流失折算" onChange={(v) => set({ fpUnitLoss: v })} />
            <SliderRow label="运行成本" value={p.runCostPerK} min={0} max={20} step={0.1} display={`¥${p.runCostPerK.toFixed(1)}/千笔`} onChange={(v) => set({ runCostPerK: v })} />
            <SliderRow label="固定成本" value={p.fixedMonthlyWan} min={0} max={500} step={5} display={`¥${p.fixedMonthlyWan}万/月`} hint="平台/人力固定投入" onChange={(v) => set({ fixedMonthlyWan: v })} />
          </div>
        </Panel>

        <div className="space-y-4">
          <Panel title="月度账本（真算）" extra={<Badge tone="cyan"><Scale size={12} /> 收益 vs 成本</Badge>}>
            <div className="space-y-2 text-sm">
              {(
                [
                  ["欺诈敞口（未防控资损）", r.exposure, "var(--dim)"],
                  ["拦截挽回（收益）", r.benefit, "#34d399"],
                  ["漏检资损", -r.missedLoss, "#f87171"],
                  ["拦截未挽回", -r.unrecovered, "#fb923c"],
                  ["审核人力成本", -r.laborCost, "#fbbf24"],
                  ["误报损失", -r.fpLoss, "#fbbf24"],
                  ["运行 + 固定成本", -(r.runCost + r.fixedCost), "#fbbf24"],
                  ["月净收益", r.net, r.net >= 0 ? "#22d3ee" : "#f87171"],
                ] as [string, number, string][]
              ).map(([label, v, color]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className="w-40 shrink-0 text-[var(--dim)]">{label}</span>
                  <div className="h-3 flex-1 overflow-hidden rounded bg-[var(--surface-2)]">
                    <div className="h-full" style={{ width: `${r.exposure ? Math.min(100, (Math.abs(v) / r.exposure) * 100) : 0}%`, background: color }} />
                  </div>
                  <span className="mono w-24 shrink-0 text-right font-semibold text-[var(--text)]">
                    {v < 0 ? `−${fmtWan(-v)}` : fmtWan(v)}
                  </span>
                </div>
              ))}
            </div>
            <p className="mono mt-3 text-xs leading-6 text-[var(--dim)]">
              月交易 {Math.round(r.monthlyTxns).toLocaleString()} 笔 · 欺诈 {Math.round(r.fraudCount).toLocaleString()} 笔 ·
              告警 {Math.round(r.alerts).toLocaleString()} 笔（TP {Math.round(r.tp).toLocaleString()} / FP {Math.round(r.fp).toLocaleString()}，
              隐含查准 {fmtPct(r.impliedPrecision)}）· 审核 {Math.round(r.reviewHours).toLocaleString()} 小时/月 ≈ {r.fte.toFixed(1)} FTE
            </p>
          </Panel>

          <Panel title="敏感性（参数 ±20% 对月净收益）">
            <div className="space-y-2 text-sm">
              {sensitivity.map((s) => (
                <div key={s.label} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 text-[var(--dim)]">{s.label}</span>
                  <div className="relative h-3 flex-1 rounded bg-[var(--surface-2)]">
                    <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--border)]" />
                    <div
                      className="absolute inset-y-0 rounded bg-red-500/70"
                      style={{
                        right: "50%",
                        width: `${(Math.abs(Math.min(s.low, s.high) - r.net) / maxSwing) * 50}%`,
                      }}
                    />
                    <div
                      className="absolute inset-y-0 rounded bg-emerald-500/70"
                      style={{
                        left: "50%",
                        width: `${(Math.abs(Math.max(s.low, s.high) - r.net) / maxSwing) * 50}%`,
                      }}
                    />
                  </div>
                  <span className="mono w-36 shrink-0 text-right text-xs text-[var(--dim)]">
                    {fmtWan(Math.min(s.low, s.high))} ~ {fmtWan(Math.max(s.low, s.high))}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs leading-5 text-[var(--dim)]">条长为净收益摆动幅度（中线为当前净收益 {fmtWan(r.net)}），排序即参数重要性。</p>
          </Panel>
        </div>
      </div>

      <Panel
        title="样本口径阈值净收益曲线（纯规则拦截线扫描）"
        extra={<Badge tone="cyan">同批已成熟样本 {rows.length} 笔真算</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          在同批已成熟构造样本上扫描纯规则拦截线：样本净收益 = 拦截欺诈金额 × 挽回比例 {p.recoveryPct}%
          − 误报笔数 × {fmtMoney(p.fpUnitLoss)} − 处置队列 × 审核成本（{p.reviewMin} 分钟 × ¥{p.hourlyCost}/小时）。
          样本最优点为拦截线 <b className="text-[var(--text)]">{bestTh.th}</b>（净 {fmtWan(bestTh.net)}、查全 {fmtPct(bestTh.recall)}），
          现行拦截线 45 的样本净收益见曲线标注；样本为构造口径，最优点只作相对参考，需真实数据标定。
        </p>
        <svg viewBox="0 0 330 190" className="mt-3 w-full rounded-lg bg-[var(--surface-2)]" role="img" aria-label="拦截线阈值与样本净收益曲线">
          <line x1={25} y1={95} x2={315} y2={95} stroke="var(--border)" strokeDasharray="4 3" />
          <polyline points={curvePoints} fill="none" stroke="#22d3ee" strokeWidth={2.5} />
          {thresholdCurve.map((x) => (
            <circle
              key={x.th}
              cx={((x.th - 15) / 70) * 285 + 25}
              cy={95 - (x.net / maxNetAbs) * 78}
              r={x.th === bestTh.th ? 6 : x.th === 45 ? 5 : 3}
              fill={x.th === bestTh.th ? "#34d399" : x.th === 45 ? "#fbbf24" : "#22d3ee"}
              stroke="var(--surface)" strokeWidth={2}
            />
          ))}
          <text x={25} y={184} fontSize={10} fill="var(--dim)">拦截线 15</text>
          <text x={140} y={184} fontSize={10} fill="#fbbf24">现行 45</text>
          <text x={262} y={184} fontSize={10} fill="var(--dim)">85</text>
          <text x={2} y={20} fontSize={10} fill="var(--dim)">样本净收益</text>
        </svg>
        <div className="mt-2 overflow-x-auto">
          <table className="mono w-full min-w-[560px] text-xs">
            <thead>
              <tr className="text-left text-[var(--dim)]">
                <th className="px-2 py-1 font-semibold">拦截线</th>
                {thresholdCurve.map((x) => <th key={x.th} className="px-2 py-1 font-semibold">{x.th}</th>)}
              </tr>
            </thead>
            <tbody>
              <tr className="text-[var(--text)]">
                <td className="px-2 py-1 font-sans text-[var(--dim)]">样本净收益</td>
                {thresholdCurve.map((x) => (
                  <td key={x.th} className={`px-2 py-1 ${x.th === bestTh.th ? "font-bold text-emerald-500" : ""}`}>{fmtWan(x.net)}</td>
                ))}
              </tr>
              <tr className="text-[var(--text)]">
                <td className="px-2 py-1 font-sans text-[var(--dim)]">查全率</td>
                {thresholdCurve.map((x) => <td key={x.th} className="px-2 py-1">{fmtPct(x.recall, 0)}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

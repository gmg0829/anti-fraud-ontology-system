import { useMemo, useState } from "react";
import { AlertTriangle, Gauge } from "lucide-react";
import { Badge, Panel } from "./views";
import {
  fmtMoney,
  fmtPct,
  ruleById,
  scenarioMetaById,
  type GovTxn,
} from "./governance";
import {
  INTERCEPT_THRESHOLD,
  caliberText,
  canonicalRuleMetrics,
  confusion,
  labelStats,
  maturedSample,
  type LabelOverrides,
} from "./metrics";

// 指标看板：核心指标走统一指标引擎（metrics.ts，截止样本结束+T+7、
// 已成熟标注子集、含调查员标注回流），与规则治理/A/B/案例库同数；
// 可下钻到场景/渠道/规则；环比为后 3 周 vs 前 3 周真算，同比为
// 构造基线（标注）；周度异常波动标红并给数据驱动解释。目标值为 PoC 建议值。

const channelOf = (t: GovTxn): string => {
  const seq = Number(t.id.slice(3)) || 0;
  return seq % 10 < 6 ? "手机银行" : seq % 10 < 8 ? "网上银行" : seq % 10 === 8 ? "柜面" : "ATM";
};
const scenarioOf = (t: GovTxn): string => {
  const top = [...t.hits].sort((a, b) => b.points - a.points)[0];
  if (!top) return "未命中";
  const sid = ruleById(top.id)?.scenarios[0];
  return sid ? (scenarioMetaById(sid)?.name ?? sid) : "未命中";
};

interface Slice {
  name: string;
  txns: number;
  fraud: number;
  caught: number;
  fp: number;
  recall: number | null;
  precision: number | null;
  loss: number;
}

function sliceOf(name: string, rows: GovTxn[]): Slice {
  const c = confusion(rows, (t) => t.score, INTERCEPT_THRESHOLD);
  const fraud = c.tp + c.fn;
  return {
    name,
    txns: rows.length,
    fraud,
    caught: c.tp,
    fp: c.fp,
    recall: fraud ? c.recall : null,
    precision: c.flagged ? c.precision : null,
    loss: c.missedAmt,
  };
}

export function MetricsBoardView({
  labelOverrides,
  onOpenGovernance,
}: {
  labelOverrides: LabelOverrides;
  onOpenGovernance: (ruleId: string) => void;
}) {
  const [drill, setDrill] = useState<"scenario" | "channel" | "rule">("scenario");

  const matured = useMemo(() => maturedSample(labelOverrides), [labelOverrides]);
  const stats = useMemo(() => labelStats(labelOverrides), [labelOverrides]);

  const kpis = useMemo(() => {
    const calc = (rows: GovTxn[]) => {
      const c = confusion(rows, (t) => t.score, INTERCEPT_THRESHOLD);
      const fraudAmt = rows.filter((t) => t.label === "真欺诈").reduce((sum, t) => sum + t.amount, 0);
      return {
        recall: c.recall,
        precision: c.precision,
        fpr: c.fpr,
        interceptAmt: c.interceptedAmt,
        fraudAmt,
        loss: c.missedAmt,
      };
    };
    const all = calc(matured);
    const firstHalf = calc(matured.filter((t) => t.week <= 3));
    const secondHalf = calc(matured.filter((t) => t.week > 3));
    return { all, firstHalf, secondHalf };
  }, [matured]);

  // 同比基线为构造值（无去年同期样本），页面明确标注，不冒充真算。
  const YOY_BASE = { recall: 0.684, precision: 0.402, fpr: 0.031 };
  const delta = (now: number, before: number) => now - before;
  const deltaText = (d: number, invert = false) => {
    const good = invert ? d < 0 : d > 0;
    return (
      <span className={Math.abs(d) < 0.0005 ? "text-[var(--dim)]" : good ? "text-emerald-500" : "text-red-500"}>
        {d >= 0 ? "▲" : "▼"} {(Math.abs(d) * 100).toFixed(1)}pt
      </span>
    );
  };

  const cards = [
    {
      name: "查全率", value: fmtPct(kpis.all.recall), formula: "拦截线以上真欺诈 / 已成熟真欺诈",
      target: "≥ 75%（PoC）", ok: kpis.all.recall >= 0.75,
      mom: delta(kpis.secondHalf.recall, kpis.firstHalf.recall), yoy: delta(kpis.all.recall, YOY_BASE.recall), invert: false,
    },
    {
      name: "精确率", value: fmtPct(kpis.all.precision), formula: "真欺诈 / 拦截线以上交易",
      target: "≥ 45%（PoC）", ok: kpis.all.precision >= 0.45,
      mom: delta(kpis.secondHalf.precision, kpis.firstHalf.precision), yoy: delta(kpis.all.precision, YOY_BASE.precision), invert: false,
    },
    {
      name: "误报率", value: fmtPct(kpis.all.fpr, 2), formula: "拦截线以上良性 / 已成熟良性",
      target: "≤ 3%（PoC）", ok: kpis.all.fpr <= 0.03,
      mom: delta(kpis.secondHalf.fpr, kpis.firstHalf.fpr), yoy: delta(kpis.all.fpr, YOY_BASE.fpr), invert: true,
    },
    {
      name: "金额拦截率", value: kpis.all.fraudAmt ? fmtPct(kpis.all.interceptAmt / kpis.all.fraudAmt) : "—",
      formula: "拦截欺诈金额 / 欺诈总金额", target: "≥ 80%（PoC）",
      ok: kpis.all.fraudAmt > 0 && kpis.all.interceptAmt / kpis.all.fraudAmt >= 0.8,
      mom: 0, yoy: 0, invert: false,
    },
    {
      name: "未拦截资损", value: fmtMoney(kpis.all.loss), formula: "拦截线以下真欺诈金额合计",
      target: "越低越好", ok: true, mom: 0, yoy: 0, invert: true,
    },
    {
      name: "标签成熟率", value: fmtPct(stats.labeled ? stats.matured / stats.labeled : 0),
      formula: `已成熟 ${stats.matured} / 已回流标签 ${stats.labeled}（含标注回流 ${labelOverrides.size}，未命中良性不入分母）`,
      target: "≥ 90%（PoC）", ok: stats.labeled > 0 && stats.matured / stats.labeled >= 0.9, mom: 0, yoy: 0, invert: false,
    },
  ];

  const drillRows = useMemo<Slice[]>(() => {
    if (drill === "rule") {
      const { rules } = canonicalRuleMetrics(labelOverrides);
      return rules.map((r) => ({
        name: `${r.rule.id} ${r.rule.name}`,
        txns: r.hits,
        fraud: r.tp,
        caught: r.tp,
        fp: r.fp,
        recall: r.exclusiveShare,
        precision: r.precision,
        loss: 0,
      }));
    }
    const keyOf = drill === "scenario" ? scenarioOf : channelOf;
    const groups = new Map<string, GovTxn[]>();
    for (const t of matured) {
      const k = keyOf(t);
      groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    return [...groups.entries()]
      .map(([name, rows]) => sliceOf(name, rows))
      .sort((a, b) => b.txns - a.txns);
  }, [drill, matured, labelOverrides]);

  // 周度异常：查准率/查全率周环比波动 >8pt 标红，解释取当周变化最大的规则。
  const anomalies = useMemo(() => {
    const weekly = [1, 2, 3, 4, 5, 6].map((week) => {
      const rows = matured.filter((t) => t.week === week);
      const s = sliceOf(`第${week}周`, rows);
      return { week, ...s };
    });
    const out: { week: number; text: string }[] = [];
    for (let i = 1; i < weekly.length; i++) {
      const prev = weekly[i - 1];
      const cur = weekly[i];
      if (!prev || !cur) continue;
      const dPrec = (cur.precision ?? 0) - (prev.precision ?? 0);
      const dRec = (cur.recall ?? 0) - (prev.recall ?? 0);
      if (Math.abs(dPrec) >= 0.08 || Math.abs(dRec) >= 0.08) {
        // 解释：当周误报最多的规则
        const fpByRule = new Map<string, number>();
        for (const t of matured.filter((x) => x.week === cur.week && x.label === "良性" && x.score >= INTERCEPT_THRESHOLD))
          for (const h of t.hits) fpByRule.set(h.id, (fpByRule.get(h.id) ?? 0) + 1);
        const topFp = [...fpByRule.entries()].sort((a, b) => b[1] - a[1])[0];
        out.push({
          week: cur.week,
          text: `第 ${cur.week} 周${Math.abs(dPrec) >= 0.08 ? `精确率 ${fmtPct(prev.precision ?? 0)} → ${fmtPct(cur.precision ?? 0)}` : ""}${Math.abs(dRec) >= 0.08 ? ` 查全率 ${fmtPct(prev.recall ?? 0)} → ${fmtPct(cur.recall ?? 0)}` : ""}，波动超 8pt 阈值。${topFp ? `当周误报贡献最大规则 ${topFp[0]} ${ruleById(topFp[0])?.name}（${topFp[1]} 笔误报命中），优先排查其阈值与特征漂移。` : ""}`,
        });
      }
    }
    return { weekly, out };
  }, [matured]);

  return (
    <div className="space-y-4">
      <Panel title="指标看板（构造交易真算 · 可下钻）" extra={<Badge tone="cyan">已成熟样本 {matured.length} 笔</Badge>}>
        <p className="flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
          <Gauge size={16} className="mt-1 shrink-0 text-cyan-500" />
          {caliberText(labelOverrides)}
          环比为后 3 周 vs 前 3 周真算，同比为构造基线（无去年同期样本，已标注）。目标值均为 PoC 建议值。
        </p>
      </Panel>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <section key={c.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-[var(--text)]">{c.name}</h3>
              <Badge tone={c.ok ? "green" : "amber"}>{c.ok ? "达标" : "观察"}</Badge>
            </div>
            <p className="mono mt-2 text-3xl font-bold text-[var(--text)]">{c.value}</p>
            <p className="mono mt-2 text-xs text-[var(--dim)]">口径：{c.formula}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">目标：{c.target}</p>
            {(c.mom !== 0 || c.yoy !== 0) && (
              <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-[var(--dim)]">
                <span>环比 {deltaText(c.mom, c.invert)}</span>
                <span>同比（构造基线）{deltaText(c.yoy, c.invert)}</span>
              </p>
            )}
          </section>
        ))}
      </div>

      <Panel
        title="指标下钻"
        extra={
          <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="下钻维度">
            {(
              [
                ["scenario", "按场景"],
                ["channel", "按渠道"],
                ["rule", "按规则"],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                type="button"
                aria-pressed={drill === key}
                onClick={() => setDrill(key)}
                className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${drill === key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
              >
                {text}
              </button>
            ))}
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">{drill === "scenario" ? "场景（按主命中规则覆盖推定）" : drill === "channel" ? "渠道（构造映射）" : "规则"}</th>
                <th className="px-2 py-2 font-semibold">{drill === "rule" ? "命中量" : "交易量"}</th>
                <th className="px-2 py-2 font-semibold">真欺诈</th>
                <th className="px-2 py-2 font-semibold">{drill === "rule" ? "独占占比" : "查全率"}</th>
                <th className="px-2 py-2 font-semibold">{drill === "rule" ? "查准率" : "精确率"}</th>
                <th className="px-2 py-2 font-semibold">误报</th>
                {drill !== "rule" && <th className="px-2 py-2 font-semibold">未拦截资损</th>}
              </tr>
            </thead>
            <tbody>
              {drillRows.map((r) => (
                <tr key={r.name} className="border-b border-[var(--border)] last:border-0">
                  <td className="px-2 py-2 font-semibold text-[var(--text)]">
                    {drill === "rule" ? (
                      <button
                        type="button"
                        onClick={() => onOpenGovernance(r.name.slice(0, 2))}
                        className="underline-offset-2 hover:underline"
                      >
                        {r.name}
                      </button>
                    ) : (
                      r.name
                    )}
                  </td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{r.txns}</td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{r.fraud}</td>
                  <td className={`mono px-2 py-2 ${r.recall !== null && r.recall < 0.5 && drill !== "rule" ? "font-bold text-red-500" : "text-[var(--text)]"}`}>
                    {r.recall === null ? "—" : fmtPct(r.recall)}
                  </td>
                  <td className={`mono px-2 py-2 ${r.precision !== null && r.precision < 0.35 ? "font-bold text-red-500" : "text-[var(--text)]"}`}>
                    {r.precision === null ? "—" : fmtPct(r.precision)}
                  </td>
                  <td className="mono px-2 py-2 text-[var(--text)]">{r.fp}</td>
                  {drill !== "rule" && <td className="mono px-2 py-2 text-[var(--text)]">{fmtMoney(r.loss)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          红字为低于观察线（查全 &lt;50% 或精确/查准 &lt;35%，PoC 建议线）。场景按主命中规则覆盖推定、渠道为构造映射，均已标注口径；规则行点击跳规则治理指标卡。
        </p>
      </Panel>

      <Panel title="周度趋势与异常波动">
        <ul className="space-y-2">
          {anomalies.weekly.map((w) => (
            <li key={w.week} className="flex flex-wrap items-center gap-3 text-sm">
              <span className="w-12 shrink-0 font-semibold text-[var(--text)]">第{w.week}周</span>
              <span className="flex min-w-[180px] flex-1 items-center gap-2">
                <span className="w-14 text-xs text-[var(--dim)]">精确率</span>
                <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <span className="block h-full bg-cyan-500" style={{ width: `${(w.precision ?? 0) * 100}%` }} />
                </span>
                <span className="mono w-14 text-[var(--text)]">{w.precision === null ? "—" : fmtPct(w.precision)}</span>
              </span>
              <span className="flex min-w-[180px] flex-1 items-center gap-2">
                <span className="w-14 text-xs text-[var(--dim)]">查全率</span>
                <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <span className="block h-full bg-violet-500" style={{ width: `${(w.recall ?? 0) * 100}%` }} />
                </span>
                <span className="mono w-14 text-[var(--text)]">{w.recall === null ? "—" : fmtPct(w.recall)}</span>
              </span>
              <span className="mono text-xs text-[var(--dim)]">样本 {w.txns} · 欺诈 {w.fraud}</span>
            </li>
          ))}
        </ul>
        {anomalies.out.length > 0 ? (
          <ul className="mt-3 space-y-2">
            {anomalies.out.map((a) => (
              <li key={a.week} className="flex items-start gap-2 rounded-lg bg-red-500/10 p-3 text-sm leading-6 text-red-500">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                <span>{a.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">近 6 周精确率与查全率周环比波动均未超 8pt 异常线（PoC 建议阈值），无异常标红。</p>
        )}
      </Panel>
    </div>
  );
}

// 误报/漏报案例库 + 本体健康度看板。
// 案例由 2,400 笔脱敏构造交易的命中日志与标签对齐真算（误报=良性但合成
// 风险分达拦截线，漏报=真欺诈但未达拦截线），错判归因与反事实由当时特征
// 快照逐笔推导；调查员标注回流会改判案例归属。健康度由实体图谱、治理边、
// 推断边、命中日志与血缘字段真算。阈值、成本均为 PoC 建议值。

import { useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSearch,
  HeartPulse,
  ListTree,
  Network,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { Badge, Panel } from "./views";
import { EDGES, NODE_COLOR, NODE_TYPE_LABEL, NODES, isGovType, type NodeType } from "./data";
import {
  ALL_EDGES,
  ALL_NODES,
  DATA_END_DAY,
  DEFAULT_RULES,
  EXPERIMENTS,
  FEATURES,
  GOV_EDGES,
  GOV_NODES,
  HIT_TXNS,
  LABELS,
  MODELS,
  RULES,
  SCENARIO_META,
  STRATEGIES,
  decisionOf,
  fmtMoney,
  fmtPct,
  fullDateOfOffset,
  modelsCoveringScenario,
  ruleById,
  rulesCoveringScenario,
  scenarioNodeId,
  snapshotFor,
  type GovTxn,
  type JumpGraphFn,
} from "./governance";
import { LINEAGE_NODES } from "./lineage";
import type { AnnotationRow } from "./investigator";
import {
  FP_UNIT_COST_YUAN,
  REVIEW_MINUTES_PER_FP,
  caliberText,
  canonicalRuleMetrics,
  isCanonMatured,
  labelStats,
  type LabelOverrides,
} from "./metrics";
import { downloadCsv, downloadText } from "./download";
import type { TraceInput } from "./trace";

const INTERCEPT = DEFAULT_RULES.threshold; // 45（统一口径拦截线，见 metrics.ts）

// ---------- 案例模型 ----------

type CaseKind = "误报" | "漏报";

interface FraudCase {
  txn: GovTxn;
  kind: CaseKind;
  effectiveLabel: "真欺诈" | "良性";
  annotated: boolean;
  cause: string;
  tags: string[];
  why: string;
  counterfactual: string;
  lesson: string;
  matured: boolean;
}

const FP_CAUSE: Record<string, string> = {
  R1: "夜间大额误伤",
  R2: "换机/异地出行误伤",
  R3: "贴近限额正常支出",
  R4: "收款方风险误伤",
  R5: "共享/图关联误伤",
  R6: "资金周转误伤",
};

function fpAnalysis(t: GovTxn): { cause: string; tags: string[]; why: string; lesson: string } {
  const top = [...t.hits].sort((a, b) => b.points - a.points)[0];
  const cause = top ? (FP_CAUSE[top.id] ?? "多规则叠加误伤") : "多规则叠加误伤";
  const tags: string[] = [];
  if (t.hits.some((h) => h.id === "R5")) tags.push(`图关联度 ${t.graphScore}（共享设备客户数 ${t.sharedDeviceCustomers}）`);
  if (t.hits.some((h) => h.id === "R3")) tags.push(`贴近限额比 ${(t.amount / 50000).toFixed(2)}`);
  if (t.hour < 5) tags.push(`夜间 ${String(t.hour).padStart(2, "0")}:00 交易`);
  if (t.newDevice) tags.push("新设备登录");
  if (t.remoteIp) tags.push(`异地 IP ≈${t.ipDistanceKm}km`);
  if (t.merchantRisk !== "低") tags.push(`收款方风险${t.merchantRisk}`);
  if (t.fastInOut) tags.push(`留存仅 ${t.stayMinutes} 分钟`);
  const hitText = t.hits.map((h) => `${h.id} ${ruleById(h.id)?.name}+${h.points}`).join("、");
  const why =
    `当时合成风险分 ${t.score} 达拦截线 ${INTERCEPT}，处置档「${decisionOf(t)}」。命中 ${hitText}，` +
    `主导信号是${cause}。事后经「${t.confirmSource}」在 T+${t.confirmDelayDays ?? "—"} 确认良性——` +
    `信号本身真实存在，但在本笔有良性解释，规则只看信号不看解释，于是错判。`;
  const lesson =
    cause === "共享/图关联误伤"
      ? "给共享关系补良性解释边（家庭/同住址/手机号各异）并回流良性标签，图关联度对已解释共享降权。"
      : cause === "贴近限额正常支出"
        ? "R3 已在衰减观察：贴限额带里良性大额占比上升，考虑收窄区间或与图特征联动才计分。"
        : cause === "换机/异地出行误伤"
          ? "新设备+异地是出行/换机的正常组合，叠加金额偏离或图关联才应达拦截线，单组合宜转验证码/限额。"
          : cause === "夜间大额误伤"
            ? "夜间大额需与设备/IP 异常联动，单独命中宜降档为转人工而非直接拦截。"
            : cause === "收款方风险误伤"
              ? "收款方分级需带时效与申诉修正通道，历史往来正常的大额付款方应有白名单衰减。"
              : "快进快出在经营周转中常见，叠加入出比与对手方风险再计分，避免单特征误伤。";
  return { cause, tags, why, lesson };
}

function fnAnalysis(t: GovTxn): { cause: string; tags: string[]; why: string; lesson: string } {
  const tags: string[] = [];
  if (t.hits.length === 0) tags.push("零规则命中");
  if (!t.newDevice && !t.remoteIp) tags.push("常用设备+本地 IP");
  if (t.hour >= 5) tags.push(`白天 ${String(t.hour).padStart(2, "0")}:00 作案`);
  if (t.amount < 30000) tags.push(`金额 ${fmtMoney(t.amount)} 低于夜间大额线`);
  if (t.graphScore < 40) tags.push(`图关联度仅 ${t.graphScore}（未建强推断边）`);
  else if (t.graphScore < 70) tags.push(`图关联度 ${t.graphScore} 只拿部分计分`);
  if (t.merchantRisk === "低") tags.push("收款方低风险伪装");
  if (!t.fastInOut) tags.push(`留存 ${t.stayMinutes} 分钟避开快进快出`);
  const cause =
    t.hits.length === 0
      ? "全面避开规则"
      : !t.newDevice && !t.remoteIp
        ? "常用环境伪装"
        : t.hour >= 5 && t.amount >= 30000
          ? "白天作案避夜间规则"
          : t.amount < 30000
            ? "小额拆分避金额线"
            : "弱信号叠加不足";
  const hitText = t.hits.length
    ? t.hits.map((h) => `${h.id} ${ruleById(h.id)?.name}+${h.points}`).join("、")
    : "无任何规则命中";
  const why =
    `当时合成风险分 ${t.score}，距拦截线 ${INTERCEPT} 还差 ${INTERCEPT - t.score} 分，处置档「${decisionOf(t)}」，资金已放行。` +
    `命中情况：${hitText}。事后经「${t.confirmSource}」在 T+${t.confirmDelayDays ?? "—"} 才确认真欺诈——` +
    `攻击方把每个单点信号都压在阈值之下，规则看的是单点，漏的是组合。`;
  const lesson =
    cause === "全面避开规则"
      ? "零命中漏检靠规则补不回来：需要模型分/图扩散兜底与事后标签回流训练，查全率不能只押规则。"
      : cause === "常用环境伪装"
        ? "设备/IP 正常时更要看金额偏离与收款方新颖度，行为基线特征是这类漏检的主补位。"
        : cause === "白天作案避夜间规则"
          ? "夜间窗口是可被学习的规则边界：金额线应与时段解耦一部分，白天大额叠加图特征也要计分。"
          : cause === "小额拆分避金额线"
            ? "单笔金额线挡不住拆分：补累计金额/频次窗口特征（1 小时累计、对手方集中度）。"
            : "弱信号组合需要模型合成而非规则计分相加，影子对账里验证拦截线下移的误报代价。";
  return { cause, tags, why, lesson };
}

function counterfactual(t: GovTxn, kind: CaseKind): string {
  if (kind === "误报") {
    const top = [...t.hits].sort((a, b) => b.points - a.points)[0];
    if (!top) return "无命中规则可移除，误报来自合成口径本身，需复核计分合成。";
    const without = t.score - top.points;
    return without < INTERCEPT
      ? `反事实：若 ${top.id} ${ruleById(top.id)?.name} 当时有良性解释降权/不计分，风险分 ${t.score} → ${without}，低于拦截线 ${INTERCEPT}，本笔不会被拦。`
      : `反事实：即使去掉贡献最大的 ${top.id}（+${top.points}），风险分仍有 ${without} ≥ ${INTERCEPT}，单规则降权救不回，需多信号联动降档。`;
  }
  const need = INTERCEPT - t.score;
  const options: string[] = [];
  if (t.graphScore >= 40 && t.graphScore < 70)
    options.push(`R5 全额计分阈值 70→${t.graphScore} 可多得 10 分`);
  else if (t.graphScore >= 25 && t.graphScore < 40)
    options.push(`R5 部分计分线 40→${t.graphScore} 可多得 10 分`);
  if (t.hour < 5 && t.amount < 30000 && t.amount >= 10000)
    options.push(`R1 金额线 ¥30,000→${fmtMoney(t.amount)} 可多得 30 分`);
  if ((t.amount >= 40000 && t.amount < 45000) || (t.amount > 50000 && t.amount <= 55000))
    options.push(`R3 区间扩到 ${fmtMoney(t.amount)} 可多得 20 分`);
  if (t.newDevice !== t.remoteIp)
    options.push(`R2 拆成单条件计分（${t.newDevice ? "仅新设备" : "仅异地 IP"}）可多得约 12 分（PoC 拆分口径）`);
  if (t.merchantRisk === "中") options.push("R4 中风险计分 10→20 可多得 10 分");
  if (!t.fastInOut && t.stayMinutes < 240)
    options.push(`R6 留存窗口 120→${t.stayMinutes} 分钟可多得 15 分`);
  if (options.length === 0)
    return `反事实：距拦截线差 ${need} 分，且没有任何单条规则阈值微调能补上——这是规则体系的盲区，需新特征/模型兜底，硬调阈值只会换来误报。`;
  return `反事实：距拦截线差 ${need} 分。${options.join("；")}。调之前先在影子对账里看同口径误报增量。`;
}

function buildCases(labelOverrides: ReadonlyMap<string, "真欺诈" | "良性">): FraudCase[] {
  const out: FraudCase[] = [];
  for (const raw of HIT_TXNS) {
    const override = labelOverrides.get(raw.id);
    const t = override ? { ...raw, label: override, confirmDelayDays: 0, confirmSource: "调查员标注" } : raw;
    const isFp = t.label === "良性" && t.score >= INTERCEPT;
    const isFn = t.label === "真欺诈" && t.score < INTERCEPT;
    if (!isFp && !isFn) continue;
    const kind: CaseKind = isFp ? "误报" : "漏报";
    const a = isFp ? fpAnalysis(t) : fnAnalysis(t);
    out.push({
      txn: t,
      kind,
      effectiveLabel: t.label,
      annotated: Boolean(override),
      cause: a.cause,
      tags: a.tags,
      why: a.why,
      counterfactual: counterfactual(t, kind),
      lesson: a.lesson,
      matured: isCanonMatured(raw, labelOverrides),
    });
  }
  return out.sort((x, y) => y.txn.amount - x.txn.amount);
}

// ---------- 误报/漏报案例库 ----------

export function CaseLibraryView({
  annotations,
  labelOverrides,
  logAudit,
  onJumpGraph,
  onOpenTrace,
  onOpenGovernance,
  onOpenScenario,
}: {
  annotations: AnnotationRow[];
  labelOverrides: LabelOverrides;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenTrace: (input: TraceInput) => void;
  onOpenGovernance: (ruleId: string) => void;
  onOpenScenario: (scenarioId: string) => void;
}) {
  const cases = useMemo(() => buildCases(labelOverrides), [labelOverrides]);
  const [kindFilter, setKindFilter] = useState<"全部" | CaseKind>("全部");
  const [causeFilter, setCauseFilter] = useState("全部");
  const [ruleFilter, setRuleFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<"amount" | "score" | "delay">("amount");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());

  const fps = cases.filter((c) => c.kind === "误报");
  const fns = cases.filter((c) => c.kind === "漏报");
  const fraudTotal = HIT_TXNS.filter(
    (t) => (labelOverrides.get(t.id) ?? t.label) === "真欺诈",
  ).length;
  const benignTotal = HIT_TXNS.length - fraudTotal;
  const fnLoss = fns.reduce((s, c) => s + c.txn.amount, 0);
  const fpAmount = fps.reduce((s, c) => s + c.txn.amount, 0);
  const avgDelay = (list: FraudCase[]) =>
    list.length
      ? list.reduce((s, c) => s + (c.txn.confirmDelayDays ?? 0), 0) / list.length
      : 0;

  const causes = useMemo(() => {
    const m = new Map<string, { cause: string; kind: CaseKind; count: number; amount: number }>();
    for (const c of cases) {
      const cur = m.get(c.cause) ?? { cause: c.cause, kind: c.kind, count: 0, amount: 0 };
      cur.count++;
      cur.amount += c.txn.amount;
      m.set(c.cause, cur);
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [cases]);

  const visible = useMemo(() => {
    const list = cases.filter(
      (c) =>
        (kindFilter === "全部" || c.kind === kindFilter) &&
        (causeFilter === "全部" || c.cause === causeFilter) &&
        (ruleFilter === "全部" || c.txn.hits.some((h) => h.id === ruleFilter)) &&
        (query.trim() === "" ||
          c.txn.id.toLowerCase().includes(query.trim().toLowerCase()) ||
          c.cause.includes(query.trim())),
    );
    if (sortKey === "amount") list.sort((a, b) => b.txn.amount - a.txn.amount);
    else if (sortKey === "score") list.sort((a, b) => b.txn.score - a.txn.score);
    else list.sort((a, b) => (b.txn.confirmDelayDays ?? 0) - (a.txn.confirmDelayDays ?? 0));
    return list;
  }, [cases, kindFilter, causeFilter, ruleFilter, query, sortKey]);

  const selected = visible.find((c) => c.txn.id === selectedId) ?? visible[0] ?? cases[0];
  const annotationOf = (id: string) =>
    annotations.find((a) => a.kind === "primary" && a.caseId === id);

  const openCase = (c: FraudCase) => {
    setSelectedId(c.txn.id);
    logAudit(
      "案例复盘",
      `打开${c.kind}案例 ${c.txn.id}（${fmtMoney(c.txn.amount)}，风险分 ${c.txn.score}，归因「${c.cause}」）查看错判原因。`,
    );
  };

  const exportCsv = () => {
    downloadCsv("误报漏报案例库.csv", [
      ["案例ID", "类型", "归因", "金额", "风险分", "处置档", "命中规则", "确认来源", "确认延迟天", "标签成熟", "教训"],
      ...visible.map((c) => [
        c.txn.id, c.kind, c.cause, c.txn.amount, c.txn.score, decisionOf(c.txn),
        c.txn.hits.map((h) => h.id).join("+") || "无", c.txn.confirmSource,
        c.txn.confirmDelayDays ?? "", c.matured ? "已成熟" : "未成熟", c.lesson,
      ]),
    ]);
    logAudit("案例复盘", `导出误报/漏报案例库 CSV（当前过滤 ${visible.length} 条，UTF-8 BOM，Excel 可直接打开）。`);
  };

  const kindTone = (k: CaseKind) => (k === "漏报" ? "red" : "amber") as "red" | "amber";

  return (
    <div className="space-y-4">
      <Panel
        title="误报/漏报案例库：错判沉淀，点开看当时为什么错"
        extra={<Badge tone="cyan">{cases.length} 个案例 · 真算自命中日志</Badge>}
      >
        <p className="flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
          <FileSearch size={16} className="mt-1 shrink-0 text-cyan-500" />
          口径：误报 = 良性交易但合成风险分达拦截线 {INTERCEPT}（被拦/转人工）；漏报 = 真欺诈但未达拦截线（被放行）。
          案例由 {HIT_TXNS.length.toLocaleString()} 笔脱敏构造交易的命中日志与标签对齐真算，归因、反事实、教训逐笔由当时特征快照推导；
          调查员工作台标注回流 {labelOverrides.size} 条会改判案例归属。单笔误报成本 ¥{FP_UNIT_COST_YUAN}、审核 {REVIEW_MINUTES_PER_FP} 分钟为 PoC 建议值。{caliberText(labelOverrides)}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
          {[
            {
              label: "误报案例", value: `${fps.length} 笔`,
              sub: `占良性 ${fmtPct(benignTotal ? fps.length / benignTotal : 0, 2)} · 涉及金额 ${fmtMoney(fpAmount)} · 审核约 ${((fps.length * REVIEW_MINUTES_PER_FP) / 60).toFixed(1)} 小时 / 成本 ${fmtMoney(fps.length * FP_UNIT_COST_YUAN)}`,
              tone: "text-amber-500",
            },
            {
              label: "漏报案例", value: `${fns.length} 笔`,
              sub: `占真欺诈 ${fmtPct(fraudTotal ? fns.length / fraudTotal : 0)} · 未拦截金额 ${fmtMoney(fnLoss)}`,
              tone: "text-red-500",
            },
            {
              label: "确认延迟（均值）", value: `误报 T+${avgDelay(fps).toFixed(1)} / 漏报 T+${avgDelay(fns).toFixed(1)}`,
              sub: "漏报多靠事后处置/报案/公安反馈确认，天然更慢——标签成熟窗口的由来",
              tone: "text-[var(--text)]",
            },
            {
              label: "标签已成熟", value: `${cases.filter((c) => c.matured).length}/${cases.length}`,
              sub: `统一口径（截止样本结束+T+7）；未成熟案例结论仍可能被后续标签修正`,
              tone: "text-[var(--text)]",
            },
          ].map((s) => (
            <div key={s.label} className="rounded-lg bg-[var(--surface-2)] p-3">
              <p className="text-xs font-bold text-[var(--dim)]">{s.label}</p>
              <p className={`mono mt-1 text-xl font-bold ${s.tone}`}>{s.value}</p>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{s.sub}</p>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="错判归因分布（点击过滤）">
        <ul className="space-y-2">
          {causes.map((c) => (
            <li key={c.cause}>
              <button
                type="button"
                aria-pressed={causeFilter === c.cause}
                onClick={() => {
                  setCauseFilter(causeFilter === c.cause ? "全部" : c.cause);
                  setKindFilter(causeFilter === c.cause ? "全部" : c.kind);
                }}
                className={`flex w-full flex-wrap items-center gap-2 rounded-lg border p-2.5 text-left text-sm ${
                  causeFilter === c.cause ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
                }`}
              >
                <Badge tone={kindTone(c.kind)}>{c.kind}</Badge>
                <b className="w-36 shrink-0 text-[var(--text)]">{c.cause}</b>
                <span className="h-2.5 min-w-[80px] flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <span
                    className={`block h-full ${c.kind === "漏报" ? "bg-red-500" : "bg-amber-500"}`}
                    style={{ width: `${cases.length ? (c.count / cases.length) * 100 : 0}%` }}
                  />
                </span>
                <span className="mono text-[var(--text)]">{c.count} 笔 · {fmtPct(cases.length ? c.count / cases.length : 0)}</span>
                <span className="mono text-xs text-[var(--dim)]">{fmtMoney(c.amount)}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          归因取主导信号（误报取贡献最大命中规则，漏报取最显著的规避手法），一笔案例只计一个主归因；次要信号在案例详情标签里。
        </p>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_440px]">
        <Panel
          title={`案例列表（${visible.length}/${cases.length}）`}
          extra={
            <button
              type="button"
              onClick={exportCsv}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              <Download size={14} /> 导出 CSV
            </button>
          }
        >
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="案例类型过滤">
              {(["全部", "误报", "漏报"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kindFilter === k}
                  onClick={() => setKindFilter(k)}
                  className={`rounded-md px-3 py-1.5 text-sm font-semibold ${kindFilter === k ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                >
                  {k}
                </button>
              ))}
            </div>
            <select
              aria-label="按命中规则过滤"
              value={ruleFilter}
              onChange={(e) => setRuleFilter(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 text-sm font-semibold text-[var(--text)]"
            >
              <option value="全部">全部规则</option>
              {RULES.map((r) => (
                <option key={r.id} value={r.id}>{r.id} {r.name}</option>
              ))}
            </select>
            <select
              aria-label="案例排序"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as typeof sortKey)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 text-sm font-semibold text-[var(--text)]"
            >
              <option value="amount">按金额</option>
              <option value="score">按风险分</option>
              <option value="delay">按确认延迟</option>
            </select>
            <input
              aria-label="搜索案例"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜案例 ID / 归因"
              className="min-w-[140px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]"
            />
            {causeFilter !== "全部" && (
              <button
                type="button"
                onClick={() => setCauseFilter("全部")}
                className="rounded-full bg-cyan-500/15 px-3 py-1.5 text-sm font-semibold text-cyan-500"
              >
                归因：{causeFilter} ✕
              </button>
            )}
          </div>
          <ul className="max-h-[720px] space-y-2 overflow-y-auto pr-1">
            {visible.map((c) => (
              <li key={c.txn.id}>
                <button
                  type="button"
                  aria-pressed={selected?.txn.id === c.txn.id}
                  onClick={() => openCase(c)}
                  className={`w-full rounded-lg border p-3 text-left ${
                    selected?.txn.id === c.txn.id ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={kindTone(c.kind)}>{c.kind}</Badge>
                    <span className="mono text-xs text-[var(--dim)]">{c.txn.id}</span>
                    <b className="mono text-[var(--text)]">{fmtMoney(c.txn.amount)}</b>
                    <span className="mono text-xs text-[var(--dim)]">风险分 {c.txn.score} · {decisionOf(c.txn)}</span>
                    {c.annotated && <Badge tone="cyan">标注回流改判</Badge>}
                    {!c.matured && <Badge tone="gray">标签未成熟</Badge>}
                    {reviewed.has(c.txn.id) && <Badge tone="green">已复盘</Badge>}
                  </span>
                  <span className="mt-1 block text-sm font-semibold text-[var(--text)]">
                    {c.cause}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                      {fullDateOfOffset(c.txn.dayOffset)} {String(c.txn.hour).padStart(2, "0")}:00 · 命中{" "}
                      {c.txn.hits.map((h) => h.id).join("+") || "无"} · {c.txn.confirmSource} T+{c.txn.confirmDelayDays ?? "—"} 确认
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {visible.length === 0 && (
            <p className="py-6 text-sm text-[var(--dim)]">当前过滤下无案例，换个类型、归因或规则看看。</p>
          )}
        </Panel>

        {selected && (
          <div className="space-y-4">
            <Panel
              title={`${selected.kind}案例 · ${selected.txn.id}`}
              extra={<Badge tone={kindTone(selected.kind)}>{selected.cause}</Badge>}
            >
              <ol className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--text)]" aria-label="案例时间线">
                {[
                  `${fullDateOfOffset(selected.txn.dayOffset)} ${String(selected.txn.hour).padStart(2, "0")}:00 交易 ${fmtMoney(selected.txn.amount)}`,
                  `风险分 ${selected.txn.score} → ${decisionOf(selected.txn)}`,
                  `${selected.txn.confirmSource} T+${selected.txn.confirmDelayDays ?? "—"} 确认${selected.effectiveLabel}`,
                  selected.matured ? "标签已成熟（T+7）" : "标签未成熟",
                ].map((step, i, arr) => (
                  <li key={step} className="flex items-center gap-1.5">
                    <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1">{step}</span>
                    {i < arr.length - 1 && <ArrowRight size={13} className="text-[var(--dim)]" />}
                  </li>
                ))}
              </ol>

              <h3 className="mt-4 flex items-center gap-1.5 font-bold text-[var(--text)]">
                <TriangleAlert size={15} className={selected.kind === "漏报" ? "text-red-500" : "text-amber-500"} />
                当时为什么错判
              </h3>
              <p className="mt-1.5 text-sm leading-6 text-[var(--text)]">{selected.why}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selected.tags.map((tag) => (
                  <span key={tag} className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text)]">
                    {tag}
                  </span>
                ))}
              </div>

              <h3 className="mt-4 font-bold text-[var(--text)]">当时特征快照与规则评估</h3>
              {selected.txn.hits.length > 0 ? (
                <ul className="mt-1.5 space-y-1.5 text-sm">
                  {selected.txn.hits.map((h) => (
                    <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[var(--text)]">
                        <button
                          type="button"
                          onClick={() => onOpenGovernance(h.id)}
                          className="font-bold underline-offset-2 hover:underline"
                        >
                          {h.id} {ruleById(h.id)?.name}
                        </button>
                        <span className="block text-xs text-[var(--dim)]">{snapshotFor(selected.txn, h.id)}</span>
                      </span>
                      <span className="mono font-bold text-amber-500">+{h.points}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-sm text-[var(--dim)]">零规则命中：六条规则当时全部未触发，逐条离阈值距离见决策追踪 trace。</p>
              )}
              <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
                {[
                  ["金额 / 时段", `${fmtMoney(selected.txn.amount)} · ${String(selected.txn.hour).padStart(2, "0")}:00`],
                  ["设备 / IP", `${selected.txn.newDevice ? "新设备" : "常用设备"} · IP 异地 ≈${selected.txn.ipDistanceKm}km`],
                  ["收款方风险", selected.txn.merchantRisk],
                  ["图特征", `团伙关联度 ${selected.txn.graphScore} · 共享设备客户数 ${selected.txn.sharedDeviceCustomers} · 推断边最高置信度 ${selected.txn.inferConf.toFixed(2)}`],
                  ["资金留存", `${selected.txn.stayMinutes} 分钟${selected.txn.fastInOut ? "（快进快出）" : ""}`],
                  ["合成风险分", `${selected.txn.score}（拦截线 ${INTERCEPT}，${selected.txn.score >= INTERCEPT ? `超出 ${selected.txn.score - INTERCEPT}` : `还差 ${INTERCEPT - selected.txn.score}`}）`],
                ].map(([k, v]) => (
                  <li key={k} className="flex items-baseline justify-between gap-3 py-1.5">
                    <span className="shrink-0 text-[var(--dim)]">{k}</span>
                    <span className="text-right font-semibold text-[var(--text)]">{v}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-3 rounded-lg bg-cyan-500/10 p-3 text-sm leading-6 text-[var(--text)]">
                {selected.counterfactual}
              </div>
              <div className="mt-2 rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--text)]">
                <b>沉淀教训：</b>{selected.lesson}
                <span className="mt-1 block text-xs text-[var(--dim)]">
                  同归因案例共 {cases.filter((c) => c.cause === selected.cause).length} 笔
                  （{fmtPct(cases.length ? cases.filter((c) => c.cause === selected.cause).length / cases.length : 0)}），
                  不是孤例才值得改规则；改之前先去影子对账验证。
                </span>
              </div>

              {annotationOf(selected.txn.id) && (
                <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
                  调查员标注：{annotationOf(selected.txn.id)?.annotator} 标为「{annotationOf(selected.txn.id)?.label}」——
                  {annotationOf(selected.txn.id)?.reason}
                </p>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onOpenTrace({
                      id: selected.txn.id,
                      title: `${selected.txn.id} · ${selected.kind}案例 ${fmtMoney(selected.txn.amount)}（${selected.cause}）`,
                      source: "误报/漏报案例库",
                      features: {
                        amount: selected.txn.amount, hour: selected.txn.hour,
                        newDevice: selected.txn.newDevice, remoteIp: selected.txn.remoteIp,
                        merchantRisk: selected.txn.merchantRisk, graphScore: selected.txn.graphScore,
                        fastInOut: selected.txn.fastInOut,
                      },
                      ipDistanceKm: selected.txn.ipDistanceKm,
                      stayMinutes: selected.txn.stayMinutes,
                      sharedDeviceCustomers: selected.txn.sharedDeviceCustomers,
                      inferConf: selected.txn.inferConf,
                      truthLabel: `${selected.effectiveLabel}（${selected.txn.confirmSource} T+${selected.txn.confirmDelayDays ?? "—"}）`,
                    })
                  }
                  className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)]"
                >
                  <ListTree size={15} /> 决策追踪 trace
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const ruleIds = selected.txn.hits.map((h) => h.id);
                    const labelId = selected.effectiveLabel === "真欺诈" ? "LB-FRAUD" : "LB-FP";
                    onJumpGraph(
                      [...ruleIds, labelId],
                      ruleIds.flatMap((r) => ruleById(r)?.features.map((f) => `use-${r}-${f.featureId}`) ?? []),
                      ruleIds[0] ?? labelId,
                      "all",
                    );
                  }}
                  className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
                >
                  <Network size={15} /> 图谱看规则/标签
                </button>
                {selected.txn.hits[0] && (
                  <button
                    type="button"
                    onClick={() => {
                      const sid = ruleById(selected.txn.hits[0]?.id ?? "")?.scenarios[0];
                      if (sid) onOpenScenario(sid);
                    }}
                    className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
                  >
                    相关场景
                  </button>
                )}
                <button
                  type="button"
                  disabled={reviewed.has(selected.txn.id)}
                  onClick={() => {
                    setReviewed((prev) => new Set(prev).add(selected.txn.id));
                    logAudit(
                      "案例复盘",
                      `${selected.kind}案例 ${selected.txn.id} 复盘完成：归因「${selected.cause}」，教训：${selected.lesson}`,
                    );
                  }}
                  className="flex items-center gap-1 rounded-lg border border-emerald-500/50 px-3 py-2 text-sm font-semibold text-emerald-500 disabled:opacity-40"
                >
                  <CheckCircle2 size={15} /> {reviewed.has(selected.txn.id) ? "已复盘留痕" : "记录复盘结论"}
                </button>
              </div>
            </Panel>
          </div>
        )}
      </div>

      <Panel title="周度错判趋势（真算）">
        <ul className="space-y-2">
          {[1, 2, 3, 4, 5, 6].map((week) => {
            const wkFp = fps.filter((c) => c.txn.week === week).length;
            const wkFn = fns.filter((c) => c.txn.week === week).length;
            const max = Math.max(1, ...[1, 2, 3, 4, 5, 6].map((w) => cases.filter((c) => c.txn.week === w).length));
            return (
              <li key={week} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="w-12 shrink-0 font-semibold text-[var(--text)]">第{week}周</span>
                <span className="flex min-w-[160px] flex-1 items-center gap-2">
                  <span className="w-10 text-xs text-[var(--dim)]">误报</span>
                  <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <span className="block h-full bg-amber-500" style={{ width: `${(wkFp / max) * 100}%` }} />
                  </span>
                  <span className="mono w-10 text-[var(--text)]">{wkFp}</span>
                </span>
                <span className="flex min-w-[160px] flex-1 items-center gap-2">
                  <span className="w-10 text-xs text-[var(--dim)]">漏报</span>
                  <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <span className="block h-full bg-red-500" style={{ width: `${(wkFn / max) * 100}%` }} />
                  </span>
                  <span className="mono w-10 text-[var(--text)]">{wkFn}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          R3 贴近限额规则随周衰减（欺诈避开 4.5–5 万带、良性大额落入该带上升），误报结构会随之漂移；
          逐周查准率与衰减告警见规则治理指标。案例结论以标签成熟后为准，未成熟案例仅作预警。
        </p>
      </Panel>
    </div>
  );
}

// ---------- 本体健康度看板 ----------

function componentsOf(nodeIds: string[], edges: { from: string; to: string }[]): string[][] {
  const adj = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    if (adj.has(e.from) && adj.has(e.to)) {
      adj.get(e.from)?.push(e.to);
      adj.get(e.to)?.push(e.from);
    }
  }
  const seen = new Set<string>();
  const comps: string[][] = [];
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const queue = [id];
    seen.add(id);
    while (queue.length) {
      const cur = queue.shift() ?? "";
      comp.push(cur);
      for (const next of adj.get(cur) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    }
    comps.push(comp);
  }
  return comps.sort((a, b) => b.length - a.length);
}

export function OntologyHealthView({
  labelOverrides,
  logAudit,
  onJumpGraph,
  onOpenGovernance,
  onOpenScenario,
  onOpenLineage,
}: {
  labelOverrides: LabelOverrides;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenGovernance: (ruleId: string) => void;
  onOpenScenario: (scenarioId: string) => void;
  onOpenLineage: () => void;
}) {
  const [confLine, setConfLine] = useState(0.75);
  const [showLeaves, setShowLeaves] = useState(false);

  const health = useMemo(() => {
    const degree = new Map<string, number>(ALL_NODES.map((n) => [n.id, 0]));
    for (const e of ALL_EDGES) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    const isolated = ALL_NODES.filter((n) => (degree.get(n.id) ?? 0) === 0);
    const leaves = ALL_NODES.filter((n) => (degree.get(n.id) ?? 0) === 1);
    const typesPresent = new Set(ALL_NODES.map((n) => n.type));
    const allTypes = Object.keys(NODE_TYPE_LABEL) as NodeType[];
    const scenarioRuleCovered = SCENARIO_META.filter((s) => rulesCoveringScenario(s.id).length > 0);
    const scenarioModelCovered = SCENARIO_META.filter((s) => modelsCoveringScenario(s.id).length > 0);
    const scenarioUncovered = SCENARIO_META.filter(
      (s) => rulesCoveringScenario(s.id).length === 0 && modelsCoveringScenario(s.id).length === 0,
    );
    const usedFeatureIds = new Set([
      ...RULES.flatMap((r) => r.features.map((f) => f.featureId)),
      ...MODELS.flatMap((m) => m.features.map((f) => f.featureId)),
    ]);
    const inferEdges = EDGES.filter((e) => e.kind === "infer");
    const inferStrong = inferEdges.filter((e) => (e.conf ?? 0) >= confLine);
    const businessComps = componentsOf(NODES.map((n) => n.id), EDGES);
    const allComps = componentsOf(ALL_NODES.map((n) => n.id), ALL_EDGES);
    const stats = labelStats(labelOverrides);
    const maturedCount = stats.matured;
    // 标签成熟率分母只算已回流标签的交易：未命中良性交易本就不需要标签，
    // 拿全部交易做分母会把健康度误判成标签体系崩坏（与指标看板同口径）。
    const labeledCount = stats.labeled;
    const pendingLabels = stats.pending;
    const latestDay = Math.max(...HIT_TXNS.map((t) => t.dayOffset));
    const last7 = HIT_TXNS.filter((t) => t.dayOffset > DATA_END_DAY - 7).length;
    const realtimeFeatures = FEATURES.filter((f) => f.window.includes("实时")).length;
    const fieldNodes = LINEAGE_NODES.filter((n) => n.layer === 0);
    const systems = [...new Set(fieldNodes.map((n) => n.system).filter(Boolean))];
    const avgDegree = ALL_NODES.length
      ? [...degree.values()].reduce((s, d) => s + d, 0) / ALL_NODES.length
      : 0;
    const fieldCompleteness = ALL_NODES.length
      ? ALL_NODES.filter((n) => n.fields.length >= 3 && n.sub.trim() !== "").length / ALL_NODES.length
      : 0;

    const components = [
      { name: "实体类型覆盖", value: typesPresent.size / allTypes.length, weight: 0.15, detail: `${typesPresent.size}/${allTypes.length} 类实体已入图（业务 7 类 + 治理 7 类）` },
      { name: "场景规则覆盖", value: scenarioRuleCovered.length / SCENARIO_META.length, weight: 0.2, detail: `${scenarioRuleCovered.length}/${SCENARIO_META.length} 个场景有在网规则；模型覆盖 ${scenarioModelCovered.length}/${SCENARIO_META.length}` },
      { name: "特征被使用率", value: usedFeatureIds.size / FEATURES.length, weight: 0.1, detail: `${usedFeatureIds.size}/${FEATURES.length} 个特征被规则或模型使用` },
      { name: "推断边强度", value: inferEdges.length ? inferStrong.length / inferEdges.length : 0, weight: 0.15, detail: `${inferStrong.length}/${inferEdges.length} 条推断边置信度 ≥ ${confLine.toFixed(2)}（只建边不合并）` },
      { name: "图连通性", value: ALL_NODES.length ? 1 - isolated.length / ALL_NODES.length : 0, weight: 0.1, detail: `孤立节点 ${isolated.length} 个；全图 ${allComps.length} 个连通分量，业务侧 ${businessComps.length} 个（团伙/家庭）` },
      { name: "标签成熟率", value: labeledCount ? maturedCount / labeledCount : 0, weight: 0.15, detail: `已回流标签中已成熟 ${maturedCount}/${labeledCount} 个，待成熟 ${pendingLabels} 个（标注回流 ${labelOverrides.size} 条即时成熟；未命中良性不需标签，不入分母）` },
      { name: "数据新鲜度", value: FEATURES.length ? realtimeFeatures / FEATURES.length : 0, weight: 0.15, detail: `${realtimeFeatures}/${FEATURES.length} 个特征实时窗口；样本最新交易 ${fullDateOfOffset(latestDay)}，近 7 天 ${last7} 笔` },
    ];
    const score = Math.round(
      components.reduce((s, c) => s + c.value * c.weight, 0) * 100,
    );
    return {
      degree, isolated, leaves, typesPresent, allTypes, scenarioRuleCovered,
      scenarioModelCovered, scenarioUncovered, usedFeatureIds, inferEdges, inferStrong,
      businessComps, allComps, maturedCount, labeledCount, pendingLabels, latestDay, last7,
      realtimeFeatures, fieldNodes, systems, avgDegree, fieldCompleteness, components, score,
    };
  }, [confLine, labelOverrides]);

  const typeRows = health.allTypes.map((type) => {
    const nodes = ALL_NODES.filter((n) => n.type === type);
    const avgDeg = nodes.length
      ? nodes.reduce((s, n) => s + (health.degree.get(n.id) ?? 0), 0) / nodes.length
      : 0;
    const avgFields = nodes.length
      ? nodes.reduce((s, n) => s + n.fields.length, 0) / nodes.length
      : 0;
    return { type, count: nodes.length, gov: isGovType(type), avgDeg, avgFields };
  });

  const confBuckets = [
    { label: "<0.60", test: (c: number) => c < 0.6 },
    { label: "0.60–0.70", test: (c: number) => c >= 0.6 && c < 0.7 },
    { label: "0.70–0.80", test: (c: number) => c >= 0.7 && c < 0.8 },
    { label: "0.80–0.90", test: (c: number) => c >= 0.8 && c < 0.9 },
    { label: "≥0.90", test: (c: number) => c >= 0.9 },
  ].map((b) => ({
    label: b.label,
    graph: health.inferEdges.filter((e) => b.test(e.conf ?? 0)).length,
    sample: HIT_TXNS.filter((t) => b.test(t.inferConf)).length,
  }));

  const edgeKinds = [
    { label: "事实边", count: EDGES.filter((e) => e.kind === "fact").length, color: "bg-slate-400" },
    { label: "推断边", count: EDGES.filter((e) => e.kind === "infer").length, color: "bg-amber-500" },
    { label: "治理边", count: GOV_EDGES.length, color: "bg-teal-500" },
  ];
  const govRelLabel: Record<string, string> = {
    uses: "使用", covers: "覆盖", hits: "命中", confirms: "确认",
    scores: "打分", includes: "包含", compares: "比对",
  };
  const govRels = Object.entries(
    GOV_EDGES.reduce<Record<string, number>>((m, e) => {
      const k = e.rel ?? "其他";
      m[k] = (m[k] ?? 0) + 1;
      return m;
    }, {}),
  ).sort((a, b) => b[1] - a[1]);

  const freshnessRows = useMemo(() => {
    const bySource = new Map<string, typeof FEATURES>();
    for (const f of FEATURES) bySource.set(f.source, [...(bySource.get(f.source) ?? []), f]);
    return [...bySource.entries()].map(([source, feats]) => ({
      source,
      count: feats.length,
      windows: [...new Set(feats.map((f) => f.window))].join(" / "),
      maxLatency: Math.max(...feats.map((f) => f.latencyMs)),
      realtime: feats.every((f) => f.window.includes("实时")),
      ids: feats.map((f) => f.id).join("、"),
    }));
  }, []);

  const { rules: ruleMetrics } = canonicalRuleMetrics(labelOverrides);
  const decayRules = ruleMetrics.filter((r) => r.tags.includes("衰减告警") || r.tags.includes("低查准"));

  const recommendations: { level: "高" | "中" | "低"; text: string; action?: () => void; actionLabel?: string }[] = [
    ...health.scenarioUncovered.map((s) => ({
      level: "高" as const,
      text: `场景「${s.name}」无规则也无模型覆盖（治理缺口）：特征清单已在场景库，先影子规则后上线。`,
      action: () => onOpenScenario(s.id),
      actionLabel: "看场景特征",
    })),
    ...(health.pendingLabels > 0
      ? [{
          level: "中" as const,
          text: `${health.pendingLabels} 个标签未成熟：指标暂不计入，调查员标注可即时回流补齐。`,
        }]
      : []),
    ...decayRules.map((r) => ({
      level: "中" as const,
      text: `规则 ${r.rule.id} ${r.rule.name} ${r.tags.join("/")}（查准率 ${fmtPct(r.precision)}）：结合案例库同归因案例评估阈值调整。`,
      action: () => onOpenGovernance(r.rule.id),
      actionLabel: "看规则指标",
    })),
    ...(health.leaves.length > 0
      ? [{
          level: "低" as const,
          text: `${health.leaves.length} 个叶子节点（度=1）：多为标签/实验/家庭成员等端点实体，属正常结构；若业务实体长期叶子化，说明关系采集缺口。`,
          action: () => setShowLeaves(!showLeaves),
          actionLabel: showLeaves ? "收起叶子清单" : "看叶子清单",
        }]
      : []),
    {
      level: "低" as const,
      text: `特征取数延迟最高 ${Math.max(...FEATURES.map((f) => f.latencyMs))}ms（图特征 F8）：70ms 决策预算内需并行取数，血缘影响分析可量化断供敞口。`,
      action: onOpenLineage,
      actionLabel: "看数据血缘",
    },
  ];

  const exportReport = () => {
    const report = {
      生成口径: "脱敏构造样例真算，阈值为 PoC 建议值",
      健康分: health.score,
      分项: health.components.map((c) => ({ 指标: c.name, 值: fmtPct(c.value), 权重: c.weight, 说明: c.detail })),
      实体: { 总数: ALL_NODES.length, 业务侧: NODES.length, 治理侧: GOV_NODES.length, 孤立: health.isolated.length, 叶子: health.leaves.length },
      边: { 总数: ALL_EDGES.length, ...Object.fromEntries(edgeKinds.map((e) => [e.label, e.count])) },
      场景未覆盖: health.scenarioUncovered.map((s) => s.name),
      标签: { 已成熟: health.maturedCount, 待成熟: health.pendingLabels },
    };
    downloadText("本体健康度报告.json", JSON.stringify(report, null, 2), "application/json;charset=utf-8");
    logAudit("健康度", `导出本体健康度报告 JSON（健康分 ${health.score}，推断边强度线 ${confLine.toFixed(2)}）。`);
  };

  return (
    <div className="space-y-4">
      <Panel
        title="本体健康度看板：覆盖、置信度、孤立节点、新鲜度"
        extra={
          <button
            type="button"
            onClick={exportReport}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            <Download size={14} /> 导出报告 JSON
          </button>
        }
      >
        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          <div className="rounded-lg bg-[var(--surface-2)] p-4 text-center">
            <HeartPulse size={22} className="mx-auto text-cyan-500" />
            <p className="mono mt-1 text-5xl font-bold text-[var(--text)]">{health.score}</p>
            <p className="mt-1 text-sm font-semibold text-[var(--dim)]">本体健康分 / 100</p>
            <Badge tone={health.score >= 85 ? "green" : health.score >= 70 ? "amber" : "red"}>
              {health.score >= 85 ? "健康" : health.score >= 70 ? "观察" : "需治理"}
            </Badge>
            <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
              七项加权真算（权重见右），非写死分数；调推断边强度线、标注回流标签都会重算。
            </p>
          </div>
          <ul className="space-y-2.5">
            {health.components.map((c) => (
              <li key={c.name} className="text-sm">
                <div className="flex flex-wrap items-baseline gap-2">
                  <b className="w-24 shrink-0 text-[var(--text)]">{c.name}</b>
                  <span className="mono font-bold text-[var(--text)]">{fmtPct(c.value)}</span>
                  <span className="text-xs text-[var(--dim)]">权重 {fmtPct(c.weight, 0)}</span>
                  <span className="text-xs leading-5 text-[var(--dim)]">{c.detail}</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div
                    className={`h-full ${c.value >= 0.85 ? "bg-emerald-500" : c.value >= 0.6 ? "bg-amber-500" : "bg-red-500"}`}
                    style={{ width: `${c.value * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-[var(--dim)]">
          <Activity size={14} className="mt-0.5 shrink-0 text-cyan-500" />
          全部指标由当前图谱（{ALL_NODES.length} 实体 / {ALL_EDGES.length} 边）、{HIT_TXNS.length.toLocaleString()} 笔构造交易与血缘字段真算；
          健康分权重与观察线为 PoC 建议值。实体字段完整率（≥3 字段且有摘要）{fmtPct(health.fieldCompleteness)}，
          平均度 {health.avgDegree.toFixed(1)}。
        </p>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="实体覆盖率（按类型）">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">实体类型</th>
                  <th className="px-2 py-2 font-semibold">数量</th>
                  <th className="px-2 py-2 font-semibold">平均度</th>
                  <th className="px-2 py-2 font-semibold">平均字段数</th>
                </tr>
              </thead>
              <tbody>
                {typeRows.map((r) => (
                  <tr key={r.type} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 font-semibold text-[var(--text)]">
                      <span
                        className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm"
                        style={{ background: NODE_COLOR[r.type] }}
                      />
                      {NODE_TYPE_LABEL[r.type]}
                      <span className="ml-1 text-xs font-normal text-[var(--dim)]">{r.gov ? "治理侧" : "业务侧"}</span>
                    </td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{r.count}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{r.avgDeg.toFixed(1)}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{r.avgFields.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            业务侧 {NODES.length} 个（团伙+家庭子图）、治理侧 {GOV_NODES.length} 个
            （规则 {RULES.length} · 特征 {FEATURES.length} · 场景 {SCENARIO_META.length} · 标签 {LABELS.length} ·
            模型 {MODELS.length} · 策略 {STRATEGIES.length} · 实验 {EXPERIMENTS.length}），同图可查。
          </p>
        </Panel>

        <Panel title="场景覆盖（规则 / 模型）">
          <ul className="space-y-1.5">
            {SCENARIO_META.map((s) => {
              const ruleCount = rulesCoveringScenario(s.id).length;
              const modelCount = modelsCoveringScenario(s.id).length;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => onOpenScenario(s.id)}
                    className="w-32 shrink-0 text-left font-semibold text-[var(--text)] underline-offset-2 hover:underline"
                  >
                    {s.name}
                  </button>
                  <Badge tone={s.level === "高" ? "red" : "amber"}>{s.level}风险</Badge>
                  <span className="mono text-xs text-[var(--dim)]">
                    规则 {ruleCount} · 模型 {modelCount}
                  </span>
                  {ruleCount === 0 && modelCount === 0 ? (
                    <Badge tone="red">未覆盖 · 治理缺口</Badge>
                  ) : ruleCount === 0 ? (
                    <Badge tone="amber">仅模型覆盖</Badge>
                  ) : (
                    <span className="h-2 min-w-[60px] flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                      <span className="block h-full bg-emerald-500" style={{ width: `${Math.min(100, (ruleCount + modelCount) * 25)}%` }} />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onJumpGraph(
                        [scenarioNodeId(s.id), ...rulesCoveringScenario(s.id).map((r) => r.id)],
                        rulesCoveringScenario(s.id).map((r) => `cover-${r.id}-${s.id}`),
                        scenarioNodeId(s.id),
                        "all",
                      )
                    }
                    className="ml-auto flex items-center gap-1 text-xs font-semibold text-[var(--accent)]"
                  >
                    <Network size={13} /> 图谱
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="推断边置信度分布"
          extra={
            <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
              强度线
              <input
                type="range" min={0.5} max={0.95} step={0.05} value={confLine}
                aria-label="推断边强度线"
                onChange={(e) => setConfLine(Number(e.target.value))}
                className="w-24 accent-cyan-500"
              />
              <span className="mono font-bold text-[var(--text)]">{confLine.toFixed(2)}</span>
            </label>
          }
        >
          <ul className="space-y-2">
            {confBuckets.map((b) => (
              <li key={b.label} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="mono w-20 shrink-0 text-[var(--text)]">{b.label}</span>
                <span className="h-2.5 min-w-[70px] flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <span
                    className="block h-full bg-amber-500"
                    style={{ width: `${HIT_TXNS.length ? (b.sample / HIT_TXNS.length) * 100 : 0}%` }}
                  />
                </span>
                <span className="mono text-xs text-[var(--dim)]">
                  样本 {b.sample} 笔 · 图上边 {b.graph} 条
                </span>
              </li>
            ))}
          </ul>
          <ul className="mt-3 space-y-1.5 border-t border-[var(--border)] pt-3 text-sm">
            {health.inferEdges.map((e) => {
              const from = ALL_NODES.find((n) => n.id === e.from);
              const to = ALL_NODES.find((n) => n.id === e.to);
              return (
                <li key={e.id} className="flex flex-wrap items-center gap-2">
                  <Badge tone={e.tone === "benign" ? "green" : "amber"}>
                    {e.tone === "benign" ? "良性推断" : "风险推断"} {(e.conf ?? 0).toFixed(2)}
                  </Badge>
                  <button
                    type="button"
                    onClick={() => onJumpGraph([e.from, e.to], [e.id], e.from, "business")}
                    className="font-semibold text-[var(--text)] underline-offset-2 hover:underline"
                  >
                    {from?.label} —{e.label}→ {to?.label}
                  </button>
                  {(e.conf ?? 0) < confLine && <span className="text-xs text-red-500">低于强度线，处置权重应降档</span>}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            图上推断边 {health.inferEdges.length} 条（风险 {health.inferEdges.filter((e) => e.tone !== "benign").length} ·
            良性 {health.inferEdges.filter((e) => e.tone === "benign").length}）；样本分布为 {HIT_TXNS.length.toLocaleString()} 笔交易的推断边最高置信度。
            红线不变：只建边不合并，低置信推断不得单独触发冻结。
          </p>
        </Panel>

        <Panel title="孤立节点与连通性">
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { label: "孤立节点（度=0）", value: health.isolated.length, tone: health.isolated.length ? "text-red-500" : "text-emerald-500" },
              { label: "叶子节点（度=1）", value: health.leaves.length, tone: "text-[var(--text)]" },
              { label: "全图连通分量", value: health.allComps.length, tone: "text-[var(--text)]" },
            ].map((s) => (
              <div key={s.label} className="rounded-lg bg-[var(--surface-2)] p-3">
                <p className={`mono text-2xl font-bold ${s.tone}`}>{s.value}</p>
                <p className="mt-0.5 text-xs text-[var(--dim)]">{s.label}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--text)]">
            业务侧 {businessCompsText(health.businessComps)}；治理边把规则/特征/场景/标签/模型/策略/实验与业务实体连成
            {health.allComps.length === 1 ? "一个连通图" : `${health.allComps.length} 个分量`}，
            任一实体都可沿边追溯到处置与标签。
          </p>
          {health.isolated.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold text-red-500">孤立节点：</span>
              {health.isolated.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onJumpGraph([n.id], [], n.id, "all")}
                  className="rounded-full border border-red-500/50 px-2.5 py-1 text-xs font-semibold text-red-500"
                >
                  {n.label}（{NODE_TYPE_LABEL[n.type]} · 无任何边）
                </button>
              ))}
              <span className="text-xs text-[var(--dim)]">均为未被规则/模型覆盖的场景实体，补覆盖边后自动消解。</span>
            </div>
          )}
          <div className="mt-3">
            <p className="text-xs font-bold text-[var(--dim)]">边构成（{ALL_EDGES.length} 条）</p>
            <div className="mt-1.5 flex h-3 overflow-hidden rounded-full">
              {edgeKinds.map((e) => (
                <span
                  key={e.label}
                  className={e.color}
                  style={{ width: `${ALL_EDGES.length ? (e.count / ALL_EDGES.length) * 100 : 0}%` }}
                  title={`${e.label} ${e.count}`}
                />
              ))}
            </div>
            <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-[var(--dim)]">
              {edgeKinds.map((e) => (
                <span key={e.label}>{e.label} <b className="mono text-[var(--text)]">{e.count}</b></span>
              ))}
              <span>治理边细分：{govRels.map(([rel, n]) => `${govRelLabel[rel] ?? rel} ${n}`).join(" · ")}</span>
            </p>
          </div>
          {showLeaves && (
            <ul className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-3">
              {health.leaves.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => onJumpGraph([n.id], [], n.id, isGovType(n.type) ? "all" : "business")}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text)]"
                  >
                    {n.label}（{NODE_TYPE_LABEL[n.type]}）
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => setShowLeaves(!showLeaves)}
            className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            {showLeaves ? "收起叶子清单" : `看叶子清单（${health.leaves.length} 个）`}
          </button>
        </Panel>
      </div>

      <Panel
        title="数据新鲜度（特征窗口 / 血缘来源 / 标签成熟）"
        extra={
          <button
            type="button"
            onClick={onOpenLineage}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            数据血缘 <ArrowRight size={14} />
          </button>
        }
      >
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">特征数据来源</th>
                  <th className="px-2 py-2 font-semibold">特征</th>
                  <th className="px-2 py-2 font-semibold">时间窗</th>
                  <th className="px-2 py-2 font-semibold">最大取数延迟</th>
                  <th className="px-2 py-2 font-semibold">新鲜度</th>
                </tr>
              </thead>
              <tbody>
                {freshnessRows.map((r) => (
                  <tr key={r.source} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 font-semibold text-[var(--text)]">{r.source}</td>
                    <td className="mono px-2 py-2 text-[var(--dim)]">{r.count} 个（{r.ids}）</td>
                    <td className="px-2 py-2 text-[var(--text)]">{r.windows}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{r.maxLatency}ms</td>
                    <td className="px-2 py-2">
                      <Badge tone={r.realtime ? "green" : "amber"}>{r.realtime ? "实时" : "窗口聚合"}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 text-sm leading-6 text-[var(--text)]">
            <li className="rounded-lg bg-[var(--surface-2)] p-3">
              血缘接入 <b>{health.systems.length} 个业务系统</b>（{health.systems.join("、")}），
              字段节点 {health.fieldNodes.length} 个，映射到本体属性后派生 {FEATURES.length} 个特征。
            </li>
            <li className="rounded-lg bg-[var(--surface-2)] p-3">
              样本最新交易 <b className="mono">{fullDateOfOffset(health.latestDay)}</b>，
              近 7 天 {health.last7} 笔（{fmtPct(HIT_TXNS.length ? health.last7 / HIT_TXNS.length : 0)}）；
              样本结束日 {fullDateOfOffset(DATA_END_DAY)} 为演示时钟。
            </li>
            <li className="flex items-start gap-2 rounded-lg bg-[var(--surface-2)] p-3">
              <ShieldAlert size={15} className="mt-1 shrink-0 text-amber-500" />
              <span>
                已回流标签 {health.labeledCount} 个中已成熟 {health.maturedCount} 个、待成熟 {health.pendingLabels} 个；
                未成熟标签不进指标（point-in-time），新鲜度与可信度要分开看。
              </span>
            </li>
          </ul>
        </div>
      </Panel>

      <Panel title="治理建议（由上述真算缺口生成）">
        <ul className="space-y-2">
          {recommendations.map((r, i) => (
            <li
              key={`${r.text}-${i}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-3 text-sm leading-6 text-[var(--text)]"
            >
              <Badge tone={r.level === "高" ? "red" : r.level === "中" ? "amber" : "gray"}>{r.level}优先级</Badge>
              <span className="min-w-[220px] flex-1">{r.text}</span>
              {r.action && r.actionLabel && (
                <button
                  type="button"
                  onClick={r.action}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                >
                  {r.actionLabel}
                </button>
              )}
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function businessCompsText(comps: string[][]): string {
  return `${comps.length} 个连通分量（${comps.map((c) => `${c.length} 个实体`).join(" + ")}）`;
}

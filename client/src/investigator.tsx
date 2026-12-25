import { useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  GitBranch,
  ListTree,
  Network,
  ShieldAlert,
  UserCheck,
  Users,
} from "lucide-react";
import { Badge, Panel } from "./views";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { ALERTS, nodeById, type Role } from "./data";
import {
  DATA_END_DAY,
  DEFAULT_RULES,
  HIT_TXNS,
  decisionOf,
  fmtMoney,
  fmtPct,
  fullDateOfOffset,
  isMatured,
  ruleById,
  scenarioMetaById,
  snapshotFor,
  type GovTxn,
  type JumpGraphFn,
} from "./governance";
import { ALERT_TRACE_ID, TRACE_PRESETS, type TraceInput } from "./trace";
import { canonicalRuleMetrics, caliberText } from "./metrics";

// 调查员工作台：案件队列（告警 + 标签未成熟的命中交易）→ 分配/领取 →
// 标注（真欺诈/误报/待观察 + 理由，持久保存）→ 标签回流：生成标签实体与
// 交易→确认→标签边，规则治理指标与自我进化标签池实时重算。
// 双人复核抽样、标注一致率、标注员工作量在此闭环。
// 案件与交易均为脱敏构造样例；SLA、抽样率等为 PoC 建议值。

export interface AnnotationRow {
  caseId: string;
  kind: "primary" | "review";
  label: "真欺诈" | "误报" | "待观察";
  reason: string;
  annotator: string;
  role: string;
  createdAt: string;
}
export interface AssignmentRow {
  caseId: string;
  assignee: string;
  assignedBy: string;
  createdAt: string;
}

export const INVESTIGATORS = ["王敏", "李强", "赵磊", "周静"];
const LABELS = ["真欺诈", "误报", "待观察"] as const;
type Label = (typeof LABELS)[number];

/** 主标注结论 → 指标重算用的标签覆盖（待观察不进指标，仍计待成熟）。 */
export function labelOverridesFromAnnotations(
  annotations: AnnotationRow[],
): Map<string, "真欺诈" | "良性"> {
  const map = new Map<string, "真欺诈" | "良性">();
  const txnIds = new Set(HIT_TXNS.map((t) => t.id));
  for (const a of annotations) {
    if (a.kind !== "primary") continue;
    // 告警案件（AL-*）不在 2,400 笔指标样本内，不进指标回流计数
    if (!txnIds.has(a.caseId)) continue;
    if (a.label === "真欺诈") map.set(a.caseId, "真欺诈");
    else if (a.label === "误报") map.set(a.caseId, "良性");
  }
  return map;
}

export function annotatedLabelCounts(annotations: AnnotationRow[]): {
  fraud: number;
  benign: number;
  pending: number;
} {
  const counts = { fraud: 0, benign: 0, pending: 0 };
  for (const a of annotations) {
    if (a.kind !== "primary") continue;
    if (a.label === "真欺诈") counts.fraud++;
    else if (a.label === "误报") counts.benign++;
    else counts.pending++;
  }
  return counts;
}

interface CaseItem {
  id: string;
  source: "告警" | "命中交易";
  title: string;
  risk: number;
  scenarioId: string;
  scenarioName: string;
  waitHours: number;
  waitText: string;
  ruleIds: string[];
  txn?: GovTxn;
  alertId?: string;
  amount?: number;
  timeText: string;
}

const DEMO_NOW = new Date("2026-12-21T12:00:00").getTime();

function buildCases(): CaseItem[] {
  const alertCases: CaseItem[] = ALERTS.map((a) => {
    const waitHours = Math.max(0, (DEMO_NOW - new Date(a.time.replace(" ", "T")).getTime()) / 3600000);
    const scenarioId = ruleById(a.ruleIds[0] ?? "")?.scenarios[0] ?? "gang";
    return {
      id: a.id,
      source: "告警",
      title: a.title,
      risk: nodeById(a.entityId)?.risk ?? 50,
      scenarioId,
      scenarioName: scenarioMetaById(scenarioId)?.name ?? scenarioId,
      waitHours,
      waitText: waitHours >= 24 ? `${(waitHours / 24).toFixed(1)} 天` : `${waitHours.toFixed(1)} 小时`,
      ruleIds: a.ruleIds,
      alertId: a.id,
      timeText: a.time,
    };
  });

  // 待标注交易：已命中规则但标签在样本结束日（第 42 天）尚未成熟的构造交易，
  // 确定性抽样：风险分最高 12 笔 + 每条规则独占命中各补 1 笔（独占贡献可观测）。
  const pending = HIT_TXNS.filter((t) => t.hits.length > 0 && !isMatured(t, DATA_END_DAY, 7));
  const byScore = [...pending].sort((x, y) => y.score - x.score || y.amount - x.amount);
  const picked = new Map<string, GovTxn>();
  for (const t of byScore.slice(0, 12)) picked.set(t.id, t);
  for (const ruleId of ["R1", "R2", "R3", "R4", "R5", "R6"]) {
    const exclusive = byScore.find(
      (t) => t.hits.length === 1 && t.hits[0]?.id === ruleId && !picked.has(t.id),
    );
    if (exclusive) picked.set(exclusive.id, exclusive);
  }
  const txnCases: CaseItem[] = [...picked.values()].map((t) => {
    const topRule = [...t.hits].sort((x, y) => y.points - x.points)[0];
    const scenarioId = ruleById(topRule?.id ?? "")?.scenarios[0] ?? "gang";
    const waitDays = DATA_END_DAY - t.dayOffset;
    return {
      id: t.id,
      source: "命中交易",
      title: `${fmtMoney(t.amount)} · ${decisionOf(t)} · 命中 ${t.hits.map((h) => h.id).join("+")}`,
      risk: t.score,
      scenarioId,
      scenarioName: scenarioMetaById(scenarioId)?.name ?? scenarioId,
      waitHours: waitDays * 24,
      waitText: `${waitDays} 天（标签未成熟）`,
      ruleIds: t.hits.map((h) => h.id),
      txn: t,
      amount: t.amount,
      timeText: `${fullDateOfOffset(t.dayOffset)} ${String(t.hour).padStart(2, "0")}:00`,
    };
  });
  return [...alertCases, ...txnCases];
}

const CASES = buildCases();
const caseById = (id: string) => CASES.find((c) => c.id === id);

type SortKey = "risk" | "wait" | "scenario";
type StatusFilter = "全部" | "待标注" | "已分配" | "已标注" | "待复核";

export function InvestigatorView({
  role,
  annotations,
  assignments,
  onAssign,
  onAnnotate,
  onJumpGraph,
  onOpenTrace,
  onOpenGovernance,
  onOpenEvolution,
}: {
  role: Role;
  annotations: AnnotationRow[];
  assignments: AssignmentRow[];
  onAssign: (caseId: string, assignee: string) => Promise<void>;
  onAnnotate: (args: {
    caseId: string;
    kind: "primary" | "review";
    label: Label;
    reason: string;
    annotator: string;
  }) => Promise<void>;
  onJumpGraph: JumpGraphFn;
  onOpenTrace: (input: TraceInput) => void;
  onOpenGovernance: (ruleId: string) => void;
  onOpenEvolution: () => void;
}) {
  const [me, setMe] = useState(INVESTIGATORS[0] ?? "王敏");
  const [sortKey, setSortKey] = useState<SortKey>("risk");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("全部");
  const [scenarioFilter, setScenarioFilter] = useState("全部");
  const [selectedId, setSelectedId] = useState<string>(CASES[0]?.id ?? "");
  const [label, setLabel] = useState<Label | null>(null);
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [sampleRate, setSampleRate] = useState(0.3);

  const canWork = role === "风控";
  const primaryOf = useMemo(() => {
    const m = new Map<string, AnnotationRow>();
    for (const a of annotations) if (a.kind === "primary") m.set(a.caseId, a);
    return m;
  }, [annotations]);
  const reviewOf = useMemo(() => {
    const m = new Map<string, AnnotationRow>();
    for (const a of annotations) if (a.kind === "review") m.set(a.caseId, a);
    return m;
  }, [annotations]);
  const assigneeOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of assignments) m.set(a.caseId, a.assignee);
    return m;
  }, [assignments]);

  // 双人复核抽样：对已主标注案件按案件号哈希确定性抽样（同批样本稳定）。
  const sampledIds = useMemo(() => {
    const annotated = CASES.filter((c) => primaryOf.has(c.id));
    const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 997, 7);
    const sorted = [...annotated].sort((a, b) => hash(a.id) - hash(b.id));
    return new Set(sorted.slice(0, Math.ceil(sorted.length * sampleRate)).map((c) => c.id));
  }, [primaryOf, sampleRate]);

  const statusOf = (c: CaseItem): string => {
    if (sampledIds.has(c.id) && !reviewOf.has(c.id)) return "待复核";
    if (primaryOf.has(c.id)) return "已标注";
    if (assigneeOf.has(c.id)) return "已分配";
    return "待标注";
  };

  const scenarios = useMemo(
    () => ["全部", ...Array.from(new Set(CASES.map((c) => c.scenarioName)))],
    [],
  );
  const visibleCases = useMemo(() => {
    const list = CASES.filter(
      (c) =>
        (statusFilter === "全部" || statusOf(c) === statusFilter) &&
        (scenarioFilter === "全部" || c.scenarioName === scenarioFilter),
    );
    if (sortKey === "risk") list.sort((a, b) => b.risk - a.risk || b.waitHours - a.waitHours);
    else if (sortKey === "wait") list.sort((a, b) => b.waitHours - a.waitHours || b.risk - a.risk);
    else
      list.sort(
        (a, b) => a.scenarioName.localeCompare(b.scenarioName, "zh") || b.risk - a.risk,
      );
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortKey, statusFilter, scenarioFilter, primaryOf, reviewOf, assigneeOf, sampledIds]);

  const selected = caseById(selectedId) ?? visibleCases[0] ?? CASES[0];
  const primary = selected ? primaryOf.get(selected.id) : undefined;
  const review = selected ? reviewOf.get(selected.id) : undefined;
  const isSampled = selected ? sampledIds.has(selected.id) : false;
  const annotateKind: "primary" | "review" =
    primary && isSampled && primary.annotator !== me ? "review" : "primary";

  const overrides = useMemo(() => labelOverridesFromAnnotations(annotations), [annotations]);
  const impact = useMemo(() => {
    const before = canonicalRuleMetrics();
    const after = canonicalRuleMetrics(overrides);
    return { before, after };
  }, [overrides]);
  const poolCounts = useMemo(() => annotatedLabelCounts(annotations), [annotations]);

  const reviewedPairs = CASES.filter((c) => primaryOf.has(c.id) && reviewOf.has(c.id));
  const agreeCount = reviewedPairs.filter(
    (c) => primaryOf.get(c.id)?.label === reviewOf.get(c.id)?.label,
  ).length;
  const workload = INVESTIGATORS.map((name) => ({
    name,
    assigned: assignments.filter((a) => a.assignee === name).length,
    primary: annotations.filter((a) => a.kind === "primary" && a.annotator === name).length,
    review: annotations.filter((a) => a.kind === "review" && a.annotator === name).length,
    fraud: annotations.filter(
      (a) => a.kind === "primary" && a.annotator === name && a.label === "真欺诈",
    ).length,
  }));

  const openCase = (c: CaseItem) => {
    setSelectedId(c.id);
    setLabel(null);
    setReason("");
    setFormError("");
  };

  const submitAnnotation = async () => {
    if (!selected) return;
    if (!label) {
      setFormError("先选标注结论（真欺诈 / 误报 / 待观察）。");
      return;
    }
    if (!reason.trim()) {
      setFormError("理由必填：写清依据（图上下文、资金行为、核实结果），标签回流后供规则治理追溯。");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await onAnnotate({
        caseId: selected.id,
        kind: annotateKind,
        label,
        reason: reason.trim(),
        annotator: me,
      });
      setLabel(null);
      setReason("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "标注保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const traceInputOf = (c: CaseItem): TraceInput | null => {
    if (c.alertId) {
      const preset = TRACE_PRESETS.find((p) => p.id === ALERT_TRACE_ID[c.alertId ?? ""]);
      return preset ? { ...preset, source: `调查员工作台案件 ${c.id}` } : null;
    }
    if (c.txn) {
      const t = c.txn;
      return {
        id: t.id,
        title: `${t.id} · ${fmtMoney(t.amount)}（调查员工作台案件）`,
        source: "调查员工作台",
        features: {
          amount: t.amount, hour: t.hour, newDevice: t.newDevice, remoteIp: t.remoteIp,
          merchantRisk: t.merchantRisk, graphScore: t.graphScore, fastInOut: t.fastInOut,
        },
        ipDistanceKm: t.ipDistanceKm,
        stayMinutes: t.stayMinutes,
        sharedDeviceCustomers: t.sharedDeviceCustomers,
        inferConf: t.inferConf,
      };
    }
    return null;
  };

  const labelTone = (l: Label) => (l === "真欺诈" ? "red" : l === "误报" ? "green" : "amber") as "red" | "green" | "amber";

  return (
    <div className="space-y-4">
      <Panel
        title="调查员工作台：标注 → 标签回流 → 指标重算"
        extra={<Badge tone="cyan">{CASES.length} 个案件 · 已标注 {primaryOf.size}</Badge>}
      >
        <ol className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--text)]" aria-label="标签回流闭环">
          {[
            `案件队列 ${CASES.length}`,
            `标注结论 ${primaryOf.size}`,
            `标签实体 + 确认边 ${primaryOf.size}`,
            `规则指标重算（回流 ${overrides.size} 条进样本）`,
            `进化标签池 +${poolCounts.fraud + poolCounts.benign + poolCounts.pending}`,
          ].map((step, i, arr) => (
            <li key={step} className="flex items-center gap-1.5">
              <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1">{step}</span>
              {i < arr.length - 1 && <ArrowRight size={14} className="text-[var(--dim)]" />}
            </li>
          ))}
        </ol>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          队列 = 6 条告警 + 命中日志中标签未成熟交易抽样（脱敏构造）。标注即确认标签：生成交易→确认→标签边，
          不受 T+7 成熟窗口限制立即进入规则治理指标重算（与构造标签不一致时以标注为准——真实系统里标注就是标签源），
          同时计入自我进化标签池。待观察不进指标，仍计待成熟。
        </p>
        {!canWork && (
          <p className="mt-2 flex items-center gap-2 rounded-lg bg-amber-500/10 p-2.5 text-sm text-amber-500">
            <ShieldAlert size={16} /> 当前角色「{role}」只读：分配与标注需风控角色（切换顶部角色，切换会留痕）。队列与回流结果仍可查看。
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            <UserCheck size={15} /> 我是调查员
            <select
              aria-label="当前调查员"
              value={me}
              onChange={(e) => setMe(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 font-semibold text-[var(--text)]"
            >
              {INVESTIGATORS.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <span className="text-xs text-[var(--dim)]">调查员名单为脱敏构造样例；领取/分配/标注均持久保存并写入审计日志。</span>
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel title={`案件队列（${visibleCases.length}/${CASES.length}）`}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="案件排序">
              {(
                [
                  ["risk", "按风险分"],
                  ["wait", "按等待时长"],
                  ["scenario", "按场景"],
                ] as [SortKey, string][]
              ).map(([key, text]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={sortKey === key}
                  onClick={() => setSortKey(key)}
                  className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${sortKey === key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                >
                  {text}
                </button>
              ))}
            </div>
            <select
              aria-label="按状态过滤"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 text-sm font-semibold text-[var(--text)]"
            >
              {(["全部", "待标注", "已分配", "已标注", "待复核"] as StatusFilter[]).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <select
              aria-label="按场景过滤"
              value={scenarioFilter}
              onChange={(e) => setScenarioFilter(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 text-sm font-semibold text-[var(--text)]"
            >
              {scenarios.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          <ul className="space-y-2">
            {visibleCases.map((c) => {
              const p = primaryOf.get(c.id);
              const st = statusOf(c);
              return (
                <li key={c.id}>
                  <div
                    className={`rounded-lg border p-3 ${selected?.id === c.id ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
                  >
                    <button type="button" onClick={() => openCase(c)} className="w-full text-left" aria-pressed={selected?.id === c.id}>
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone={c.source === "告警" ? "amber" : "cyan"}>{c.source}</Badge>
                        <span className="mono text-xs text-[var(--dim)]">{c.id}</span>
                        <Badge tone={c.risk >= 70 ? "red" : c.risk >= 40 ? "amber" : "green"}>风险 {c.risk}</Badge>
                        <Badge tone="gray">{c.scenarioName}</Badge>
                        <span className="text-xs text-[var(--dim)]">等待 {c.waitText}</span>
                        {p && <Badge tone={labelTone(p.label)}>已标「{p.label}」· {p.annotator}</Badge>}
                        {st === "待复核" && <Badge tone="amber">待双人复核</Badge>}
                        {assigneeOf.get(c.id) && !p && <Badge tone="cyan">已分配 {assigneeOf.get(c.id)}</Badge>}
                      </span>
                      <span className="mt-1 block text-sm font-semibold leading-5 text-[var(--text)]">{c.title}</span>
                      <span className="mono mt-0.5 block text-xs text-[var(--dim)]">
                        {c.timeText} · 命中 {c.ruleIds.join("、") || "—"}
                      </span>
                    </button>
                    {canWork && !p && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void onAssign(c.id, me)}
                          className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)]"
                        >
                          领取（{me}）
                        </button>
                        <label className="flex items-center gap-1 text-xs text-[var(--dim)]">
                          分配给
                          <select
                            aria-label={`分配案件 ${c.id}`}
                            value={assigneeOf.get(c.id) ?? ""}
                            onChange={(e) => {
                              if (e.target.value) void onAssign(c.id, e.target.value);
                            }}
                            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm font-semibold text-[var(--text)]"
                          >
                            <option value="">未分配</option>
                            {INVESTIGATORS.map((n) => (
                              <option key={n}>{n}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {visibleCases.length === 0 && (
            <p className="py-6 text-sm text-[var(--dim)]">当前过滤下无案件，换个状态或场景看看。</p>
          )}
        </Panel>

        {selected && (
          <div className="space-y-4">
            <Panel
              title={`标注 · ${selected.id}`}
              extra={<Badge tone={selected.risk >= 70 ? "red" : selected.risk >= 40 ? "amber" : "green"}>风险 {selected.risk}</Badge>}
            >
              <p className="text-sm font-semibold leading-6 text-[var(--text)]">{selected.title}</p>
              <p className="mono mt-0.5 text-xs text-[var(--dim)]">
                {selected.timeText} · 场景 {selected.scenarioName} · 等待 {selected.waitText}
                {assigneeOf.get(selected.id) ? ` · 已分配 ${assigneeOf.get(selected.id)}` : " · 未分配"}
              </p>

              <h3 className="mt-4 font-bold text-[var(--text)]">交易与图上下文</h3>
              {selected.txn ? (
                <ul className="mt-1.5 divide-y divide-[var(--border)] text-sm">
                  {[
                    ["金额 / 时段", `${fmtMoney(selected.txn.amount)} · ${String(selected.txn.hour).padStart(2, "0")}:00`],
                    ["设备 / IP", `${selected.txn.newDevice ? "新设备" : "常用设备"} · IP 异地 ≈${selected.txn.ipDistanceKm}km`],
                    ["收款方风险", selected.txn.merchantRisk],
                    ["图特征", `团伙关联度 ${selected.txn.graphScore} · 共享设备客户数 ${selected.txn.sharedDeviceCustomers} · 推断边最高置信度 ${selected.txn.inferConf.toFixed(2)}`],
                    ["资金留存", `${selected.txn.stayMinutes} 分钟${selected.txn.fastInOut ? "（快进快出）" : ""}`],
                  ].map(([k, v]) => (
                    <li key={k} className="flex items-baseline justify-between gap-3 py-1.5">
                      <span className="shrink-0 text-[var(--dim)]">{k}</span>
                      <span className="text-right font-semibold text-[var(--text)]">{v}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {(ALERTS.find((a) => a.id === selected.alertId)?.related ?? []).map((id) => {
                    const n = nodeById(id);
                    if (!n) return null;
                    return (
                      <span key={id} className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text)]">
                        {n.label} · 风险 {n.risk}
                      </span>
                    );
                  })}
                </div>
              )}

              <h3 className="mt-4 font-bold text-[var(--text)]">决策追踪摘要</h3>
              {selected.txn ? (
                <ul className="mt-1.5 space-y-1.5 text-sm text-[var(--text)]">
                  {selected.txn.hits.map((h) => (
                    <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>
                        <b>{h.id} {ruleById(h.id)?.name}</b>
                        <span className="block text-xs text-[var(--dim)]">{snapshotFor(selected.txn as GovTxn, h.id)}</span>
                      </span>
                      <span className="mono font-bold text-amber-500">+{h.points}</span>
                    </li>
                  ))}
                  <li className="border-t border-[var(--border)] pt-1.5 text-[var(--dim)]">
                    合成风险分 <b className="mono text-[var(--text)]">{selected.txn.score}</b> · 处置档「{decisionOf(selected.txn)}」
                    （拦截线 {DEFAULT_RULES.threshold}，距拦截线 {selected.txn.score - DEFAULT_RULES.threshold >= 0 ? "+" : ""}
                    {selected.txn.score - DEFAULT_RULES.threshold}）
                  </li>
                </ul>
              ) : (
                <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
                  命中规则 {selected.ruleIds.join("、")}，完整逐条评估（命中/未命中、离阈值距离、耗时）见决策追踪。
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const input = traceInputOf(selected);
                    if (input) onOpenTrace(input);
                  }}
                  className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
                >
                  <ListTree size={15} /> 决策追踪 trace
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const alert = ALERTS.find((a) => a.id === selected.alertId);
                    if (alert) onJumpGraph(alert.related, [], alert.entityId, "business");
                    else
                      onJumpGraph(
                        [...selected.ruleIds, "LB-FRAUD", "LB-FP"],
                        selected.ruleIds.flatMap((r) => [
                          ...(ruleById(r)?.features.map((f) => `use-${r}-${f.featureId}`) ?? []),
                        ]),
                        selected.ruleIds[0],
                        "all",
                      );
                  }}
                  className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
                >
                  <Network size={15} /> 图上下文
                </button>
              </div>

              {primary && (
                <div className="mt-4 rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--text)]">
                  <p className="flex flex-wrap items-center gap-2">
                    <CheckCircle2 size={15} className="text-emerald-500" />
                    主标注「<b>{primary.label}</b>」· {primary.annotator} ·{" "}
                    {new Date(primary.createdAt).toLocaleString("zh-CN")}
                    {isSampled && <Badge tone="amber">已抽中双人复核</Badge>}
                  </p>
                  <p className="mt-1 text-[var(--dim)]">理由：{primary.reason}</p>
                  <p className="mono mt-1 text-xs text-[var(--dim)]">
                    回流边：交易 {selected.id} —确认→ 标签·{primary.label === "待观察" ? "待观察（未生成确认边）" : primary.label}
                    {primary.label !== "待观察" && `（${primary.label === "真欺诈" ? "LB-FRAUD" : "LB-FP"}）`}
                  </p>
                  {review && (
                    <p className="mt-1">
                      复核「<b>{review.label}</b>」· {review.annotator} ——
                      {review.label === primary.label ? (
                        <span className="text-emerald-500"> 与主标注一致</span>
                      ) : (
                        <span className="text-red-500"> 与主标注不一致，指标暂以主标注为准，待仲裁</span>
                      )}
                      <span className="block text-[var(--dim)]">复核理由：{review.reason}</span>
                    </p>
                  )}
                </div>
              )}

              {canWork && (
                <div className="mt-4 border-t border-[var(--border)] pt-3">
                  <p className="text-sm font-bold text-[var(--text)]">
                    {annotateKind === "review"
                      ? `双人复核标注（主标注人 ${primary?.annotator}，复核人须不同）`
                      : primary
                        ? "修改主标注（覆盖旧结论，指标随之重算）"
                        : "提交标注结论"}
                  </p>
                  {primary && isSampled && primary.annotator === me && !review && (
                    <p className="mt-1 text-xs leading-5 text-amber-500">
                      本案已抽中复核，但你是主标注人，不能复核自己——把「我是调查员」切换为他人再复核；此处提交将改主标注。
                    </p>
                  )}
                  <div className="mt-2 flex gap-2" role="group" aria-label="标注结论">
                    {LABELS.map((l) => (
                      <button
                        key={l}
                        type="button"
                        aria-pressed={label === l}
                        onClick={() => setLabel(l)}
                        className={`flex-1 rounded-lg border px-3 py-2.5 font-bold ${
                          label === l
                            ? l === "真欺诈"
                              ? "border-red-500 bg-red-500 text-white"
                              : l === "误报"
                                ? "border-emerald-500 bg-emerald-500 text-white"
                                : "border-amber-500 bg-amber-500 text-white"
                            : "border-[var(--border)] text-[var(--text)]"
                        }`}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                  <label className="mt-3 block text-sm text-[var(--dim)]">
                    标注理由（必填，回流后供治理追溯）
                    <textarea
                      aria-label="标注理由"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      {...FIELDS.saveAnnotation.reason}
                      placeholder="例：共享模拟器设备 + 资金归集后付虚拟商户，图上下文与资金行为一致，确认真欺诈。"
                      className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]"
                    />
                  </label>
                  {formError && <p className="mt-2 text-sm text-red-500">{formError}</p>}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void submitAnnotation()}
                    className="mt-3 w-full rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-40"
                  >
                    {saving ? "保存中…" : annotateKind === "review" ? "提交复核标注" : "提交标注并回流标签"}
                  </button>
                </div>
              )}
            </Panel>
          </div>
        )}
      </div>

      <Panel
        title="标签回流路径与指标影响（统一口径真算）"
        extra={<Badge tone="cyan">回流进指标 {overrides.size} 条 · 待观察 {poolCounts.pending} 条</Badge>}
      >
        {primaryOf.size === 0 ? (
          <p className="text-sm leading-6 text-[var(--dim)]">
            尚未标注。标任意一笔命中交易（GT-*）后，这里会出现交易→确认→标签边清单，以及查准率、独占贡献在回流前后的对照；同一批回流标签同步进入案例库、规则/模型治理、影子对账、决策 A/B、行为基线、指标看板与本体健康度。{caliberText(overrides)}
          </p>
        ) : (
          <>
            <ul className="space-y-1.5 text-sm">
              {[...primaryOf.values()].map((a) => (
                <li key={a.caseId} className="flex flex-wrap items-center gap-2 text-[var(--text)]">
                  <GitBranch size={14} className="text-lime-500" />
                  <span className="mono text-xs">{a.caseId}</span>
                  <span>—确认→</span>
                  <Badge tone={labelTone(a.label)}>
                    标签·{a.label}
                    {a.label === "真欺诈" ? "（LB-FRAUD）" : a.label === "误报" ? "（LB-FP）" : "（未生成边）"}
                  </Badge>
                  <span className="text-xs text-[var(--dim)]">
                    {a.annotator} · {new Date(a.createdAt).toLocaleString("zh-CN")}
                    {a.caseId.startsWith("AL-") ? " · 告警案件，不进 2,400 笔指标样本" : " · 已进指标样本"}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                    <th className="px-2 py-2 font-semibold">规则</th>
                    <th className="px-2 py-2 font-semibold">查准率（回流前 → 后）</th>
                    <th className="px-2 py-2 font-semibold">TP/FP</th>
                    <th className="px-2 py-2 font-semibold">独占贡献</th>
                    <th className="px-2 py-2 font-semibold">待成熟命中</th>
                  </tr>
                </thead>
                <tbody>
                  {impact.after.rules.map((r, i) => {
                    const b = impact.before.rules[i];
                    if (!b) return null;
                    const changed =
                      Math.abs(r.precision - b.precision) > 0.0001 ||
                      r.exclusiveFraud !== b.exclusiveFraud ||
                      r.pendingHits !== b.pendingHits;
                    return (
                      <tr key={r.rule.id} className={`border-b border-[var(--border)] last:border-0 ${changed ? "bg-cyan-500/5" : ""}`}>
                        <td className="px-2 py-2">
                          <button type="button" onClick={() => onOpenGovernance(r.rule.id)} className="font-semibold text-[var(--text)] underline-offset-2 hover:underline">
                            {r.rule.id} {r.rule.name}
                          </button>
                        </td>
                        <td className="mono px-2 py-2 text-[var(--text)]">
                          {fmtPct(b.precision)} → <b>{fmtPct(r.precision)}</b>
                        </td>
                        <td className="mono px-2 py-2 text-[var(--dim)]">{r.tp}/{r.fp}</td>
                        <td className="mono px-2 py-2 text-[var(--text)]">
                          {b.exclusiveFraud} → <b>{r.exclusiveFraud}</b> 笔
                        </td>
                        <td className="mono px-2 py-2 text-[var(--text)]">
                          {b.pendingHits} → <b>{r.pendingHits}</b>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
              已成熟标签 {impact.before.totals.maturedLabels} → {impact.after.totals.maturedLabels} 条，待成熟{" "}
              {impact.before.totals.pendingLabels} → {impact.after.totals.pendingLabels} 条；查全率（拦截线口径）{" "}
              {fmtPct(impact.before.totals.recall)} → {fmtPct(impact.after.totals.recall)}。
              自我进化标签池同步 +{poolCounts.fraud + poolCounts.benign + poolCounts.pending}（真欺诈 {poolCounts.fraud} · 误报{" "}
              {poolCounts.benign} · 待观察 {poolCounts.pending}）。
              <button type="button" onClick={onOpenEvolution} className="ml-1 font-semibold text-[var(--accent)] underline-offset-2 hover:underline">
                去自我进化看标签池
              </button>
            </p>
          </>
        )}
      </Panel>

      <Panel
        title="标注质量：双人复核与工作量"
        extra={
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            复核抽样率
            <select
              aria-label="双人复核抽样率"
              value={sampleRate}
              onChange={(e) => setSampleRate(Number(e.target.value))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-semibold text-[var(--text)]"
            >
              <option value={0.1}>10%</option>
              <option value={0.2}>20%</option>
              <option value={0.3}>30%（PoC 建议）</option>
              <option value={0.5}>50%</option>
              <option value={1}>100%</option>
            </select>
          </label>
        }
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <p className="flex items-center gap-2 text-sm text-[var(--text)]">
              <Users size={15} className="text-cyan-500" />
              已抽样 <b className="mono">{sampledIds.size}</b> 件 · 已复核 <b className="mono">{reviewedPairs.length}</b> 件 ·
              标注一致率{" "}
              <b className="mono">
                {reviewedPairs.length ? fmtPct(agreeCount / reviewedPairs.length, 0) : "—（暂无复核）"}
              </b>
              {reviewedPairs.length > 0 && <span className="text-[var(--dim)]">（一致 {agreeCount}/{reviewedPairs.length}）</span>}
            </p>
            <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
              抽样对已主标注案件按案件号哈希确定性抽取，样本稳定不随刷新变化；复核人须与主标注人不同（在案件详情切换调查员后提交复核）。
              一致率低于 85%（PoC 建议线）应复盘标注口径并扩大抽样。不一致案件指标暂以主标注为准，待仲裁后修正。
            </p>
            {sampledIds.size > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {[...sampledIds].map((id) => {
                  const p = primaryOf.get(id);
                  const r = reviewOf.get(id);
                  return (
                    <li key={id} className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const c = caseById(id);
                          if (c) openCase(c);
                        }}
                        className="mono text-xs font-semibold text-[var(--accent)] underline-offset-2 hover:underline"
                      >
                        {id}
                      </button>
                      <span className="text-[var(--dim)]">
                        主标注「{p?.label}」（{p?.annotator}）
                        {r ? ` · 复核「${r.label}」（${r.annotator}）${r.label === p?.label ? " · 一致" : " · 不一致"}` : " · 待复核"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[380px] text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                  <th className="px-2 py-2 font-semibold">调查员</th>
                  <th className="px-2 py-2 font-semibold">已分配</th>
                  <th className="px-2 py-2 font-semibold">主标注</th>
                  <th className="px-2 py-2 font-semibold">复核</th>
                  <th className="px-2 py-2 font-semibold">其中真欺诈</th>
                </tr>
              </thead>
              <tbody>
                {workload.map((w) => (
                  <tr key={w.name} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 font-semibold text-[var(--text)]">
                      {w.name}
                      {w.name === me && <Badge tone="cyan">我</Badge>}
                    </td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{w.assigned}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{w.primary}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{w.review}</td>
                    <td className="mono px-2 py-2 text-[var(--text)]">{w.fraud}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1.5 flex items-center gap-1 text-xs text-[var(--dim)]">
              <ClipboardList size={13} /> 工作量由持久化的分配与标注记录实时统计，刷新不丢失；重置演示数据在审计日志页。
            </p>
          </div>
        </div>
      </Panel>
    </div>
  );
}

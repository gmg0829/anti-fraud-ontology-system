import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
AlertTriangle,
ArrowRight,
Ban,
CheckCircle2,
Clock3,
Eye,
EyeOff,
FileWarning,
Gauge,
KeyRound,
Lock,
Play,
RotateCcw,
Search,
ShieldAlert,
ShieldCheck,
Ticket,
XCircle,
} from "lucide-react";
import { Graph } from "./Graph";
import { ruleById, ruleGraphHighlight, type JumpGraphFn } from "./governance";
import {
ACTION_GATE,
ACTION_WRITEBACK,
ALERTS,
DOSSIER,
EDGES,
ER_SCENARIOS,
FIELD_CAT_LABEL,
METRICS,
NODE_TYPE_LABEL,
PERMISSIONS,
PERM_LABEL,
PERM_REASON,
QUERY_INTENTS,
ROLES,
actionAllowed,
applyPerm,
matchIntent,
nodeById,
type AlertAction,
type AlertItem,
type ERField,
type PermState,
type QueryIntent,
type Role,
} from "./data";

export interface DispositionRow {
  alertId: string;
  action: string;
  gate: string;
  role: string;
  ticketId: string | null;
  note: string;
  createdAt: string;
}
export interface AuditRow {
  id: number;
  kind: string;
  role: string;
  detail: string;
  createdAt: string;
}

export function Panel({ title, extra, children }: { title?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      {title && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[var(--text)]">{title}</h2>
          {extra}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({ tone, children }: { tone: "red" | "amber" | "green" | "cyan" | "gray"; children: ReactNode }) {
  const cls = {
    red: "bg-red-500/15 text-red-500 border-red-500/40",
    amber: "bg-amber-500/15 text-amber-500 border-amber-500/40",
    green: "bg-emerald-500/15 text-emerald-500 border-emerald-500/40",
    cyan: "bg-cyan-500/15 text-cyan-500 border-cyan-500/40",
    gray: "bg-slate-500/15 text-[var(--dim)] border-[var(--border)]",
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${cls}`}>
      {children}
    </span>
  );
}

const levelTone = (level: string) => (level === "高" ? "red" : level === "中" ? "amber" : "green") as "red" | "amber" | "green";

// ---------------- 自然语言查询 ----------------

export function NLQueryView({
  role,
  logAudit,
  onJumpGraph,
}: {
  role: Role;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: (nodes: string[], edges: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [intent, setIntent] = useState<QueryIntent | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");

  const run = (q: string) => {
    const query = q.trim();
    if (!query) {
      setError("先输入调查问题，或点选下方预置问题。");
      return;
    }
    setError("");
    const hit = matchIntent(query);
    if (hit) {
      setIntent(hit);
      setRefused(null);
      logAudit("查询", `自然语言查询「${query}」命中意图「${hit.intentLabel}」，返回 ${hit.resultRows.length} 条结果。`);
    } else {
      setIntent(null);
      setRefused(query);
      logAudit("查询", `自然语言查询「${query}」未命中受控意图，已诚实拒绝并说明支持范围。`);
    }
  };

  return (
    <div className="space-y-4">
      <Panel title="自然语言调查查询（受控翻译）">
        <p className="mb-3 text-sm text-[var(--dim)]">
          中文问题先做意图识别与实体链接，再翻译成类 Cypher 图查询执行。受控翻译只覆盖已注册的调查意图，未命中的问题会明确拒绝，不编造答案。当前角色：{role}。
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(text);
          }}
        >
          <input
            aria-label="调查问题"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：哪些客户共用同一台设备？"
            className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[var(--text)]"
          />
          <button type="submit" className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]">
            <Search size={16} /> 查询
          </button>
        </form>
        {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {QUERY_INTENTS.map((q) => (
            <button
              key={q.id}
              type="button"
              onClick={() => {
                setText(q.preset);
                run(q.preset);
              }}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
            >
              {q.preset}
            </button>
          ))}
        </div>
      </Panel>

      {refused && (
        <Panel title="未命中：诚实拒绝">
          <div className="flex gap-3">
            <Ban className="mt-0.5 shrink-0 text-amber-500" size={20} />
            <div className="text-sm leading-6 text-[var(--text)]">
              <p>
                问题「{refused}」不在受控翻译的意图范围内，系统不猜测、不编造结果。
              </p>
              <p className="mt-1 text-[var(--dim)]">
                当前支持：共享设备、团伙关联、资金流向、高风险交易、家庭关系解释、共享手机号，以及治理侧的规则使用特征/覆盖场景、交易命中规则与标签确认、模型使用特征/打分、策略组成追溯。超出范围的问题应走图谱探索人工调查，或先注册新意图再上线——这是受控翻译与自由问答的边界。
              </p>
            </div>
          </div>
        </Panel>
      )}

      {intent && (
        <>
          <Panel
            title={`解析结果：${intent.intentLabel}`}
            extra={
              <button
                type="button"
                onClick={() => onJumpGraph(intent.highlightNodes, intent.highlightEdges)}
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
              >
                在图谱页查看 <ArrowRight size={15} />
              </button>
            }
          >
            <ol className="space-y-1.5 text-sm text-[var(--text)]">
              <li>1. 意图识别 → <b>{intent.intentLabel}</b></li>
              <li>2. 实体链接 → <span className="mono">{intent.entities}</span></li>
              <li>3. 生成查询语句并执行（样例图，耗时约 18ms，70ms 预算内）</li>
            </ol>
            <pre className="mono mt-3 overflow-x-auto rounded-lg bg-[var(--surface-2)] p-3 text-[13px] leading-6 text-[var(--text)]">{intent.cypher}</pre>
            <h3 className="mt-4 font-bold text-[var(--text)]">{intent.resultTitle}</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--text)]">
              {intent.resultRows.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Panel>
          <Graph
            selectedId={selected}
            onSelect={setSelected}
            highlightNodes={new Set(intent.highlightNodes)}
            highlightEdges={new Set(intent.highlightEdges)}
            showFact
            showInfer
            side={intent.id.startsWith("gov-") ? "all" : "business"}
            cluster="all"
            heightClass={intent.id.startsWith("gov-") ? "h-[480px] sm:h-[620px]" : "h-[380px] sm:h-[460px]"}
          />
        </>
      )}
    </div>
  );
}

// ---------------- 告警处置 ----------------

const ACTIONS: AlertAction[] = ["放行", "限额", "冻结", "上报"];

// 处置模板：常用结论一键套用（动作 + 回写备注），批量处置共用同一模板。
const DISPOSITION_TEMPLATES: { name: string; action: AlertAction; note: string }[] = [
  { name: "团伙关联冻结", action: "冻结", note: "模板：与高风险主体强关联，同步冻结防转移，纳入团伙案件合并核查。" },
  { name: "证据不足限额观察", action: "限额", note: "模板：单点/推断边证据为主，先限额观察 7 天并外呼核实。" },
  { name: "良性共享放行", action: "放行", note: "模板：共享有良性解释（家庭等），放行并回流良性标签降误报。" },
  { name: "商户异常上报", action: "上报", note: "模板：商户侧处置需收单机构协同，上报案件并共享脱敏信号。" },
];
const SLA_HOURS: Record<AlertItem["level"], number> = { 高: 4, 中: 24, 低: 72 }; // PoC 建议值
const ALERT_DEMO_NOW = new Date("2026-12-21T12:00:00").getTime();
const alertWaitHours = (a: AlertItem) =>
  Math.max(0, (ALERT_DEMO_NOW - new Date(a.time.replace(" ", "T")).getTime()) / 3600000);
const alertOverdue = (a: AlertItem) => alertWaitHours(a) > SLA_HOURS[a.level];

export function AlertsView({
  role,
  dispositions,
  onSave,
  logAudit,
  onJumpGraph,
  onOpenTrace,
}: {
  role: Role;
  dispositions: Map<string, DispositionRow>;
  onSave: (args: { alertId: string; action: AlertAction; gate: "自动执行" | "人工确认"; ticketId: string | null; note?: string }) => Promise<void>;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenTrace?: (alertId: string) => void;
}) {
  const [currentId, setCurrentId] = useState<string>(ALERTS[0]?.id ?? "");
  const alert = ALERTS.find((a) => a.id === currentId) ?? ALERTS[0];
  const [step, setStep] = useState(1);
  const [chosen, setChosen] = useState<AlertAction | null>(null);
  const [dispositionNote, setDispositionNote] = useState("");
  const [ticket, setTicket] = useState<{ id: string; expiresAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [redo, setRedo] = useState(false);
  const expiredLogged = useRef<string | null>(null);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchTemplate, setBatchTemplate] = useState(0);
  const [batchTicket, setBatchTicket] = useState<string | null>(null);
  const [batchMsg, setBatchMsg] = useState("");
  const [batchSaving, setBatchSaving] = useState(false);

  // 优先级队列：未处置优先，SLA 超时优先，其次高风险、等待久优先。
  const priorityQueue = [...ALERTS].sort((a, b) => {
    const doneDiff = Number(dispositions.has(a.id)) - Number(dispositions.has(b.id));
    if (doneDiff !== 0) return doneDiff;
    const overdueDiff = Number(alertOverdue(b)) - Number(alertOverdue(a));
    if (overdueDiff !== 0) return overdueDiff;
    const levelW = { 高: 3, 中: 2, 低: 1 } as const;
    return levelW[b.level] - levelW[a.level] || alertWaitHours(b) - alertWaitHours(a);
  });
  const overdueCount = ALERTS.filter((a) => !dispositions.has(a.id) && alertOverdue(a)).length;
  const template = DISPOSITION_TEMPLATES[batchTemplate] ?? DISPOSITION_TEMPLATES[0];
  const batchTargets = priorityQueue.filter((a) => batchSelected.has(a.id) && !dispositions.has(a.id));

  const runBatch = async () => {
    if (!template || batchTargets.length === 0) return;
    const allow = actionAllowed(role, template.action);
    if (!allow.ok) {
      setBatchMsg(`批量处置被拦：${allow.why}。`);
      return;
    }
    const gate = ACTION_GATE[template.action];
    if (gate === "人工确认" && !batchTicket) {
      const id = `TKT-B${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      setBatchTicket(id);
      setBatchMsg(`模板动作「${template.action}」需人工确认，已签发批量票据 ${id}（10 分钟有效），再次点击确认执行。`);
      logAudit("闸门", `批量处置 ${batchTargets.length} 条告警（模板「${template.name}」）需人工确认，签发批量票据 ${id}。`);
      return;
    }
    setBatchSaving(true);
    setBatchMsg("");
    try {
      for (const a of batchTargets) {
        await onSave({
          alertId: a.id,
          action: template.action,
          gate,
          ticketId: batchTicket,
          note: template.note,
        });
      }
      logAudit(
        "处置",
        `批量处置完成：${batchTargets.map((a) => a.id).join("、")} 共 ${batchTargets.length} 条，套用模板「${template.name}」处置为「${template.action}」（闸门：${gate}${batchTicket ? `，票据 ${batchTicket}` : ""}）。`,
      );
      setBatchMsg(`已批量处置 ${batchTargets.length} 条（${template.action}），结果持久保存。`);
      setBatchSelected(new Set());
      setBatchTicket(null);
    } catch (err) {
      setBatchMsg(err instanceof Error ? err.message : "批量处置失败，请重试。");
    } finally {
      setBatchSaving(false);
    }
  };

  useEffect(() => {
    if (!ticket) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [ticket]);

  const ticketExpired = ticket !== null && now > ticket.expiresAt;
  useEffect(() => {
    if (ticket && ticketExpired && expiredLogged.current !== ticket.id) {
      expiredLogged.current = ticket.id;
      logAudit("闸门", `审批票据 ${ticket.id} 已过期（10 分钟有效期），处置未执行，需重新签发。`);
    }
  }, [ticket, ticketExpired, logAudit]);

  if (!alert) return null;
  const done = dispositions.get(alert.id);
  const showDone = done && !redo;

  const openAlert = (a: AlertItem) => {
    setCurrentId(a.id);
    setStep(1);
    setChosen(null);
    setDispositionNote("");
    setTicket(null);
    setRedo(false);
    setSaveError("");
  };

  const relatedEdges = EDGES.filter((e) => alert.related.includes(e.from) && alert.related.includes(e.to));
  const gate = chosen ? ACTION_GATE[chosen] : null;
  const allowed = chosen ? actionAllowed(role, chosen) : null;

  const execute = async () => {
    if (!chosen || !gate) return;
    setSaving(true);
    setSaveError("");
    try {
      await onSave({ alertId: alert.id, action: chosen, gate, ticketId: ticket?.id ?? null, note: dispositionNote });
      setStep(5);
      setRedo(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const issueTicket = () => {
    const id = `TKT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    setTicket({ id, expiresAt: Date.now() + 10 * 60 * 1000 });
    setNow(Date.now());
    logAudit("闸门", `告警 ${alert.id} 处置「${chosen}」需人工确认，签发审批票据 ${id}，10 分钟内有效。`);
  };

  const steps = ["确认告警", "图上下文", "处置动作", "Action 闸门", "回写结果"];
  const remainMs = ticket ? Math.max(0, ticket.expiresAt - now) : 0;
  const remainText = `${String(Math.floor(remainMs / 60000)).padStart(2, "0")}:${String(Math.floor((remainMs % 60000) / 1000)).padStart(2, "0")}`;

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
      <Panel
        title={`告警优先级队列（${ALERTS.length}）`}
        extra={overdueCount > 0 ? <Badge tone="red">SLA 超时 {overdueCount} 条</Badge> : <Badge tone="green">SLA 内</Badge>}
      >
        <p className="mb-3 text-xs leading-5 text-[var(--dim)]">
          排序：未处置 → SLA 超时 → 高风险 → 等待久。SLA（PoC 建议）：高 4 小时 / 中 24 小时 / 低 72 小时，
          以演示时钟 2026-12-21 12:00 计等待时长。勾选多条可套处置模板批量处置。
        </p>
        <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
          <label className="flex flex-wrap items-center gap-2 text-sm text-[var(--dim)]">
            处置模板
            <select
              aria-label="处置模板"
              value={batchTemplate}
              onChange={(e) => {
                setBatchTemplate(Number(e.target.value));
                setBatchTicket(null);
                setBatchMsg("");
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 font-semibold text-[var(--text)]"
            >
              {DISPOSITION_TEMPLATES.map((t, i) => (
                <option key={t.name} value={i}>
                  {t.name} → {t.action}（{ACTION_GATE[t.action]}）
                </option>
              ))}
            </select>
          </label>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">{template?.note}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={batchSaving || batchTargets.length === 0}
              onClick={() => void runBatch()}
              className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-40"
            >
              {batchSaving
                ? "批量处置中…"
                : batchTicket
                  ? `确认批量执行（${batchTargets.length} 条）`
                  : `批量处置已选 ${batchTargets.length} 条`}
            </button>
            <button
              type="button"
              onClick={() =>
                setBatchSelected(new Set(priorityQueue.filter((a) => !dispositions.has(a.id)).map((a) => a.id)))
              }
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
            >
              全选未处置
            </button>
            {batchSelected.size > 0 && (
              <button
                type="button"
                onClick={() => {
                  setBatchSelected(new Set());
                  setBatchTicket(null);
                }}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
              >
                清空选择
              </button>
            )}
          </div>
          {batchMsg && <p className="mt-2 text-sm leading-6 text-[var(--text)]">{batchMsg}</p>}
        </div>
        <ul className="space-y-2">
          {priorityQueue.map((a) => {
            const d = dispositions.get(a.id);
            const wait = alertWaitHours(a);
            const overdue = !d && alertOverdue(a);
            return (
              <li key={a.id}>
                <div
                  className={`rounded-lg border p-3 ${
                    overdue
                      ? "border-red-500/60 bg-red-500/5"
                      : a.id === currentId
                        ? "border-[var(--accent)] bg-[var(--surface-2)]"
                        : "border-[var(--border)]"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {!d && (
                      <input
                        type="checkbox"
                        aria-label={`选择告警 ${a.id} 批量处置`}
                        checked={batchSelected.has(a.id)}
                        onChange={(e) =>
                          setBatchSelected((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(a.id);
                            else next.delete(a.id);
                            return next;
                          })
                        }
                        className="mt-1 h-4 w-4 shrink-0 accent-cyan-500"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => openAlert(a)}
                      aria-pressed={a.id === currentId}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone={levelTone(a.level)}>{a.level}风险</Badge>
                        <span className="mono text-xs text-[var(--dim)]">{a.id}</span>
                        {d && <Badge tone="green">已{d.action}</Badge>}
                        {overdue && <Badge tone="red">SLA 超时 {(wait - SLA_HOURS[a.level]).toFixed(1)}h</Badge>}
                        {!d && !overdue && (
                          <Badge tone="gray">SLA 剩 {(SLA_HOURS[a.level] - wait).toFixed(1)}h</Badge>
                        )}
                      </span>
                      <span className="mt-1.5 block text-sm font-semibold leading-5 text-[var(--text)]">{a.title}</span>
                      <span className="mono mt-1 block text-xs text-[var(--dim)]">
                        {a.time} · 已等待 {wait >= 24 ? `${(wait / 24).toFixed(1)} 天` : `${wait.toFixed(1)} 小时`}
                      </span>
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </Panel>

      <div className="space-y-4">
        <Panel
          title={`${alert.id} · ${alert.title}`}
          extra={
            <span className="flex items-center gap-2">
              {onOpenTrace && (
                <button
                  type="button"
                  onClick={() => onOpenTrace(alert.id)}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                >
                  决策追踪 trace
                </button>
              )}
              <Badge tone={levelTone(alert.level)}>{alert.level}风险</Badge>
            </span>
          }
        >
          <ol className="mb-4 flex flex-wrap gap-1.5" aria-label="处置流程">
            {steps.map((s, i) => {
              const n = i + 1;
              const active = showDone ? n <= 5 : n === step;
              const finished = showDone || n < step;
              return (
                <li
                  key={s}
                  className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                      : finished
                        ? "border-emerald-500/50 text-emerald-500"
                        : "border-[var(--border)] text-[var(--dim)]"
                  }`}
                >
                  {n}. {s}
                </li>
              );
            })}
          </ol>

          {showDone ? (
            <div>
              <div className="flex items-start gap-3 rounded-lg bg-emerald-500/10 p-3">
                <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-500" size={20} />
                <div className="text-sm leading-6 text-[var(--text)]">
                  <p>
                    已处置为「<b>{done.action}</b>」（闸门：{done.gate}
                    {done.ticketId ? `，票据 ${done.ticketId}` : ""}），由角色「{done.role}」于{" "}
                    {new Date(done.createdAt).toLocaleString("zh-CN")} 回写，结果已持久保存，刷新页面不丢失。
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-[var(--dim)]">
                    {(ACTION_WRITEBACK[done.action as AlertAction] ?? []).map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRedo(true);
                  setStep(1);
                  setChosen(null);
                  setTicket(null);
                }}
                className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
              >
                <RotateCcw size={15} /> 重新处置
              </button>
            </div>
          ) : (
            <>
              {step === 1 && (
                <div className="text-sm leading-6 text-[var(--text)]">
                  <p>{alert.desc}</p>
                  <p className="mt-2 text-[var(--dim)]">
                    命中规则：<span className="mono">{alert.rule}</span> · 告警时间 <span className="mono">{alert.time}</span> · 主体{" "}
                    {nodeById(alert.entityId)?.label}（{NODE_TYPE_LABEL[nodeById(alert.entityId)?.type ?? "customer"]}）
                  </p>
                  <p className="mt-2">
                    系统建议：<b>{alert.recommend}</b> —— {alert.recommendWhy}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-[var(--dim)]">治理本体 · 命中规则实体</span>
                    {alert.ruleIds.map((rid) => (
                      <button
                        key={rid}
                        type="button"
                        onClick={() => {
                          const h = ruleGraphHighlight(rid);
                          onJumpGraph(h.nodes, h.edges, rid, "all");
                        }}
                        className="rounded-full border border-rose-400/50 px-2.5 py-1 text-xs font-semibold text-rose-400"
                      >
                        {rid} {ruleById(rid)?.name} · 看特征/场景/指标
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStep(2);
                      logAudit("处置", `角色「${role}」确认接单告警 ${alert.id}（${alert.title}）。`);
                    }}
                    className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
                  >
                    确认接单，查看图上下文
                  </button>
                </div>
              )}

              {step === 2 && (
                <div className="text-sm leading-6 text-[var(--text)]">
                  <p className="text-[var(--dim)]">告警关联实体与关系（事实边实线依据、推断边带置信度，处置判断需区分两者）：</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {alert.related.map((id) => {
                      const n = nodeById(id);
                      if (!n) return null;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => onJumpGraph(alert.related, relatedEdges.map((e) => e.id), id)}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold"
                        >
                          {n.label}
                          <span className="ml-1 text-xs font-normal text-[var(--dim)]">
                            {NODE_TYPE_LABEL[n.type]} · 风险 {n.risk}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <ul className="mt-3 space-y-1">
                    {relatedEdges.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-2">
                        {e.kind === "infer" ? <Badge tone="amber">推断边 {e.conf?.toFixed(2)}</Badge> : <Badge tone="gray">事实边</Badge>}
                        <span>
                          {nodeById(e.from)?.label} —{e.label}→ {nodeById(e.to)?.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-4 flex gap-2">
                    <button type="button" onClick={() => setStep(1)} className="rounded-lg border border-[var(--border)] px-4 py-2 font-semibold">
                      上一步
                    </button>
                    <button type="button" onClick={() => setStep(3)} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]">
                      选择处置动作
                    </button>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div>
                  <p className="mb-3 text-sm text-[var(--dim)]">
                    当前角色「{role}」。放行/限额自动执行；冻结/上报转人工确认（审批票据 10 分钟过期）。系统建议：{alert.recommend}。
                  </p>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-[var(--dim)]">处置模板一键套用</span>
                    {DISPOSITION_TEMPLATES.map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() => {
                          setChosen(t.action);
                          setDispositionNote(t.note);
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text)]"
                      >
                        {t.name} → {t.action}
                      </button>
                    ))}
                  </div>
                  {dispositionNote && <p className="mb-3 text-xs leading-5 text-[var(--dim)]">回写备注：{dispositionNote}</p>}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {ACTIONS.map((a) => {
                      const allow = actionAllowed(role, a);
                      return (
                        <button
                          key={a}
                          type="button"
                          aria-pressed={chosen === a}
                          onClick={() => setChosen(a)}
                          className={`rounded-lg border p-3 text-left ${
                            chosen === a ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
                          } ${allow.ok ? "" : "opacity-60"}`}
                        >
                          <span className="text-base font-bold text-[var(--text)]">{a}</span>
                          {a === alert.recommend && <Badge tone="cyan">建议</Badge>}
                          <span className="mt-1 block text-xs text-[var(--dim)]">闸门：{ACTION_GATE[a]}</span>
                          {!allow.ok && <span className="mt-1 block text-xs text-red-500">{allow.why}</span>}
                        </button>
                      );
                    })}
                  </div>
                  {chosen && allowed && !allowed.ok && (
                    <p className="mt-3 flex items-center gap-2 text-sm text-red-500">
                      <Lock size={15} /> {allowed.why}。可切换顶部角色后再处置（切换会留痕）。
                    </p>
                  )}
                  <div className="mt-4 flex gap-2">
                    <button type="button" onClick={() => setStep(2)} className="rounded-lg border border-[var(--border)] px-4 py-2 font-semibold text-[var(--text)]">
                      上一步
                    </button>
                    <button
                      type="button"
                      disabled={!chosen || !allowed?.ok}
                      onClick={() => setStep(4)}
                      className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-40"
                    >
                      提交 Action 闸门
                    </button>
                  </div>
                </div>
              )}

              {step === 4 && chosen && gate && (
                <div className="text-sm leading-6 text-[var(--text)]">
                  <ul className="space-y-1.5">
                    <li className="flex items-center gap-2">
                      <ShieldCheck size={16} className="text-emerald-500" /> 权限校验：角色「{role}」可执行「{chosen}」（{allowed?.why}）
                    </li>
                    <li className="flex items-center gap-2">
                      <KeyRound size={16} className="text-cyan-500" /> 闸门判定：{gate}
                      {gate === "自动执行" ? "（低风险动作，免人工确认）" : "（高风险动作，需审批票据）"}
                    </li>
                  </ul>

                  {gate === "自动执行" && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={execute}
                      className="mt-4 flex items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-40"
                    >
                      <Play size={15} /> {saving ? "执行中…" : `自动执行「${chosen}」并回写`}
                    </button>
                  )}

                  {gate === "人工确认" && !ticket && (
                    <button
                      type="button"
                      onClick={issueTicket}
                      className="mt-4 flex items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
                    >
                      <Ticket size={15} /> 签发审批票据（10 分钟有效）
                    </button>
                  )}

                  {gate === "人工确认" && ticket && (
                    <div className={`mt-4 rounded-lg border p-3 ${ticketExpired ? "border-red-500/50 bg-red-500/10" : "border-amber-500/50 bg-amber-500/10"}`}>
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        <Ticket size={16} /> 票据 <span className="mono">{ticket.id}</span>
                        {ticketExpired ? (
                          <span className="text-red-500">已过期，处置未执行</span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <Clock3 size={15} /> 剩余 <span className="mono">{remainText}</span>，过期自动作废
                          </span>
                        )}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {!ticketExpired && (
                          <>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={execute}
                              className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)] disabled:opacity-40"
                            >
                              {saving ? "执行中…" : `人工确认执行「${chosen}」`}
                            </button>
                            <button
                              type="button"
                              onClick={() => setTicket({ ...ticket, expiresAt: Date.now() - 1000 })}
                              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold"
                            >
                              模拟票据过期
                            </button>
                          </>
                        )}
                        {ticketExpired && (
                          <button type="button" onClick={issueTicket} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]">
                            重新签发票据
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {saveError && <p className="mt-3 text-red-500">{saveError}</p>}
                  <button type="button" onClick={() => setStep(3)} className="mt-4 rounded-lg border border-[var(--border)] px-4 py-2 font-semibold">
                    返回改选动作
                  </button>
                </div>
              )}

              {step === 5 && chosen && (
                <div className="flex items-start gap-3 rounded-lg bg-emerald-500/10 p-3 text-sm leading-6 text-[var(--text)]">
                  <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-500" size={20} />
                  <div>
                    <p>
                      「{chosen}」已执行并回写，处置结果持久保存（审计日志已留痕）。
                    </p>
                    <ul className="mt-1 list-disc pl-5 text-[var(--dim)]">
                      {ACTION_WRITEBACK[chosen].map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---------------- 实体解析 ----------------

export function EntityResolutionView() {
  const [scenarioId, setScenarioId] = useState(ER_SCENARIOS[0]?.id ?? "");
  const scenario = ER_SCENARIOS.find((s) => s.id === scenarioId) ?? ER_SCENARIOS[0];
  const [fields, setFields] = useState<ERField[]>(() => (ER_SCENARIOS[0]?.fields ?? []).map((f) => ({ ...f })));
  const [prior, setPrior] = useState(ER_SCENARIOS[0]?.prior ?? 0.02);

  if (!scenario) return null;

  const pickScenario = (id: string) => {
    const s = ER_SCENARIOS.find((x) => x.id === id);
    if (!s) return;
    setScenarioId(id);
    setFields(s.fields.map((f) => ({ ...f })));
    setPrior(s.prior);
  };

  const contribution = (f: ERField) => (f.match === "一致" ? f.weight : f.match === "不一致" ? -0.8 * f.weight : 0);
  const logit = Math.log(prior / (1 - prior)) + fields.reduce((sum, f) => sum + contribution(f), 0);
  const posterior = 1 / (1 + Math.exp(-logit));
  const tier =
    posterior >= 0.9
      ? { label: "建高置信推断边", tone: "amber" as const, desc: "只建推断边、不合并实体；下游处置需结合资金行为再判断。" }
      : posterior >= 0.5
        ? { label: "人工复核队列", tone: "cyan" as const, desc: "证据不足以自动建边，交调查员核实后回流标签。" }
        : { label: "不建边", tone: "green" as const, desc: "判为不同主体；共享上下文保留良性解释，避免误报。" };

  return (
    <div className="space-y-4">
      <Panel title="实体解析：字段比较打分（Fellegi–Sunter）">
        <p className="mb-3 text-sm leading-6 text-[var(--dim)]">
          标准化 → 分块 → 字段比较 → 似然比打分 → 三档处置。权重为 log 似然比贡献（PoC 建议值）：一致加权重、不一致扣 0.8 倍权重、缺失不计分。红线：<b className="text-[var(--text)]">只建推断边，不合并实体</b>——误合并代价远高于漏合并。
        </p>
        <div className="flex flex-wrap gap-2">
          {ER_SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === scenarioId}
              onClick={() => pickScenario(s.id)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                s.id === scenarioId ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--text)]"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
        <p className="mt-3 text-sm text-[var(--text)]">{scenario.desc}</p>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Panel title="字段比较与权重（可调）">
          <ul className="space-y-4">
            {fields.map((f, i) => {
              const c = contribution(f);
              return (
                <li key={f.key} className="border-b border-[var(--border)] pb-3 last:border-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <b className="w-20 text-[var(--text)]">{f.label}</b>
                    <span className="mono text-[var(--dim)]">{f.left}</span>
                    <span className="text-[var(--dim)]">vs</span>
                    <span className="mono text-[var(--dim)]">{f.right}</span>
                    <select
                      aria-label={`${f.label}比较结果`}
                      value={f.match}
                      onChange={(e) =>
                        setFields((prev) => prev.map((x, j) => (j === i ? { ...x, match: e.target.value as ERField["match"] } : x)))
                      }
                      className="ml-auto rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[var(--text)]"
                    >
                      <option>一致</option>
                      <option>不一致</option>
                      <option>缺失</option>
                    </select>
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <label className="flex flex-1 items-center gap-2 text-xs text-[var(--dim)]">
                      一致权重
                      <input
                        type="range"
                        min={0}
                        max={8}
                        step={0.1}
                        value={f.weight}
                        aria-label={`${f.label}一致权重`}
                        onChange={(e) =>
                          setFields((prev) => prev.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))
                        }
                        className="flex-1 accent-cyan-500"
                      />
                      <span className="mono w-8 text-[var(--text)]">{f.weight.toFixed(1)}</span>
                    </label>
                    <span className={`mono w-16 text-right text-sm font-bold ${c > 0 ? "text-amber-500" : c < 0 ? "text-emerald-500" : "text-[var(--dim)]"}`}>
                      {c > 0 ? "+" : ""}
                      {c.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-[var(--surface-2)]">
                    <div
                      className={`h-full ${c >= 0 ? "bg-amber-500" : "bg-emerald-500"}`}
                      style={{ width: `${Math.min(100, (Math.abs(c) / 8) * 100)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
          <label className="mt-4 flex items-center gap-3 text-sm text-[var(--dim)]">
            分块先验概率
            <input
              type="range"
              min={0.001}
              max={0.2}
              step={0.001}
              value={prior}
              aria-label="分块先验概率"
              onChange={(e) => setPrior(Number(e.target.value))}
              className="flex-1 accent-cyan-500"
            />
            <span className="mono text-[var(--text)]">{(prior * 100).toFixed(1)}%</span>
          </label>
        </Panel>

        <Panel title="后验概率与处置档">
          <p className="mono text-5xl font-bold text-[var(--text)]">{(posterior * 100).toFixed(1)}%</p>
          <p className="mt-1 text-sm text-[var(--dim)]">两条记录为同一主体的后验概率</p>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div
              className={`h-full transition-all ${posterior >= 0.9 ? "bg-amber-500" : posterior >= 0.5 ? "bg-cyan-500" : "bg-emerald-500"}`}
              style={{ width: `${posterior * 100}%` }}
            />
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-[var(--dim)]">
            <span>0</span>
            <span>复核线 50%</span>
            <span>建边线 90%</span>
            <span>100%</span>
          </div>
          <div className="mt-4">
            <Badge tone={tier.tone}>{tier.label}</Badge>
            <p className="mt-2 text-sm leading-6 text-[var(--text)]">{tier.desc}</p>
          </div>
          <p className="mono mt-4 rounded-lg bg-[var(--surface-2)] p-3 text-xs leading-5 text-[var(--dim)]">
            logit(后验) = logit(先验 {(prior * 100).toFixed(1)}%) + Σ 字段贡献 = {logit.toFixed(2)}
          </p>
        </Panel>
      </div>
    </div>
  );
}

// ---------------- 决策模拟 ----------------

export function DecisionView({ role, logAudit }: { role: Role; logAudit: (kind: string, detail: string) => void }) {
  const [amount, setAmount] = useState(48000);
  const [night, setNight] = useState(true);
  const [newDevice, setNewDevice] = useState(true);
  const [remoteIp, setRemoteIp] = useState(true);
  const [merchantRisk, setMerchantRisk] = useState<"低" | "中" | "高">("高");
  const [graphScore, setGraphScore] = useState(86);
  const [modelScore, setModelScore] = useState(78);
  const [logged, setLogged] = useState(false);

  const rules = useMemo(() => {
    const hit: { name: string; points: number }[] = [];
    if (night && amount >= 30000) hit.push({ name: "R1 夜间大额（0–5 点且 ≥3 万）", points: 30 });
    if (newDevice && remoteIp) hit.push({ name: "R2 新设备 + 异地 IP", points: 25 });
    if (amount >= 45000 && amount <= 50000) hit.push({ name: "R3 贴近 5 万限额（拆分疑似）", points: 20 });
    if (merchantRisk === "高") hit.push({ name: "R4 高风险商户类目", points: 20 });
    else if (merchantRisk === "中") hit.push({ name: "R4 中风险商户类目", points: 10 });
    if (amount >= 100000) hit.push({ name: "R5 超大额（≥10 万）", points: 15 });
    return hit;
  }, [amount, night, newDevice, remoteIp, merchantRisk]);

  const ruleScore = Math.min(100, rules.reduce((s, r) => s + r.points, 0));
  const composite = Math.round(0.35 * ruleScore + 0.4 * modelScore + 0.25 * graphScore);
  const decision =
    composite >= 70
      ? { label: "拦截", tone: "red" as const, desc: "交易拦截并生成告警，进入处置队列；客户侧提示核实。" }
      : composite >= 40
        ? { label: "转人工", tone: "amber" as const, desc: "挂起交易转人工审核，审批票据 10 分钟过期自动放行复评。" }
        : { label: "放行", tone: "green" as const, desc: "直接放行，仅记录决策日志供事后抽检。" };

  const preset = (name: string) => {
    setLogged(false);
    if (name === "gang") {
      setAmount(48000); setNight(true); setNewDevice(true); setRemoteIp(true);
      setMerchantRisk("高"); setGraphScore(86); setModelScore(78);
    } else if (name === "family") {
      setAmount(6800); setNight(false); setNewDevice(false); setRemoteIp(false);
      setMerchantRisk("低"); setGraphScore(12); setModelScore(9);
    } else {
      setAmount(20000); setNight(false); setNewDevice(true); setRemoteIp(false);
      setMerchantRisk("中"); setGraphScore(45); setModelScore(52);
    }
  };

  const toggle = (label: string, value: boolean, set: (v: boolean) => void) => (
    <button
      type="button"
      aria-pressed={value}
      onClick={() => { set(!value); setLogged(false); }}
      className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
        value ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--text)]"
      }`}
    >
      {label}
    </button>
  );

  const latency = [
    { name: "接入与标准化", ms: 5 },
    { name: "图特征查询", ms: 18 },
    { name: "规则引擎", ms: 8 },
    { name: "模型推理", ms: 25 },
    { name: "决策合成", ms: 4 },
  ];
  const latencyTotal = latency.reduce((s, x) => s + x.ms, 0);

  return (
    <div className="space-y-4">
      <Panel title="实时决策模拟（规则 + 模型分 + 图特征）">
        <div className="mb-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => preset("gang")} className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">
            预置：团伙夜间转账
          </button>
          <button type="button" onClick={() => preset("family")} className="rounded-full border border-emerald-500/50 px-3 py-1.5 text-sm font-semibold text-emerald-500">
            预置：家庭日常消费
          </button>
          <button type="button" onClick={() => preset("edge")} className="rounded-full border border-amber-500/50 px-3 py-1.5 text-sm font-semibold text-amber-500">
            预置：边界案例
          </button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-[var(--dim)]">
            交易金额 <span className="mono font-bold text-[var(--text)]">¥{amount.toLocaleString()}</span>
            <input
              type="range" min={100} max={200000} step={100} value={amount} aria-label="交易金额"
              onChange={(e) => { setAmount(Number(e.target.value)); setLogged(false); }}
              className="mt-1 w-full accent-cyan-500"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {toggle("夜间 0–5 点", night, setNight)}
            {toggle("新设备", newDevice, setNewDevice)}
            {toggle("异地 IP", remoteIp, setRemoteIp)}
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              收款方风险
              <select
                aria-label="收款方风险"
                value={merchantRisk}
                onChange={(e) => { setMerchantRisk(e.target.value as "低" | "中" | "高"); setLogged(false); }}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[var(--text)]"
              >
                <option>低</option>
                <option>中</option>
                <option>高</option>
              </select>
            </label>
          </div>
          <label className="text-sm text-[var(--dim)]">
            图特征：团伙关联度 <span className="mono font-bold text-[var(--text)]">{graphScore}</span>
            <input type="range" min={0} max={100} value={graphScore} aria-label="图特征团伙关联度"
              onChange={(e) => { setGraphScore(Number(e.target.value)); setLogged(false); }} className="mt-1 w-full accent-cyan-500" />
          </label>
          <label className="text-sm text-[var(--dim)]">
            模型分 <span className="mono font-bold text-[var(--text)]">{modelScore}</span>
            <input type="range" min={0} max={100} value={modelScore} aria-label="模型分"
              onChange={(e) => { setModelScore(Number(e.target.value)); setLogged(false); }} className="mt-1 w-full accent-cyan-500" />
          </label>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="合成风险分与决策">
          <div className="flex items-end gap-3">
            <span className="mono text-5xl font-bold text-[var(--text)]">{composite}</span>
            <Badge tone={decision.tone}>{decision.label}</Badge>
          </div>
          <div className="relative mt-3 h-3 rounded-full bg-[var(--surface-2)]">
            <div className={`h-full rounded-full transition-all ${composite >= 70 ? "bg-red-500" : composite >= 40 ? "bg-amber-500" : "bg-emerald-500"}`}
              style={{ width: `${composite}%` }} />
            <span className="absolute top-[-3px] h-[18px] w-0.5 bg-[var(--dim)]" style={{ left: "40%" }} />
            <span className="absolute top-[-3px] h-[18px] w-0.5 bg-[var(--dim)]" style={{ left: "70%" }} />
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-[var(--dim)]">
            <span>放行 &lt;40</span><span>转人工 40–70</span><span>拦截 ≥70（PoC 建议阈值）</span>
          </div>
          <p className="mt-3 text-sm leading-6 text-[var(--text)]">{decision.desc}</p>
          <ul className="mono mt-3 space-y-1 rounded-lg bg-[var(--surface-2)] p-3 text-[13px] text-[var(--dim)]">
            <li>规则分 {ruleScore} × 0.35 = {(0.35 * ruleScore).toFixed(1)}</li>
            <li>模型分 {modelScore} × 0.40 = {(0.4 * modelScore).toFixed(1)}</li>
            <li>图特征 {graphScore} × 0.25 = {(0.25 * graphScore).toFixed(1)}</li>
          </ul>
          <button
            type="button"
            disabled={logged}
            onClick={() => {
              logAudit("决策模拟", `角色「${role}」模拟交易 ¥${amount.toLocaleString()}：合成风险分 ${composite}，决策「${decision.label}」（规则 ${ruleScore}/模型 ${modelScore}/图 ${graphScore}）。`);
              setLogged(true);
            }}
            className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
          >
            {logged ? "已留痕到审计日志" : "记录本次模拟到审计日志"}
          </button>
        </Panel>

        <div className="space-y-4">
          <Panel title="命中规则">
            {rules.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-[var(--dim)]">
                <ShieldCheck size={16} className="text-emerald-500" /> 无规则命中，规则分为 0。
              </p>
            ) : (
              <ul className="space-y-1.5 text-sm text-[var(--text)]">
                {rules.map((r) => (
                  <li key={r.name} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <ShieldAlert size={15} className="shrink-0 text-amber-500" /> {r.name}
                    </span>
                    <span className="mono font-bold text-amber-500">+{r.points}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title={`延迟预算：${latencyTotal}ms / 70ms`}>
            <div className="flex h-4 overflow-hidden rounded-full">
              {latency.map((x, i) => (
                <div
                  key={x.name}
                  className={["bg-cyan-500", "bg-violet-500", "bg-amber-500", "bg-red-400", "bg-emerald-500"][i]}
                  style={{ width: `${(x.ms / 70) * 100}%` }}
                  title={`${x.name} ${x.ms}ms`}
                />
              ))}
              <div className="bg-[var(--surface-2)]" style={{ width: `${((70 - latencyTotal) / 70) * 100}%` }} />
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
              {latency.map((x) => (
                <li key={x.name}>{x.name} <span className="mono text-[var(--text)]">{x.ms}ms</span></li>
              ))}
              <li>余量 <span className="mono text-[var(--text)]">{70 - latencyTotal}ms</span>（超预算自动降级规则-only）</li>
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}

// ---------------- 权限模拟 ----------------

const ROLE_SCOPE: Record<Role, string> = {
  柜员: "临柜经办：看基本信息与本网点账户，联系方式/证件脱敏，风险与图谱不可见。",
  风控: "调查处置：风险标签与图关系全开，证件仍脱敏（最小必要）。",
  审计: "只读复核：审计字段全开，资金与联系方式脱敏，不可执行处置。",
  agent: "scoped permissions：仅风险标签 + 图关系 + 脱敏基本信息，其余一律查不到。",
};

function permBadge(state: PermState) {
  if (state === "visible") return <Badge tone="green"><Eye size={12} /> 可见</Badge>;
  if (state === "masked") return <Badge tone="amber"><EyeOff size={12} /> 脱敏</Badge>;
  return <Badge tone="gray"><Lock size={12} /> 查不到</Badge>;
}

export function PermissionsView({ role, onRoleChange }: { role: Role; onRoleChange: (r: Role) => void }) {
  return (
    <div className="space-y-4">
      <Panel title="权限模拟：同一客户档案，四种角色">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {ROLES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={r === role}
              onClick={() => onRoleChange(r)}
              className={`rounded-lg border p-3 text-left ${
                r === role ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
              }`}
            >
              <span className="font-bold text-[var(--text)]">{r === "agent" ? "agent（scoped）" : r}</span>
              <span className="mt-1 block text-xs leading-5 text-[var(--dim)]">{ROLE_SCOPE[r]}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">
          档案主体：客户 张*（CUST-1001，脱敏构造样例）。字段可见性由字段类别 × 角色矩阵决定，逐字段给出判定理由；动态安全在查询层执行，不靠前端隐藏。
        </p>
      </Panel>

      <Panel title={`字段可见性（当前角色：${role}）`}>
        <ul className="divide-y divide-[var(--border)]">
          {DOSSIER.map((f) => {
            const { state, display } = applyPerm(f, role);
            return (
              <li key={f.k} className="grid gap-1 py-2.5 sm:grid-cols-[150px_1fr_auto] sm:items-center sm:gap-3">
                <span className="text-sm font-semibold text-[var(--text)]">
                  {f.k}
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">{FIELD_CAT_LABEL[f.cat]}</span>
                </span>
                <span className={`mono text-sm ${state === "hidden" ? "text-[var(--dim)]" : "text-[var(--text)]"}`}>
                  {display}
                  <span className="ml-2 font-sans text-xs text-[var(--dim)]">{PERM_REASON[role][f.cat]}</span>
                </span>
                <span className="flex items-center gap-1.5">
                  {permBadge(state)}
                  <span className="hidden gap-1 md:flex" aria-label="四角色可见性对照">
                    {ROLES.map((r) => (
                      <span
                        key={r}
                        title={`${r}：${PERM_LABEL[PERMISSIONS[r][f.cat]]}`}
                        className={`h-2.5 w-2.5 rounded-full ${
                          PERMISSIONS[r][f.cat] === "visible"
                            ? "bg-emerald-500"
                            : PERMISSIONS[r][f.cat] === "masked"
                              ? "bg-amber-500"
                              : "bg-slate-500/50"
                        } ${r === role ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--surface)]" : ""}`}
                      />
                    ))}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-xs text-[var(--dim)]">右侧圆点依次为柜员 / 风控 / 审计 / agent 的可见性（绿=可见，琥珀=脱敏，灰=查不到），当前角色带描边。</p>
      </Panel>
    </div>
  );
}

// ---------------- 指标看板 ----------------

export function MetricsView() {
  return (
    <div className="space-y-4">
      <Panel title="指标看板（口径 + 样例值）">
        <p className="flex items-start gap-2 text-sm leading-6 text-[var(--dim)]">
          <Gauge size={16} className="mt-1 shrink-0 text-cyan-500" />
          以下数值均为脱敏构造样例值，用于演示口径与目标对照，不代表真实系统表现。口径需在上线前与业务方书面定死，避免上线后扯皮。
        </p>
      </Panel>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {METRICS.map((m) => (
          <section key={m.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-[var(--text)]">{m.name}</h3>
              <Badge tone={m.status === "达标" ? "green" : m.status === "观察" ? "amber" : "red"}>{m.status}</Badge>
            </div>
            <p className="mono mt-2 text-3xl font-bold text-[var(--text)]">{m.value}</p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
              <div className={`h-full ${m.status === "达标" ? "bg-emerald-500" : "bg-amber-500"}`} style={{ width: `${m.numeric}%` }} />
            </div>
            <p className="mono mt-2 text-xs text-[var(--dim)]">口径：{m.formula}</p>
            <p className="mt-1 text-xs text-[var(--dim)]">目标：{m.target}</p>
            <p className="mt-1.5 text-xs leading-5 text-[var(--text)]">{m.note}</p>
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------------- 审计日志 ----------------

const KIND_TONE: Record<string, "red" | "amber" | "green" | "cyan" | "gray"> = {
  查询: "cyan",
  处置: "amber",
  闸门: "red",
  权限: "gray",
  决策模拟: "green",
  实时流: "red",
  社区: "amber",
  路径: "cyan",
  规则实验: "green",
  场景库: "amber",
  进化: "green",
  标注: "cyan",
  系统: "gray",
};

export function AuditView({ audit, onReset }: { audit: AuditRow[]; onReset: () => Promise<void> }) {
  const [kind, setKind] = useState("全部");
  const [confirmReset, setConfirmReset] = useState(false);
  const kinds = ["全部", ...Array.from(new Set(audit.map((a) => a.kind)))];
  const rows = kind === "全部" ? audit : audit.filter((a) => a.kind === kind);

  return (
    <Panel
      title={`审计日志（${rows.length} 条）`}
      extra={
        <div className="flex items-center gap-2">
          <select
            aria-label="按类型过滤审计日志"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text)]"
          >
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {confirmReset ? (
            <>
              <button
                type="button"
                onClick={async () => {
                  await onReset();
                  setConfirmReset(false);
                }}
                className="rounded-lg bg-red-500 px-3 py-1.5 text-sm font-semibold text-white"
              >
                确认重置
              </button>
              <button type="button" onClick={() => setConfirmReset(false)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              <RotateCcw size={14} /> 重置演示数据
            </button>
          )}
        </div>
      }
    >
      <p className="mb-3 flex items-start gap-2 text-sm text-[var(--dim)]">
        <FileWarning size={16} className="mt-0.5 shrink-0 text-cyan-500" />
        所有查询、处置、闸门事件与角色切换均留痕并持久保存。重置将清空处置结果、标注、案件分配与日志，回到演示初始状态。
      </p>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 py-6 text-sm text-[var(--dim)]">
          <AlertTriangle size={16} /> 暂无日志。去跑一次自然语言查询或处置一条告警，这里会出现留痕。
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {rows.map((a) => (
            <li key={a.id} className="grid gap-1 py-2.5 sm:grid-cols-[170px_90px_70px_1fr] sm:items-baseline sm:gap-3">
              <span className="mono text-xs text-[var(--dim)]">{new Date(a.createdAt).toLocaleString("zh-CN")}</span>
              <span><Badge tone={KIND_TONE[a.kind] ?? "gray"}>{a.kind}</Badge></span>
              <span className="text-sm font-semibold text-[var(--text)]">{a.role}</span>
              <span className="text-sm leading-6 text-[var(--text)]">{a.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <p className="mt-3 flex items-center gap-1 text-xs text-[var(--dim)]">
          <XCircle size={13} /> 日志只追加不修改；演示重置是唯一清空路径，且重置本身也会留痕。
        </p>
      )}
    </Panel>
  );
}

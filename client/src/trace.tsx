// 交易规则追踪（决策血缘）：选一笔交易看完整 trace 瀑布——
// 逐条规则评估顺序、命中/未命中、当时特征值、离阈值距离、
// 每条耗时与总延迟预算占用、风险分合成过程、处置与闸门判定。
// 未命中规则同样展示并说明差多少。trace_id 贯穿并写入审计日志。
// 全部为脱敏构造样例；阈值、延迟为 PoC 建议/样例测量值。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ListTree,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  Timer,
  XCircle,
} from "lucide-react";
import { Badge, Panel, type DispositionRow } from "./views";
import { ACTION_GATE, ALERTS, type AlertAction } from "./data";
import {
  DEFAULT_RULES,
  HIT_TXNS,
  RULES,
  featureById,
  fmtMoney,
  ruleById,
  scoreTxn,
  type TxnFeatures,
} from "./governance";

export interface TraceInput {
  id: string;
  title: string;
  source: string; // 跳入来源说明
  features: TxnFeatures;
  ipDistanceKm: number;
  stayMinutes: number;
  sharedDeviceCustomers: number;
  inferConf: number;
  alertId?: string;
  graphNodes?: string[];
  graphEdges?: string[];
  truthLabel?: string;
}

const base = {
  ipDistanceKm: 820,
  stayMinutes: 1440,
  sharedDeviceCustomers: 3,
  inferConf: 0.86,
};

export const TRACE_PRESETS: TraceInput[] = [
  {
    id: "T1",
    title: "T1 · 张* ¥48,000 夜间盗用转账（AL-001）",
    source: "图谱交易节点 / 告警 AL-001",
    features: { amount: 48000, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false },
    ...base,
    alertId: "AL-001",
    graphNodes: ["A1", "T1", "A4", "C1", "D1", "IP1"],
    graphEdges: ["e11", "e13", "e1", "e4", "e9"],
    truthLabel: "真欺诈（T+2 确认）",
  },
  {
    id: "T2",
    title: "T2 · 李* ¥49,500 贴近限额转账（AL-002）",
    source: "图谱交易节点 / 告警 AL-002",
    features: { amount: 49500, hour: 3, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 85, fastInOut: false },
    ...base,
    ipDistanceKm: 815,
    alertId: "AL-002",
    graphNodes: ["A2", "T2", "A4", "C2", "D1", "P1"],
    graphEdges: ["e12", "e14", "e2", "e5", "e7"],
    truthLabel: "真欺诈（T+3 确认）",
  },
  {
    id: "T3",
    title: "T3 · 陈* ¥6,800 房贷月供（良性对照）",
    source: "图谱交易节点 / 告警 AL-005",
    features: { amount: 6800, hour: 8, newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 12, fastInOut: false },
    ipDistanceKm: 12,
    stayMinutes: 43200,
    sharedDeviceCustomers: 2,
    inferConf: 0.82,
    alertId: "AL-005",
    graphNodes: ["A5", "T3", "M2", "C4"],
    graphEdges: ["f9", "f10", "f1"],
    truthLabel: "良性（家庭共享，误报确认）",
  },
  {
    id: "AL-003-txn",
    title: "王* ¥18,600 快进快出转归集户（AL-003）",
    source: "告警 AL-003",
    features: { amount: 18600, hour: 22, newDevice: false, remoteIp: true, merchantRisk: "中", graphScore: 66, fastInOut: true },
    ipDistanceKm: 640,
    stayMinutes: 74,
    sharedDeviceCustomers: 3,
    inferConf: 0.78,
    alertId: "AL-003",
    graphNodes: ["C3", "A3", "A4", "D1"],
    graphEdges: ["e3", "e15", "e6"],
    truthLabel: "待确认（卡农疑似）",
  },
  {
    id: "AL-004-txn",
    title: "归集户 ¥96,000 支付虚拟商户（AL-004）",
    source: "告警 AL-004",
    features: { amount: 96000, hour: 3, newDevice: false, remoteIp: false, merchantRisk: "高", graphScore: 90, fastInOut: true },
    ipDistanceKm: 30,
    stayMinutes: 95,
    sharedDeviceCustomers: 3,
    inferConf: 0.86,
    alertId: "AL-004",
    graphNodes: ["A4", "M1", "T1", "T2"],
    graphEdges: ["e16", "e13", "e14"],
    truthLabel: "待确认（商户异常）",
  },
  {
    id: "AL-006-txn",
    title: "王* ¥18,600 改密后转账（AL-006）",
    source: "告警 AL-006",
    features: { amount: 18600, hour: 1, newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 58, fastInOut: false },
    ipDistanceKm: 710,
    stayMinutes: 2880,
    sharedDeviceCustomers: 3,
    inferConf: 0.78,
    alertId: "AL-006",
    graphNodes: ["C3", "A3", "IP1", "A4"],
    graphEdges: ["e3", "e15"],
    truthLabel: "待确认（单点证据）",
  },
];

/** 从命中日志挑三笔典型样本：漏检欺诈 / 误报 / 边界转人工。 */
function hitLogPresets(): TraceInput[] {
  const scored = HIT_TXNS.map((t) => ({ t, score: scoreTxn(t, DEFAULT_RULES).score }));
  const fn = scored
    .filter((s) => s.t.label === "真欺诈" && s.score < DEFAULT_RULES.threshold)
    .sort((a, b) => b.t.amount - a.t.amount)[0];
  const fp = scored
    .filter((s) => s.t.label === "良性" && s.score >= 70)
    .sort((a, b) => b.t.amount - a.t.amount)[0];
  const edge = scored
    .filter((s) => s.score >= DEFAULT_RULES.threshold && s.score < 70)
    .sort((a, b) => Math.abs(a.score - 57) - Math.abs(b.score - 57))[0];
  const mk = (
    s: (typeof scored)[number] | undefined,
    kind: string,
  ): TraceInput | null =>
    s
      ? {
          id: s.t.id,
          title: `${s.t.id} · ${kind} ${fmtMoney(s.t.amount)}（命中日志样本）`,
          source: "规则治理命中日志",
          features: {
            amount: s.t.amount, hour: s.t.hour, newDevice: s.t.newDevice,
            remoteIp: s.t.remoteIp, merchantRisk: s.t.merchantRisk,
            graphScore: s.t.graphScore, fastInOut: s.t.fastInOut,
          },
          ipDistanceKm: s.t.ipDistanceKm,
          stayMinutes: s.t.stayMinutes,
          sharedDeviceCustomers: s.t.sharedDeviceCustomers,
          inferConf: s.t.inferConf,
          truthLabel: `${s.t.label}（${s.t.confirmSource} T+${s.t.confirmDelayDays ?? "—"}）`,
        }
      : null;
  return [
    mk(fn, "漏检真欺诈"),
    mk(fp, "误报良性"),
    mk(edge, "边界转人工"),
  ].filter((x): x is TraceInput => x !== null);
}

export const ALERT_TRACE_ID: Record<string, string> = {
  "AL-001": "T1",
  "AL-002": "T2",
  "AL-003": "AL-003-txn",
  "AL-004": "AL-004-txn",
  "AL-005": "T3",
  "AL-006": "AL-006-txn",
};

interface RuleEval {
  ruleId: string;
  name: string;
  condition: string;
  hit: boolean;
  points: number;
  featureText: string;
  distanceText: string;
  latencyMs: number;
  startMs: number;
  endMs: number;
  cumulative: number;
}

function evaluateTrace(input: TraceInput): {
  evals: RuleEval[];
  score: number;
  decision: "拦截" | "转人工" | "放行";
  totalMs: number;
  serialMs: number;
} {
  const f = input.features;
  const { score, hits } = scoreTxn(f, DEFAULT_RULES);
  const hitMap = new Map(hits.map((h) => [h.id, h.points]));
  const ingressMs = 5;
  const synthMs = 4;

  const detail = (ruleId: string): { featureText: string; distanceText: string } => {
    switch (ruleId) {
      case "R1": {
        const night = f.hour < DEFAULT_RULES.r1NightEnd;
        const amtOk = f.amount >= DEFAULT_RULES.r1Amount;
        return {
          featureText: `时段 ${String(f.hour).padStart(2, "0")}:00（夜间窗 0–${DEFAULT_RULES.r1NightEnd} 点）；金额 ${fmtMoney(f.amount)}（下限 ${fmtMoney(DEFAULT_RULES.r1Amount)}）`,
          distanceText: night && amtOk
            ? `双条件成立：金额超下限 ${fmtMoney(f.amount - DEFAULT_RULES.r1Amount)}`
            : !night && !amtOk
              ? `双条件均不成立：非夜间时段，且金额距下限差 ${fmtMoney(DEFAULT_RULES.r1Amount - f.amount)}`
              : !night
                ? `金额达标（超 ${fmtMoney(f.amount - DEFAULT_RULES.r1Amount)}），但时段 ${f.hour} 点不在夜间窗——差一个时段条件`
                : `夜间时段成立，但金额距下限差 ${fmtMoney(DEFAULT_RULES.r1Amount - f.amount)}——差金额条件`,
        };
      }
      case "R2":
        return {
          featureText: `新设备标记 ${f.newDevice ? "1（近90天未见）" : "0（常用设备）"}；IP异地距离 ≈${input.ipDistanceKm}km（阈值 500km）`,
          distanceText: f.newDevice && f.remoteIp
            ? `双条件成立：IP 距离超阈值 ${input.ipDistanceKm - 500}km`
            : f.newDevice
              ? `新设备成立，但 IP 距离 ${input.ipDistanceKm}km 距 500km 阈值差 ${500 - input.ipDistanceKm}km——单条件不计分（防换机误报）`
              : f.remoteIp
                ? `异地 IP 成立（超阈值 ${input.ipDistanceKm - 500}km），但为常用设备——单条件不计分（防出差误报）`
                : `双条件均不成立：常用设备且 IP 距离 ${input.ipDistanceKm}km（距阈值差 ${500 - input.ipDistanceKm}km）`,
        };
      case "R3": {
        const ratio = f.amount / 50000;
        const inBand = f.amount >= DEFAULT_RULES.r3Low && f.amount <= DEFAULT_RULES.r3High;
        return {
          featureText: `金额 ${fmtMoney(f.amount)}；贴近限额比 ${ratio.toFixed(2)}（疑似带 ${fmtMoney(DEFAULT_RULES.r3Low)}–${fmtMoney(DEFAULT_RULES.r3High)}，比 0.90–1.00）`,
          distanceText: inBand
            ? `落入贴近限额带：距带下限 ${fmtMoney(f.amount - DEFAULT_RULES.r3Low)}、距 5 万限额 ${fmtMoney(DEFAULT_RULES.r3High - f.amount)}`
            : f.amount < DEFAULT_RULES.r3Low
              ? `金额低于疑似带下限，差 ${fmtMoney(DEFAULT_RULES.r3Low - f.amount)} 才进入贴近限额带`
              : `金额高于疑似带上限 ${fmtMoney(f.amount - DEFAULT_RULES.r3High)}（超单笔限额口径，非拆分形态）`,
        };
      }
      case "R4":
        return {
          featureText: `收款方风险等级 ${f.merchantRisk}（起算等级「中」：高 +20 / 中 +10 / 低 0）`,
          distanceText:
            f.merchantRisk === "高"
              ? "高风险收款方，满分计分"
              : f.merchantRisk === "中"
                ? "中风险收款方，部分计分；升至高风险将多 +10 分"
                : "低风险收款方不计分；需升至中风险才开始计分（差一个等级）",
        };
      case "R5":
        return {
          featureText: `图关联度 ${f.graphScore}（达标线 ${DEFAULT_RULES.r5Graph}，40 起部分计分）；共享设备客户数 ${input.sharedDeviceCustomers}；推断边最高置信度 ${input.inferConf.toFixed(2)}`,
          distanceText:
            f.graphScore >= DEFAULT_RULES.r5Graph
              ? `超达标线 ${f.graphScore - DEFAULT_RULES.r5Graph} 分，满分计分`
              : f.graphScore >= 40
                ? `在部分计分区：距达标线 ${DEFAULT_RULES.r5Graph} 差 ${DEFAULT_RULES.r5Graph - f.graphScore} 分（达标将多 +10 分）`
                : `距部分计分起点 40 差 ${40 - f.graphScore} 分，图特征未触发`,
        };
      case "R6":
        return {
          featureText: `资金留存时长 ${input.stayMinutes >= 1440 ? `${Math.round(input.stayMinutes / 60)} 小时` : `${input.stayMinutes} 分钟`}（快进快出阈值 <120 分钟）`,
          distanceText: f.fastInOut
            ? `留存 ${input.stayMinutes} 分钟，低于阈值 ${120 - input.stayMinutes} 分钟——过桥式快进快出`
            : `留存远高于 120 分钟阈值，资金沉淀正常`,
        };
      default:
        return { featureText: "", distanceText: "" };
    }
  };

  let cumulative = 0;
  const evals: RuleEval[] = RULES.map((rule) => {
    const latencyMs =
      rule.features.reduce((s, ft) => s + (featureById(ft.featureId)?.latencyMs ?? 0), 0) + 1;
    const points = hitMap.get(rule.id) ?? 0;
    cumulative = Math.min(100, cumulative + points);
    const d = detail(rule.id);
    return {
      ruleId: rule.id,
      name: rule.name,
      condition: rule.condition,
      hit: points > 0,
      points,
      featureText: d.featureText,
      distanceText: d.distanceText,
      latencyMs,
      startMs: ingressMs,
      endMs: ingressMs + latencyMs,
      cumulative,
    };
  });
  const parallelMs = Math.max(...evals.map((e) => e.latencyMs));
  const serialMs = ingressMs + evals.reduce((s, e) => s + e.latencyMs, 0) + synthMs;
  return {
    evals,
    score,
    decision: score >= 70 ? "拦截" : score >= DEFAULT_RULES.threshold ? "转人工" : "放行",
    totalMs: ingressMs + parallelMs + synthMs,
    serialMs,
  };
}

const traceIdOf = (input: TraceInput) =>
  `trc-${input.id.toLowerCase()}-${(input.features.amount % 9973).toString(16).padStart(4, "0")}${input.features.hour.toString(16)}`;

export function TraceView({
  focus,
  dispositions,
  logAudit,
  onJumpGraph,
  onOpenAlerts,
}: {
  focus: TraceInput | null;
  dispositions: Map<string, DispositionRow>;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: (nodes: string[], edges: string[]) => void;
  onOpenAlerts: () => void;
}) {
  const presets = useMemo(() => [...TRACE_PRESETS, ...hitLogPresets()], []);
  const [selected, setSelected] = useState<TraceInput>(focus ?? TRACE_PRESETS[0] ?? presets[0]!);
  const loggedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (focus) setSelected(focus);
  }, [focus]);

  const trace = useMemo(() => evaluateTrace(selected), [selected]);
  const traceId = traceIdOf(selected);
  const alert = selected.alertId ? ALERTS.find((a) => a.id === selected.alertId) : undefined;
  const disposition = selected.alertId ? dispositions.get(selected.alertId) : undefined;

  // trace_id 贯穿审计：每笔交易首次打开追踪即留痕（同会话去重）
  useEffect(() => {
    if (loggedRef.current.has(traceId)) return;
    loggedRef.current.add(traceId);
    logAudit(
      "决策追踪",
      `打开交易规则追踪 ${traceId}（${selected.title}，来源：${selected.source}）：合成风险分 ${trace.score}，决策「${trace.decision}」，命中 ${trace.evals.filter((e) => e.hit).map((e) => e.ruleId).join("+") || "无"}，总延迟 ${trace.totalMs}ms/70ms。`,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [traceId]);

  const gateAction: AlertAction | null =
    trace.decision === "拦截" ? "冻结" : trace.decision === "转人工" ? "限额" : "放行";
  const budgetPct = Math.min(100, (trace.totalMs / 70) * 100);

  return (
    <div className="space-y-4">
      <Panel
        title="交易规则追踪（决策血缘）"
        extra={<span className="mono rounded-full border border-cyan-500/50 px-2 py-0.5 text-xs font-bold text-cyan-500">{traceId}</span>}
      >
        <p className="mb-3 text-sm leading-6 text-[var(--dim)]">
          一笔交易的完整决策 trace：六条规则按评估顺序逐条展示命中/未命中、当时特征值与离阈值距离、每条耗时（特征取数并行，取最慢一条计入总延迟）、
          风险分合成过程与处置闸门判定。未命中规则同样展示差多少——血缘要能回答「为什么没拦」和「为什么拦」两个问题。
          可从告警、实时交易流、图谱交易节点跳入；trace_id 写入审计日志贯穿全程。
        </p>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={selected.id === p.id && selected.title === p.title}
              onClick={() => setSelected(p)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                selected.id === p.id && selected.title === p.title
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] text-[var(--text)]"
              }`}
            >
              {p.title}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          当前交易来源：{selected.source}
          {selected.truthLabel && <> · 事后标签：{selected.truthLabel}</>}
          {alert && <> · 关联告警 {alert.id}（{alert.title}）</>}
        </p>
      </Panel>

      <div className="grid gap-3 sm:grid-cols-3">
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="text-sm font-bold text-[var(--dim)]">合成风险分 → 决策</h3>
          <p className="mt-1 flex items-end gap-2">
            <span className="mono text-4xl font-bold text-[var(--text)]">{trace.score}</span>
            <Badge tone={trace.decision === "拦截" ? "red" : trace.decision === "转人工" ? "amber" : "green"}>
              {trace.decision}
            </Badge>
          </p>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
            拦截线 {DEFAULT_RULES.threshold}（转人工）/ 70（拦截），PoC 建议值；
            命中 {trace.evals.filter((e) => e.hit).length}/6 条规则，未命中 {trace.evals.filter((e) => !e.hit).length} 条（下方逐条说明差多少）。
          </p>
        </section>
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="flex items-center gap-1 text-sm font-bold text-[var(--dim)]">
            <Timer size={14} /> 总延迟预算占用
          </h3>
          <p className="mono mt-1 text-4xl font-bold text-[var(--text)]">
            {trace.totalMs}<span className="text-lg text-[var(--dim)]"> / 70ms</span>
          </p>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div className={`h-full ${trace.totalMs <= 70 ? "bg-emerald-500" : "bg-red-500"}`} style={{ width: `${budgetPct}%` }} />
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
            接入标准化 5ms + 特征取数并行取最慢 + 决策合成 4ms。若六条规则串行取数需 {trace.serialMs}ms 将超预算——
            并行取数是 70ms 预算内的必要设计，超预算自动降级规则-only。
          </p>
        </section>
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="flex items-center gap-1 text-sm font-bold text-[var(--dim)]">
            <Ticket size={14} /> 处置与闸门判定
          </h3>
          <p className="mt-1 text-sm leading-6 text-[var(--text)]">
            建议处置「<b>{gateAction}</b>」· 闸门：
            <b className={ACTION_GATE[gateAction] === "人工确认" ? "text-amber-500" : "text-emerald-500"}>
              {ACTION_GATE[gateAction]}
            </b>
            {ACTION_GATE[gateAction] === "人工确认" && "（签发审批票据，10 分钟过期不执行）"}
          </p>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
            {disposition
              ? `关联告警 ${selected.alertId} 已处置为「${disposition.action}」（${disposition.gate}${disposition.ticketId ? `，票据 ${disposition.ticketId}` : ""}，角色「${disposition.role}」），trace 与处置记录以 ${traceId} / 告警号双向可查。`
              : alert
                ? `关联告警 ${alert.id} 尚未处置（推荐「${alert.recommend}」：${alert.recommendWhy}）`
                : "无关联告警（命中日志样本或交易流跳入），处置判定为策略口径演示。"}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {selected.graphNodes && (
              <button
                type="button"
                onClick={() => onJumpGraph(selected.graphNodes ?? [], selected.graphEdges ?? [])}
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
              >
                图谱定位 <ArrowRight size={14} />
              </button>
            )}
            {alert && (
              <button
                type="button"
                onClick={onOpenAlerts}
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
              >
                去告警处置 <ArrowRight size={14} />
              </button>
            )}
          </div>
        </section>
      </div>

      <Panel title={`Trace 瀑布：逐条规则评估（${traceId}）`}>
        <div className="mb-3 flex items-center gap-2 text-xs text-[var(--dim)]">
          <span className="mono">0ms</span>
          <div className="relative h-px flex-1 bg-[var(--border)]">
            <span className="absolute -top-1 h-2 w-px bg-[var(--dim)]" style={{ left: `${(5 / 70) * 100}%` }} />
            <span className="absolute -top-1 h-2 w-px bg-red-500" style={{ left: "100%" }} />
          </div>
          <span className="mono">70ms 预算线</span>
        </div>
        <ol className="space-y-2">
          <li className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] p-2.5 text-sm">
            <ListTree size={15} className="text-[var(--dim)]" />
            <span className="font-semibold text-[var(--text)]">接入与标准化</span>
            <span className="text-xs text-[var(--dim)]">五系统字段对齐、实体 ID 解析</span>
            <span className="mono ml-auto text-xs text-[var(--dim)]">0–5ms</span>
          </li>
          {trace.evals.map((e, i) => (
            <li
              key={e.ruleId}
              className={`rounded-lg border p-3 ${e.hit ? "border-amber-500/50" : "border-[var(--border)] opacity-80"}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="mono text-xs text-[var(--dim)]">#{i + 1}</span>
                {e.hit ? (
                  <ShieldAlert size={16} className="text-amber-500" />
                ) : (
                  <ShieldCheck size={16} className="text-emerald-500" />
                )}
                <span className="font-bold text-[var(--text)]">
                  {e.ruleId} {e.name}
                </span>
                <Badge tone={e.hit ? "amber" : "gray"}>{e.hit ? `命中 +${e.points}` : "未命中 +0"}</Badge>
                <span className="text-xs text-[var(--dim)]">条件：{e.condition}</span>
                <span className="mono ml-auto text-xs text-[var(--dim)]">
                  {e.startMs}–{e.endMs}ms · 耗时 {e.latencyMs}ms
                </span>
              </div>
              {/* 耗时瀑布条（相对 70ms 预算） */}
              <div className="relative mt-2 h-2 rounded-full bg-[var(--surface-2)]" role="img" aria-label={`${e.ruleId} 耗时 ${e.latencyMs}ms`}>
                <div
                  className={`absolute h-full rounded-full ${e.hit ? "bg-amber-500" : "bg-slate-400"}`}
                  style={{ left: `${(e.startMs / 70) * 100}%`, width: `${Math.max(1.5, (e.latencyMs / 70) * 100)}%` }}
                />
              </div>
              <p className="mt-2 text-sm leading-6 text-[var(--text)]">
                <span className="font-bold text-[var(--dim)]">当时特征值：</span>
                {e.featureText}
              </p>
              <p className="flex items-start gap-1.5 text-sm leading-6 text-[var(--dim)]">
                {e.hit ? (
                  <CheckCircle2 size={15} className="mt-1 shrink-0 text-amber-500" />
                ) : (
                  <XCircle size={15} className="mt-1 shrink-0 text-[var(--dim)]" />
                )}
                <span>
                  <b className="text-[var(--text)]">离阈值距离：</b>
                  {e.distanceText}
                  <span className="mono ml-2 text-xs">
                    累计风险分 {e.cumulative}
                    {e.cumulative >= 70 ? "（已达拦截档）" : e.cumulative >= DEFAULT_RULES.threshold ? "（已过拦截线）" : ""}
                  </span>
                </span>
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                使用特征：
                {(ruleById(e.ruleId)?.features ?? [])
                  .map((ft) => `${featureById(ft.featureId)?.name ?? ft.featureId}（${featureById(ft.featureId)?.latencyMs ?? "—"}ms）`)
                  .join("、")}
                {" "}+ 判定 1ms = {e.latencyMs}ms（样例测量值）
              </p>
            </li>
          ))}
          <li className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] p-2.5 text-sm">
            <ListTree size={15} className="text-[var(--dim)]" />
            <span className="font-semibold text-[var(--text)]">风险分合成与决策</span>
            <span className="text-xs text-[var(--dim)]">
              {trace.evals.filter((e) => e.hit).map((e) => `${e.ruleId}+${e.points}`).join(" ") || "无命中"} = {trace.score} 分 → {trace.decision}
              （拦截线 {DEFAULT_RULES.threshold} / 拦截档 70）
            </span>
            <span className="mono ml-auto text-xs text-[var(--dim)]">
              {trace.totalMs - 4}–{trace.totalMs}ms · 总计 {trace.totalMs}ms
            </span>
          </li>
        </ol>
        <p className="mt-3 text-xs leading-5 text-[var(--dim)]">
          血缘说明：特征值快照与命中边属性同源（规则→命中→交易边带命中时间/特征值快照/处置动作），事后复盘以 {traceId} 串联
          告警、处置票据与审计日志；未命中规则的阈值距离用于回答「差多少没拦」并指导阈值标定（见影子模式对账）。
        </p>
      </Panel>
    </div>
  );
}

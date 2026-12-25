import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  StepForward,
  Terminal,
} from "lucide-react";
import { Graph } from "./Graph";
import { Badge, Panel } from "./views";
import {
  EDGES,
  NODES,
  NODE_TYPE_LABEL,
  nodeById,
  type GEdge,
  type GNode,
  type Role,
} from "./data";
import {
  ALL_EDGES,
  ALL_NODES,
  DEFAULT_RULES,
  LIFECYCLE_GATE,
  LIFECYCLE_NEXT,
  LIFECYCLE_RULES,
  LIFECYCLE_STATES,
  RULES,
  decisionOf,
  featureById,
  fmtPct,
  snapshotFor,
  featureGraphHighlight,
  fmtMoney,
  ruleById,
  ruleGraphHighlight,
  scenarioMetaById,
  scoreTxn,
  type JumpGraphFn,
  type LifecycleState,
  type RuleConfig,
  type RuleHit,
  type TxnFeatures,
} from "./governance";

import type { TraceInput } from "./trace";
import {
  caliberText,
  confusion,
  effectiveTxns,
  isCanonMatured,
  maturedSample,
  type LabelOverrides,
} from "./metrics";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

export { DEFAULT_RULES, scoreTxn };
export type { RuleConfig, RuleHit, TxnFeatures };

// 本文件五项均为真算：交易流逐笔过规则引擎、Louvain 社区发现、
// 风险路径枚举排序、规则在标注样例集上回测、类 Cypher 解析执行。
// 数据全部为脱敏构造样例，阈值为 PoC 建议值。

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 1. 实时交易流 ----------

interface StreamTemplate {
  time: string;
  hour: number;
  customerId?: string;
  payerId?: string;
  payerLabel: string;
  payeeId?: string;
  payeeLabel: string;
  amount: number;
  channel: string;
  newDevice: boolean;
  remoteIp: boolean;
  merchantRisk: "低" | "中" | "高";
  graphScore: number;
  fastInOut: boolean;
}

// 一天剧本：白天良性为主，夜间团伙资金归集升级；循环播放时金额 ±8% 抖动。
const STREAM_SCRIPT: StreamTemplate[] = [
  { time: "08:02", hour: 8, customerId: "C4", payerId: "A5", payerLabel: "陈* 借记卡", payeeId: "M2", payeeLabel: "住房贷款扣款", amount: 6800, channel: "自动扣款", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 10, fastInOut: false },
  { time: "08:47", hour: 8, customerId: "C5", payerId: "A6", payerLabel: "刘* 借记卡", payeeLabel: "超市消费", amount: 326, channel: "扫码支付", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 8, fastInOut: false },
  { time: "10:15", hour: 10, customerId: "C3", payerId: "A3", payerLabel: "王* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 18600, channel: "手机银行", newDevice: false, remoteIp: false, merchantRisk: "中", graphScore: 62, fastInOut: true },
  { time: "12:30", hour: 12, customerId: "C4", payerId: "A5", payerLabel: "陈* 借记卡", payeeId: "A6", payeeLabel: "刘* 借记卡（家庭转账）", amount: 2000, channel: "手机银行", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 12, fastInOut: false },
  { time: "14:05", hour: 14, customerId: "C2", payerId: "A2", payerLabel: "李* 借记卡", payeeId: "M1", payeeLabel: "虚拟商品商户", amount: 9800, channel: "手机银行（新设备）", newDevice: true, remoteIp: false, merchantRisk: "高", graphScore: 71, fastInOut: false },
  { time: "15:22", hour: 15, customerId: "C5", payerId: "A6", payerLabel: "刘* 借记卡", payeeLabel: "水电缴费", amount: 412, channel: "自动扣款", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 7, fastInOut: false },
  { time: "17:40", hour: 17, customerId: "C1", payerId: "A1", payerLabel: "张* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 29000, channel: "手机银行（异地 IP）", newDevice: false, remoteIp: true, merchantRisk: "中", graphScore: 80, fastInOut: false },
  { time: "19:15", hour: 19, customerId: "C4", payerId: "A5", payerLabel: "陈* 借记卡", payeeLabel: "餐饮消费", amount: 268, channel: "扫码支付", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 9, fastInOut: false },
  { time: "21:03", hour: 21, customerId: "C3", payerId: "A3", payerLabel: "王* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 31500, channel: "手机银行（异地 IP）", newDevice: false, remoteIp: true, merchantRisk: "中", graphScore: 66, fastInOut: true },
  { time: "22:48", hour: 22, customerId: "C2", payerId: "A2", payerLabel: "李* 借记卡", payeeId: "M1", payeeLabel: "虚拟商品商户", amount: 19900, channel: "手机银行（新设备+异地 IP）", newDevice: true, remoteIp: true, merchantRisk: "高", graphScore: 74, fastInOut: false },
  { time: "23:37", hour: 23, customerId: "C1", payerId: "A1", payerLabel: "张* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 44000, channel: "手机银行（新设备）", newDevice: true, remoteIp: false, merchantRisk: "中", graphScore: 84, fastInOut: false },
  { time: "00:52", hour: 0, customerId: "C3", payerId: "A3", payerLabel: "王* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 27800, channel: "手机银行（新设备+异地 IP）", newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 70, fastInOut: true },
  { time: "01:26", hour: 1, customerId: "C2", payerId: "A2", payerLabel: "李* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 46500, channel: "手机银行（新设备+异地 IP）", newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 85, fastInOut: false },
  { time: "02:10", hour: 2, customerId: "C5", payerId: "A6", payerLabel: "刘* 借记卡", payeeLabel: "视频会员续费", amount: 25, channel: "自动扣款", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 9, fastInOut: false },
  { time: "03:12", hour: 3, customerId: "C1", payerId: "A1", payerLabel: "张* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 48000, channel: "手机银行（新设备+异地 IP）", newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 92, fastInOut: false },
  { time: "03:26", hour: 3, customerId: "C2", payerId: "A2", payerLabel: "李* 借记卡", payeeId: "A4", payeeLabel: "归集账户", amount: 49500, channel: "手机银行（新设备+异地 IP）", newDevice: true, remoteIp: true, merchantRisk: "中", graphScore: 89, fastInOut: false },
  { time: "03:41", hour: 3, payerId: "A4", payerLabel: "归集账户", payeeId: "M1", payeeLabel: "虚拟商品商户", amount: 96000, channel: "手机银行", newDevice: false, remoteIp: false, merchantRisk: "高", graphScore: 90, fastInOut: true },
  { time: "07:30", hour: 7, payerLabel: "单位工资户", payeeId: "A5", payeeLabel: "陈* 借记卡（工资入账）", amount: 28500, channel: "代发工资", newDevice: false, remoteIp: false, merchantRisk: "低", graphScore: 6, fastInOut: false },
];

interface StreamEvent extends StreamTemplate {
  seq: number;
  day: number;
  amount: number;
  score: number;
  hits: RuleHit[];
  level: "高" | "中" | null;
  decision: "拦截" | "转人工" | "放行";
}

function makeStreamEvent(seq: number): StreamEvent {
  const tpl = STREAM_SCRIPT[seq % STREAM_SCRIPT.length] ?? STREAM_SCRIPT[0]!;
  const day = Math.floor(seq / STREAM_SCRIPT.length) + 1;
  const rnd = mulberry32(1000 + seq);
  const amount = Math.max(10, Math.round((tpl.amount * (0.92 + rnd() * 0.16)) / 10) * 10);
  const { score, hits } = scoreTxn(
    { amount, hour: tpl.hour, newDevice: tpl.newDevice, remoteIp: tpl.remoteIp, merchantRisk: tpl.merchantRisk, graphScore: tpl.graphScore, fastInOut: tpl.fastInOut },
    DEFAULT_RULES,
  );
  return {
    ...tpl,
    seq,
    day,
    amount,
    score,
    hits,
    level: score >= 70 ? "高" : score >= 40 ? "中" : null,
    decision: score >= 70 ? "拦截" : score >= 40 ? "转人工" : "放行",
  };
}

const STREAM_OFFSETS = [-58, 0, 58, -92, 92];

export function StreamView({
  logAudit,
  onOpenTrace,
}: {
  role: Role;
  logAudit: (kind: string, detail: string) => void;
  onOpenTrace?: (input: TraceInput) => void;
}) {
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [focusSeq, setFocusSeq] = useState<number | null>(null);
  const [bannerSeq, setBannerSeq] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const countRef = useRef(0);
  const logRef = useRef(logAudit);
  logRef.current = logAudit;

  const advance = () => {
    const ev = makeStreamEvent(countRef.current);
    countRef.current += 1;
    setTotal(countRef.current);
    setEvents((prev) => [ev, ...prev].slice(0, 60));
    if (ev.level === "高") {
      setBannerSeq(ev.seq);
      logRef.current(
        "实时流",
        `实时交易流命中高风险：${ev.payerLabel} ${fmtMoney(ev.amount)} → ${ev.payeeLabel}，风险分 ${ev.score}（${ev.hits.map((h) => h.id).join("+")}），决策拦截并弹告警。`,
      );
    }
  };
  const advanceRef = useRef(advance);
  advanceRef.current = advance;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => advanceRef.current(), 1500 / speed);
    return () => clearInterval(t);
  }, [playing, speed]);

  const reset = () => {
    countRef.current = 0;
    setTotal(0);
    setEvents([]);
    setFocusSeq(null);
    setBannerSeq(null);
    logAudit("实时流", "实时交易流已重置，回到剧本起点。");
  };

  const alerts = events.filter((e) => e.level !== null);
  const highCount = alerts.filter((e) => e.level === "高").length;
  const intercepted = events.filter((e) => e.decision === "拦截").reduce((s, e) => s + e.amount, 0);
  const focus = events.find((e) => e.seq === focusSeq) ?? events[0];
  const banner = events.find((e) => e.seq === bannerSeq && e.level === "高");

  // 图谱动态注入：最近 5 笔交易节点 + 聚焦的那一笔
  const shownEvents = useMemo(() => {
    const map = new Map<number, StreamEvent>();
    for (const e of events.slice(0, 5)) map.set(e.seq, e);
    if (focus) map.set(focus.seq, focus);
    return [...map.values()];
  }, [events, focus]);

  const extraNodes: GNode[] = shownEvents.map((e, i) => {
    const anchor = nodeById(e.payerId ?? e.payeeId ?? "A4") ?? NODES[0]!;
    const dy = STREAM_OFFSETS[i % STREAM_OFFSETS.length] ?? 0;
    return {
      id: `ST-${e.seq}`,
      type: "txn",
      label: fmtMoney(e.amount),
      sub: `第${e.day}天 ${e.time}${e.level ? ` · ${e.level}风险` : ""}`,
      x: Math.min(1010, anchor.x + 92),
      y: Math.max(70, Math.min(535, anchor.y + dy)),
      risk: e.score,
      cluster: anchor.cluster,
      fields: [],
    };
  });
  const extraEdges: GEdge[] = shownEvents.flatMap((e) => {
    const list: GEdge[] = [];
    if (e.payerId) list.push({ id: `se-${e.seq}-a`, from: e.payerId, to: `ST-${e.seq}`, label: "发起", kind: "fact" });
    if (e.payeeId) list.push({ id: `se-${e.seq}-b`, from: `ST-${e.seq}`, to: e.payeeId, label: "转账至", kind: "fact" });
    return list;
  });

  const highlightNodes = new Set<string>();
  const highlightEdges = new Set<string>();
  const pulseNodes = new Set<string>();
  if (focus) {
    highlightNodes.add(`ST-${focus.seq}`);
    pulseNodes.add(`ST-${focus.seq}`);
    for (const id of [focus.customerId, focus.payerId, focus.payeeId]) {
      if (id) {
        highlightNodes.add(id);
        pulseNodes.add(id);
      }
    }
    highlightEdges.add(`se-${focus.seq}-a`);
    highlightEdges.add(`se-${focus.seq}-b`);
    for (const edge of EDGES) {
      if (highlightNodes.has(edge.from) && highlightNodes.has(edge.to)) highlightEdges.add(edge.id);
    }
  }

  const stats: [string, string][] = [
    ["已处理", `${total} 笔`],
    ["告警", `${alerts.length} 条（高 ${highCount}）`],
    ["拦截金额", fmtMoney(intercepted)],
    ["模拟时钟", focus ? `第${focus.day}天 ${focus.time}` : "—"],
  ];

  return (
    <div className="space-y-4">
      <Panel
        title="实时交易流（逐笔过规则引擎）"
        extra={<Badge tone={playing ? "green" : "gray"}>{playing ? "● 播放中" : "已暂停"}</Badge>}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setPlaying(!playing);
              logAudit("实时流", playing ? "实时交易流已暂停。" : "实时交易流已继续播放。");
            }}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
          >
            {playing ? <Pause size={15} /> : <Play size={15} />} {playing ? "暂停" : "播放"}
          </button>
          <button
            type="button"
            onClick={() => {
              setPlaying(false);
              advance();
            }}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 font-semibold text-[var(--text)]"
          >
            <StepForward size={15} /> 单步一笔
          </button>
          <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="播放速度">
            {[0.5, 1, 2, 4].map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={speed === s}
                onClick={() => setSpeed(s)}
                className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${speed === s ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
              >
                {s}×
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={reset}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 font-semibold text-[var(--text)]"
          >
            <RotateCcw size={15} /> 重置
          </button>
          <div className="ml-auto flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--dim)]">
            {stats.map(([k, v]) => (
              <span key={k}>
                {k} <b className="mono text-[var(--text)]">{v}</b>
              </span>
            ))}
          </div>
        </div>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          脱敏构造剧本：白天良性交易为主，夜间团伙资金归集升级。每笔交易实时过与规则实验室相同的规则引擎（默认参数），风险分 ≥70 拦截并弹高告警，40–70 转人工；图谱同步注入交易节点并脉冲高亮涉及实体。剧本循环时金额 ±8% 抖动。
        </p>
      </Panel>

      {banner && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-red-500/60 bg-red-500/10 p-3" role="alert">
          <ShieldAlert className="shrink-0 text-red-500" size={22} />
          <p className="min-w-0 flex-1 text-sm leading-6 text-[var(--text)]">
            <b className="text-red-500">高风险告警当场弹出</b> · 第{banner.day}天 {banner.time} {banner.payerLabel}{" "}
            {fmtMoney(banner.amount)} → {banner.payeeLabel}，风险分 {banner.score}，命中{" "}
            {banner.hits.map((h) => `${h.id} ${h.name}`).join("；")}。已拦截。
          </p>
          <button
            type="button"
            onClick={() => {
              setFocusSeq(banner.seq);
              setBannerSeq(null);
            }}
            className="rounded-lg bg-red-500 px-3 py-1.5 text-sm font-semibold text-white"
          >
            在图谱定位
          </button>
          <button
            type="button"
            onClick={() => setBannerSeq(null)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            知道了
          </button>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[1fr_370px]">
        <Graph
          selectedId={selectedId}
          onSelect={setSelectedId}
          highlightNodes={highlightNodes}
          highlightEdges={highlightEdges}
          showFact
          showInfer
          cluster="all"
          extraNodes={extraNodes}
          extraEdges={extraEdges}
          pulseNodes={pulseNodes}
          heightClass="h-[430px] sm:h-[520px]"
        />
        <div className="space-y-4">
          <Panel title={`告警队列（${alerts.length}）`}>
            {alerts.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">暂无告警。交易继续流入，命中规则当场入队。</p>
            ) : (
              <ul className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {alerts.map((e) => (
                  <li key={e.seq}>
                    <button
                      type="button"
                      aria-pressed={focus?.seq === e.seq}
                      onClick={() => setFocusSeq(e.seq)}
                      className={`w-full rounded-lg border p-2.5 text-left ${focus?.seq === e.seq ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
                    >
                      <span className="flex items-center gap-2">
                        <Badge tone={e.level === "高" ? "red" : "amber"}>{e.level}风险 · {e.decision}</Badge>
                        <span className="mono text-xs text-[var(--dim)]">第{e.day}天 {e.time}</span>
                        <span className="mono ml-auto font-bold text-[var(--text)]">{e.score} 分</span>
                      </span>
                      <span className="mt-1 block text-sm font-semibold text-[var(--text)]">
                        {e.payerLabel} {fmtMoney(e.amount)} → {e.payeeLabel}
                      </span>
                      <span className="mt-0.5 block text-xs text-[var(--dim)]">
                        命中 {e.hits.map((h) => h.id).join(" + ") || "—"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="交易流水（最新在上）">
            {events.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">等待第一笔交易流入…</p>
            ) : (
              <ul className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                {events.map((e) => (
                  <li key={e.seq}>
                    <button
                      type="button"
                      aria-pressed={focus?.seq === e.seq}
                      onClick={() => setFocusSeq(e.seq)}
                      className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm ${focus?.seq === e.seq ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
                    >
                      <span className="mono shrink-0 text-xs text-[var(--dim)]">{e.time}</span>
                      <span className="min-w-0 flex-1 truncate text-[var(--text)]">
                        {e.payerLabel} → {e.payeeLabel}
                      </span>
                      <span className="mono shrink-0 font-semibold text-[var(--text)]">{fmtMoney(e.amount)}</span>
                      <Badge tone={e.decision === "拦截" ? "red" : e.decision === "转人工" ? "amber" : "green"}>
                        {e.decision} {e.score}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {focus && (
              <div className="mt-3 rounded-lg bg-[var(--surface-2)] p-2.5 text-xs leading-5 text-[var(--dim)]">
                <p>
                  当前定位：第{focus.day}天 {focus.time} · {focus.channel} · 图特征 {focus.graphScore} ·{" "}
                  {focus.hits.length ? `命中 ${focus.hits.map((h) => `${h.id}（+${h.points}）`).join("、")}` : "无规则命中"} · 决策 {focus.decision}
                </p>
                {onOpenTrace && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenTrace({
                        id: `ST-${focus.seq}`,
                        title: `交易流第${focus.day}天 ${focus.time} · ${focus.payerLabel} ${fmtMoney(focus.amount)} → ${focus.payeeLabel}`,
                        source: "实时交易流跳入",
                        features: {
                          amount: focus.amount, hour: focus.hour, newDevice: focus.newDevice,
                          remoteIp: focus.remoteIp, merchantRisk: focus.merchantRisk,
                          graphScore: focus.graphScore, fastInOut: focus.fastInOut,
                        },
                        ipDistanceKm: focus.remoteIp ? 820 : 40,
                        stayMinutes: focus.fastInOut ? 74 : 2880,
                        sharedDeviceCustomers: focus.graphScore >= 70 ? 3 : focus.graphScore >= 40 ? 2 : 1,
                        inferConf: Math.round((focus.graphScore / 100) * 0.95 * 100) / 100,
                        graphNodes: [focus.payerId, focus.payeeId].filter((x): x is string => Boolean(x)),
                        graphEdges: [],
                      })
                    }
                    className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                  >
                    决策追踪 trace（逐条规则血缘）
                  </button>
                )}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

// ---------- 2. 团伙社区发现（Louvain 真算） ----------

type WeightMode = "conf" | "equal" | "fact";

function louvain(gamma: number, mode: WeightMode): { assign: Map<string, number>; modularity: number } {
  const ids = NODES.map((n) => n.id);
  const baseAdj = new Map<string, Map<string, number>>(ids.map((id) => [id, new Map()]));
  const addEdge = (a: string, b: string, w: number) => {
    baseAdj.get(a)?.set(b, (baseAdj.get(a)?.get(b) ?? 0) + w);
    baseAdj.get(b)?.set(a, (baseAdj.get(b)?.get(a) ?? 0) + w);
  };
  for (const e of EDGES) {
    if (e.kind === "fact") addEdge(e.from, e.to, 1);
    else if (mode === "equal") addEdge(e.from, e.to, 1);
    else if (mode === "conf") addEdge(e.from, e.to, (e.conf ?? 0.5) * 1.5);
  }

  // 多层 Louvain：局部移动 -> 社区聚合为超节点 -> 在超节点图上重复，直至不再合并。
  interface Level {
    nodes: string[];
    adj: Map<string, Map<string, number>>;
    selfLoop: Map<string, number>;
  }
  const localMoving = (level: Level): Map<string, number> => {
    const degree = new Map(
      level.nodes.map((id) => [
        id,
        [...(level.adj.get(id)?.values() ?? [])].reduce((sum, w) => sum + w, 0) + 2 * (level.selfLoop.get(id) ?? 0),
      ]),
    );
    const m2 = [...degree.values()].reduce((sum, d) => sum + d, 0);
    const comm = new Map(level.nodes.map((id, i) => [id, i]));
    const commTot = new Map(level.nodes.map((id, i) => [i, degree.get(id) ?? 0]));
    for (let pass = 0; pass < 100; pass++) {
      let moved = false;
      for (const id of level.nodes) {
        const ki = degree.get(id) ?? 0;
        const current = comm.get(id) ?? 0;
        commTot.set(current, (commTot.get(current) ?? 0) - ki);
        const kin = new Map<number, number>();
        for (const [nb, w] of level.adj.get(id) ?? []) {
          const c = comm.get(nb) ?? 0;
          kin.set(c, (kin.get(c) ?? 0) + w);
        }
        const gain = (c: number) => (kin.get(c) ?? 0) - (gamma * ki * (commTot.get(c) ?? 0)) / m2;
        let best = current;
        let bestGain = gain(current);
        for (const c of [...kin.keys()].sort((a, b) => a - b)) {
          const g = gain(c);
          if (g > bestGain + 1e-9) {
            bestGain = g;
            best = c;
          }
        }
        comm.set(id, best);
        commTot.set(best, (commTot.get(best) ?? 0) + ki);
        if (best !== current) moved = true;
      }
      if (!moved) break;
    }
    return comm;
  };

  let level: Level = { nodes: ids, adj: baseAdj, selfLoop: new Map(ids.map((id) => [id, 0])) };
  // 原始实体 -> 当前层超节点 id
  let membership = new Map(ids.map((id) => [id, id]));
  let finalComm = new Map<string, number>();
  for (let depth = 0; depth < 10; depth++) {
    const comm = localMoving(level);
    finalComm = comm;
    const commIds = [...new Set(comm.values())];
    if (commIds.length === level.nodes.length || commIds.length <= 1) break;
    // 聚合：社区成为下一层超节点
    const nextAdj = new Map<string, Map<string, number>>(commIds.map((c) => [String(c), new Map()]));
    const nextSelf = new Map<string, number>(commIds.map((c) => [String(c), 0]));
    for (const id of level.nodes) {
      const c = String(comm.get(id) ?? 0);
      nextSelf.set(c, (nextSelf.get(c) ?? 0) + (level.selfLoop.get(id) ?? 0));
      for (const [nb, w] of level.adj.get(id) ?? []) {
        const cn = String(comm.get(nb) ?? 0);
        if (cn === c) {
          if (id < nb) nextSelf.set(c, (nextSelf.get(c) ?? 0) + w);
        } else {
          nextAdj.get(c)?.set(cn, (nextAdj.get(c)?.get(cn) ?? 0) + w);
        }
      }
    }
    membership = new Map(ids.map((id) => [id, String(comm.get(membership.get(id) ?? id) ?? 0)]));
    level = { nodes: commIds.map(String), adj: nextAdj, selfLoop: nextSelf };
  }
  const assign = new Map(ids.map((id) => [id, finalComm.get(membership.get(id) ?? id) ?? 0]));

  // 模块度 Q（原始图，带分辨率 gamma）
  const degree = new Map(ids.map((id) => [id, [...(baseAdj.get(id)?.values() ?? [])].reduce((sum, w) => sum + w, 0)]));
  const m2 = [...degree.values()].reduce((sum, d) => sum + d, 0);
  const m = m2 / 2;
  let q = 0;
  const byComm = new Map<number, string[]>();
  for (const id of ids) {
    const c = assign.get(id) ?? 0;
    byComm.set(c, [...(byComm.get(c) ?? []), id]);
  }
  for (const members of byComm.values()) {
    const set = new Set(members);
    let internal = 0;
    let tot = 0;
    for (const id of members) {
      tot += degree.get(id) ?? 0;
      for (const [nb, w] of baseAdj.get(id) ?? []) if (set.has(nb)) internal += w;
    }
    internal /= 2;
    q += internal / m - gamma * (tot / m2) ** 2;
  }
  return { assign, modularity: q };
}

const COMMUNITY_PALETTE = ["#f87171", "#34d399", "#38bdf8", "#fbbf24", "#a78bfa", "#fb923c", "#e879f9", "#2dd4bf", "#f472b6", "#a3e635"];

export function CommunityView({ logAudit }: { logAudit: (kind: string, detail: string) => void }) {
  const [gamma, setGamma] = useState(1);
  const [mode, setMode] = useState<WeightMode>("conf");
  const [focusComm, setFocusComm] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { assign, modularity } = useMemo(() => louvain(gamma, mode), [gamma, mode]);

  const communities = useMemo(() => {
    const groups = new Map<number, GNode[]>();
    for (const n of NODES) {
      const c = assign.get(n.id) ?? 0;
      groups.set(c, [...(groups.get(c) ?? []), n]);
    }
    return [...groups.entries()]
      .map(([id, members]) => {
        const avgRisk = members.reduce((s, n) => s + n.risk, 0) / members.length;
        const memberSet = new Set(members.map((n) => n.id));
        const internalEdges = EDGES.filter((e) => memberSet.has(e.from) && memberSet.has(e.to));
        const customers = members.filter((n) => n.type === "customer");
        const infra = members.filter((n) => n.type === "device" || n.type === "phone" || n.type === "ip");
        const verdict =
          avgRisk >= 55 && customers.length >= 2
            ? "疑似团伙社区"
            : avgRisk >= 55
              ? "高风险小簇"
              : avgRisk <= 30
                ? "良性社区"
                : "混合社区";
        return { id, members, avgRisk, internalEdges, customers, infra, verdict };
      })
      .sort((a, b) => b.avgRisk + b.customers.length * 10 - (a.avgRisk + a.customers.length * 10));
  }, [assign]);

  const colorOf = new Map(communities.map((c, i) => [c.id, COMMUNITY_PALETTE[i % COMMUNITY_PALETTE.length] ?? "#94a3b8"]));
  const communityColors: Record<string, string> = {};
  for (const n of NODES) communityColors[n.id] = colorOf.get(assign.get(n.id) ?? 0) ?? "#94a3b8";

  const focus = communities.find((c) => c.id === focusComm);
  const highlightNodes = new Set(focus ? focus.members.map((n) => n.id) : []);
  const highlightEdges = new Set(focus ? focus.internalEdges.map((e) => e.id) : []);

  return (
    <div className="space-y-4">
      <Panel title="团伙社区发现（Louvain 聚类真算）">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <label className="flex min-w-56 flex-1 items-center gap-3 text-sm text-[var(--dim)]">
            分辨率 γ <span className="mono font-bold text-[var(--text)]">{gamma.toFixed(1)}</span>
            <input
              type="range"
              min={0.2}
              max={2.5}
              step={0.1}
              value={gamma}
              aria-label="Louvain 分辨率"
              onChange={(e) => {
                setGamma(Number(e.target.value));
                setFocusComm(null);
              }}
              className="flex-1 accent-cyan-500"
            />
          </label>
          <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="边权重口径">
            {(
              [
                ["conf", "推断边按置信度加权"],
                ["equal", "所有边等权"],
                ["fact", "仅事实边"],
              ] as [WeightMode, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => {
                  setMode(key);
                  setFocusComm(null);
                }}
                className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${mode === key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex gap-4 text-sm text-[var(--dim)]">
            <span>社区数 <b className="mono text-[var(--text)]">{communities.length}</b></span>
            <span>模块度 Q <b className="mono text-[var(--text)]">{modularity.toFixed(3)}</b></span>
          </div>
        </div>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          聚类仅在业务侧实体上跑（治理侧规则/特征/场景/标签不参与团伙聚类）。多层 Louvain 真算：局部移动迁入模块度增益最大的社区，再把社区聚合为超节点重复，直至不再合并。γ 越大社区越碎、越小越合并——拖动滑杆看团伙子图何时被拆开、家庭子图何时被吞并。颜色按社区平均风险排序（红=最高风险社区）。点社区卡片在图上圈出成员。
        </p>
        <button
          type="button"
          onClick={() =>
            logAudit(
              "社区",
              `社区发现（γ=${gamma.toFixed(1)}，${mode === "conf" ? "推断边置信度加权" : mode === "equal" ? "等权" : "仅事实边"}）：${communities.length} 个社区，模块度 Q=${modularity.toFixed(3)}，最高风险社区平均风险 ${communities[0]?.avgRisk.toFixed(0) ?? "—"}（${communities[0]?.verdict ?? ""}）。`,
            )
          }
          className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
        >
          记录本次聚类到审计日志
        </button>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[1fr_370px]">
        <Graph
          selectedId={selectedId}
          onSelect={setSelectedId}
          highlightNodes={highlightNodes}
          highlightEdges={highlightEdges}
          showFact
          showInfer
          cluster="all"
          communityColors={communityColors}
          heightClass="h-[430px] sm:h-[520px]"
        />
        <Panel title={`社区清单（${communities.length}）`}>
          <ul className="space-y-2">
            {communities.map((c, i) => (
              <li key={c.id}>
                <button
                  type="button"
                  aria-pressed={focusComm === c.id}
                  onClick={() => setFocusComm(focusComm === c.id ? null : c.id)}
                  className={`w-full rounded-lg border p-3 text-left ${focusComm === c.id ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded-full" style={{ background: colorOf.get(c.id) }} />
                    <b className="text-[var(--text)]">社区 {i + 1} · {c.verdict}</b>
                    <Badge tone={c.verdict === "疑似团伙社区" || c.verdict === "高风险小簇" ? "red" : c.verdict === "良性社区" ? "green" : "amber"}>
                      平均风险 {c.avgRisk.toFixed(0)}
                    </Badge>
                  </span>
                  <span className="mt-1.5 block text-sm leading-6 text-[var(--text)]">
                    {c.members.map((n) => n.label).join("、")}
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-[var(--dim)]">
                    {c.members.length} 个实体（客户 {c.customers.length}）· 内部边 {c.internalEdges.length} 条
                    {c.infra.length > 0 && ` · 共享基础设施：${c.infra.map((n) => `${NODE_TYPE_LABEL[n.type]} ${n.label}`).join("、")}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs leading-5 text-[var(--dim)]">
            判读口径（PoC 建议值）：平均风险 ≥55 且含 ≥2 名客户标疑似团伙社区；高风险但无客户主体的标高风险小簇；≤30 标良性社区。社区只是调查线索——处置仍需回到事实边与资金行为核实，推断边不合并实体。
          </p>
        </Panel>
      </div>
    </div>
  );
}

// ---------- 3. 风险路径推理 ----------

interface PathHop {
  edge: GEdge;
  fromId: string;
  toId: string;
  conf: number;
}
interface FoundPath {
  nodes: string[];
  hops: PathHop[];
  confidence: number;
  cost: number;
}

function findPaths(start: string, end: string, maxHops = 7): FoundPath[] {
  if (start === end) return [];
  const adj = new Map<string, { edge: GEdge; other: string }[]>();
  for (const e of EDGES) {
    adj.set(e.from, [...(adj.get(e.from) ?? []), { edge: e, other: e.to }]);
    adj.set(e.to, [...(adj.get(e.to) ?? []), { edge: e, other: e.from }]);
  }
  const results: FoundPath[] = [];
  const visited = new Set<string>([start]);
  const walk = (current: string, nodes: string[], hops: PathHop[]) => {
    if (results.length >= 4000 || hops.length > maxHops) return;
    if (current === end && hops.length > 0) {
      const confidence = hops.reduce((p, h) => p * h.conf, 1);
      results.push({ nodes: [...nodes], hops: [...hops], confidence, cost: -Math.log(confidence) });
      return;
    }
    if (hops.length === maxHops) return;
    for (const { edge, other } of adj.get(current) ?? []) {
      if (visited.has(other)) continue;
      visited.add(other);
      nodes.push(other);
      hops.push({ edge, fromId: current, toId: other, conf: edge.kind === "fact" ? 0.99 : (edge.conf ?? 0.5) });
      walk(other, nodes, hops);
      hops.pop();
      nodes.pop();
      visited.delete(other);
    }
  };
  walk(start, [start], []);
  const seen = new Set<string>();
  return results
    .sort((a, b) => a.cost - b.cost || a.hops.length - b.hops.length)
    .filter((p) => {
      const key = p.nodes.join(">");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 4);
}

const PATH_PRESETS: [string, string, string][] = [
  ["资金链：张* → 虚拟商户", "C1", "M1"],
  ["团伙关联：王* → 李*", "C3", "C2"],
  ["良性关系：陈* → 刘*", "C4", "C5"],
  ["跨子图：张* → 刘*（应无路径）", "C1", "C5"],
];

export function PathView({ logAudit }: { logAudit: (kind: string, detail: string) => void }) {
  const [start, setStart] = useState("C1");
  const [end, setEnd] = useState("M1");
  const [pathIdx, setPathIdx] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const loggedPair = useRef("");

  const paths = useMemo(() => findPaths(start, end), [start, end]);
  const path = paths[Math.min(pathIdx, Math.max(0, paths.length - 1))];

  useEffect(() => {
    const pair = `${start}->${end}`;
    if (start === end || loggedPair.current === pair) return;
    loggedPair.current = pair;
    logAudit(
      "路径",
      `风险路径推理 ${nodeById(start)?.label} → ${nodeById(end)?.label}：${paths.length ? `找到 ${paths.length} 条候选路径，主路径置信度 ${(paths[0]?.confidence ?? 0).toFixed(3)}（${paths[0]?.hops.length} 跳）` : "两实体不连通，无关联路径"}。`,
    );
  }, [start, end, paths, logAudit]);

  const pick = (s: string, e: string) => {
    setStart(s);
    setEnd(e);
    setPathIdx(0);
  };

  const entitySelect = (label: string, value: string, onChange: (v: string) => void) => (
    <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setPathIdx(0);
        }}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 font-semibold text-[var(--text)]"
      >
        {NODES.map((n) => (
          <option key={n.id} value={n.id}>
            {n.label}（{NODE_TYPE_LABEL[n.type]} · 风险 {n.risk}）
          </option>
        ))}
      </select>
    </label>
  );

  const highlightNodes = new Set(path ? path.nodes : [start, end]);
  const highlightEdges = new Set(path ? path.hops.map((h) => h.edge.id) : []);

  return (
    <div className="space-y-4">
      <Panel title="风险路径推理（置信度乘积最大 = 代价最短）">
        <div className="flex flex-wrap items-center gap-3">
          {entitySelect("起点实体", start, setStart)}
          <button
            type="button"
            aria-label="交换起点与终点"
            onClick={() => pick(end, start)}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            <ArrowRightLeft size={15} /> 交换
          </button>
          {entitySelect("终点实体", end, setEnd)}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {PATH_PRESETS.map(([label, s, e]) => (
            <button
              key={label}
              type="button"
              onClick={() => pick(s, e)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          枚举两实体间全部简单路径（≤7 跳），按代价 Σ(−ln 置信度）排序：事实边置信度按 0.99 计，推断边用其建边置信度。路径置信度为逐跳乘积——跳数越多、推断边越弱，结论越不可靠。
        </p>
      </Panel>

      {start === end ? (
        <Panel>
          <p className="flex items-center gap-2 text-sm text-[var(--text)]">
            <AlertTriangle size={16} className="text-amber-500" /> 起点与终点是同一实体，无需路径推理。请选择两个不同实体。
          </p>
        </Panel>
      ) : paths.length === 0 ? (
        <Panel title="无关联路径">
          <p className="flex items-start gap-2 text-sm leading-6 text-[var(--text)]">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-500" />
            {nodeById(start)?.label} 与 {nodeById(end)?.label} 在当前图谱中不连通（分属团伙子图与家庭子图，无任何事实边或推断边相连）。这正是良性对照的意义：共享行为相似不等于有关联，没有边就没有路径，系统不强行拼接解释。
          </p>
        </Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
          <Graph
            selectedId={selectedId}
            onSelect={setSelectedId}
            highlightNodes={highlightNodes}
            highlightEdges={highlightEdges}
            showFact
            showInfer
            cluster="all"
            heightClass="h-[430px] sm:h-[520px]"
          />
          <div className="space-y-4">
            <Panel title={`候选路径（${paths.length} 条，点选切换）`}>
              <ul className="space-y-2">
                {paths.map((p, i) => (
                  <li key={p.nodes.join(">")}>
                    <button
                      type="button"
                      aria-pressed={i === Math.min(pathIdx, paths.length - 1)}
                      onClick={() => setPathIdx(i)}
                      className={`w-full rounded-lg border p-3 text-left ${i === Math.min(pathIdx, paths.length - 1) ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"}`}
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone={i === 0 ? "cyan" : "gray"}>{i === 0 ? "主路径" : `备选 ${i}`}</Badge>
                        <span className="mono text-sm font-bold text-[var(--text)]">
                          置信度 {(p.confidence * 100).toFixed(1)}% · {p.hops.length} 跳
                        </span>
                      </span>
                      <span className="mt-1 block text-sm leading-6 text-[var(--text)]">
                        {p.nodes.map((id) => nodeById(id)?.label).join(" → ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
            {path && (
              <Panel title="逐跳解释">
                <ol className="space-y-3">
                  {path.hops.map((h, i) => {
                    const cumulative = path.hops.slice(0, i + 1).reduce((p, x) => p * x.conf, 1);
                    const reversed = h.edge.from !== h.fromId;
                    return (
                      <li key={`${h.edge.id}-${i}`} className="border-b border-[var(--border)] pb-2.5 last:border-0">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <b className="text-[var(--text)]">第 {i + 1} 跳</b>
                          {h.edge.kind === "fact" ? (
                            <Badge tone="gray">事实边 · 0.99</Badge>
                          ) : (
                            <Badge tone={h.edge.tone === "benign" ? "green" : "amber"}>
                              {h.edge.tone === "benign" ? "良性推断边" : "风险推断边"} · {h.conf.toFixed(2)}
                            </Badge>
                          )}
                          <span className="mono ml-auto text-xs text-[var(--dim)]">累计 {(cumulative * 100).toFixed(1)}%</span>
                        </div>
                        <p className="mt-1 text-sm leading-6 text-[var(--text)]">
                          {nodeById(h.fromId)?.label} —{h.edge.label}
                          {reversed ? "（逆向遍历）" : ""}→ {nodeById(h.toId)?.label}
                        </p>
                        <p className="text-xs leading-5 text-[var(--dim)]">
                          {h.edge.kind === "fact"
                            ? "业务系统确定关系，几乎不引入不确定性。"
                            : h.edge.tone === "benign"
                              ? "良性解释推断：这条边说明共享有家庭等正常原因，路径结论应偏向无风险。"
                              : "推断边是本跳的不确定性来源：只建边不合并，处置前需资金行为等事实证据佐证。"}
                        </p>
                      </li>
                    );
                  })}
                </ol>
                <p className="mt-2 rounded-lg bg-[var(--surface-2)] p-2.5 text-sm leading-6 text-[var(--text)]">
                  整条路径置信度 <b className="mono">{(path.confidence * 100).toFixed(1)}%</b>
                  {path.hops.some((h) => h.edge.kind === "infer" && h.edge.tone !== "benign")
                    ? "，含风险推断边——可作调查线索，不可单独作为冻结依据。"
                    : path.hops.some((h) => h.edge.tone === "benign")
                      ? "，含良性推断边——关联有正常解释，倾向放行并回流良性标签。"
                      : "，全程事实边——关联确定，可直接进入处置判断。"}
                </p>
              </Panel>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 4. 规则实验室（统一口径样本回测） ----------

interface LabeledTxn extends TxnFeatures {
  id: string;
  label: "欺诈" | "良性";
  note: string;
}

// 回测集 = 统一口径已成熟标注子集（与规则治理/A/B/影子对账同一批，
// 含调查员标注回流），不再单独构造一套标注集，避免数字对不上。
function buildLabeledSet(labelOverrides: LabelOverrides): LabeledTxn[] {
  return maturedSample(labelOverrides).map((t) => ({
    id: t.id,
    label: t.label === "真欺诈" ? "欺诈" : "良性",
    amount: t.amount,
    hour: t.hour,
    newDevice: t.newDevice,
    remoteIp: t.remoteIp,
    merchantRisk: t.merchantRisk,
    graphScore: t.graphScore,
    fastInOut: t.fastInOut,
    note: `${t.dateLabel} · 确认来源 ${t.confirmSource}`,
  }));
}

interface LabMetrics {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  recall: number;
  fpr: number;
  precision: number;
  intercepted: number;
  falseBlocked: number;
}

function labMetrics(data: LabeledTxn[], cfg: RuleConfig): LabMetrics {
  let tp = 0, fp = 0, fn = 0, tn = 0, intercepted = 0, falseBlocked = 0;
  for (const t of data) {
    const hit = scoreTxn(t, cfg).score >= cfg.threshold;
    if (t.label === "欺诈" && hit) { tp++; intercepted += t.amount; }
    else if (t.label === "欺诈") fn++;
    else if (hit) { fp++; falseBlocked += t.amount; }
    else tn++;
  }
  return {
    tp, fp, fn, tn,
    recall: tp + fn ? tp / (tp + fn) : 0,
    fpr: fp + tn ? fp / (fp + tn) : 0,
    precision: tp + fp ? tp / (tp + fp) : 0,
    intercepted,
    falseBlocked,
  };
}

export function RuleLabView({
  logAudit,
  onJumpGraph,
  onOpenGovernance,
  onOpenScenario,
  labelOverrides,
  lifecycle = [],
  onLifecycleTransition,
}: {
  labelOverrides: LabelOverrides;
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph?: JumpGraphFn;
  onOpenGovernance?: (ruleId: string) => void;
  onOpenScenario?: (scenarioId: string) => void;
  lifecycle?: LifecycleRow[];
  onLifecycleTransition?: (args: {
    ruleId: string;
    fromState: LifecycleState;
    toState: LifecycleState;
    reason: string;
  }) => Promise<void>;
}) {
  const data = useMemo(() => buildLabeledSet(labelOverrides), [labelOverrides]);
  const [cfg, setCfg] = useState<RuleConfig>(DEFAULT_RULES);
  const set = (patch: Partial<RuleConfig>) => setCfg((prev) => ({ ...prev, ...patch }));

  const cur = useMemo(() => labMetrics(data, cfg), [data, cfg]);
  const base = useMemo(() => labMetrics(data, DEFAULT_RULES), [data]);
  const scored = useMemo(() => data.map((t) => ({ t, ...scoreTxn(t, cfg) })), [data, cfg]);
  const missed = scored.filter((s) => s.t.label === "欺诈" && s.score < cfg.threshold).sort((a, b) => b.t.amount - a.t.amount).slice(0, 5);
  const falseAlarms = scored.filter((s) => s.t.label === "良性" && s.score >= cfg.threshold).slice(0, 5);

  // 阈值扫描曲线：查全率 vs 误报率
  const curve = useMemo(() => {
    const pts: { threshold: number; recall: number; fpr: number }[] = [];
    for (let th = 20; th <= 100; th += 5) {
      const m = labMetrics(data, { ...cfg, threshold: th });
      pts.push({ threshold: th, recall: m.recall, fpr: m.fpr });
    }
    return pts;
  }, [data, cfg]);
  const maxFpr = Math.max(0.1, ...curve.map((p) => p.fpr));
  const curvePoints = curve.map((p) => `${(p.fpr / maxFpr) * 300 + 10},${170 - p.recall * 155}`).join(" ");

  const delta = (v: number, b: number, invert = false) => {
    const d = (v - b) * 100;
    if (Math.abs(d) < 0.05) return <span className="text-[var(--dim)]">与默认持平</span>;
    const good = invert ? d < 0 : d > 0;
    return (
      <span className={good ? "text-emerald-500" : "text-red-500"}>
        {d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(1)}pt vs 默认
      </span>
    );
  };

  const ruleRow = (
    id: string,
    title: string,
    points: string,
    enabled: boolean,
    onToggle: (v: boolean) => void,
    controls: ReactNode,
  ) => (
    <li key={id} className={`rounded-lg border p-3 ${enabled ? "border-[var(--border)]" : "border-[var(--border)] opacity-55"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 font-bold text-[var(--text)]">
          <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} aria-label={`启用规则 ${id}`} className="h-4 w-4 accent-cyan-500" />
          {id} {title}
        </label>
        <Badge tone="amber">{points}</Badge>
        <span className="ml-auto text-xs text-[var(--dim)]">
          命中 {scored.filter((s) => s.hits.some((h) => h.id === id)).length} 笔 · 其中欺诈{" "}
          {scored.filter((s) => s.t.label === "欺诈" && s.hits.some((h) => h.id === id)).length} 笔
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-[var(--dim)]">{controls}</div>
      {ruleById(id) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-2.5 text-xs text-[var(--dim)]">
          <span className="font-bold">治理本体</span>
          <span>使用特征</span>
          {ruleById(id)?.features.map((f) => (
            <button
              key={f.featureId}
              type="button"
              onClick={() => {
                const h = featureGraphHighlight(f.featureId);
                onJumpGraph?.(h.nodes, h.edges, f.featureId, "all");
              }}
              className="rounded-full border border-teal-500/50 px-2 py-0.5 font-semibold text-teal-500"
            >
              {featureById(f.featureId)?.name}
            </button>
          ))}
          <span>覆盖场景</span>
          {ruleById(id)?.scenarios.map((sc) => (
            <button
              key={sc}
              type="button"
              onClick={() => onOpenScenario?.(sc)}
              className="rounded-full border border-indigo-400/50 px-2 py-0.5 font-semibold text-indigo-400"
            >
              {scenarioMetaById(sc)?.name}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onOpenGovernance?.(id)}
            className="ml-auto rounded-lg border border-[var(--border)] px-2.5 py-1 font-semibold text-[var(--text)]"
          >
            关联指标卡
          </button>
          <button
            type="button"
            onClick={() => {
              const h = ruleGraphHighlight(id);
              onJumpGraph?.(h.nodes, h.edges, id, "all");
            }}
            className="rounded-lg border border-[var(--border)] px-2.5 py-1 font-semibold text-[var(--text)]"
          >
            图谱定位
          </button>
        </div>
      )}
    </li>
  );

  const slider = (label: string, value: number, min: number, max: number, step: number, display: string, onChange: (v: number) => void) => (
    <label className="flex items-center gap-2">
      {label}
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} className="w-36 accent-cyan-500" />
      <span className="mono font-semibold text-[var(--text)]">{display}</span>
    </label>
  );

  return (
    <div className="space-y-4">
      <Panel title="规则实验室（改条件与阈值，样例集立刻回测）">
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setCfg(DEFAULT_RULES)} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
            默认参数
          </button>
          <button
            type="button"
            onClick={() => setCfg({ ...DEFAULT_RULES, r1Amount: 20000, r3Low: 40000, r5Graph: 50, threshold: 45 })}
            className="rounded-full border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500"
          >
            预置：激进拦截
          </button>
          <button
            type="button"
            onClick={() => setCfg({ ...DEFAULT_RULES, r1Amount: 50000, r4Level: "高", r5Graph: 85, threshold: 75 })}
            className="rounded-full border border-emerald-500/50 px-3 py-1.5 text-sm font-semibold text-emerald-500"
          >
            预置：保守降误报
          </button>
          <button
            type="button"
            onClick={() =>
              logAudit(
                "规则实验",
                `规则实验室回测（拦截线 ${cfg.threshold}）：查全率 ${(cur.recall * 100).toFixed(1)}%、误报率 ${(cur.fpr * 100).toFixed(2)}%、精确率 ${(cur.precision * 100).toFixed(1)}%（TP ${cur.tp}/FP ${cur.fp}/FN ${cur.fn}/TN ${cur.tn}，统一口径已成熟子集）。`,
              )
            }
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
          >
            记录本次实验到审计日志
          </button>
        </div>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          {caliberText(labelOverrides)}回测与规则治理、影子对账、决策 A/B 用同一批样本，默认工作点的查全/查准与各模块一致；指标只用于比较参数相对变化，不代表真实查全/误报水平；阈值均为 PoC 建议值。
        </p>
      </Panel>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { name: "查全率 Recall", value: `${(cur.recall * 100).toFixed(1)}%`, sub: delta(cur.recall, base.recall) },
          { name: "误报率 FPR", value: `${(cur.fpr * 100).toFixed(2)}%`, sub: delta(cur.fpr, base.fpr, true) },
          { name: "精确率 Precision", value: `${(cur.precision * 100).toFixed(1)}%`, sub: delta(cur.precision, base.precision) },
          { name: "拦截 / 误拦金额", value: `${fmtMoney(cur.intercepted)}`, sub: <span className="text-[var(--dim)]">误拦 {fmtMoney(cur.falseBlocked)}</span> },
        ].map((m) => (
          <section key={m.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="text-sm font-bold text-[var(--dim)]">{m.name}</h3>
            <p className="mono mt-1 text-3xl font-bold text-[var(--text)]">{m.value}</p>
            <p className="mt-1 text-xs">{m.sub}</p>
          </section>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Panel title="规则条件与阈值">
          <ul className="space-y-2.5">
            {ruleRow("R1", "夜间大额", "+30", cfg.r1Enabled, (v) => set({ r1Enabled: v }), <>
              {slider("金额下限", cfg.r1Amount, 5000, 100000, 5000, fmtMoney(cfg.r1Amount), (v) => set({ r1Amount: v }))}
              <label className="flex items-center gap-2">
                夜间窗口 0–
                <select aria-label="夜间窗口结束小时" value={cfg.r1NightEnd} onChange={(e) => set({ r1NightEnd: Number(e.target.value) })} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[var(--text)]">
                  {[3, 5, 7].map((h) => <option key={h} value={h}>{h} 点</option>)}
                </select>
              </label>
            </>)}
            {ruleRow("R2", "新设备 + 异地 IP", "+25", cfg.r2Enabled, (v) => set({ r2Enabled: v }), <span>两条件同时成立才命中（单条件不计分，防出差/换机误报）</span>)}
            {ruleRow("R3", "贴近限额拆分疑似", "+20", cfg.r3Enabled, (v) => set({ r3Enabled: v }), <>
              {slider("区间下限", cfg.r3Low, 20000, 49000, 1000, fmtMoney(cfg.r3Low), (v) => set({ r3Low: Math.min(v, cfg.r3High) }))}
              {slider("区间上限", cfg.r3High, 30000, 80000, 1000, fmtMoney(cfg.r3High), (v) => set({ r3High: Math.max(v, cfg.r3Low) }))}
            </>)}
            {ruleRow("R4", "风险收款方", "高 +20 / 中 +10", cfg.r4Enabled, (v) => set({ r4Enabled: v }), (
              <label className="flex items-center gap-2">
                起算等级
                <select aria-label="收款方风险起算等级" value={cfg.r4Level} onChange={(e) => set({ r4Level: e.target.value as "中" | "高" })} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[var(--text)]">
                  <option value="中">中及以上</option>
                  <option value="高">仅高</option>
                </select>
              </label>
            ))}
            {ruleRow("R5", "图特征团伙关联度", "达标 +20 / 40 起 +10", cfg.r5Enabled, (v) => set({ r5Enabled: v }), <>
              {slider("关联度阈值", cfg.r5Graph, 30, 95, 5, `${cfg.r5Graph}`, (v) => set({ r5Graph: v }))}
            </>)}
            {ruleRow("R6", "快进快出", "+15", cfg.r6Enabled, (v) => set({ r6Enabled: v }), <span>入账后 2 小时内转出（卡农/跑分特征）</span>)}
          </ul>
          <label className="mt-4 flex flex-wrap items-center gap-3 rounded-lg bg-[var(--surface-2)] p-3 text-sm font-semibold text-[var(--text)]">
            拦截线（合成风险分 ≥）
            <input type="range" min={20} max={95} step={5} value={cfg.threshold} aria-label="拦截线" onChange={(e) => set({ threshold: Number(e.target.value) })} className="min-w-40 flex-1 accent-cyan-500" />
            <span className="mono text-xl">{cfg.threshold}</span>
          </label>
        </Panel>

        <div className="space-y-4">
          <Panel title="混淆矩阵">
            <div className="grid grid-cols-2 gap-2 text-center">
              {[
                { label: "TP 真拦截", value: cur.tp, cls: "bg-emerald-500/10 text-emerald-500" },
                { label: "FP 误报", value: cur.fp, cls: "bg-red-500/10 text-red-500" },
                { label: "FN 漏检", value: cur.fn, cls: "bg-amber-500/10 text-amber-500" },
                { label: "TN 真放行", value: cur.tn, cls: "bg-slate-500/10 text-[var(--dim)]" },
              ].map((c) => (
                <div key={c.label} className={`rounded-lg p-3 ${c.cls}`}>
                  <p className="mono text-3xl font-bold">{c.value}</p>
                  <p className="mt-0.5 text-xs font-semibold">{c.label}</p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-[var(--dim)]">已成熟子集共 {data.length} 笔（真欺诈 {data.filter((t) => t.label === "欺诈").length} / 良性 {data.filter((t) => t.label === "良性").length}）。</p>
          </Panel>
          <Panel title="拦截线扫描：查全率 vs 误报率">
            <svg viewBox="0 0 320 190" className="w-full" role="img" aria-label="拦截线扫描曲线">
              <line x1={10} y1={170} x2={310} y2={170} stroke="var(--border)" />
              <line x1={10} y1={15} x2={10} y2={170} stroke="var(--border)" />
              <polyline points={curvePoints} fill="none" stroke="#22d3ee" strokeWidth={2.5} />
              <circle cx={(cur.fpr / maxFpr) * 300 + 10} cy={170 - cur.recall * 155} r={5} fill="#f87171" stroke="var(--surface)" strokeWidth={2} />
              <text x={310} y={186} textAnchor="end" fontSize={11} style={{ fill: "var(--dim)" }}>误报率 →（最大 {(maxFpr * 100).toFixed(0)}%）</text>
              <text x={14} y={12} fontSize={11} style={{ fill: "var(--dim)" }}>查全率 ↑</text>
            </svg>
            <p className="text-xs leading-5 text-[var(--dim)]">红点为当前拦截线 {cfg.threshold}。曲线越靠左上越好；拖动拦截线看红点沿曲线移动——查全与误报不可兼得，拐点附近通常是 PoC 建议工作点。</p>
          </Panel>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={`漏检欺诈（FN ${cur.fn}，按金额列前 ${missed.length}）`}>
          {missed.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">无漏检。注意：构造集上全查全不等于真实环境全查全。</p>
          ) : (
            <ul className="space-y-1.5 text-sm text-[var(--text)]">
              {missed.map(({ t, score, hits }) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2">
                  <span className="mono text-xs text-[var(--dim)]">{t.id}</span>
                  <span>{fmtMoney(t.amount)} · {t.hour} 点 · 图特征 {t.graphScore}</span>
                  <Badge tone="amber">风险分 {score} &lt; {cfg.threshold}</Badge>
                  <span className="text-xs text-[var(--dim)]">{hits.length ? `仅命中 ${hits.map((h) => h.id).join("+")}` : "无规则命中"}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title={`误报良性（FP ${cur.fp}，列前 ${falseAlarms.length}）`}>
          {falseAlarms.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">无误报。家庭共享等难例当前未被误拦。</p>
          ) : (
            <ul className="space-y-1.5 text-sm text-[var(--text)]">
              {falseAlarms.map(({ t, score, hits }) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2">
                  <span className="mono text-xs text-[var(--dim)]">{t.id}</span>
                  <span>{fmtMoney(t.amount)} · {t.hour} 点 · {t.note}</span>
                  <Badge tone="red">风险分 {score}</Badge>
                  <span className="text-xs text-[var(--dim)]">命中 {hits.map((h) => h.id).join("+")}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <HitDrilldown logAudit={logAudit} labelOverrides={labelOverrides} />
      <ThresholdScan cfg={cfg} logAudit={logAudit} labelOverrides={labelOverrides} />
      <ConflictDetection logAudit={logAudit} labelOverrides={labelOverrides} />
      {onLifecycleTransition && (
        <LifecycleBoard lifecycle={lifecycle} onTransition={onLifecycleTransition} />
      )}
    </div>
  );
}

// ---------- 5. 查询 Playground（类 Cypher 真跑） ----------

const LABEL_TO_TYPE: Record<string, GNode["type"]> = {
  Customer: "customer", Account: "account", Device: "device", Phone: "phone",
  IP: "ip", Transaction: "txn", Merchant: "merchant",
  Rule: "rule", Feature: "feature", Scenario: "scenario", Label: "label",
  Model: "model", Strategy: "strategy", Experiment: "experiment",
  客户: "customer", 账户: "account", 设备: "device", 手机号: "phone", 交易: "txn", 商户: "merchant",
  规则: "rule", 特征: "feature", 场景: "scenario", 标签: "label",
  模型: "model", 策略: "strategy", 实验: "experiment",
};
const TYPE_TO_LABEL: Record<GNode["type"], string> = {
  customer: "Customer", account: "Account", device: "Device", phone: "Phone",
  ip: "IP", txn: "Transaction", merchant: "Merchant",
  rule: "Rule", feature: "Feature", scenario: "Scenario", label: "Label",
  model: "Model", strategy: "Strategy", experiment: "Experiment",
};
const EDGE_LABEL_TO_TYPE: Record<string, string> = {
  拥有: "OWNS", 使用设备: "USES_DEVICE", 绑定: "BINDS", 接入: "ACCESSES",
  发起: "INITIATES", 转账至: "TRANSFERS_TO", 支付至: "PAYS_TO",
  使用: "USES_FEATURE", 覆盖: "COVERS", 命中: "HITS", 确认: "CONFIRMS",
  打分: "SCORES", 包含: "INCLUDES", 比对: "COMPARES",
};
const REL_TYPES = [...Object.values(EDGE_LABEL_TO_TYPE), "INFERRED"];
const relTypeOf = (e: GEdge) =>
  e.kind === "infer"
    ? "INFERRED"
    : e.kind === "gov"
      ? ({ uses: "USES_FEATURE", covers: "COVERS", hits: "HITS", confirms: "CONFIRMS", scores: "SCORES", includes: "INCLUDES", compares: "COMPARES" } as const)[e.rel ?? "uses"]
      : (EDGE_LABEL_TO_TYPE[e.label] ?? "RELATED");

function nodeProp(n: GNode, prop: string): string | number | null {
  switch (prop) {
    case "id": return n.id;
    case "label": return n.label;
    case "type": return TYPE_TO_LABEL[n.type];
    case "risk": return n.risk;
    case "cluster": return n.cluster;
    case "amount": {
      const m = n.label.match(/¥([\d,]+)/);
      return m ? Number((m[1] ?? "0").replace(/,/g, "")) : null;
    }
    default: throw new Error(`节点没有属性「${prop}」。可用属性：id、label、type、risk、cluster、amount（交易金额）。`);
  }
}
function edgeProp(e: GEdge, prop: string): string | number | null {
  switch (prop) {
    case "id": return e.id;
    case "label": return e.label;
    case "type": return relTypeOf(e);
    case "kind": return e.kind;
    case "confidence": return e.kind === "infer" ? (e.conf ?? null) : 1;
    default: throw new Error(`关系没有属性「${prop}」。可用属性：id、label、type、kind、confidence。`);
  }
}

interface PatternNode { varName: string; label?: string }
interface PatternRel { varName?: string; type?: string; dir: "out" | "in" | "any" }
interface ReturnItem { varName?: string; prop?: string; alias: string; countStar?: boolean }

function parsePattern(src: string): { nodes: PatternNode[]; rels: PatternRel[] } {
  const s = src.trim();
  let i = 0;
  const nodes: PatternNode[] = [];
  const rels: PatternRel[] = [];
  const skipWs = () => { while (i < s.length && /\s/.test(s[i] ?? "")) i++; };
  const parseNode = (): PatternNode => {
    skipWs();
    if (s[i] !== "(") throw new Error(`模式解析失败：第 ${i + 1} 个字符处应为「(」，实际为「${s[i] ?? "结尾"}」。节点写法如 (c:Customer)。`);
    const close = s.indexOf(")", i);
    if (close < 0) throw new Error("模式解析失败：节点缺少右括号「)」。");
    const inner = s.slice(i + 1, close).trim();
    i = close + 1;
    const [varPart, labelPart] = inner.split(":").map((x) => x.trim());
    if (labelPart && !(labelPart in LABEL_TO_TYPE))
      throw new Error(`未知标签「${labelPart}」。可用标签：Customer、Account、Device、Phone、IP、Transaction、Merchant、Rule、Feature、Scenario、Label、Model、Strategy、Experiment（或中文：客户、账户、设备、手机号、交易、商户、规则、特征、场景、标签、模型、策略、实验）。`);
    return { varName: varPart || `_n${nodes.length}`, label: labelPart || undefined };
  };
  const parseRel = (): PatternRel => {
    skipWs();
    let left = false;
    let right = false;
    let bracket: string | undefined;
    if (s[i] === "<") { left = true; i++; }
    if (s[i] !== "-") throw new Error(`模式解析失败：第 ${i + 1} 个字符处应为关系「-」，实际为「${s[i] ?? "结尾"}」。关系写法如 -[:USES_DEVICE]-> 或 -[r:INFERRED]-。`);
    i++;
    if (s[i] === "[") {
      const close = s.indexOf("]", i);
      if (close < 0) throw new Error("模式解析失败：关系缺少右括号「]」。");
      bracket = s.slice(i + 1, close).trim();
      i = close + 1;
      if (s[i] !== "-") throw new Error("模式解析失败：关系方括号后应为「-」，如 -[:OWNS]->。");
      i++;
      if (s[i] === ">") { right = true; i++; }
    } else if (s[i] === ">") {
      right = true;
      i++;
    }
    // 剩下的形态： "<-" 或 "-" 后直接跟节点，已消费完毕
    let varName: string | undefined;
    let type: string | undefined;
    if (bracket !== undefined && bracket !== "") {
      const [v, t] = bracket.split(":").map((x) => x.trim());
      varName = v || undefined;
      type = t || undefined;
      if (type && !REL_TYPES.includes(type))
        throw new Error(`未知关系类型「${type}」。可用类型：${REL_TYPES.join("、")}。`);
    }
    return { varName, type, dir: left && !right ? "in" : right && !left ? "out" : "any" };
  };
  nodes.push(parseNode());
  skipWs();
  while (i < s.length) {
    rels.push(parseRel());
    nodes.push(parseNode());
    skipWs();
  }
  if (nodes.length > 6) throw new Error("演示版模式最多 6 个节点（5 跳），请缩短模式。");
  return { nodes, rels };
}

type Assignment = Map<string, { kind: "node"; node: GNode } | { kind: "edge"; edge: GEdge }>;

function evalCondition(cond: string, assign: Assignment): boolean {
  const m = cond.trim().match(/^(\w+)\.(\w+)\s*(>=|<=|<>|!=|=|>|<)\s*(.+)$/);
  if (!m) throw new Error(`WHERE 条件无法解析：「${cond.trim()}」。写法如 c.risk >= 70、r.confidence >= 0.75、c.id < 'C2'。`);
  const [, varName, prop, op, rawLiteral] = m as unknown as [string, string, string, string, string];
  const bound = assign.get(varName);
  if (!bound) throw new Error(`WHERE 引用了未绑定的变量「${varName}」，请确认它出现在 MATCH 模式中。`);
  const value = bound.kind === "node" ? nodeProp(bound.node, prop) : edgeProp(bound.edge, prop);
  const litRaw = (rawLiteral ?? "").trim();
  const rhsVar = litRaw.match(/^(\w+)\.(\w+)$/);
  let literal: string | number;
  if (rhsVar) {
    const rhsBound = assign.get(rhsVar[1] ?? "");
    if (!rhsBound) throw new Error(`WHERE 右侧引用了未绑定的变量「${rhsVar[1]}」。`);
    const rhsValue = rhsBound.kind === "node" ? nodeProp(rhsBound.node, rhsVar[2] ?? "") : edgeProp(rhsBound.edge, rhsVar[2] ?? "");
    if (rhsValue === null) return false;
    literal = rhsValue;
  } else {
    literal = /^'.*'$/.test(litRaw) ? litRaw.slice(1, -1) : Number(litRaw);
  }
  if (typeof literal === "number" && Number.isNaN(literal))
    throw new Error(`WHERE 字面量无法解析：「${litRaw}」。数字直接写，字符串用单引号。`);
  if (value === null) return false;
  const cmp = typeof value === "number" && typeof literal === "number"
    ? value - literal
    : String(value).localeCompare(String(literal));
  switch (op) {
    case "=": return cmp === 0;
    case "<>": case "!=": return cmp !== 0;
    case ">": return cmp > 0;
    case "<": return cmp < 0;
    case ">=": return cmp >= 0;
    case "<=": return cmp <= 0;
    default: return false;
  }
}

interface QueryResult {
  columns: string[];
  rows: string[][];
  highlightNodes: Set<string>;
  highlightEdges: Set<string>;
  matched: number;
  elapsedMs: number;
}

function runCypher(query: string): QueryResult {
  const started = performance.now();
  const q = query.trim().replace(/;\s*$/, "");
  const section = q.match(/^MATCH\s+(.+?)(?:\s+WHERE\s+(.+?))?(?:\s+RETURN\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(\d+))?$/is);
  if (!section) throw new Error("查询必须以 MATCH 开头，形如：MATCH (c:Customer) WHERE c.risk >= 70 RETURN c");
  const [, patternSrc, whereSrc, returnSrc, orderSrc, limitSrc] = section as unknown as (string | undefined)[];
  if (!returnSrc) throw new Error("缺少 RETURN 子句，如 RETURN c, c.risk AS 风险分。");
  const { nodes: pNodes, rels: pRels } = parsePattern(patternSrc ?? "");

  const returnItems: ReturnItem[] = returnSrc.split(",").map((raw) => {
    const item = raw.trim();
    const count = item.match(/^count\(\*\)(?:\s+AS\s+(\S+))?$/i);
    if (count) return { alias: count[1] ?? "count(*)", countStar: true };
    const m = item.match(/^(\w+)(?:\.(\w+))?(?:\s+AS\s+(\S+))?$/);
    if (!m) throw new Error(`RETURN 项无法解析：「${item}」。写法如 c、c.risk、c.risk AS 风险分、count(*) AS 数量。`);
    return { varName: m[1], prop: m[2], alias: m[3] ?? (m[2] ? `${m[1]}.${m[2]}` : (m[1] ?? "")) };
  });

  const matches: Assignment[] = [];
  const assign: Assignment = new Map();
  const step = (idx: number) => {
    if (matches.length >= 500) return;
    if (idx === pNodes.length) {
      matches.push(new Map(assign));
      return;
    }
    const pNode = pNodes[idx]!;
    const candidates = ALL_NODES.filter((n) => !pNode.label || LABEL_TO_TYPE[pNode.label] === n.type);
    for (const cand of candidates) {
      const existing = assign.get(pNode.varName);
      if (existing && (existing.kind !== "node" || existing.node.id !== cand.id)) continue;
      const prevNode = idx > 0 ? assign.get(pNodes[idx - 1]!.varName) : undefined;
      const rel = idx > 0 ? pRels[idx - 1]! : undefined;
      const edgeOptions: (GEdge | null)[] = !rel
        ? [null]
        : ALL_EDGES.filter((e) => {
            if (rel.type && relTypeOf(e) !== rel.type) return false;
            if (!prevNode || prevNode.kind !== "node") return false;
            if (rel.dir === "out") return e.from === prevNode.node.id && e.to === cand.id;
            if (rel.dir === "in") return e.to === prevNode.node.id && e.from === cand.id;
            return (e.from === prevNode.node.id && e.to === cand.id) || (e.to === prevNode.node.id && e.from === cand.id);
          });
      for (const edge of edgeOptions) {
        const hadNode = assign.has(pNode.varName);
        if (!hadNode) assign.set(pNode.varName, { kind: "node", node: cand });
        let hadRel = false;
        if (rel?.varName && edge) {
          const ex = assign.get(rel.varName);
          if (ex && (ex.kind !== "edge" || ex.edge.id !== edge.id)) {
            if (!hadNode) assign.delete(pNode.varName);
            continue;
          }
          hadRel = assign.has(rel.varName);
          if (!hadRel) assign.set(rel.varName, { kind: "edge", edge });
        }
        // 记录本行涉及的边（无变量的关系也要高亮）
        const trailKey = `_trail${idx}`;
        if (edge) assign.set(trailKey, { kind: "edge", edge });
        step(idx + 1);
        assign.delete(trailKey);
        if (rel?.varName && !hadRel) assign.delete(rel.varName);
        if (!hadNode) assign.delete(pNode.varName);
      }
    }
  };
  step(0);

  let filtered = matches;
  if (whereSrc) {
    const orGroups = whereSrc.split(/\s+OR\s+/i);
    filtered = matches.filter((a) =>
      orGroups.some((g) => g.split(/\s+AND\s+/i).every((cond) => evalCondition(cond, a))),
    );
  }

  const cellValue = (a: Assignment, item: ReturnItem): string | number => {
    if (item.countStar) return filtered.length;
    const bound = item.varName ? a.get(item.varName) : undefined;
    if (!bound) throw new Error(`RETURN 引用了未绑定的变量「${item.varName}」。`);
    if (item.prop) {
      const v = bound.kind === "node" ? nodeProp(bound.node, item.prop) : edgeProp(bound.edge, item.prop);
      return v === null ? "—" : v;
    }
    return bound.kind === "node"
      ? `${bound.node.label} (${bound.node.id})`
      : `${bound.edge.label}${bound.edge.kind === "infer" ? ` ${bound.edge.conf?.toFixed(2)}` : ""}`;
  };

  let rowsData = filtered.map((a) => ({ assign: a, cells: returnItems.map((item) => cellValue(a, item)) }));
  if (returnItems.some((i) => i.countStar)) rowsData = rowsData.slice(0, 1);

  if (orderSrc) {
    const om = orderSrc.trim().match(/^(\S+)(?:\s+(DESC|ASC))?$/i);
    if (!om) throw new Error(`ORDER BY 无法解析：「${orderSrc.trim()}」。写法如 ORDER BY 风险分 DESC。`);
    const key = om[1] ?? "";
    const desc = (om[2] ?? "ASC").toUpperCase() === "DESC";
    const colIdx = returnItems.findIndex((i) => i.alias === key);
    rowsData.sort((a, b) => {
      const va = colIdx >= 0 ? a.cells[colIdx] : undefined;
      const vb = colIdx >= 0 ? b.cells[colIdx] : undefined;
      if (va === undefined || vb === undefined) return 0;
      const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return desc ? -cmp : cmp;
    });
  }
  const limit = limitSrc ? Number(limitSrc) : 50;
  const shown = rowsData.slice(0, limit);

  const highlightNodes = new Set<string>();
  const highlightEdges = new Set<string>();
  for (const row of shown) {
    for (const bound of row.assign.values()) {
      if (bound.kind === "node") highlightNodes.add(bound.node.id);
      else highlightEdges.add(bound.edge.id);
    }
  }
  return {
    columns: returnItems.map((i) => i.alias),
    rows: shown.map((r) => r.cells.map((c) => (typeof c === "number" ? String(Math.round(c * 100) / 100) : c))),
    highlightNodes,
    highlightEdges,
    matched: filtered.length,
    elapsedMs: Math.max(1, Math.round(performance.now() - started)),
  };
}

const CYPHER_PRESETS: { name: string; query: string }[] = [
  {
    name: "共享设备客户对",
    query: "MATCH (c1:Customer)-[:USES_DEVICE]->(d:Device)<-[:USES_DEVICE]-(c2:Customer)\nWHERE c1.id < c2.id\nRETURN c1, d, c2",
  },
  {
    name: "高置信推断边",
    query: "MATCH (c:Customer)-[r:INFERRED]-(m:Customer)\nWHERE r.confidence >= 0.75 AND c.id < m.id\nRETURN c, m, r.label AS 关系, r.confidence AS 置信度\nORDER BY 置信度 DESC",
  },
  {
    name: "资金链到商户",
    query: "MATCH (a:Account)-[:INITIATES]->(t:Transaction)-[:TRANSFERS_TO]->(pool:Account)-[:PAYS_TO]->(m:Merchant)\nRETURN a, t, t.amount AS 金额, pool, m",
  },
  {
    name: "高风险客户",
    query: "MATCH (c:Customer)\nWHERE c.risk >= 70\nRETURN c, c.risk AS 风险分\nORDER BY 风险分 DESC",
  },
  {
    name: "良性家庭推断",
    query: "MATCH (c:Customer)-[r:INFERRED]-(m:Customer)\nWHERE r.confidence >= 0.8 AND c.risk < 50 AND c.id < m.id\nRETURN c, m, r.label AS 关系, r.confidence AS 置信度",
  },
  {
    name: "规则使用的特征",
    query: "MATCH (r:Rule)-[:USES_FEATURE]->(f:Feature)\nRETURN r, f",
  },
  {
    name: "规则覆盖的场景",
    query: "MATCH (r:Rule)-[:COVERS]->(s:Scenario)\nRETURN r, s",
  },
  {
    name: "命中交易的规则与标签",
    query: "MATCH (r:Rule)-[:HITS]->(t:Transaction)-[:CONFIRMS]->(l:Label)\nRETURN r, t, l",
  },
  {
    name: "模型使用的特征",
    query: "MATCH (m:Model)-[:USES_FEATURE]->(f:Feature)\nRETURN m, f",
  },
  {
    name: "模型打分交易",
    query: "MATCH (m:Model)-[:SCORES]->(t:Transaction)\nRETURN m, t",
  },
  {
    name: "策略组成（规则/模型）",
    query: "MATCH (st:Strategy)-[:INCLUDES]->(x)\nRETURN st, x",
  },
  {
    name: "实验比对策略",
    query: "MATCH (e:Experiment)-[:COMPARES]->(st:Strategy)\nRETURN e, st",
  },
  {
    name: "统计设备关系数",
    query: "MATCH (c:Customer)-[:USES_DEVICE]->(d:Device)\nRETURN count(*) AS 设备关系数",
  },
];

export function PlaygroundView({ logAudit }: { logAudit: (kind: string, detail: string) => void }) {
  const [text, setText] = useState(CYPHER_PRESETS[0]?.query ?? "");
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const run = (q: string) => {
    if (!q.trim()) {
      setError("先输入查询，或点选下方预置示例。");
      setResult(null);
      return;
    }
    try {
      const r = runCypher(q);
      setResult(r);
      setError("");
      logAudit("查询", `Playground 查询执行成功：匹配 ${r.matched} 行，耗时 ${r.elapsedMs}ms。语句：${q.replace(/\s+/g, " ").slice(0, 160)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "查询执行失败。";
      setError(msg);
      setResult(null);
      logAudit("查询", `Playground 查询失败：${msg.slice(0, 160)}`);
    }
  };

  return (
    <div className="space-y-4">
      <Panel title="查询 Playground（类 Cypher 子集，真解析真执行）">
        <div className="flex flex-wrap gap-2">
          {CYPHER_PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => {
                setText(p.query);
                run(p.query);
              }}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
            >
              {p.name}
            </button>
          ))}
        </div>
        <label className="mt-3 block text-sm font-semibold text-[var(--text)]" htmlFor="cypher-input">
          查询语句
        </label>
        <textarea
          id="cypher-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run(text);
          }}
          rows={5}
          spellCheck={false}
          className="mono mt-1.5 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[13px] leading-6 text-[var(--text)]"
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => run(text)}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
          >
            <Terminal size={15} /> 运行查询
          </button>
          <span className="text-xs text-[var(--dim)]">Ctrl/⌘ + Enter 快捷运行</span>
          {result && (
            <span className="text-sm text-[var(--dim)]">
              匹配 <b className="mono text-[var(--text)]">{result.matched}</b> 行 · 展示 {result.rows.length} 行 · 耗时{" "}
              <b className="mono text-[var(--text)]">{result.elapsedMs}ms</b>（样例图 {ALL_NODES.length} 实体 / {ALL_EDGES.length} 边，含治理侧）
            </span>
          )}
        </div>
        {error && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm leading-6 text-red-500" role="alert">
            <AlertTriangle size={16} className="mt-1 shrink-0" /> {error}
          </p>
        )}
        <details className="mt-3 text-sm leading-6 text-[var(--dim)]">
          <summary className="cursor-pointer font-semibold text-[var(--text)]">支持的语法与边界</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>子句：MATCH 模式（节点链，≤6 节点）、WHERE（AND/OR，比较符 = &lt;&gt; &gt; &lt; &gt;= &lt;=）、RETURN（变量 / 变量.属性 / AS 别名 / count(*)）、ORDER BY 别名 ASC|DESC、LIMIT n。</li>
            <li>标签：Customer、Account、Device、Phone、IP、Transaction、Merchant（业务侧）+ Rule、Feature、Scenario、Label、Model、Strategy、Experiment（治理侧，中文标签亦可）。</li>
            <li>关系类型：OWNS、USES_DEVICE、BINDS、ACCESSES、INITIATES、TRANSFERS_TO、PAYS_TO、INFERRED + 治理边 USES_FEATURE、COVERS、HITS、CONFIRMS、SCORES、INCLUDES、COMPARES；方向 -&gt;、&lt;-、无向 -。</li>
            <li>节点属性：id、label、type、risk、cluster、amount（交易）；关系属性：id、label、type、kind、confidence（事实边为 1）。</li>
            <li>不支持：OPTIONAL MATCH、CREATE/SET 写操作、路径变量、WITH 管道、除 count(*) 外的聚合——演示版受控子集，超出会明确报错，不假装执行。</li>
          </ul>
        </details>
      </Panel>

      {result && (
        <>
          <Panel title={`结果（${result.rows.length} 行）`}>
            {result.rows.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">查询执行成功，但无匹配行。放宽 WHERE 条件或检查关系方向再试。</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border)]">
                      {result.columns.map((c) => (
                        <th key={c} className="px-2 py-2 font-bold text-[var(--text)]">{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, i) => (
                      <tr key={i} className="border-b border-[var(--border)] last:border-0">
                        {row.map((cell, j) => (
                          <td key={j} className="px-2 py-2 text-[var(--text)]">{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <Graph
            selectedId={selectedId}
            onSelect={setSelectedId}
            highlightNodes={result.highlightNodes}
            highlightEdges={result.highlightEdges}
            showFact
            showInfer
            side="all"
            cluster="all"
            heightClass="h-[480px] sm:h-[620px]"
          />
        </>
      )}
    </div>
  );
}


// ---------- 4b. 规则实验室四项：命中下钻 / 阈值扫描 / 冲突检测 / 生命周期 ----------

export interface LifecycleRow {
  ruleId: string;
  state: LifecycleState;
  reason: string;
  updatedBy: string;
  createdAt: string;
}

const LIFECYCLE_TONE: Record<LifecycleState, "gray" | "amber" | "green" | "red"> = {
  草稿: "gray",
  影子: "amber",
  上线: "green",
  下线: "red",
};

function HitDrilldown({ logAudit, labelOverrides }: { logAudit: (kind: string, detail: string) => void; labelOverrides: LabelOverrides }) {
  const [ruleId, setRuleId] = useState("R5");
  const [labelFilter, setLabelFilter] = useState<"全部" | "真欺诈" | "良性">("全部");
  const [onlyExclusive, setOnlyExclusive] = useState(false);
  const [shown, setShown] = useState(12);
  const [focusId, setFocusId] = useState<string | null>(null);

  const rows = useMemo(() => {
    return effectiveTxns(labelOverrides).filter((t) => t.hits.some((h) => h.id === ruleId))
      .filter((t) => labelFilter === "全部" || t.label === labelFilter)
      .filter((t) => !onlyExclusive || t.hits.length === 1)
      .sort((a, b) => b.amount - a.amount);
  }, [ruleId, labelFilter, onlyExclusive, labelOverrides]);
  const maturedRows = rows.filter((t) => isCanonMatured(t, labelOverrides));
  const precision = maturedRows.length
    ? maturedRows.filter((t) => t.label === "真欺诈").length / maturedRows.length
    : 0;
  const focus = rows.find((t) => t.id === focusId) ?? null;

  return (
    <Panel
      title="命中样本下钻（规则 → 命中交易逐笔）"
      extra={<Badge tone="cyan">{ruleId} 命中 {rows.length} 笔 · 已成熟查准 {fmtPct(precision)}</Badge>}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="选择下钻规则">
          {RULES.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={ruleId === r.id}
              onClick={() => { setRuleId(r.id); setShown(12); setFocusId(null); }}
              className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${ruleId === r.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
            >
              {r.id}
            </button>
          ))}
        </div>
        <div className="flex gap-1" role="group" aria-label="按标签过滤">
          {(["全部", "真欺诈", "良性"] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={labelFilter === l}
              onClick={() => { setLabelFilter(l); setShown(12); }}
              className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${labelFilter === l ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
            >
              {l}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text)]">
          <input
            type="checkbox"
            checked={onlyExclusive}
            onChange={(e) => { setOnlyExclusive(e.target.checked); setShown(12); }}
            aria-label="仅看独占命中"
            className="h-4 w-4 accent-cyan-500"
          />
          仅独占命中（只被本规则命中）
        </label>
        <button
          type="button"
          onClick={() =>
            logAudit("规则实验室", `命中样本下钻 ${ruleId} ${ruleById(ruleId)?.name}：过滤后 ${rows.length} 笔（标签=${labelFilter}${onlyExclusive ? "，仅独占" : ""}），已成熟查准 ${fmtPct(precision)}（脱敏构造命中日志）。`)
          }
          className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
        >
          记录下钻到审计日志
        </button>
      </div>
      <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
        {ruleId} {ruleById(ruleId)?.name}：{ruleById(ruleId)?.condition}。样本为 6 周脱敏构造命中日志，按金额降序；点任一样本看特征值快照、共同命中规则与标签成熟状态。
      </p>
      <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div>
          {rows.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">当前过滤下无命中样本，放宽标签或独占条件再试。</p>
          ) : (
            <ul className="space-y-1.5">
              {rows.slice(0, shown).map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-pressed={focusId === t.id}
                    onClick={() => setFocusId(focusId === t.id ? null : t.id)}
                    className={`flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border p-2.5 text-left text-sm ${
                      focusId === t.id ? "border-[var(--accent)] bg-[var(--surface-2)]" : "border-[var(--border)]"
                    }`}
                  >
                    <span className="mono text-xs text-[var(--dim)]">{t.id} · {t.dateLabel}</span>
                    <span className="font-semibold text-[var(--text)]">{fmtMoney(t.amount)}</span>
                    <Badge tone={t.label === "真欺诈" ? "red" : "green"}>{t.label}</Badge>
                    {t.hits.length === 1 && <Badge tone="cyan">独占命中</Badge>}
                    <span className="mono ml-auto text-xs text-[var(--dim)]">
                      风险分 {t.score} · {decisionOf(t)} · 命中 {t.hits.map((h) => h.id).join("+")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {rows.length > shown && (
            <button
              type="button"
              onClick={() => setShown((s) => s + 12)}
              className="mt-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
            >
              再看 12 笔（共 {rows.length} 笔）
            </button>
          )}
        </div>
        <div className="rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--text)]">
          {!focus ? (
            <p className="text-[var(--dim)]">点左侧任一样本，这里展示命中边属性：特征值快照、处置动作、确认标签与成熟状态——汇总指标必须能逐笔解释。</p>
          ) : (
            <>
              <p className="flex flex-wrap items-center gap-2">
                <b>{focus.id}</b>
                <Badge tone={focus.label === "真欺诈" ? "red" : "green"}>标签 {focus.label}</Badge>
                <span className="mono text-xs text-[var(--dim)]">{focus.dateLabel} · 第{focus.week}周</span>
              </p>
              <ul className="mt-2 space-y-1">
                <li>金额 <b className="mono">{fmtMoney(focus.amount)}</b> · 时段 {String(focus.hour).padStart(2, "0")}:00 · 收款方风险 {focus.merchantRisk}</li>
                <li>新设备 {focus.newDevice ? "是" : "否"} · 异地IP {focus.remoteIp ? `是（≈${focus.ipDistanceKm}km）` : "否"} · 图关联度 {focus.graphScore} · 快进快出 {focus.fastInOut ? `是（留存 ${focus.stayMinutes} 分钟）` : "否"}</li>
                <li>{ruleId} 特征值快照：<span className="mono text-[13px]">{snapshotFor(focus, ruleId)}</span></li>
                <li>共同命中：{focus.hits.map((h) => `${h.id} ${ruleById(h.id)?.name}（+${h.points}）`).join("、")}</li>
                <li>合成风险分 {focus.score} · 处置 {decisionOf(focus)}</li>
                <li>
                  标签确认：{focus.confirmDelayDays !== null ? `T+${focus.confirmDelayDays} · ${focus.confirmSource}` : "未回流"}；
                  {isCanonMatured(focus, labelOverrides) ? "已满成熟窗口，计入指标" : "待成熟，不计入指标（point-in-time）"}
                </li>
              </ul>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

type ScanParam = "threshold" | "r5Graph" | "r1Amount" | "r3Low";
const SCAN_DEFS: { key: ScanParam; label: string; values: number[]; format: (v: number) => string }[] = [
  { key: "threshold", label: "拦截线", values: [25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80], format: (v) => `${v}` },
  { key: "r5Graph", label: "R5 图关联度阈值", values: [35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90], format: (v) => `${v}` },
  { key: "r1Amount", label: "R1 金额下限", values: [10000, 15000, 20000, 25000, 30000, 40000, 50000, 60000, 80000], format: (v) => fmtMoney(v) },
  { key: "r3Low", label: "R3 区间下限", values: [30000, 35000, 40000, 43000, 45000, 47000, 49000], format: (v) => fmtMoney(v) },
];

function ThresholdScan({ cfg, logAudit, labelOverrides }: { cfg: RuleConfig; logAudit: (kind: string, detail: string) => void; labelOverrides: LabelOverrides }) {
  const [param, setParam] = useState<ScanParam>("r5Graph");
  const def = SCAN_DEFS.find((d) => d.key === param) ?? SCAN_DEFS[0]!;
  const matured = useMemo(() => maturedSample(labelOverrides), [labelOverrides]);
  const points = useMemo(
    () =>
      def.values.map((v) => {
        const c = { ...cfg, [param]: v } as RuleConfig;
        const m = confusion(matured, (t) => scoreTxn(t, c).score, c.threshold);
        return {
          v,
          recall: m.recall,
          precision: m.precision,
          fpr: m.fpr,
          review: m.flagged,
          loss: m.missedAmt,
        };
      }),
    [def, param, cfg, matured],
  );
  const currentV = cfg[param];
  const maxReview = Math.max(1, ...points.map((p) => p.review));
  const xOf = (i: number) => 36 + (i / Math.max(1, points.length - 1)) * 540;
  const lineOf = (pick: (p: (typeof points)[number]) => number, max: number) =>
    points.map((p, i) => `${xOf(i)},${185 - (pick(p) / max) * 155}`).join(" ");
  const best = [...points].sort((a, b) => b.recall - b.fpr * 2 - (a.recall - a.fpr * 2))[0];

  return (
    <Panel title="阈值扫描曲线（单参数扫描，其余保持实验室当前值）">
      <div className="flex flex-wrap items-center gap-2">
        {SCAN_DEFS.map((d) => (
          <button
            key={d.key}
            type="button"
            aria-pressed={param === d.key}
            onClick={() => setParam(d.key)}
            className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
              param === d.key ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--dim)]"
            }`}
          >
            {d.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() =>
            logAudit("规则实验室", `阈值扫描「${def.label}」（已成熟样本 ${matured.length} 笔）：当前值 ${def.format(currentV)}，扫描 ${points.length} 个点，查全范围 ${fmtPct(Math.min(...points.map((p) => p.recall)), 0)}–${fmtPct(Math.max(...points.map((p) => p.recall)), 0)}，误报范围 ${fmtPct(Math.min(...points.map((p) => p.fpr)), 2)}–${fmtPct(Math.max(...points.map((p) => p.fpr)), 2)}（脱敏构造真算）。`)
          }
          className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
        >
          记录扫描到审计日志
        </button>
      </div>
      <svg viewBox="0 0 620 220" className="mt-2 w-full" role="img" aria-label={`${def.label}扫描曲线`}>
        <line x1={36} y1={185} x2={576} y2={185} stroke="var(--border)" />
        <line x1={36} y1={30} x2={36} y2={185} stroke="var(--border)" />
        <polyline points={lineOf((p) => p.recall, 1)} fill="none" stroke="#22d3ee" strokeWidth={2.5} />
        <polyline points={lineOf((p) => p.precision, 1)} fill="none" stroke="#34d399" strokeWidth={2.5} />
        <polyline points={lineOf((p) => p.fpr, Math.max(0.05, ...points.map((p) => p.fpr)))} fill="none" stroke="#f87171" strokeWidth={2.5} />
        <polyline points={lineOf((p) => p.review, maxReview)} fill="none" stroke="#fbbf24" strokeWidth={2.5} strokeDasharray="6 4" />
        {points.map((p, i) => (
          <g key={p.v}>
            <circle cx={xOf(i)} cy={185 - p.recall * 155} r={p.v === currentV ? 6 : 3.5} fill={p.v === currentV ? "#f87171" : "#22d3ee"} stroke="var(--surface)" strokeWidth={1.5}>
              <title>{`${def.label}=${def.format(p.v)}：查全 ${fmtPct(p.recall)}，查准 ${fmtPct(p.precision)}，误报 ${fmtPct(p.fpr, 2)}，队列 ${p.review} 笔，资损 ${fmtMoney(p.loss)}`}</title>
            </circle>
            <text x={xOf(i)} y={205} textAnchor="middle" fontSize={10.5} style={{ fill: p.v === currentV ? "#f87171" : "var(--dim)", fontWeight: p.v === currentV ? 700 : 400 }}>
              {def.format(p.v).replace("¥", "")}
            </text>
          </g>
        ))}
        <text x={576} y={205} textAnchor="end" fontSize={11} style={{ fill: "var(--dim)" }}>{def.label} →</text>
      </svg>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
        <span><b className="text-cyan-500">— 查全率</b></span>
        <span><b className="text-emerald-500">— 查准率</b></span>
        <span><b className="text-red-500">— 误报率</b>（归一）</span>
        <span><b className="text-amber-500">┄ 处置队列</b>（归一）</span>
        <span>红点为实验室当前值 {def.format(currentV)}；悬停看每点四指标。</span>
      </p>
      {best && (
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          扫描内综合工作点（查全 − 2×误报 最大，PoC 口径）：{def.label} = <b className="text-[var(--text)]">{def.format(best.v)}</b>，
          查全 {fmtPct(best.recall)}、查准 {fmtPct(best.precision)}、误报 {fmtPct(best.fpr, 2)}、队列 {best.review} 笔、资损 {fmtMoney(best.loss)}。
          工作点只作影子验证候选，不直接改现网。
        </p>
      )}
    </Panel>
  );
}

interface ConflictRow {
  pair: string;
  kind: "冗余重叠" | "包含关系" | "误报共振" | "参数带重叠";
  severity: "高" | "中" | "低";
  evidence: string;
  suggestion: string;
}

function detectConflicts(labelOverrides: LabelOverrides): ConflictRow[] {
  const rows: ConflictRow[] = [];
  const eff = effectiveTxns(labelOverrides);
  const hitsOf = new Map(RULES.map((r) => [r.id, eff.filter((t) => t.hits.some((h) => h.id === r.id))]));
  for (let i = 0; i < RULES.length; i++) {
    for (let j = i + 1; j < RULES.length; j++) {
      const a = RULES[i]!;
      const b = RULES[j]!;
      const aHits = hitsOf.get(a.id) ?? [];
      const bHits = hitsOf.get(b.id) ?? [];
      const bIds = new Set(bHits.map((t) => t.id));
      const co = aHits.filter((t) => bIds.has(t.id));
      if (co.length === 0) continue;
      const jaccard = co.length / (aHits.length + bHits.length - co.length);
      const containment = co.length / Math.min(aHits.length, bHits.length);
      const coBenign = co.filter((t) => t.label === "良性").length;
      const coPrecision = co.length ? co.filter((t) => t.label === "真欺诈").length / co.length : 0;
      if (containment >= 0.8) {
        const smaller = aHits.length <= bHits.length ? a : b;
        const larger = smaller === a ? b : a;
        rows.push({
          pair: `${a.id} × ${b.id}`,
          kind: "包含关系",
          severity: "高",
          evidence: `${smaller.id} 命中 ${Math.min(aHits.length, bHits.length)} 笔中 ${co.length} 笔同时被 ${larger.id} 命中（包含率 ${fmtPct(containment, 0)}，Jaccard ${jaccard.toFixed(2)}）。`,
          suggestion: `${smaller.id} 独占贡献接近于零：评估下线或改条件拉开区分度，下线前看边际贡献与覆盖场景。`,
        });
      } else if (jaccard >= 0.3) {
        rows.push({
          pair: `${a.id} × ${b.id}`,
          kind: "冗余重叠",
          severity: jaccard >= 0.45 ? "高" : "中",
          evidence: `共同命中 ${co.length} 笔，Jaccard ${jaccard.toFixed(2)}（${a.id} ${aHits.length} 笔 / ${b.id} ${bHits.length} 笔），共同命中查准 ${fmtPct(coPrecision, 0)}。`,
          suggestion: "计分重复叠加会放大同一信号：考虑合并条件、降单条计分，或把一条改造成另一条的加分项。",
        });
      }
      if (co.length >= 30 && coPrecision < 0.35) {
        rows.push({
          pair: `${a.id} × ${b.id}`,
          kind: "误报共振",
          severity: "中",
          evidence: `共同命中 ${co.length} 笔中良性 ${coBenign} 笔，共同命中查准仅 ${fmtPct(coPrecision, 0)}——两条规则在同一批良性交易上共振误报。`,
          suggestion: "查共同命中的良性样本特征（如家庭共享、大额正常支出），给组合命中加良性解释豁免或抬组合计分门槛。",
        });
      }
    }
  }
  const bandOverlap = eff.filter(
    (t) => t.hits.some((h) => h.id === "R1") && t.hits.some((h) => h.id === "R3"),
  ).length;
  if (bandOverlap > 0) {
    rows.push({
      pair: "R1 × R3",
      kind: "参数带重叠",
      severity: "低",
      evidence: `R1 金额带（≥¥30,000 夜间）与 R3 贴近限额带（¥45,000–50,000）重叠，样本中 ${bandOverlap} 笔同时命中两条，单笔最高叠加 +50 分。`,
      suggestion: "参数带重叠本身合理（夜间贴限额更可疑），但调 R1 下限或 R3 区间时要联动评估叠加计分，避免误报陡升。",
    });
  }
  const order = { 高: 0, 中: 1, 低: 2 } as const;
  return rows.sort((x, y) => order[x.severity] - order[y.severity]);
}

function ConflictDetection({ logAudit, labelOverrides }: { logAudit: (kind: string, detail: string) => void; labelOverrides: LabelOverrides }) {
  const conflicts = useMemo(() => detectConflicts(labelOverrides), [labelOverrides]);
  return (
    <Panel
      title="规则冲突检测（共同命中集合运算真算）"
      extra={<Badge tone={conflicts.some((c) => c.severity === "高") ? "red" : "amber"}>{conflicts.length} 项冲突信号</Badge>}
    >
      <p className="text-sm leading-6 text-[var(--dim)]">
        在 6 周构造命中日志上两两计算规则共同命中：包含率 ≥80% 标包含关系，Jaccard ≥0.30 标冗余重叠，
        共同命中 ≥30 笔且查准 &lt;35% 标误报共振，另查参数带重叠。冲突不是错误——是计分叠加与治理取舍的信号，处置前结合独占/边际贡献判断。
      </p>
      {conflicts.length === 0 ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-[var(--text)]">
          <CheckCircle2 size={16} className="text-emerald-500" /> 未检出冲突信号：规则间共同命中与误报共振均在阈值内。
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {conflicts.map((c, i) => (
            <li key={`${c.pair}-${c.kind}-${i}`} className="rounded-lg border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={c.severity === "高" ? "red" : c.severity === "中" ? "amber" : "gray"}>{c.severity} · {c.kind}</Badge>
                <span className="font-bold text-[var(--text)]">{c.pair}</span>
                <span className="text-xs text-[var(--dim)]">
                  {c.pair.split(" × ").map((id) => `${id} ${ruleById(id)?.name ?? ""}`).join(" / ")}
                </span>
              </div>
              <p className="mt-1 text-sm leading-6 text-[var(--text)]">{c.evidence}</p>
              <p className="text-sm leading-6 text-[var(--dim)]">建议：{c.suggestion}</p>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={() =>
          logAudit("规则实验室", `规则冲突检测：检出 ${conflicts.length} 项（${conflicts.map((c) => `${c.pair} ${c.kind}/${c.severity}`).join("，") || "无"}），基于构造命中日志共同命中集合运算。`)
        }
        className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
      >
        记录冲突检测到审计日志
      </button>
    </Panel>
  );
}

function LifecycleBoard({
  lifecycle,
  onTransition,
}: {
  lifecycle: LifecycleRow[];
  onTransition: (args: { ruleId: string; fromState: LifecycleState; toState: LifecycleState; reason: string }) => Promise<void>;
}) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const stateOf = (rule: (typeof LIFECYCLE_RULES)[number]): LifecycleState =>
    lifecycle.find((l) => l.ruleId === rule.id)?.state ?? rule.initialState;
  const rowOf = (ruleId: string) => lifecycle.find((l) => l.ruleId === ruleId);

  const transition = async (ruleId: string, fromState: LifecycleState, toState: LifecycleState) => {
    setBusyId(ruleId);
    setError("");
    try {
      await onTransition({ ruleId, fromState, toState, reason: (reasons[ruleId] ?? "").trim() });
      setReasons((prev) => ({ ...prev, [ruleId]: "" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "状态流转保存失败，请重试。");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Panel
      title="规则生命周期（草稿 → 影子 → 上线 → 下线）"
      extra={<Badge tone="cyan">状态流转持久保存 · 写审计日志</Badge>}
    >
      <ol className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--text)]" aria-label="生命周期状态流">
        {LIFECYCLE_STATES.map((s, i, arr) => (
          <li key={s} className="flex items-center gap-1.5">
            <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1">
              {s}（{LIFECYCLE_RULES.filter((r) => stateOf(r) === s).length}）
            </span>
            {i < arr.length - 1 && <span className="text-[var(--dim)]">→</span>}
          </li>
        ))}
        <li className="text-xs font-normal text-[var(--dim)]">影子可退回草稿，下线可回影子/草稿重新验证</li>
      </ol>
      <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
        R1–R6 为在网规则（初始上线），R7 草稿、R8 影子为候选规则（未入图：影子达标上线后才建实体与命中边）。
        流转真保存、刷新不丢，并写入审计日志（类型「规则生命周期」）；上线闸门仍需影子判据达标 + 人工批准，本板只做状态流转与留痕。
      </p>
      {error && (
        <p className="mt-2 flex items-center gap-2 rounded-lg border border-red-500/50 bg-red-500/10 p-2.5 text-sm text-red-500" role="alert">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {LIFECYCLE_RULES.map((rule) => {
          const state = stateOf(rule);
          const row = rowOf(rule.id);
          return (
            <li key={rule.id} className="rounded-lg border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[var(--text)]">{rule.id} {rule.name}</span>
                <Badge tone={LIFECYCLE_TONE[state]}>{state}</Badge>
                <span className="text-xs text-[var(--dim)]">{rule.version} · {rule.inGraph ? "已入图" : "未入图（候选）"}</span>
                {row && (
                  <span className="ml-auto text-xs text-[var(--dim)]">
                    最近流转：{row.updatedBy} · {new Date(row.createdAt).toLocaleString("zh-CN")}{row.reason ? ` · ${row.reason}` : ""}
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm leading-6 text-[var(--dim)]">条件：{rule.condition} · {rule.note}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  {...FIELDS.saveLifecycle.reason}
                  aria-label={`${rule.id} 流转理由`}
                  value={reasons[rule.id] ?? ""}
                  onChange={(e) => setReasons((prev) => ({ ...prev, [rule.id]: e.target.value }))}
                  placeholder="流转理由（可选，写入审计）"
                  className="min-w-52 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]"
                />
                {LIFECYCLE_NEXT[state].map((next) => (
                  <button
                    key={next}
                    type="button"
                    disabled={busyId === rule.id}
                    onClick={() => void transition(rule.id, state, next)}
                    title={LIFECYCLE_GATE[`${state}→${next}`]}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50 ${
                      next === "上线"
                        ? "bg-emerald-600 text-white"
                        : next === "下线"
                          ? "border border-red-500/50 text-red-500"
                          : "bg-[var(--accent)] text-[var(--on-accent)]"
                    }`}
                  >
                    {busyId === rule.id ? "保存中…" : `${state} → ${next}`}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                {LIFECYCLE_NEXT[state].map((next) => `${state}→${next}：${LIFECYCLE_GATE[`${state}→${next}`]}`).join("；")}
              </p>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}


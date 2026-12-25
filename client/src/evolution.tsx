import { useMemo, useState } from "react";
import { CheckCircle2, Dna, RotateCcw, ShieldAlert, Sparkles } from "lucide-react";
import { Badge, Panel } from "./views";

// 自我进化闭环（机制演示）：处置反馈回流成标签 -> 自动生成进化建议 ->
// 人工批准 -> 影子模式双跑对账 -> 达标上线 / 不达标退回 -> 可回滚。
// 全部数值为脱敏构造样例，用于演示机制，不代表真实系统表现。

type SuggestionStatus = "pending" | "experiment" | "applied" | "experiment_failed" | "active" | "rolled_back" | "rejected";

interface Suggestion {
  id: string;
  type: "阈值调整" | "特征权重更新" | "新增推断边规则" | "场景特征增删";
  title: string;
  detail: string;
  basisSamples: number;
  recallDelta: number; // pt
  fprDelta: number; // pt
  risk: "高" | "中" | "低";
  unlockBatches: number; // 需要累计回流批次数
  versionNote: string;
}

const SUGGESTIONS: Suggestion[] = [
  {
    id: "EV-01", type: "阈值调整", title: "R5 图特征团伙关联度阈值 70 → 62",
    detail: "近三批处置标签显示，关联度 62–70 区间的交易确认欺诈占比 71%，当前阈值漏检集中在此带。",
    basisSamples: 1240, recallDelta: 3.2, fprDelta: 0.04, risk: "中", unlockBatches: 0,
    versionNote: "规则 R5 阈值下调",
  },
  {
    id: "EV-02", type: "特征权重更新", title: "团伙场景「共享设备客户数」权重 3 → 4",
    detail: "该特征在确认团伙案件中的命中率持续上升，重要性漂移 +38%，建议提权。",
    basisSamples: 860, recallDelta: 2.1, fprDelta: 0.02, risk: "低", unlockBatches: 0,
    versionNote: "团伙特征集权重更新",
  },
  {
    id: "EV-03", type: "新增推断边规则", title: "同 IP + 同设备组合建边（置信度 0.80）",
    detail: "回溯标签发现 37 对确认同伙此前无推断边，共同特征为同 IP 且同设备但手机号不同。新增组合建边规则可补齐。",
    basisSamples: 2100, recallDelta: 4.5, fprDelta: 0.11, risk: "高", unlockBatches: 0,
    versionNote: "新增组合推断边规则（只建边不合并）",
  },
  {
    id: "EV-04", type: "场景特征增删", title: "薅羊毛：新增「券码转售关联」特征，删除「活动时段集中度」",
    detail: "新特征在标注样本上预期区分度高；被删特征近两月重要性持续垫底且与活动排期强相关，噪声大于信号。",
    basisSamples: 640, recallDelta: 1.8, fprDelta: -0.03, risk: "中", unlockBatches: 2,
    versionNote: "薅羊毛特征集增删",
  },
  {
    id: "EV-05", type: "阈值调整", title: "合成风险分拦截线 45 → 42",
    detail: "标签积累后重估工作点：拦截线下移预估查全提升，但误报增幅接近容忍上限，需影子验证裁决。",
    basisSamples: 1680, recallDelta: 2.6, fprDelta: 0.23, risk: "中", unlockBatches: 3,
    versionNote: "拦截线下移",
  },
  {
    id: "EV-06", type: "特征权重更新", title: "账号盗用「改密后转账间隔」权重 3 → 4",
    detail: "盗用案件中改密-转账间隔中位数由 41 分钟缩短至 18 分钟，攻击节奏加快，该特征区分度上升。",
    basisSamples: 520, recallDelta: 1.5, fprDelta: 0.01, risk: "低", unlockBatches: 4,
    versionNote: "盗用特征集权重更新",
  },
];

// 每批反馈回流的确定性增量（处置结论/外呼确认/公安反馈/客户申诉汇总）
const FEEDBACK_BATCHES = [
  { fraud: 46, benign: 128, pending: 14, source: "处置结论 132 · 外呼确认 41 · 申诉复核 15" },
  { fraud: 52, benign: 121, pending: 11, source: "处置结论 140 · 公安反馈 18 · 外呼确认 26" },
  { fraud: 39, benign: 136, pending: 17, source: "处置结论 128 · 申诉复核 33 · 外呼确认 31" },
  { fraud: 58, benign: 117, pending: 9, source: "处置结论 146 · 公安反馈 22 · 外呼确认 16" },
  { fraud: 44, benign: 130, pending: 13, source: "处置结论 135 · 外呼确认 38 · 申诉复核 14" },
  { fraud: 49, benign: 124, pending: 12, source: "处置结论 141 · 公安反馈 15 · 外呼确认 29" },
];

const DRIFT_FEATURES = [
  { name: "共享设备客户数", color: "#f87171", values: [0.42, 0.45, 0.47, 0.52, 0.55, 0.58, 0.61, 0.64] },
  { name: "图特征团伙关联度", color: "#38bdf8", values: [0.55, 0.54, 0.56, 0.57, 0.56, 0.58, 0.59, 0.60] },
  { name: "新设备登录标记", color: "#34d399", values: [0.61, 0.60, 0.59, 0.58, 0.57, 0.56, 0.55, 0.54] },
  { name: "夜间大额规则", color: "#fbbf24", values: [0.48, 0.47, 0.45, 0.44, 0.43, 0.42, 0.41, 0.40] },
  { name: "改密后转账间隔", color: "#a78bfa", values: [0.30, 0.32, 0.34, 0.38, 0.41, 0.44, 0.47, 0.50] },
];
const DRIFT_VERSIONS = ["v1.0", "v1.2", "v1.4", "v1.6", "v1.8", "v2.0", "v2.2", "v2.3"];

interface VersionEntry {
  version: string;
  date: string;
  note: string;
  state: "当前" | "历史" | "已回滚";
}
interface LogEntry {
  time: string;
  text: string;
  tone: "green" | "amber" | "red" | "cyan" | "gray";
}

const STATUS_LABEL: Record<SuggestionStatus, string> = {
  pending: "待启动小流量实验",
  experiment: "小流量实验中",
  applied: "实验达标 · 已自动申请上线，待人工批准",
  experiment_failed: "实验不达标",
  active: "已生效",
  rolled_back: "已回滚",
  rejected: "已拒绝",
};

export function EvolutionView({
  logAudit,
  annotatedLabels = { fraud: 0, benign: 0, pending: 0 },
  onSaveExperiment,
}: {
  logAudit: (kind: string, detail: string) => void;
  annotatedLabels?: { fraud: number; benign: number; pending: number };
  onSaveExperiment?: (args: {
    name: string;
    kind: string;
    strategyId: string;
    verdict: string;
    detail: string;
  }) => Promise<void>;
}) {
  const [batches, setBatches] = useState(0);
  const [status, setStatus] = useState<Record<string, SuggestionStatus>>(() =>
    Object.fromEntries(SUGGESTIONS.map((s) => [s.id, "pending" as SuggestionStatus])),
  );
  const [versions, setVersions] = useState<VersionEntry[]>([
    { version: "v2.3.0", date: "2026-12-14", note: "团伙社区特征入模 + 拦截线 45", state: "当前" },
    { version: "v2.2.0", date: "2026-11-28", note: "新增家庭良性推断边，误报回流降噪", state: "历史" },
    { version: "v2.0.0", date: "2026-11-02", note: "图特征接入决策链（70ms 预算内）", state: "历史" },
    { version: "v1.6.0", date: "2026-10-09", note: "规则 R3 贴近限额区间上线", state: "历史" },
    { version: "v1.0.0", date: "2026-09-01", note: "规则基线（R1/R2/R4）", state: "历史" },
  ]);
  const [log, setLog] = useState<LogEntry[]>([
    { time: "2026-12-14", text: "v2.3.0 上线：影子双跑 7 天，查全 +2.4pt、误报 +0.03pt，达标放行。", tone: "green" },
    { time: "2026-12-02", text: "建议 EV-00（夜间窗口扩至 6 点）影子验证误报增幅超限，退回未上线。", tone: "amber" },
    { time: "2026-11-28", text: "v2.2.0 上线：家庭良性推断边生效，家庭共享误报下降。", tone: "green" },
  ]);
  const [shadowId, setShadowId] = useState<string | null>(null);
  const [trafficPct, setTrafficPct] = useState(5);

  const labels = useMemo(() => {
    const base = {
      fraud: 210 + annotatedLabels.fraud,
      benign: 590 + annotatedLabels.benign,
      pending: 60 + annotatedLabels.pending,
    };
    for (let i = 0; i < batches; i++) {
      const b = FEEDBACK_BATCHES[i % FEEDBACK_BATCHES.length]!;
      base.fraud += b.fraud;
      base.benign += b.benign;
      base.pending += b.pending;
    }
    return base;
  }, [batches, annotatedLabels]);
  const totalLabels = labels.fraud + labels.benign + labels.pending;
  const currentVersion = versions.find((v) => v.state === "当前")?.version ?? "v2.3.0";

  const pushLog = (text: string, tone: LogEntry["tone"]) =>
    setLog((prev) => [{ time: `演示时钟 T+${batches}批`, text, tone }, ...prev]);

  const simulateFeedback = () => {
    const b = FEEDBACK_BATCHES[batches % FEEDBACK_BATCHES.length]!;
    const next = batches + 1;
    setBatches(next);
    const unlocked = SUGGESTIONS.filter((s) => s.unlockBatches === next);
    pushLog(
      `第 ${next} 批处置反馈回流：确认欺诈 +${b.fraud}、确认良性 +${b.benign}、待复核 +${b.pending}（${b.source}）。标签池累计 ${totalLabels + b.fraud + b.benign + b.pending} 条。${unlocked.length ? `标签积累触发新建议：${unlocked.map((s) => s.id).join("、")}。` : ""}`,
      "cyan",
    );
    logAudit("进化", `处置反馈回流第 ${next} 批：欺诈标签 +${b.fraud}、良性 +${b.benign}（脱敏构造演示）。${unlocked.length ? `自动生成进化建议 ${unlocked.map((s) => s.id).join("、")}。` : ""}`);
  };

  const shadowMetrics = (s: Suggestion) => {
    const sampleSize = trafficPct * 1000;
    // 小流量实验样本（脱敏构造）：实验流量占比决定样本量，现行 vs 候选对照
    const current = { recall: 82.6, fpr: 0.42, precision: 61.3, p99: 44 };
    const candidate = {
      recall: Math.round((current.recall + s.recallDelta) * 10) / 10,
      fpr: Math.round((current.fpr + s.fprDelta) * 100) / 100,
      precision: Math.round((current.precision + s.recallDelta * 0.8 - s.fprDelta * 18) * 10) / 10,
      p99: current.p99 + (s.type === "新增推断边规则" ? 6 : 1),
    };
    const pass = candidate.recall > current.recall && s.fprDelta <= 0.15 && candidate.p99 <= 50;
    return { current, candidate, pass, sampleSize };
  };

  const act = (s: Suggestion, action: "approve" | "reject" | "runShadow" | "activate" | "rollback" | "returnSuggestion") => {
    if (action === "approve") {
      setStatus((prev) => ({ ...prev, [s.id]: "experiment" }));
      setShadowId(s.id);
      pushLog(`建议 ${s.id}「${s.title}」自动启动小流量实验（${trafficPct}% 流量，候选版本真实决策、现行版本对照记录）。`, "cyan");
      logAudit("进化", `进化建议 ${s.id}「${s.title}」自动启动小流量实验（${trafficPct}% 流量，风险等级 ${s.risk}）；实验达标后自动申请上线，仍需人工批准才生效。`);
    } else if (action === "reject") {
      setStatus((prev) => ({ ...prev, [s.id]: "rejected" }));
      pushLog(`建议 ${s.id}「${s.title}」被人工拒绝，未启动小流量实验。`, "gray");
      logAudit("进化", `进化建议 ${s.id}「${s.title}」被人工拒绝。`);
    } else if (action === "runShadow") {
      const m = shadowMetrics(s);
      setStatus((prev) => ({ ...prev, [s.id]: m.pass ? "applied" : "experiment_failed" }));
      pushLog(
        `建议 ${s.id} 小流量实验完成（${trafficPct}% 流量，样本 ${m.sampleSize.toLocaleString()} 笔）：查全 ${m.current.recall}% → ${m.candidate.recall}%，误报 ${m.current.fpr}% → ${m.candidate.fpr}%，P99 ${m.candidate.p99}ms。${m.pass ? "达标，已自动提交上线申请，待人工批准。" : "不达标（误报增幅或延迟超限），建议退回。"}`,
        m.pass ? "green" : "amber",
      );
      logAudit("进化", `进化建议 ${s.id} 小流量实验（${trafficPct}%）${m.pass ? "达标，已自动申请上线（待人工批准）" : "不达标"}：查全 ${m.current.recall}%→${m.candidate.recall}%，误报 ${m.current.fpr}%→${m.candidate.fpr}%（脱敏构造实验样本）。`);
      void onSaveExperiment?.({
        name: `小流量实验 ${s.id} · ${s.title}`,
        kind: "小流量实验",
        strategyId: s.id === "EV-05" ? "STG-V13" : "STG-V12",
        verdict: m.pass ? "实验达标，已自动申请上线，待人工批准" : "实验不达标，建议退回",
        detail: `${trafficPct}% 流量样本 ${m.sampleSize.toLocaleString()} 笔：查全 ${m.current.recall}%→${m.candidate.recall}%，误报 ${m.current.fpr}%→${m.candidate.fpr}%，精确率 ${m.current.precision}%→${m.candidate.precision}%，P99 ${m.candidate.p99}ms。脱敏构造实验样本。`,
      });
    } else if (action === "activate") {
      const minor = Number(currentVersion.split(".")[1] ?? 3) + 1;
      const nextVersion = `v2.${minor}.0`;
      setStatus((prev) => ({ ...prev, [s.id]: "active" }));
      setVersions((prev) => [
        { version: nextVersion, date: `演示时钟 T+${batches}批`, note: `${s.id}：${s.versionNote}`, state: "当前" as const },
        ...prev.map((v) => (v.state === "当前" ? { ...v, state: "历史" as const } : v)),
      ]);
      setShadowId(null);
      pushLog(`建议 ${s.id} 上线生效，版本 ${currentVersion} → ${nextVersion}（${s.versionNote}）。保留回滚点。`, "green");
      logAudit("进化", `进化建议 ${s.id}「${s.title}」实验达标自动申请后经人工批准上线，版本 ${currentVersion} → ${nextVersion}，可回滚。`);
    } else if (action === "rollback") {
      setStatus((prev) => ({ ...prev, [s.id]: "rolled_back" }));
      setVersions((prev) => {
        const cur = prev.find((v) => v.state === "当前");
        const fallback = prev.find((v) => v.state === "历史");
        return prev.map((v) => {
          if (cur && v.version === cur.version) return { ...v, state: "已回滚" as const };
          if (fallback && v.version === fallback.version) return { ...v, state: "当前" as const };
          return v;
        });
      });
      pushLog(`建议 ${s.id} 已回滚，版本恢复至上一稳定版。回滚原因与影响已留痕，标签继续积累待重新评估。`, "red");
      logAudit("进化", `进化建议 ${s.id}「${s.title}」已回滚至上一稳定版本。`);
    } else if (action === "returnSuggestion") {
      setStatus((prev) => ({ ...prev, [s.id]: "rejected" }));
      setShadowId(null);
      pushLog(`建议 ${s.id} 小流量实验不达标，已退回。现行版本 ${currentVersion} 不受影响。`, "amber");
      logAudit("进化", `进化建议 ${s.id} 小流量实验不达标退回，现行版本不变。`);
    }
  };

  const visibleSuggestions = SUGGESTIONS.filter((s) => batches >= s.unlockBatches);
  const lockedCount = SUGGESTIONS.length - visibleSuggestions.length;
  const shadowSuggestion = SUGGESTIONS.find((s) => s.id === shadowId);
  const shadowState = shadowSuggestion ? status[shadowSuggestion.id] : undefined;

  // 漂移图坐标
  const driftW = 640;
  const driftH = 210;
  const driftPoint = (i: number, v: number) => `${40 + i * ((driftW - 70) / (DRIFT_VERSIONS.length - 1))},${driftH - 30 - v * (driftH - 60)}`;

  return (
    <div className="space-y-4">
      <Panel
        title="自我进化闭环（机制演示）"
        extra={<Badge tone="cyan">当前版本 {currentVersion}</Badge>}
      >
        <ol className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--text)]" aria-label="进化闭环流程">
          {["处置反馈回流成标签", "标签积累自动生成建议", "自动跑小流量实验", "达标自动申请上线", "人工批准生效 / 不达标退回", "可回滚"].map((step, i, arr) => (
            <li key={step} className="flex items-center gap-1.5">
              <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1">{i + 1}. {step}</span>
              {i < arr.length - 1 && <span className="text-[var(--dim)]">→</span>}
            </li>
          ))}
        </ol>
        <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
          机制演示：数值为脱敏构造样例。进化建议自动跑小流量实验（流量占比可调），达标自动提交上线申请；红线不变——仍须人工批准才生效，推断边规则只建边不合并实体，任何版本保留回滚点。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            实验流量
            <select
              aria-label="小流量实验流量占比"
              value={trafficPct}
              onChange={(e) => setTrafficPct(Number(e.target.value))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 font-semibold text-[var(--text)]"
            >
              <option value={1}>1%</option>
              <option value={5}>5%（PoC 建议）</option>
              <option value={10}>10%</option>
            </select>
          </label>
          <button
            type="button"
            onClick={simulateFeedback}
            className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
          >
            <Sparkles size={15} /> 模拟一批处置反馈回流
          </button>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--dim)]">
            <span>标签池 <b className="mono text-[var(--text)]">{totalLabels.toLocaleString()}</b> 条</span>
            <span>确认欺诈 <b className="mono text-red-500">{labels.fraud}</b></span>
            <span>确认良性 <b className="mono text-emerald-500">{labels.benign}</b></span>
            <span>待复核 <b className="mono text-amber-500">{labels.pending}</b></span>
            <span>已回流 <b className="mono text-[var(--text)]">{batches}</b> 批</span>
          </div>
        </div>
        <div className="mt-3 flex h-3 overflow-hidden rounded-full" role="img" aria-label="标签池构成">
          <div className="bg-red-500/80" style={{ width: `${(labels.fraud / totalLabels) * 100}%` }} />
          <div className="bg-emerald-500/70" style={{ width: `${(labels.benign / totalLabels) * 100}%` }} />
          <div className="bg-amber-500/80" style={{ width: `${(labels.pending / totalLabels) * 100}%` }} />
        </div>
        <p className="mt-1 text-xs text-[var(--dim)]">标签来源：告警处置结论、外呼核实、公安反馈、客户申诉复核，以及调查员工作台标注回流（真欺诈 {annotatedLabels.fraud} · 误报 {annotatedLabels.benign} · 待观察 {annotatedLabels.pending}，实时计入）。良性标签回流是压误报的关键，家庭共享等良性解释优先入池。</p>
      </Panel>

      <Panel title={`进化建议（${visibleSuggestions.length} 条${lockedCount ? `，另有 ${lockedCount} 条待标签积累触发` : ""}）`}>
        <ul className="space-y-3">
          {visibleSuggestions.map((s) => {
            const st = status[s.id] ?? "pending";
            return (
              <li key={s.id} className="rounded-lg border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono text-xs text-[var(--dim)]">{s.id}</span>
                  <Badge tone="cyan">{s.type}</Badge>
                  <Badge tone={s.risk === "高" ? "red" : s.risk === "中" ? "amber" : "green"}>风险 {s.risk}</Badge>
                  <Badge tone={st === "active" ? "green" : st === "experiment_failed" || st === "rolled_back" ? "red" : st === "rejected" ? "gray" : "amber"}>
                    {STATUS_LABEL[st]}
                  </Badge>
                </div>
                <p className="mt-1.5 font-bold text-[var(--text)]">{s.title}</p>
                <p className="mt-0.5 text-sm leading-6 text-[var(--dim)]">{s.detail}</p>
                <p className="mono mt-1.5 text-xs leading-5 text-[var(--dim)]">
                  依据：标注样本 {s.basisSamples.toLocaleString()} 条 · 预估查全 {s.recallDelta >= 0 ? "+" : ""}{s.recallDelta}pt · 预估误报 {s.fprDelta >= 0 ? "+" : ""}{s.fprDelta}pt（脱敏构造预估，小流量实验裁决）
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {st === "pending" && (
                    <>
                      <button type="button" onClick={() => act(s, "approve")} className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)]">
                        <CheckCircle2 size={14} /> 自动启动小流量实验
                      </button>
                      <button type="button" onClick={() => act(s, "reject")} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]">
                        拒绝
                      </button>
                    </>
                  )}
                  {st === "experiment" && (
                    <button type="button" onClick={() => act(s, "runShadow")} className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)]">
                      运行小流量实验对账
                    </button>
                  )}
                  {st === "applied" && (
                    <button type="button" onClick={() => act(s, "activate")} className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white">
                      <Dna size={14} /> 人工批准上线（已自动申请）
                    </button>
                  )}
                  {st === "experiment_failed" && (
                    <button type="button" onClick={() => act(s, "returnSuggestion")} className="rounded-lg border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">
                      退回建议（现行版本不变）
                    </button>
                  )}
                  {st === "active" && (
                    <button type="button" onClick={() => act(s, "rollback")} className="flex items-center gap-1 rounded-lg border border-red-500/50 px-3 py-1.5 text-sm font-semibold text-red-500">
                      <RotateCcw size={14} /> 回滚此建议
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {lockedCount > 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            还有 {lockedCount} 条建议未触发：继续模拟反馈回流，标签积累到阈值后自动生成（演示阈值：第 2/3/4 批各触发一条）。
          </p>
        )}
      </Panel>

      {shadowSuggestion && (shadowState === "experiment" || shadowState === "applied" || shadowState === "experiment_failed") && (
        <Panel title={`小流量实验：${shadowSuggestion.id} ${shadowSuggestion.title}`}>
          <ol className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--text)]">
            {["候选版本生成", `小流量实验（${trafficPct}% 流量真实决策）`, "指标对账", shadowState === "experiment" ? "等待对账" : shadowState === "applied" ? "达标已自动申请，待人工批准" : "不达标退回"].map((step, i, arr) => (
              <li key={step} className="flex items-center gap-1.5">
                <span className={`rounded-full border px-2.5 py-1 ${i === arr.length - 1 ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface-2)]"}`}>
                  {step}
                </span>
                {i < arr.length - 1 && <span className="text-[var(--dim)]">→</span>}
              </li>
            ))}
          </ol>
          {shadowState !== "experiment" ? (
            (() => {
              const m = shadowMetrics(shadowSuggestion);
              const rows: [string, string, string][] = [
                ["查全率", `${m.current.recall}%`, `${m.candidate.recall}%`],
                ["误报率", `${m.current.fpr}%`, `${m.candidate.fpr}%`],
                ["精确率", `${m.current.precision}%`, `${m.candidate.precision}%`],
                ["图查询 P99", `${m.current.p99}ms`, `${m.candidate.p99}ms`],
              ];
              return (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[420px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                        <th className="px-2 py-2 font-semibold">指标（实验样本 {m.sampleSize.toLocaleString()} 笔）</th>
                        <th className="px-2 py-2 font-semibold">现行 {currentVersion}</th>
                        <th className="px-2 py-2 font-semibold">候选版本</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(([name, cur, cand]) => (
                        <tr key={name} className="border-b border-[var(--border)] last:border-0">
                          <td className="px-2 py-2 text-[var(--text)]">{name}</td>
                          <td className="mono px-2 py-2 text-[var(--dim)]">{cur}</td>
                          <td className="mono px-2 py-2 font-bold text-[var(--text)]">{cand}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className={`mt-2 flex items-center gap-2 text-sm font-semibold ${m.pass ? "text-emerald-500" : "text-red-500"}`}>
                    {m.pass ? <CheckCircle2 size={16} /> : <ShieldAlert size={16} />}
                    {m.pass
                      ? "达标判据满足：查全提升、误报增幅 ≤0.15pt、P99 ≤50ms。已自动提交上线申请，人工批准后生效，保留回滚点。"
                      : "不达标：误报增幅超过 0.15pt 容忍上限。退回建议，现行版本不受影响。"}
                  </p>
                </div>
              );
            })()
          ) : (
            <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
              候选版本已在小流量上真实决策，现行版本同步对照记录。点击上方建议卡的「运行小流量实验对账」查看结果；达标将自动申请上线。
            </p>
          )}
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="特征重要性漂移（按版本）">
          <svg viewBox={`0 0 ${driftW} ${driftH}`} className="w-full" role="img" aria-label="特征重要性漂移图">
            {[0.2, 0.4, 0.6, 0.8].map((v) => (
              <g key={v}>
                <line x1={40} x2={driftW - 30} y1={driftH - 30 - v * (driftH - 60)} y2={driftH - 30 - v * (driftH - 60)} stroke="var(--border)" strokeDasharray="3 4" />
                <text x={34} y={driftH - 26 - v * (driftH - 60)} textAnchor="end" fontSize={11} style={{ fill: "var(--dim)" }}>{v.toFixed(1)}</text>
              </g>
            ))}
            {DRIFT_VERSIONS.map((v, i) => (
              <text key={v} x={40 + i * ((driftW - 70) / (DRIFT_VERSIONS.length - 1))} y={driftH - 10} textAnchor="middle" fontSize={11} style={{ fill: "var(--dim)" }}>
                {v}
              </text>
            ))}
            {DRIFT_FEATURES.map((feat) => (
              <g key={feat.name}>
                <polyline
                  points={feat.values.map((v, i) => driftPoint(i, v)).join(" ")}
                  fill="none"
                  stroke={feat.color}
                  strokeWidth={2.5}
                />
                <circle cx={40 + (feat.values.length - 1) * ((driftW - 70) / (DRIFT_VERSIONS.length - 1))} cy={driftH - 30 - (feat.values[feat.values.length - 1] ?? 0) * (driftH - 60)} r={4} fill={feat.color} />
              </g>
            ))}
          </svg>
          <ul className="mt-1 space-y-1 text-sm">
            {DRIFT_FEATURES.map((feat) => {
              const first = feat.values[0] ?? 0;
              const last = feat.values[feat.values.length - 1] ?? 0;
              const drift = ((last - first) / first) * 100;
              return (
                <li key={feat.name} className="flex flex-wrap items-center gap-2 text-[var(--text)]">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: feat.color }} />
                  {feat.name}
                  <span className="mono text-xs text-[var(--dim)]">{first.toFixed(2)} → {last.toFixed(2)}</span>
                  <Badge tone={Math.abs(drift) >= 30 ? "amber" : "gray"}>
                    漂移 {drift >= 0 ? "+" : ""}{drift.toFixed(0)}%{Math.abs(drift) >= 30 ? " · 触发权重建议" : ""}
                  </Badge>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            重要性为脱敏构造样例。漂移绝对值 ≥30% 自动生成特征权重更新建议（如 EV-02、EV-06），仍须小流量实验达标并人工批准。
          </p>
        </Panel>

        <div className="space-y-4">
          <Panel title="模型/规则版本迭代时间线">
            <ol className="space-y-2.5">
              {versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span className="mono font-bold text-[var(--text)]">{v.version}</span>
                  <Badge tone={v.state === "当前" ? "green" : v.state === "已回滚" ? "red" : "gray"}>{v.state}</Badge>
                  <span className="text-[var(--dim)]">{v.date}</span>
                  <span className="w-full leading-6 text-[var(--text)] sm:w-auto sm:flex-1">{v.note}</span>
                </li>
              ))}
            </ol>
          </Panel>
          <Panel title="进化日志">
            <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {log.map((entry, i) => (
                <li key={i} className="flex gap-2 text-sm leading-6">
                  <Badge tone={entry.tone}>{entry.time}</Badge>
                  <span className="min-w-0 flex-1 text-[var(--text)]">{entry.text}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-[var(--dim)]">实验启动、实验对账、自动申请、人工批准上线与回滚同时写入审计日志（左侧「审计日志」可查，类型「进化」）。</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}

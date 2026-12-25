import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
Activity,
Calculator,
BarChart3,
Bot,
Boxes,
ChevronDown,
ClipboardList,
Columns2,
Dna,
FileSearch,
Fingerprint,
FlaskConical,
Gauge,
GitCompareArrows,
HeartPulse,
History,
GitBranch,
GitMerge,
KeyRound,
Layers,
ListTree,
Network,
Route,
Scale,
ScrollText,
Search,
ShieldAlert,
Siren,
SlidersHorizontal,
Terminal,
UserRound,
Users,
X,
} from "lucide-react";
import { api } from "./api";
import { GraphLab } from "./graph-lab";
import { AgentView, ShadowView } from "./agent-shadow";
import { ALERT_TRACE_ID, TRACE_PRESETS, TraceView, type TraceInput } from "./trace";
import {
AlertsView,
AuditView,
Badge,
EntityResolutionView,
NLQueryView,
Panel,
PermissionsView,
type DispositionRow,
} from "./views";
import {
CommunityView,
PathView,
PlaygroundView,
RuleLabView,
StreamView,
} from "./lab";
import { ScenariosView } from "./scenarios";
import {
  InvestigatorView,
  annotatedLabelCounts,
  labelOverridesFromAnnotations,
} from "./investigator";
import { DecisionEngineView } from "./decision-engine";
import { MetricsBoardView } from "./metrics-board";
import { CaseLibraryView, OntologyHealthView } from "./cases-health";
import { ModelGovView, ThresholdSimView } from "./model-gov";
import { LineageView } from "./lineage";
import { CostBenefitView, DecisionABView, OntologyVersionView } from "./thicken";
import { AgentEvalView, AppFraudView, BehaviorBaselineView, BiometricsView, OntologyBranchView } from "./thicken2";
import { EvolutionView } from "./evolution";
import { GOV_LEGEND, GovNodePanel, GovernanceView, RelationsList } from "./governance-ui";
import {
  ALL_EDGES,
  ALL_NODES,
  GOV_EDGES,
  GOV_NODES,
  allNodeById,
  type GraphSide,
} from "./governance";
import {
FIELD_CAT_LABEL,
NODE_COLOR,
NODE_TYPE_LABEL,
ROLES,
applyPerm,
isGovType,
type AlertAction,
type Role,
} from "./data";

type ViewKey =
  | "graph"
  | "stream"
  | "community"
  | "path"
  | "query"
  | "playground"
  | "agent"
  | "agenteval"
  | "alerts"
  | "investigator"
  | "cases"
  | "trace"
  | "rulelab"
  | "shadow"
  | "governance"
  | "modelgov"
  | "threshold"
  | "ab"
  | "lineage"
  | "version"
  | "branch"
  | "scenarios"
  | "evolution"
  | "er"
  | "decision"
  | "baseline"
  | "biometrics"
  | "appfraud"
  | "permissions"
  | "metrics"
  | "cost"
  | "health"
  | "audit";

const NAV: { key: ViewKey; label: string; icon: ReactNode }[] = [
  { key: "graph", label: "实体图谱", icon: <Network size={17} /> },
  { key: "stream", label: "实时交易流", icon: <Activity size={17} /> },
  { key: "community", label: "团伙社区发现", icon: <Users size={17} /> },
  { key: "path", label: "风险路径推理", icon: <Route size={17} /> },
  { key: "query", label: "自然语言查询", icon: <Search size={17} /> },
  { key: "playground", label: "查询 Playground", icon: <Terminal size={17} /> },
  { key: "agent", label: "Agent 办案助手", icon: <Bot size={17} /> },
  { key: "agenteval", label: "Agent 评测台", icon: <Bot size={17} /> },
  { key: "alerts", label: "告警处置", icon: <Siren size={17} /> },
  { key: "investigator", label: "调查员工作台", icon: <ClipboardList size={17} /> },
  { key: "cases", label: "误报/漏报案例库", icon: <FileSearch size={17} /> },
  { key: "trace", label: "决策追踪", icon: <ListTree size={17} /> },
  { key: "rulelab", label: "规则实验室", icon: <FlaskConical size={17} /> },
  { key: "shadow", label: "影子模式对账", icon: <Columns2 size={17} /> },
  { key: "governance", label: "规则治理指标", icon: <Scale size={17} /> },
  { key: "modelgov", label: "模型·策略·实验治理", icon: <Boxes size={17} /> },
  { key: "threshold", label: "阈值联动模拟", icon: <SlidersHorizontal size={17} /> },
  { key: "ab", label: "决策模型A/B", icon: <GitCompareArrows size={17} /> },
  { key: "lineage", label: "数据血缘", icon: <GitBranch size={17} /> },
  { key: "version", label: "本体版本管理", icon: <History size={17} /> },
  { key: "branch", label: "本体分支", icon: <GitBranch size={17} /> },
  { key: "scenarios", label: "欺诈场景库", icon: <Layers size={17} /> },
  { key: "evolution", label: "自我进化", icon: <Dna size={17} /> },
  { key: "er", label: "实体解析", icon: <GitMerge size={17} /> },
  { key: "decision", label: "决策引擎", icon: <Gauge size={17} /> },
  { key: "baseline", label: "客户行为基线", icon: <UserRound size={17} /> },
  { key: "biometrics", label: "行为生物特征", icon: <Fingerprint size={17} /> },
  { key: "appfraud", label: "授权支付干预", icon: <ShieldAlert size={17} /> },
  { key: "permissions", label: "权限模拟", icon: <KeyRound size={17} /> },
  { key: "metrics", label: "指标看板", icon: <BarChart3 size={17} /> },
  { key: "cost", label: "成本收益计算器", icon: <Calculator size={17} /> },
  { key: "health", label: "本体健康度", icon: <HeartPulse size={17} /> },
  { key: "audit", label: "审计日志", icon: <ScrollText size={17} /> },
];

// 33 个入口分组折叠：手机上默认只展开当前模块所在组，其余收起，
// 找模块不再滚过整屏菜单；桌面侧栏同样分组。展开状态记在本机。
const NAV_GROUPS: { name: string; keys: ViewKey[] }[] = [
  { name: "图谱与检测", keys: ["graph", "stream", "community", "path", "decision", "baseline", "biometrics", "appfraud"] },
  { name: "查询与 Agent", keys: ["query", "playground", "agent", "agenteval"] },
  { name: "处置与调查", keys: ["alerts", "investigator", "cases", "trace"] },
  { name: "规则与模型治理", keys: ["rulelab", "shadow", "governance", "modelgov", "threshold", "ab", "scenarios", "evolution", "er"] },
  { name: "本体与数据", keys: ["lineage", "version", "branch", "permissions", "health"] },
  { name: "指标与审计", keys: ["metrics", "cost", "audit"] },
];
const navItemOf = (key: ViewKey) => NAV.find((n) => n.key === key);
const groupOfView = (key: ViewKey): string =>
  NAV_GROUPS.find((g) => g.keys.includes(key))?.name ?? NAV_GROUPS[0]?.name ?? "";
const NAV_OPEN_KEY = "anti-fraud-ontology-nav-open-groups";

export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<ViewKey>("graph");
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(NAV_OPEN_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        const valid = parsed.filter((g) => NAV_GROUPS.some((x) => x.name === g));
        if (valid.length) return new Set(valid);
      }
    } catch {
      // 本机存储不可用时退回默认展开
    }
    return new Set([groupOfView("graph")]);
  });
  // 跳转到某模块（图谱高亮/案例下钻等）时自动展开它所在的组
  useEffect(() => {
    setOpenGroups((prev) => {
      const g = groupOfView(view);
      if (prev.has(g)) return prev;
      const next = new Set(prev);
      next.add(g);
      return next;
    });
  }, [view]);
  useEffect(() => {
    try {
      localStorage.setItem(NAV_OPEN_KEY, JSON.stringify([...openGroups]));
    } catch {
      // 忽略存储失败
    }
  }, [openGroups]);
  const toggleGroup = (name: string) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const [role, setRole] = useState<Role>("风控");
  const [selectedId, setSelectedId] = useState<string | null>("C1");
  const [highlightNodes, setHighlightNodes] = useState<Set<string>>(new Set());
  const [highlightEdges, setHighlightEdges] = useState<Set<string>>(new Set());
  const [showFact, setShowFact] = useState(true);
  const [showInfer, setShowInfer] = useState(true);
  const [showGov, setShowGov] = useState(true);
  const [side, setSide] = useState<GraphSide>("all");
  const [cluster, setCluster] = useState<"all" | "gang" | "family">("all");
  const [focusRuleId, setFocusRuleId] = useState<string | null>(null);
  const [focusScenarioId, setFocusScenarioId] = useState<string | null>(null);
  const [traceFocus, setTraceFocus] = useState<TraceInput | null>(null);

  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const logMutation = useMutation({
    mutationFn: (args: { kind: string; role: string; detail: string }) => api.logAudit(args),
    onError: () => {},
    onSettled: invalidate,
  });
  const logAudit = (kind: string, detail: string) => logMutation.mutate({ kind, role, detail });

  const saveMutation = useMutation({
    mutationFn: (args: {
      alertId: string;
      action: AlertAction;
      gate: "自动执行" | "人工确认";
      ticketId: string | null;
      note?: string;
    }) => api.saveDisposition({ ...args, role, note: args.note ?? "" }),
    onSettled: invalidate,
  });

  const assignMutation = useMutation({
    mutationFn: (args: { caseId: string; assignee: string }) =>
      api.assignCase({ ...args, role }),
    onSettled: invalidate,
  });
  const annotateMutation = useMutation({
    mutationFn: (args: {
      caseId: string;
      kind: "primary" | "review";
      label: "真欺诈" | "误报" | "待观察";
      reason: string;
      annotator: string;
    }) => api.saveAnnotation({ ...args, role }),
    onSettled: invalidate,
  });

  const lifecycleMutation = useMutation({
    mutationFn: (args: {
      ruleId: string;
      fromState: "草稿" | "影子" | "上线" | "下线";
      toState: "草稿" | "影子" | "上线" | "下线";
      reason: string;
    }) => api.saveLifecycle({ ...args, role }),
    onSettled: invalidate,
  });
  const experimentMutation = useMutation({
    mutationFn: (args: {
      name: string;
      kind: string;
      strategyId: string;
      verdict: string;
      detail: string;
    }) => api.saveExperimentRecord({ ...args, role }),
    onSettled: invalidate,
  });
  const saveExperiment = async (args: {
    name: string;
    kind: string;
    strategyId: string;
    verdict: string;
    detail: string;
  }) => {
    await experimentMutation.mutateAsync(args);
  };

  const ontologyVersionMutation = useMutation({
    mutationFn: (args: {
      versionLabel: string;
      baseLabel: string;
      kind: "edit" | "rollback" | "branch" | "merge";
      changeNote: string;
      snapshotJson: string;
    }) => api.saveOntologyVersion({ ...args, role }),
    onSettled: invalidate,
  });

  const annotations = state.data?.annotations ?? [];
  const assignments = state.data?.assignments ?? [];
  const labelOverrides = useMemo(
    () => labelOverridesFromAnnotations(annotations),
    [annotations],
  );
  const annotatedCounts = useMemo(() => annotatedLabelCounts(annotations), [annotations]);

  const resetMutation = useMutation({
    mutationFn: () => api.resetDemo({ role }),
    onSettled: invalidate,
  });

  const dispositions = useMemo(() => {
    const map = new Map<string, DispositionRow>();
    for (const d of state.data?.dispositions ?? []) map.set(d.alertId, d);
    return map;
  }, [state.data]);

  const changeRole = (r: Role) => {
    if (r === role) return;
    setRole(r);
    logMutation.mutate({ kind: "权限", role: r, detail: `角色由「${role}」切换为「${r}」，字段可见性与处置权限随之变化。` });
  };

  const jumpGraph = (nodes: string[], edges: string[], selectId?: string, jumpSide?: GraphSide) => {
    setHighlightNodes(new Set(nodes));
    setHighlightEdges(new Set(edges));
    if (selectId) setSelectedId(selectId);
    setCluster("all");
    setSide(
      jumpSide ??
        (nodes.some((id) => {
          const n = allNodeById(id);
          return n ? isGovType(n.type) : false;
        })
          ? "all"
          : "business"),
    );
    setView("graph");
  };

  const openScenario = (scenarioId: string) => {
    setFocusScenarioId(scenarioId);
    setView("scenarios");
  };
  const openGovernance = (ruleId: string) => {
    setFocusRuleId(ruleId);
    setView("governance");
  };
  const openTrace = (input: TraceInput) => {
    setTraceFocus(input);
    setView("trace");
  };
  const openTraceByAlert = (alertId: string) => {
    const preset = TRACE_PRESETS.find((p) => p.id === ALERT_TRACE_ID[alertId]);
    if (preset) openTrace({ ...preset, source: `告警 ${alertId} 跳入` });
  };
  const openTraceByTxnNode = (nodeId: string) => {
    const preset = TRACE_PRESETS.find((p) => p.id === nodeId);
    if (preset) openTrace({ ...preset, source: `图谱交易节点 ${nodeId} 跳入` });
  };

  const selected = selectedId ? allNodeById(selectedId) : undefined;

  const navButton = (item: (typeof NAV)[number], vertical: boolean) => (
    <button
      key={item.key}
      type="button"
      aria-pressed={view === item.key}
      onClick={() => setView(item.key)}
      className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold ${
        vertical ? "w-full text-left" : ""
      } ${view === item.key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:bg-[var(--surface-2)]"}`}
    >
      {item.icon}
      {item.label}
      {item.key === "alerts" && dispositions.size > 0 && (
        <span className="ml-auto rounded-full bg-emerald-500/20 px-1.5 text-xs text-emerald-500">{dispositions.size} 已处置</span>
      )}
    </button>
  );

  const renderNavGroups = (vertical: boolean) => (
    <>
      {NAV_GROUPS.map((group) => {
        const open = openGroups.has(group.name);
        const currentInGroup = group.keys.includes(view);
        return (
          <div key={group.name} className={vertical ? "" : "w-full"}>
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "收起" : "展开"}${group.name}分组（${group.keys.length} 个模块）`}
              onClick={() => toggleGroup(group.name)}
              className={`flex w-full items-center gap-1.5 rounded-lg px-2 py-2 text-left text-xs font-bold tracking-wide ${
                currentInGroup ? "text-[var(--text)]" : "text-[var(--dim)]"
              } hover:bg-[var(--surface-2)]`}
            >
              <ChevronDown
                size={14}
                className={`shrink-0 transition-transform ${open ? "" : "-rotate-90"}`}
              />
              {group.name}
              <span className="font-normal text-[var(--dim)]">{group.keys.length}</span>
              {!open && currentInGroup && (
                <span className="ml-auto rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-semibold text-[var(--on-accent)]">
                  {navItemOf(view)?.label}
                </span>
              )}
            </button>
            {open && (
              <div className={vertical ? "flex flex-col gap-1 pb-1 pl-1" : "flex flex-wrap gap-1 pb-1.5 pl-1"}>
                {group.keys.map((key) => {
                  const item = navItemOf(key);
                  return item ? navButton(item, vertical) : null;
                })}
              </div>
            )}
          </div>
        );
      })}
    </>
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto flex max-w-[1440px]">
        {/* 左侧导航（桌面） */}
        <aside className="sticky top-0 hidden h-screen w-52 shrink-0 flex-col gap-1 overflow-y-auto border-r border-[var(--border)] bg-[var(--surface)] p-3 pt-safe md:flex">
          <p className="px-2 pb-2 pt-3 text-xs font-bold tracking-wide text-[var(--dim)]">反欺诈本体系统 · 原型（33 模块）</p>
          {renderNavGroups(true)}
          <div className="mt-auto rounded-lg bg-[var(--surface-2)] p-3 text-xs leading-5 text-[var(--dim)]">
            业务侧与治理侧（规则/特征/场景/标签/模型/策略/实验）同图；全部为脱敏构造样例，阈值、权重为 PoC 建议值，需真实数据标定。
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          {/* 顶栏：角色切换 + 样例标注 */}
          <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--surface)]/95 pt-safe backdrop-blur">
            <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4">
              <Badge tone="amber">脱敏构造样例数据</Badge>
              <span className="hidden text-xs text-[var(--dim)] lg:inline">阈值为 PoC 建议值 · 推断边只建边不合并 · 治理指标 point-in-time 口径</span>
              <div className="ml-auto flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--dim)]">当前角色</span>
                <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="切换角色">
                  {ROLES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={role === r}
                      onClick={() => changeRole(r)}
                      className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${
                        role === r ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {/* 移动端导航：分组折叠，默认只展开当前组 */}
            <nav className="flex flex-col px-3 pb-2 md:hidden" aria-label="功能导航（分组折叠）">
              {renderNavGroups(false)}
            </nav>
          </header>

          <main className="space-y-4 p-3 pb-10 sm:p-4">
            {state.error && (
              <p className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm text-red-500">
                处置与审计数据读取失败，页面仍可浏览样例；处置保存可能不可用。请稍后刷新重试。
              </p>
            )}

            {view === "graph" && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5" role="group" aria-label="业务侧治理侧过滤">
                    {(
                      [
                        ["all", "全部同图"],
                        ["business", "仅业务侧"],
                        ["governance", "仅治理侧"],
                      ] as [GraphSide, string][]
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={side === key}
                        onClick={() => setSide(key)}
                        className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                          side === key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5" role="group" aria-label="业务子图过滤">
                    {(
                      [
                        ["all", "全部子图"],
                        ["gang", "团伙子图"],
                        ["family", "家庭子图"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={cluster === key}
                        onClick={() => setCluster(key)}
                        className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                          cluster === key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-pressed={showFact}
                    onClick={() => setShowFact(!showFact)}
                    className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                      showFact ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)] opacity-60"
                    }`}
                  >
                    事实边（实线）
                  </button>
                  <button
                    type="button"
                    aria-pressed={showInfer}
                    onClick={() => setShowInfer(!showInfer)}
                    className={`rounded-full border border-dashed px-3 py-1.5 text-sm font-semibold ${
                      showInfer ? "border-amber-500 text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)] opacity-60"
                    }`}
                  >
                    推断边（虚线+置信度）
                  </button>
                  <button
                    type="button"
                    aria-pressed={showGov}
                    onClick={() => setShowGov(!showGov)}
                    className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                      showGov ? "border-teal-500 text-[var(--text)]" : "border-[var(--border)] text-[var(--dim)] opacity-60"
                    }`}
                  >
                    治理边（使用/覆盖/命中/确认/打分/包含/比对）
                  </button>
                  {highlightNodes.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setHighlightNodes(new Set());
                        setHighlightEdges(new Set());
                      }}
                      className="flex items-center gap-1 rounded-full bg-cyan-500/15 px-3 py-1.5 text-sm font-semibold text-cyan-500"
                    >
                      <X size={14} /> 清除查询高亮（{highlightNodes.size} 个实体）
                    </button>
                  )}
                  <span className="ml-auto hidden text-xs text-[var(--dim)] sm:inline">
                    {ALL_NODES.length} 个实体（业务 {ALL_NODES.length - GOV_NODES.length} / 治理 {GOV_NODES.length}）· {ALL_EDGES.length} 条边
                    （事实 {ALL_EDGES.filter((e) => e.kind === "fact").length} / 推断 {ALL_EDGES.filter((e) => e.kind === "infer").length} / 治理 {GOV_EDGES.length}）
                  </span>
                </div>
                {side !== "business" && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
                    <span className="font-bold text-[var(--text)]">治理侧图例（方框节点）</span>
                    {GOV_LEGEND.map((g) => (
                      <span key={g.label} className="flex items-center gap-1">
                        <span className="inline-block h-3 w-3 rounded-[4px] border-2" style={{ borderColor: g.color }} />
                        {g.label}
                      </span>
                    ))}
                    <span><span className="font-bold text-teal-400">—使用→</span> 规则用特征</span>
                    <span><span className="font-bold text-indigo-400">┄覆盖→</span> 规则覆盖场景</span>
                    <span><span className="font-bold text-rose-400">—命中→</span> 规则命中交易（带快照）</span>
                    <span><span className="font-bold text-lime-400">—确认→</span> 交易确认标签</span>
                    <span><span className="font-bold text-pink-400">—打分→</span> 模型打分交易</span>
                    <span><span className="font-bold text-yellow-400">—包含→</span> 策略包含规则/模型</span>
                    <span><span className="font-bold text-sky-400">—比对→</span> 实验比对策略版本</span>
                  </div>
                )}

                <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
                  <GraphLab
                    side={side}
                    cluster={cluster}
                    showFact={showFact}
                    showInfer={showInfer}
                    showGov={showGov}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                    highlightNodes={highlightNodes}
                    highlightEdges={highlightEdges}
                    onSetHighlight={(nodes, edges) => {
                      setHighlightNodes(new Set(nodes));
                      setHighlightEdges(new Set(edges));
                    }}
                    logAudit={logAudit}
                  />
                  {selected && isGovType(selected.type) ? (
                    <GovNodePanel
                      node={selected}
                      role={role}
                      labelOverrides={labelOverrides}
                      onSelect={setSelectedId}
                      onJumpGraph={jumpGraph}
                      onOpenScenario={openScenario}
                      onOpenGovernance={openGovernance}
                    />
                  ) : selected ? (
                    <Panel
                      title={`360 画像 · ${selected.label}`}
                      extra={
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-bold"
                          style={{ background: `${NODE_COLOR[selected.type]}26`, color: NODE_COLOR[selected.type] }}
                        >
                          业务侧 · {NODE_TYPE_LABEL[selected.type]}
                        </span>
                      }
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-sm text-[var(--dim)]">风险分</span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                          <div
                            className={`h-full ${selected.risk >= 70 ? "bg-red-500" : selected.risk >= 40 ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${selected.risk}%` }}
                          />
                        </div>
                        <span className="mono font-bold">{selected.risk}</span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        {selected.sub} · {selected.cluster === "gang" ? "疑似团伙子图" : "良性家庭子图"} · 字段按角色「{role}」权限展示
                        {selected.type === "txn" && " · 下方含规则命中与标签确认治理边"}
                      </p>
                      <ul className="mt-3 divide-y divide-[var(--border)]">
                        {selected.fields.map((f) => {
                          const { state: permState, display } = applyPerm(f, role);
                          return (
                            <li key={f.k} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                              <span className="shrink-0 text-[var(--dim)]">
                                {f.k}
                                <span className="ml-1 text-[11px]">({FIELD_CAT_LABEL[f.cat]})</span>
                              </span>
                              <span className={`text-right ${permState === "hidden" ? "text-[var(--dim)]" : "font-semibold"}`}>{display}</span>
                            </li>
                          );
                        })}
                      </ul>
                      <RelationsList nodeId={selected.id} onSelect={setSelectedId} />
                      {selected.type === "txn" && TRACE_PRESETS.some((p) => p.id === selected.id) && (
                        <button
                          type="button"
                          onClick={() => openTraceByTxnNode(selected.id)}
                          className="mt-3 flex w-full items-center justify-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)]"
                        >
                          <ListTree size={15} /> 决策追踪 trace（逐条规则血缘）
                        </button>
                      )}
                    </Panel>
                  ) : (
                    <Panel title="如何读这张图">
                      <ul className="space-y-2 text-sm leading-6 text-[var(--text)]">
                        <li><b>实线 = 事实边</b>：拥有、绑定、使用设备等来自业务系统的确定关系。</li>
                        <li><b className="text-amber-500">琥珀虚线 = 风险推断边</b>：带置信度，只建边不合并实体，处置时权重低于事实边。</li>
                        <li><b className="text-emerald-500">绿色虚线 = 良性推断边</b>：家庭关系等良性解释，是压误报的关键。</li>
                        <li>节点右上角圆点为风险档：红 ≥70、琥珀 40–70、绿 &lt;40。</li>
                        <li><b>下半区方框 = 治理侧实体</b>：规则、特征、场景、标签、模型、策略、实验与业务实体同图，可用顶部「全部同图 / 仅业务侧 / 仅治理侧」过滤。</li>
                        <li><b className="text-rose-400">玫红边 = 规则命中交易</b>（带命中时间、特征值快照、处置动作）；<b className="text-lime-500">黄绿边 = 交易确认标签</b>（真欺诈/误报，带确认时间与成熟窗口）。</li>
                        <li>点击规则看它用的特征、覆盖的场景与指标速览；点击特征看哪些规则/模型在用。</li>
                        <li><b className="text-pink-400">粉边 = 模型打分交易</b>（带分数与版本）；<b className="text-yellow-400">黄边 = 策略包含规则/模型</b>（组成可追溯）；<b className="text-sky-400">天蓝边 = 实验比对策略版本</b>。最下行是模型/策略/实验实体。</li>
                        <li>点击任意节点看 360 画像；切换顶部角色，画像字段随权限变化。交易节点可跳「决策追踪」看逐条规则血缘。</li>
                        <li><b>图谱工具栏</b>：时间轴回放看图谱生长、资金流向动画（归集路径标红）、邻居展开 1/2/3 跳、异常子图检测、节点搜索、推断边置信度过滤、中心性排名、快照对比、布局切换（预置/力导向/分层/环形）、导出 PNG/JSON。</li>
                      </ul>
                      <div className="mt-4 grid grid-cols-2 gap-2 text-center text-sm">
                        <div className="rounded-lg bg-red-500/10 p-3">
                          <p className="font-bold text-red-500">团伙子图</p>
                          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">共享模拟器+同号+境外 IP<br />资金归集后付虚拟商户</p>
                        </div>
                        <div className="rounded-lg bg-emerald-500/10 p-3">
                          <p className="font-bold text-emerald-500">家庭子图</p>
                          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">共享平板+宽带，手机号各异<br />工资/房贷/消费，行为规律</p>
                        </div>
                        <div className="col-span-2 rounded-lg bg-teal-500/10 p-3">
                          <p className="font-bold text-teal-500">治理侧本体</p>
                          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">6 条规则 · 12 个特征 · 10 个场景 · 2 类标签 · 5 个模型版本 · 3 个策略版本 · 4 个实验<br />指标在「规则治理指标」与「模型·策略·实验治理」真算，字段来源见「数据血缘」</p>
                        </div>
                      </div>
                    </Panel>
                  )}
                </div>
              </>
            )}

            {view === "stream" && <StreamView role={role} logAudit={logAudit} onOpenTrace={openTrace} />}
            {view === "community" && <CommunityView logAudit={logAudit} />}
            {view === "path" && <PathView logAudit={logAudit} />}
            {view === "query" && <NLQueryView role={role} logAudit={logAudit} onJumpGraph={(n, e) => jumpGraph(n, e)} />}
            {view === "playground" && <PlaygroundView logAudit={logAudit} />}
            {view === "agent" && (
              <AgentView
                role={role}
                dispositions={dispositions}
                onSave={async (args) => {
                  await saveMutation.mutateAsync(args);
                }}
                logAudit={logAudit}
                onJumpGraph={(n, e) => jumpGraph(n, e)}
              />
            )}
            {view === "agenteval" && (
              <AgentEvalView
                logAudit={logAudit}
                onSaveExperiment={saveExperiment}
                experimentRecords={state.data?.experimentRecords ?? []}
              />
            )}
            {view === "rulelab" && (
              <RuleLabView
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenGovernance={openGovernance}
                onOpenScenario={openScenario}
                labelOverrides={labelOverrides}
                lifecycle={state.data?.lifecycle ?? []}
                onLifecycleTransition={async (args) => {
                  await lifecycleMutation.mutateAsync(args);
                }}
              />
            )}
            {view === "shadow" && <ShadowView logAudit={logAudit} onOpenGovernance={openGovernance} onSaveExperiment={saveExperiment} labelOverrides={labelOverrides} />}
            {view === "governance" && (
              <GovernanceView
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenScenario={openScenario}
                focusRuleId={focusRuleId}
                labelOverrides={labelOverrides}
              />
            )}
            {view === "modelgov" && (
              <ModelGovView
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenScenario={openScenario}
                experimentRecords={state.data?.experimentRecords ?? []}
                onSaveExperiment={saveExperiment}
                labelOverrides={labelOverrides}
              />
            )}
            {view === "threshold" && (
              <ThresholdSimView logAudit={logAudit} onSaveExperiment={saveExperiment} labelOverrides={labelOverrides} />
            )}
            {view === "ab" && (
              <DecisionABView logAudit={logAudit} onSaveExperiment={saveExperiment} labelOverrides={labelOverrides} />
            )}
            {view === "lineage" && <LineageView logAudit={logAudit} onJumpGraph={jumpGraph} labelOverrides={labelOverrides} />}
            {view === "version" && (
              <OntologyVersionView
                versions={state.data?.ontologyVersions ?? []}
                onSaveVersion={async (args) => {
                  await ontologyVersionMutation.mutateAsync(args);
                }}
                onJumpGraph={jumpGraph}
              />
            )}
            {view === "branch" && (
              <OntologyBranchView
                versions={state.data?.ontologyVersions ?? []}
                onSaveVersion={async (args) => {
                  await ontologyVersionMutation.mutateAsync(args);
                }}
                labelOverrides={labelOverrides}
              />
            )}
            {view === "scenarios" && (
              <ScenariosView
                key={focusScenarioId ?? "default"}
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                focusScenarioId={focusScenarioId}
              />
            )}
            {view === "evolution" && <EvolutionView logAudit={logAudit} annotatedLabels={annotatedCounts} onSaveExperiment={saveExperiment} />}
            {view === "alerts" && (
              <AlertsView
                role={role}
                dispositions={dispositions}
                onSave={async (args) => {
                  await saveMutation.mutateAsync(args);
                }}
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenTrace={openTraceByAlert}
              />
            )}
            {view === "investigator" && (
              <InvestigatorView
                role={role}
                annotations={annotations}
                assignments={assignments}
                onAssign={async (caseId, assignee) => {
                  await assignMutation.mutateAsync({ caseId, assignee });
                }}
                onAnnotate={async (args) => {
                  await annotateMutation.mutateAsync(args);
                }}
                onJumpGraph={jumpGraph}
                onOpenTrace={openTrace}
                onOpenGovernance={openGovernance}
                onOpenEvolution={() => setView("evolution")}
              />
            )}
            {view === "cases" && (
              <CaseLibraryView
                annotations={annotations}
                labelOverrides={labelOverrides}
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenTrace={openTrace}
                onOpenGovernance={openGovernance}
                onOpenScenario={openScenario}
              />
            )}
            {view === "trace" && (
              <TraceView
                focus={traceFocus}
                dispositions={dispositions}
                logAudit={logAudit}
                onJumpGraph={(n, e) => jumpGraph(n, e)}
                onOpenAlerts={() => setView("alerts")}
              />
            )}
            {view === "er" && <EntityResolutionView />}
            {view === "decision" && <DecisionEngineView role={role} logAudit={logAudit} onOpenTrace={openTrace} />}
            {view === "baseline" && (
              <BehaviorBaselineView logAudit={logAudit} onSaveExperiment={saveExperiment} onJumpGraph={jumpGraph} labelOverrides={labelOverrides} />
            )}
            {view === "biometrics" && (
              <BiometricsView logAudit={logAudit} onSaveExperiment={saveExperiment} onJumpGraph={jumpGraph} />
            )}
            {view === "appfraud" && (
              <AppFraudView logAudit={logAudit} onSaveExperiment={saveExperiment} labelOverrides={labelOverrides} />
            )}
            {view === "permissions" && <PermissionsView role={role} onRoleChange={changeRole} />}
            {view === "metrics" && <MetricsBoardView labelOverrides={labelOverrides} onOpenGovernance={openGovernance} />}
            {view === "cost" && (
              <CostBenefitView logAudit={logAudit} onSaveExperiment={saveExperiment} labelOverrides={labelOverrides} />
            )}
            {view === "health" && (
              <OntologyHealthView
                labelOverrides={labelOverrides}
                logAudit={logAudit}
                onJumpGraph={jumpGraph}
                onOpenGovernance={openGovernance}
                onOpenScenario={openScenario}
                onOpenLineage={() => setView("lineage")}
              />
            )}
            {view === "audit" && (
              <AuditView
                audit={state.data?.audit ?? []}
                onReset={async () => {
                  await resetMutation.mutateAsync();
                }}
              />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

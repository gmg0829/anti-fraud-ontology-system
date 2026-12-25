import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Gauge, Network, Scale } from "lucide-react";
import { Badge, Panel } from "./views";
import { SCENARIOS } from "./scenarios";
import {
  NODE_COLOR,
  NODE_TYPE_LABEL,
  applyPerm,
  type GNode,
  type Role,
} from "./data";
import {
  EXPERIMENTS,
  FEATURES,
  GOV_EDGES,
  HIT_LOG_ENTRIES,
  HIT_TXNS,
  MODELS,
  RULES,
  SCENARIO_META,
  STRATEGIES,
  allNodeById,
  computeRuleMetrics,
  experimentById,
  experimentsOnStrategy,
  modelById,
  modelGraphHighlight,
  modelsCoveringScenario,
  modelsUsingFeature,
  strategyById,
  strategyGraphHighlight,
  strategiesIncludingModel,
  strategiesIncludingRule,
  dateOfOffset,
  decisionOf,
  edgesOfNode,
  featureById,
  featureGraphHighlight,
  fmtMoney,
  fmtPct,
  fullDateOfOffset,
  isMatured,
  ruleById,
  ruleGraphHighlight,
  rulesCoveringScenario,
  rulesUsingFeature,
  scenarioFeatureRules,
  scenarioGraphHighlight,
  scenarioMetaById,
  scenarioNodeId,
  snapshotFor,
  type JumpGraphFn,
  type RuleMetric,
} from "./governance";
import {
  FP_UNIT_COST_YUAN,
  METRIC_CUTOFF_DAY,
  METRIC_MATURITY_DAYS,
  REVIEW_MINUTES_PER_FP,
  canonicalRuleMetrics,
  effectiveTxns,
} from "./metrics";

// 规则治理指标与治理侧实体详情。指标全部由命中日志（HIT_TXNS）与标签
// 对齐后集合运算真算；样本为脱敏构造，成本/延迟/阈值为 PoC 建议值。

const tagTone = (tag: string): "red" | "amber" | "green" | "cyan" | "gray" =>
  tag === "衰减告警" || tag === "低查准"
    ? "red"
    : tag === "骨干规则"
      ? "green"
      : tag === "高重叠"
        ? "amber"
        : "gray";

function Sparkline({ values }: { values: (number | null)[] }) {
  const pts = values
    .map((v, i) => (v === null ? null : { x: 6 + i * 22, y: 34 - v * 28, v }))
    .filter((p): p is { x: number; y: number; v: number } => p !== null);
  if (pts.length === 0) return <span className="text-xs text-[var(--dim)]">标签未成熟，暂无趋势</span>;
  return (
    <svg viewBox="0 0 122 40" className="h-10 w-[122px]" role="img" aria-label="逐周查准率趋势">
      <line x1={4} y1={34} x2={118} y2={34} stroke="var(--border)" />
      {pts.length > 1 && (
        <polyline
          points={pts.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          stroke="#fb7185"
          strokeWidth={2}
        />
      )}
      {pts.map((p) => (
        <circle key={p.x} cx={p.x} cy={p.y} r={3} fill="#fb7185" stroke="var(--surface)" strokeWidth={1.2}>
          <title>{fmtPct(p.v, 0)}</title>
        </circle>
      ))}
    </svg>
  );
}

function MetricCell({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="rounded-lg bg-[var(--surface-2)] p-2.5">
      <p className="text-[11px] font-bold text-[var(--dim)]">{label}</p>
      <p className="mono mt-0.5 text-lg font-bold leading-6 text-[var(--text)]">{value}</p>
      {sub && <p className="text-[11px] leading-4 text-[var(--dim)]">{sub}</p>}
    </div>
  );
}

export function RelationsList({
  nodeId,
  onSelect,
}: {
  nodeId: string;
  onSelect: (id: string) => void;
}) {
  const relations = edgesOfNode(nodeId);
  if (relations.length === 0) return null;
  return (
    <>
      <h3 className="mt-4 font-bold text-[var(--text)]">关联关系（{relations.length}）</h3>
      <ul className="mt-1.5 space-y-1.5 text-sm">
        {relations.map((e) => {
          const otherId = e.from === nodeId ? e.to : e.from;
          const other = allNodeById(otherId);
          if (!other) return null;
          const outgoing = e.from === nodeId;
          return (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => onSelect(otherId)}
                className="w-full rounded-lg border border-[var(--border)] px-2.5 py-2 text-left hover:bg-[var(--surface-2)]"
              >
                <span className="flex flex-wrap items-center gap-2">
                  {e.kind === "gov" ? (
                    <Badge tone={e.rel === "hits" || e.rel === "scores" ? "red" : e.rel === "confirms" ? "green" : e.rel === "includes" ? "amber" : "cyan"}>
                      治理边 · {e.label}
                    </Badge>
                  ) : e.kind === "infer" ? (
                    <Badge tone={e.tone === "benign" ? "green" : "amber"}>推断 {e.conf?.toFixed(2)}</Badge>
                  ) : (
                    <Badge tone="gray">事实</Badge>
                  )}
                  <span className="text-[var(--text)]">
                    {outgoing ? `—${e.label}→` : `←${e.label}—`} {other.label}
                  </span>
                  <span className="ml-auto text-xs text-[var(--dim)]">{NODE_TYPE_LABEL[other.type]}</span>
                </span>
                {e.attrs && (
                  <span className="mt-1 block space-y-0.5 text-xs leading-5 text-[var(--dim)]">
                    {e.attrs.map((a) => (
                      <span key={a.k} className="block">
                        {a.k}：{a.v}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Chip({
  children,
  onClick,
  tone = "default",
}: {
  children: ReactNode;
  onClick: () => void;
  tone?: "default" | "warn";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
        tone === "warn"
          ? "border-amber-500/50 text-amber-500"
          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]"
      }`}
    >
      {children}
    </button>
  );
}

/** 治理侧实体（规则/特征/场景/标签）的 360 面板，与业务侧面板同位展示。 */
export function GovNodePanel({
  node,
  role,
  onSelect,
  onJumpGraph,
  onOpenScenario,
  onOpenGovernance,
  labelOverrides,
}: {
  node: GNode;
  role: Role;
  onSelect: (id: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenScenario: (scenarioId: string) => void;
  onOpenGovernance: (ruleId: string) => void;
  labelOverrides?: ReadonlyMap<string, "真欺诈" | "良性">;
}) {
  const rule = node.type === "rule" ? ruleById(node.id) : undefined;
  const feature = node.type === "feature" ? featureById(node.id) : undefined;
  const scenario =
    node.type === "scenario"
      ? SCENARIO_META.find((s) => scenarioNodeId(s.id) === node.id)
      : undefined;
  const model = node.type === "model" ? modelById(node.id) : undefined;
  const strategy = node.type === "strategy" ? strategyById(node.id) : undefined;
  const experiment = node.type === "experiment" ? experimentById(node.id) : undefined;
  const miniMetric = useMemo(() => {
    if (!rule) return undefined;
    return canonicalRuleMetrics(labelOverrides).rules.find((r) => r.rule.id === rule.id);
  }, [rule, labelOverrides]);

  return (
    <Panel
      title={`${NODE_TYPE_LABEL[node.type]} · ${node.label}`}
      extra={
        <span
          className="rounded-full px-2 py-0.5 text-xs font-bold"
          style={{ background: `${NODE_COLOR[node.type]}26`, color: NODE_COLOR[node.type] }}
        >
          治理侧 · {NODE_TYPE_LABEL[node.type]}
        </span>
      }
    >
      <ul className="divide-y divide-[var(--border)]">
        {node.fields.map((f) => {
          const { state, display } = applyPerm(f, role);
          return (
            <li key={f.k} className="flex items-baseline justify-between gap-3 py-2 text-sm">
              <span className="shrink-0 text-[var(--dim)]">{f.k}</span>
              <span className={`text-right ${state === "hidden" ? "text-[var(--dim)]" : "font-semibold text-[var(--text)]"}`}>
                {display}
              </span>
            </li>
          );
        })}
      </ul>

      {rule && miniMetric && (
        <div className="mt-4">
          <h3 className="flex flex-wrap items-center gap-2 font-bold text-[var(--text)]">
            关联指标速览
            {miniMetric.tags.map((t) => (
              <Badge key={t} tone={tagTone(t)}>{t}</Badge>
            ))}
          </h3>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <MetricCell label="查准率（已成熟）" value={fmtPct(miniMetric.precision)} sub={`TP ${miniMetric.tp} / FP ${miniMetric.fp}`} />
            <MetricCell label="命中量 / 命中率" value={`${miniMetric.hits} 笔`} sub={fmtPct(miniMetric.hitRate, 2)} />
            <MetricCell label="独占贡献" value={`${miniMetric.exclusiveFraud} 笔`} sub={`占已成熟真欺诈 ${fmtPct(miniMetric.exclusiveShare)}`} />
            <MetricCell label="边际贡献（假想下线）" value={`-${(miniMetric.marginalRecallDrop * 100).toFixed(1)}pt`} sub="查全率下降" />
          </div>
          <p className="mt-1.5 text-xs text-[var(--dim)]">
            统一口径：6 周脱敏构造命中日志，统计截止 {fullDateOfOffset(METRIC_CUTOFF_DAY)}，成熟窗口 T+{METRIC_MATURITY_DAYS}（与指标看板/A/B 同数）。
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onOpenGovernance(rule.id)}
              className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)]"
            >
              <Scale size={15} /> 完整指标卡
            </button>
            <button
              type="button"
              onClick={() => {
                const h = ruleGraphHighlight(rule.id);
                onJumpGraph(h.nodes, h.edges, rule.id, "all");
              }}
              className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
            >
              <Network size={15} /> 高亮特征与场景
            </button>
          </div>
          <h4 className="mt-4 text-sm font-bold text-[var(--text)]">使用特征（点看哪些规则在用）</h4>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {rule.features.map((f) => (
              <Chip key={f.featureId} onClick={() => onSelect(f.featureId)}>
                {featureById(f.featureId)?.name} · {f.role}
              </Chip>
            ))}
          </div>
          <h4 className="mt-3 text-sm font-bold text-[var(--text)]">覆盖场景（点进场景库）</h4>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {rule.scenarios.map((s) => (
              <Chip key={s} onClick={() => onOpenScenario(s)}>
                {scenarioMetaById(s)?.name} <ArrowRight size={11} className="inline" />
              </Chip>
            ))}
          </div>
          <h4 className="mt-3 text-sm font-bold text-[var(--text)]">被哪些策略版本包含</h4>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {strategiesIncludingRule(rule.id).map((st) => (
              <Chip key={st.id} onClick={() => onSelect(st.id)}>
                {st.name} · {st.status}（{st.rules.find((r) => r.ruleId === rule.id)?.ruleVersion}）
              </Chip>
            ))}
          </div>
        </div>
      )}

      {feature && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">哪些规则在用</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {rulesUsingFeature(feature.id).map((r) => (
              <Chip key={r.id} onClick={() => onSelect(r.id)}>
                {r.id} {r.name}
              </Chip>
            ))}
          </div>
          {modelsUsingFeature(feature.id).length > 0 && (
            <>
              <h3 className="mt-4 font-bold text-[var(--text)]">哪些模型在用</h3>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {modelsUsingFeature(feature.id).map((m) => (
                  <Chip key={m.id} onClick={() => onSelect(m.id)}>
                    {m.name} · {m.status}
                  </Chip>
                ))}
              </div>
            </>
          )}
          <h3 className="mt-4 font-bold text-[var(--text)]">场景库关联特征</h3>
          <ul className="mt-1.5 space-y-1.5 text-sm">
            {feature.scenarioRefs.map((ref) => (
              <li key={`${ref.scenarioId}-${ref.featureName}`} className="flex flex-wrap items-center gap-2">
                <Badge tone={ref.relation === "同一特征" ? "green" : "gray"}>{ref.relation}</Badge>
                <span className="text-[var(--text)]">
                  {scenarioMetaById(ref.scenarioId)?.name} · {ref.featureName}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenScenario(ref.scenarioId)}
                  className="text-xs font-semibold text-cyan-500"
                >
                  打开场景库
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              const h = featureGraphHighlight(feature.id);
              onJumpGraph(h.nodes, h.edges, feature.id, "all");
            }}
            className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            <Network size={15} /> 在图谱高亮使用规则
          </button>
        </div>
      )}

      {scenario && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">覆盖规则</h3>
          {rulesCoveringScenario(scenario.id).length === 0 ? (
            <p className="mt-1.5 flex items-start gap-2 rounded-lg bg-amber-500/10 p-2.5 text-sm leading-6 text-[var(--text)]">
              <AlertTriangle size={16} className="mt-1 shrink-0 text-amber-500" />
              暂无在网规则覆盖该场景——这是治理缺口：场景库有特征清单，但没有规则→覆盖边，命中与指标无从统计。
            </p>
          ) : (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {rulesCoveringScenario(scenario.id).map((r) => (
                <Chip key={r.id} onClick={() => onSelect(r.id)}>
                  {r.id} {r.name}
                </Chip>
              ))}
            </div>
          )}
          {modelsCoveringScenario(scenario.id).length > 0 && (
            <>
              <h3 className="mt-4 font-bold text-[var(--text)]">覆盖模型</h3>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {modelsCoveringScenario(scenario.id).map((m) => (
                  <Chip key={m.id} onClick={() => onSelect(m.id)}>
                    {m.name} · {m.status}
                  </Chip>
                ))}
              </div>
            </>
          )}
          <button
            type="button"
            onClick={() => onOpenScenario(scenario.id)}
            className="mt-3 flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)]"
          >
            打开场景库：攻击链路与特征清单 <ArrowRight size={15} />
          </button>
        </div>
      )}

      {model && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">使用特征</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {model.features.map((f) => (
              <Chip key={f.featureId} onClick={() => onSelect(f.featureId)}>
                {featureById(f.featureId)?.name} · {f.role}
              </Chip>
            ))}
          </div>
          <h3 className="mt-3 font-bold text-[var(--text)]">覆盖场景</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {model.scenarios.map((sc) => (
              <Chip key={sc} onClick={() => onOpenScenario(sc)}>
                {scenarioMetaById(sc)?.name} <ArrowRight size={11} className="inline" />
              </Chip>
            ))}
          </div>
          <h3 className="mt-3 font-bold text-[var(--text)]">被哪些策略版本包含</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {strategiesIncludingModel(model.id).length === 0 ? (
              <span className="text-sm text-[var(--dim)]">暂未被任何策略版本包含（影子评估中）。</span>
            ) : (
              strategiesIncludingModel(model.id).map((st) => (
                <Chip key={st.id} onClick={() => onSelect(st.id)}>
                  {st.name} · {st.status}（权重 {st.models.find((m) => m.modelId === model.id)?.weight}）
                </Chip>
              ))
            )}
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            版本指标（查准查全、AUC、校准 ECE、特征漂移 PSI、衰减趋势）在「模型·策略·实验治理」按版本累积真算；打分边见下方关联关系。
          </p>
          <button
            type="button"
            onClick={() => {
              const h = modelGraphHighlight(model.id);
              onJumpGraph(h.nodes, h.edges, model.id, "all");
            }}
            className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            <Network size={15} /> 高亮特征、场景与打分边
          </button>
        </div>
      )}

      {strategy && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">组成规则（带版本）</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {strategy.rules.map((r) => (
              <Chip key={r.ruleId} onClick={() => onSelect(r.ruleId)}>
                {r.ruleId} {ruleById(r.ruleId)?.name} {r.ruleVersion}
              </Chip>
            ))}
          </div>
          <h3 className="mt-3 font-bold text-[var(--text)]">组成模型（带版本与权重）</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {strategy.models.map((m) => (
              <Chip key={m.modelId} onClick={() => onSelect(m.modelId)}>
                {modelById(m.modelId)?.name} · 权重 {m.weight}
              </Chip>
            ))}
          </div>
          <h3 className="mt-3 font-bold text-[var(--text)]">挂在本版本上的实验</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {experimentsOnStrategy(strategy.id).length === 0 ? (
              <span className="text-sm text-[var(--dim)]">暂无实验挂在本版本上。</span>
            ) : (
              experimentsOnStrategy(strategy.id).map((e) => (
                <Chip key={e.id} onClick={() => onSelect(e.id)}>
                  {e.name} · {e.status}
                </Chip>
              ))
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              const h = strategyGraphHighlight(strategy.id);
              onJumpGraph(h.nodes, h.edges, strategy.id, "all");
            }}
            className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            <Network size={15} /> 高亮策略组成
          </button>
        </div>
      )}

      {experiment && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">比对策略版本</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Chip onClick={() => onSelect(experiment.strategyId)}>
              候选：{strategyById(experiment.strategyId)?.name}
            </Chip>
            <Chip onClick={() => onSelect(experiment.baselineStrategyId)}>
              基线：{strategyById(experiment.baselineStrategyId)?.name}
            </Chip>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            对照指标与结论沉淀在「模型·策略·实验治理」的实验历史；影子对账与小流量实验结果均沉淀为实验实体，不随参数再变。
          </p>
        </div>
      )}

      {node.type === "label" && (
        <div className="mt-4">
          <h3 className="font-bold text-[var(--text)]">图上确认交易</h3>
          <ul className="mt-1.5 space-y-1.5 text-sm text-[var(--text)]">
            {GOV_EDGES.filter((e) => e.rel === "confirms" && e.to === node.id).map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => onSelect(e.from)} className="font-semibold text-cyan-500">
                  {allNodeById(e.from)?.label}（{allNodeById(e.from)?.sub}）
                </button>
                <span className="text-[var(--dim)]">
                  {" "}· {e.attrs?.find((a) => a.k === "确认时间")?.v} · {e.attrs?.find((a) => a.k === "成熟窗口")?.v}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            完整标签集在「规则治理指标」中与命中日志对齐：已成熟标签进查准/查全，未成熟的单独计数、不回填历史。
          </p>
        </div>
      )}

      <RelationsList nodeId={node.id} onSelect={onSelect} />
    </Panel>
  );
}

// ---------- 规则治理指标页 ----------

type SortKey = "rule" | "marginal" | "precision" | "fpCost" | "decay";

function RuleMetricCard({
  m,
  focused,
  onJumpGraph,
  onOpenScenario,
}: {
  m: RuleMetric;
  focused: boolean;
  onJumpGraph: JumpGraphFn;
  onOpenScenario: (scenarioId: string) => void;
}) {
  const r = m.rule;
  return (
    <section
      id={`gov-card-${r.id}`}
      className={`rounded-xl border bg-[var(--surface)] p-4 ${focused ? "border-[var(--accent)] ring-2 ring-cyan-500/40" : "border-[var(--border)]"}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-bold text-[var(--text)]">
          {r.id} {r.name}
        </h3>
        {m.tags.map((t) => (
          <Badge key={t} tone={tagTone(t)}>{t}</Badge>
        ))}
        <span className="ml-auto text-xs text-[var(--dim)]">{r.version}</span>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        条件：{r.condition} · 计分 {r.pointsText} · {r.status}
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetricCell label="命中量 / 命中率" value={`${m.hits} 笔`} sub={`占窗口交易 ${fmtPct(m.hitRate, 2)}`} />
        <MetricCell
          label="查准率（已成熟）"
          value={fmtPct(m.precision)}
          sub={`TP ${m.tp} / FP ${m.fp}${m.pendingHits ? ` · 待成熟 ${m.pendingHits} 笔不计` : ""}`}
        />
        <MetricCell
          label="独占贡献"
          value={`${m.exclusiveFraud} 笔`}
          sub={`仅本规则命中的真欺诈 · 占 ${fmtPct(m.exclusiveShare)}`}
        />
        <MetricCell
          label="边际贡献（假想下线）"
          value={`-${(m.marginalRecallDrop * 100).toFixed(1)}pt`}
          sub="扣本规则计分重算查全率"
        />
        <MetricCell
          label="重叠度"
          value={fmtPct(m.overlapRate, 0)}
          sub={m.topOverlapRule ? `与 ${m.topOverlapRule} 共同命中 ${m.topOverlapCount} 笔` : "无共同命中"}
        />
        <MetricCell
          label="误报成本"
          value={fmtMoney(m.fpCostYuan)}
          sub={`已成熟 FP ${m.fp} 笔 · 审核 ${m.reviewHours.toFixed(1)} 小时`}
        />
        <MetricCell
          label="延迟贡献"
          value={`${m.latencyMs}ms`}
          sub={`占 70ms 预算 ${fmtPct(m.latencyShare, 0)}（特征取数+判定）`}
        />
        <div className="rounded-lg bg-[var(--surface-2)] p-2.5">
          <p className="text-[11px] font-bold text-[var(--dim)]">
            衰减趋势（逐周查准率）
            {m.decayDelta !== null && (
              <span className={m.decayDelta <= -0.1 ? "text-red-500" : "text-[var(--dim)]"}>
                {" "}{m.decayDelta > 0 ? "+" : ""}{(m.decayDelta * 100).toFixed(1)}pt
              </span>
            )}
          </p>
          <Sparkline values={m.weeklyPrecision} />
          <p className="text-[11px] text-[var(--dim)]">后两周 vs 前两周 · 未成熟周不画</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
        <span className="font-bold">使用特征</span>
        {r.features.map((f) => (
          <Chip
            key={f.featureId}
            onClick={() => {
              const h = featureGraphHighlight(f.featureId);
              onJumpGraph(h.nodes, h.edges, f.featureId, "all");
            }}
          >
            {featureById(f.featureId)?.name}
          </Chip>
        ))}
        <span className="ml-2 font-bold">覆盖场景</span>
        {r.scenarios.map((s) => (
          <Chip key={s} onClick={() => onOpenScenario(s)}>
            {scenarioMetaById(s)?.name}
          </Chip>
        ))}
        <button
          type="button"
          onClick={() => {
            const h = ruleGraphHighlight(r.id);
            onJumpGraph(h.nodes, h.edges, r.id, "all");
          }}
          className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
        >
          <Network size={14} /> 在图谱看这条规则
        </button>
      </div>
    </section>
  );
}

export function GovernanceView({
  logAudit,
  onJumpGraph,
  onOpenScenario,
  focusRuleId,
  labelOverrides,
}: {
  logAudit: (kind: string, detail: string) => void;
  onJumpGraph: JumpGraphFn;
  onOpenScenario: (scenarioId: string) => void;
  focusRuleId?: string | null;
  labelOverrides?: ReadonlyMap<string, "真欺诈" | "良性">;
}) {
  const [cutoffDay, setCutoffDay] = useState(METRIC_CUTOFF_DAY);
  const [maturityDays, setMaturityDays] = useState(METRIC_MATURITY_DAYS);
  const [fpUnitCost, setFpUnitCost] = useState(FP_UNIT_COST_YUAN);
  const [sortKey, setSortKey] = useState<SortKey>("rule");
  const [hitRule, setHitRule] = useState<string>("all");

  const { rules, totals } = useMemo(
    () => computeRuleMetrics({ cutoffDay, maturityDays, fpUnitCostYuan: fpUnitCost, labelOverrides }),
    [cutoffDay, maturityDays, fpUnitCost, labelOverrides],
  );

  useEffect(() => {
    if (!focusRuleId) return;
    document.getElementById(`gov-card-${focusRuleId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusRuleId]);

  const sorted = useMemo(() => {
    const list = [...rules];
    switch (sortKey) {
      case "marginal":
        return list.sort((a, b) => b.marginalRecallDrop - a.marginalRecallDrop);
      case "precision":
        return list.sort((a, b) => a.precision - b.precision);
      case "fpCost":
        return list.sort((a, b) => b.fpCostYuan - a.fpCostYuan);
      case "decay":
        return list.sort((a, b) => (a.decayDelta ?? 0) - (b.decayDelta ?? 0));
      default:
        return list;
    }
  }, [rules, sortKey]);

  const uncovered = SCENARIO_META.filter((s) => rulesCoveringScenario(s.id).length === 0);
  const scenarioFeatureTotal = SCENARIOS.reduce((s, x) => s + x.features.length, 0);
  const linkedScenarioFeatures = SCENARIOS.flatMap((x) => x.features).filter(
    (f) => scenarioFeatureRules(f.name).length > 0,
  ).length;

  const hitRows = useMemo(() => {
    const rows = effectiveTxns(labelOverrides).filter((t) => t.dayOffset < cutoffDay)
      .flatMap((t) => t.hits.map((h) => ({ t, ruleId: h.id })))
      .filter((row) => hitRule === "all" || row.ruleId === hitRule)
      .sort((a, b) => b.t.dayOffset - a.t.dayOffset || b.t.hour - a.t.hour);
    return rows.slice(0, 12);
  }, [cutoffDay, hitRule, labelOverrides]);

  const cutoffOptions = [28, 35, 42, METRIC_CUTOFF_DAY];

  return (
    <div className="space-y-4">
      <Panel
        title="规则治理指标（命中日志 × 标签对齐真算）"
        extra={<Badge tone="cyan">{RULES.length} 条规则 · {FEATURES.length} 个特征 · {SCENARIO_META.length} 个场景 · 2 类标签</Badge>}
      >
        <p className="text-sm leading-6 text-[var(--dim)]">
          规则、特征、场景、标签已升为本体实体：规则→使用→特征、规则→覆盖→场景、规则→命中→交易（带命中时间、特征值快照、处置动作）、
          交易→确认→标签（真欺诈/误报，带确认时间与成熟窗口）。下表指标由 {HIT_TXNS.length.toLocaleString()} 笔脱敏构造交易的
          {HIT_LOG_ENTRIES.toLocaleString()} 条命中日志与回流标签按交易对齐后集合运算得出，不是写死的展示值。
        </p>
        {labelOverrides && labelOverrides.size > 0 && (
          <p className="mt-2 rounded-lg bg-lime-500/10 p-2.5 text-sm leading-6 text-[var(--text)]">
            含调查员工作台回流标签 <b className="mono">{labelOverrides.size}</b> 条：标注即确认，不受成熟窗口限制立即计入；
            与构造标签不一致时以标注为准。查准率、独占贡献、边际贡献已按回流后标签重算（去「调查员工作台」看回流前后对照）。
          </p>
        )}
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--dim)]">
          <li>
            <b className="text-[var(--text)]">point-in-time 口径</b>：统计截止日之后确认、或交易后未满成熟窗口（T+{maturityDays}）的标签不计入查准/查全，单独计为待成熟——拿未来标签算过去的规则会虚高。
          </li>
          <li>
            <b className="text-[var(--text)]">独占 ≠ 边际</b>：独占是仅被本规则命中的真欺诈；边际是假想下线本规则、逐笔扣其计分后按拦截线 45 重算的查全率下降。计分制下独占可以为 0 而边际很大。
          </li>
          <li>查全率分母为已成熟真欺诈：漏检欺诈确认慢，截止日越早分母越小、查全率越乐观，读数时看待成熟标签数。</li>
          <li>误报成本单笔 ¥{fpUnitCost}（审核 {REVIEW_MINUTES_PER_FP} 分钟人力 + 客户打扰摊销）、特征取数延迟均为 PoC 建议值，可调参数重算。</li>
        </ul>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            统计截止日
            <select
              aria-label="统计截止日"
              value={cutoffDay}
              onChange={(e) => setCutoffDay(Number(e.target.value))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 font-semibold text-[var(--text)]"
            >
              {cutoffOptions.map((d) => (
                <option key={d} value={d}>
                  {fullDateOfOffset(d)}（第 {Math.ceil(d / 7)} 周末{d === METRIC_CUTOFF_DAY ? " + 成熟期 · 统一口径" : ""}）
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2 text-sm text-[var(--dim)]">
            成熟窗口
            <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="group" aria-label="成熟窗口">
              {[3, 7, 14].map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={maturityDays === d}
                  onClick={() => setMaturityDays(d)}
                  className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${maturityDays === d ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                >
                  T+{d}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            单笔误报成本
            <input
              type="range"
              min={0}
              max={80}
              step={2}
              value={fpUnitCost}
              aria-label="单笔误报成本（元）"
              onChange={(e) => setFpUnitCost(Number(e.target.value))}
              className="w-32 accent-cyan-500"
            />
            <span className="mono font-bold text-[var(--text)]">¥{fpUnitCost}</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
            排序
            <select
              aria-label="指标卡排序"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-2 font-semibold text-[var(--text)]"
            >
              <option value="rule">按规则编号</option>
              <option value="marginal">边际贡献高→低</option>
              <option value="precision">查准率低→高（先看问题规则）</option>
              <option value="fpCost">误报成本高→低</option>
              <option value="decay">衰减最严重优先</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() =>
              logAudit(
                "规则治理",
                `规则指标快照（截止 ${fullDateOfOffset(cutoffDay)}，成熟窗口 T+${maturityDays}，单笔误报成本 ¥${fpUnitCost}）：窗口交易 ${totals.windowTxns} 笔，已成熟真欺诈 ${totals.maturedFraud} 笔，查全率 ${fmtPct(totals.recall)}，待成熟标签 ${totals.pendingLabels} 个；` +
                  rules.map((r) => `${r.rule.id} 查准 ${fmtPct(r.precision, 0)}/边际 -${(r.marginalRecallDrop * 100).toFixed(1)}pt`).join("，") +
                  "（脱敏构造命中日志集合运算）。",
              )
            }
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
          >
            记录指标快照到审计日志
          </button>
        </div>

        {(cutoffDay !== METRIC_CUTOFF_DAY || maturityDays !== METRIC_MATURITY_DAYS || fpUnitCost !== FP_UNIT_COST_YUAN) && (
          <p className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 p-2.5 text-sm text-[var(--text)]">
            当前参数已偏离全站统一口径（截止 {fullDateOfOffset(METRIC_CUTOFF_DAY)} · T+{METRIC_MATURITY_DAYS} · ¥{FP_UNIT_COST_YUAN}），
            本页数字与指标看板/A/B/案例库不可直接比。
            <button
              type="button"
              onClick={() => { setCutoffDay(METRIC_CUTOFF_DAY); setMaturityDays(METRIC_MATURITY_DAYS); setFpUnitCost(FP_UNIT_COST_YUAN); }}
              className="rounded-full border border-amber-500/60 px-2.5 py-1 text-xs font-semibold text-amber-500"
            >
              回到统一口径
            </button>
          </p>
        )}

        <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
          <MetricCell label="窗口交易 / 命中交易" value={`${totals.windowTxns.toLocaleString()} 笔`} sub={`命中至少一条规则 ${totals.flaggedTxns.toLocaleString()} 笔`} />
          <MetricCell label="查全率（拦截线 45）" value={fmtPct(totals.recall)} sub={`已成熟真欺诈 ${totals.maturedFraud} 笔中拦下 ${totals.caughtFraud} 笔`} />
          <MetricCell label="标签成熟度" value={`${totals.maturedLabels} 已成熟`} sub={`待成熟 ${totals.pendingLabels} 个（不计入指标）`} />
          <MetricCell
            label="规则延迟 vs 70ms 预算"
            value={`串行 ${totals.serialLatencyMs}ms`}
            sub={`并行取最慢一条 ${totals.parallelLatencyMs}ms · 串行逼近预算，需并行/短路`}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="flex items-center gap-1 font-bold text-[var(--text)]">
            <Gauge size={15} className="text-amber-500" /> 治理缺口
          </span>
          {uncovered.map((s) => (
            <Chip
              key={s.id}
              tone="warn"
              onClick={() => {
                const h = scenarioGraphHighlight(s.id);
                onJumpGraph(h.nodes, h.edges, scenarioNodeId(s.id), "all");
              }}
            >
              {s.name}：暂无规则覆盖
            </Chip>
          ))}
          <span className="text-[var(--dim)]">
            场景库 {scenarioFeatureTotal} 个特征中 {linkedScenarioFeatures} 个已与规则打通（同一特征或同源派生），其余为待建规则的特征储备。
          </span>
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        {sorted.map((m) => (
          <RuleMetricCard
            key={m.rule.id}
            m={m}
            focused={focusRuleId === m.rule.id}
            onJumpGraph={onJumpGraph}
            onOpenScenario={onOpenScenario}
          />
        ))}
      </div>

      <Panel
        title="命中日志样本（规则→命中→交易边属性）"
        extra={
          <div className="flex flex-wrap gap-1" role="group" aria-label="按规则过滤命中日志">
            {["all", ...RULES.map((r) => r.id)].map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={hitRule === id}
                onClick={() => setHitRule(id)}
                className={`rounded-md px-2.5 py-1.5 text-sm font-semibold ${hitRule === id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
              >
                {id === "all" ? "全部规则" : id}
              </button>
            ))}
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--dim)]">
                <th className="px-2 py-2 font-semibold">交易</th>
                <th className="px-2 py-2 font-semibold">命中规则</th>
                <th className="px-2 py-2 font-semibold">特征值快照</th>
                <th className="px-2 py-2 font-semibold">处置动作</th>
                <th className="px-2 py-2 font-semibold">确认标签</th>
                <th className="px-2 py-2 font-semibold">成熟状态（截止 {dateOfOffset(cutoffDay)}）</th>
              </tr>
            </thead>
            <tbody>
              {hitRows.map(({ t, ruleId }) => {
                const matured = isMatured(t, cutoffDay, maturityDays);
                return (
                  <tr key={`${t.id}-${ruleId}`} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-2 py-2 text-[var(--text)]">
                      <span className="mono text-xs text-[var(--dim)]">{t.id}</span> {fmtMoney(t.amount)}
                      <span className="block text-xs text-[var(--dim)]">{t.dateLabel} · 第{t.week}周</span>
                    </td>
                    <td className="px-2 py-2 font-bold text-[var(--text)]">
                      {ruleId} {ruleById(ruleId)?.name}
                    </td>
                    <td className="mono px-2 py-2 text-xs leading-5 text-[var(--dim)]">{snapshotFor(t, ruleId)}</td>
                    <td className="px-2 py-2 text-[var(--text)]">
                      {decisionOf(t)}（风险分 {t.score}）
                    </td>
                    <td className="px-2 py-2">
                      <Badge tone={t.label === "真欺诈" ? "red" : "green"}>{t.label}</Badge>
                      <span className="block text-xs text-[var(--dim)]">
                        {t.confirmDelayDays !== null ? `T+${t.confirmDelayDays} · ${t.confirmSource}` : "未回流"}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      {matured ? (
                        <span className="flex items-center gap-1 text-emerald-500">
                          <CheckCircle2 size={14} /> 已成熟，计入指标
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-amber-500">
                          <AlertTriangle size={14} /> 待成熟，不计入
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
          展示窗口内最新 12 条命中边。把统计截止日往前调，最近命中的标签会变「待成熟」——这正是 point-in-time 口径在防的未来信息泄漏。
          衰减告警的规则可与「自我进化」模块联动：指标衰减触发进化建议，批准后影子双跑验证。
        </p>
      </Panel>
    </div>
  );
}

// 供图谱页图例复用
export const GOV_LEGEND: { label: string; color: string }[] = [
  { label: "规则", color: NODE_COLOR.rule },
  { label: "特征", color: NODE_COLOR.feature },
  { label: "场景", color: NODE_COLOR.scenario },
  { label: "标签", color: NODE_COLOR.label },
  { label: "模型", color: NODE_COLOR.model },
  { label: "策略", color: NODE_COLOR.strategy },
  { label: "实验", color: NODE_COLOR.experiment },
];

// 供治理页计数复用（模型/策略/实验实体数）
export const GOV_ENTITY_COUNTS = {
  models: MODELS.length,
  strategies: STRATEGIES.length,
  experiments: EXPERIMENTS.length,
};


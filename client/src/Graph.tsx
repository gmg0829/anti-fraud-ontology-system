import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type WheelEvent as RWheelEvent } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import { EDGES, NODES, NODE_COLOR, NODE_GLYPH, isGovType, type GEdge, type GNode } from "./data";
import { ALL_EDGES, ALL_NODES } from "./governance";

export interface GraphProps {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  highlightNodes: Set<string>;
  highlightEdges: Set<string>;
  showFact: boolean;
  showInfer: boolean;
  /** 治理边（使用/覆盖/命中/确认）开关，默认开 */
  showGov?: boolean;
  /** 业务侧 / 治理侧 / 全部同图；默认业务侧（保持各模块原有视图） */
  side?: "all" | "business" | "governance";
  cluster: "all" | "gang" | "family";
  heightClass?: string;
  /** 实时交易流等场景动态注入的节点/边 */
  extraNodes?: GNode[];
  extraEdges?: GEdge[];
  /** 社区发现着色：nodeId -> 颜色，绘制社区光晕 */
  communityColors?: Record<string, string>;
  /** 脉冲高亮节点（实时流最新交易涉及实体） */
  pulseNodes?: Set<string>;
  /** 布局：预置坐标 / 力导向 / 分层 / 环形 */
  layout?: GraphLayout;
  /** 可见节点集（时间回放/邻居展开/快照对比）；null=全部可见 */
  visibleNodeIds?: Set<string> | null;
  /** 推断边置信度下限，只显示 p≥阈值的推断边 */
  inferThreshold?: number;
  /** 资金流向动画：资金边流动光点，归集路径标红 */
  flowAnimation?: boolean;
  /** 快照对比标记：added=新增（绿环），removed=消失（灰色虚线幽灵） */
  diffMarks?: Record<string, "added" | "removed">;
  diffEdgeMarks?: Record<string, "added" | "removed">;
  /** 导出图片时定位 svg 元素 */
  svgId?: string;
}

export type GraphLayout = "preset" | "force" | "layered" | "circular";

const FUND_LABELS = new Set(["发起", "转账至", "支付至"]);
const COLLECTION_EDGES = new Set(["e11", "e12", "e13", "e14", "e15", "e16"]);

/** 四种布局的坐标计算（同一 1080×1060 坐标系：业务侧上半区、治理侧下半区）。 */
function computeLayout(layout: GraphLayout, nodes: GNode[], edges: GEdge[]): Record<string, { x: number; y: number }> {
  const pos: Record<string, { x: number; y: number }> = {};
  if (layout === "preset") {
    for (const n of nodes) pos[n.id] = { x: n.x, y: n.y };
    return pos;
  }
  const business = nodes.filter((n) => !isGovType(n.type));
  const gov = nodes.filter((n) => isGovType(n.type));
  if (layout === "layered") {
    const colX: Record<string, number> = { device: 110, phone: 110, ip: 110, customer: 320, account: 530, txn: 740, merchant: 950 };
    const cols = new Map<number, GNode[]>();
    for (const n of business) {
      const x = colX[n.type] ?? 530;
      cols.set(x, [...(cols.get(x) ?? []), n]);
    }
    for (const [x, list] of cols) {
      const sorted = [...list].sort((a, b) => a.cluster.localeCompare(b.cluster) || b.risk - a.risk);
      sorted.forEach((n, i) => {
        pos[n.id] = { x, y: sorted.length === 1 ? 300 : 95 + (i * 410) / (sorted.length - 1) };
      });
    }
    const govRows: [GNode["type"][], number][] = [[["rule", "label"], 682], [["feature"], 800], [["scenario"], 905], [["model", "strategy", "experiment"], 990]];
    for (const [types, y] of govRows) {
      const list = gov.filter((n) => types.includes(n.type));
      list.forEach((n, i) => {
        pos[n.id] = { x: list.length === 1 ? 540 : 80 + (i * 920) / (list.length - 1), y };
      });
    }
    return pos;
  }
  if (layout === "circular") {
    const ring = (list: GNode[], cx: number, cy: number, rx: number, ry: number) => {
      const sorted = [...list].sort(
        (a, b) => a.cluster.localeCompare(b.cluster) || a.type.localeCompare(b.type) || b.risk - a.risk,
      );
      sorted.forEach((n, i) => {
        const angle = (i / Math.max(1, sorted.length)) * Math.PI * 2 - Math.PI / 2;
        pos[n.id] = { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
      });
    };
    ring(business, 540, 305, 465, 232);
    ring(gov, 540, 845, 465, 185);
    return pos;
  }
  // 力导向：确定性 Fruchterman-Reingold 变体（固定初值、固定迭代，无随机）
  for (const n of nodes) pos[n.id] = { x: n.x, y: n.y };
  const ids = nodes.map((n) => n.id);
  const centerOf = (n: GNode) => (isGovType(n.type) ? { x: 540, y: 845 } : { x: 540, y: 300 });
  for (let iter = 0; iter < 160; iter++) {
    const disp: Record<string, { x: number; y: number }> = {};
    for (const id of ids) disp[id] = { x: 0, y: 0 };
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos[ids[i] ?? ""] ?? { x: 0, y: 0 };
        const b = pos[ids[j] ?? ""] ?? { x: 0, y: 0 };
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = (i - j) || 1; dy = 1; d2 = dx * dx + dy * dy; }
        const force = Math.min(2.2, 26000 / d2);
        const d = Math.sqrt(d2);
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        const da = disp[ids[i] ?? ""]; const db = disp[ids[j] ?? ""];
        if (da) { da.x += fx; da.y += fy; }
        if (db) { db.x -= fx; db.y -= fy; }
      }
    }
    for (const e of edges) {
      const a = pos[e.from]; const b = pos[e.to];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const force = ((d - 150) / d) * 0.045;
      const da = disp[e.from]; const db = disp[e.to];
      if (da) { da.x += dx * force; da.y += dy * force; }
      if (db) { db.x -= dx * force; db.y -= dy * force; }
    }
    const cooling = 1 - iter / 200;
    for (const n of nodes) {
      const p = pos[n.id]; const d = disp[n.id];
      if (!p || !d) continue;
      const c = centerOf(n);
      p.x += (d.x + (c.x - p.x) * 0.004) * cooling;
      p.y += (d.y + (c.y - p.y) * 0.004) * cooling;
      p.x = Math.min(1010, Math.max(70, p.x));
      p.y = isGovType(n.type) ? Math.min(1015, Math.max(645, p.y)) : Math.min(545, Math.max(70, p.y));
    }
  }
  return pos;
}

const RADIUS: Record<GNode["type"], number> = {
  customer: 27,
  account: 23,
  device: 19,
  phone: 19,
  ip: 19,
  txn: 21,
  merchant: 23,
  rule: 24,
  feature: 20,
  scenario: 22,
  label: 22,
  model: 21,
  strategy: 21,
  experiment: 21,
};

// 治理边配色：使用=青、覆盖=靛、命中=玫红、确认=黄绿、打分=粉、包含=黄、比对=天蓝
const GOV_EDGE_COLOR: Record<NonNullable<GEdge["rel"]>, string> = {
  uses: "#2dd4bf",
  covers: "#818cf8",
  hits: "#fb7185",
  confirms: "#a3e635",
  scores: "#f472b6",
  includes: "#facc15",
  compares: "#38bdf8",
};

function riskColor(risk: number): string {
  if (risk >= 70) return "#f87171";
  if (risk >= 40) return "#fbbf24";
  return "#34d399";
}

interface DragState {
  mode: "pan" | "node";
  pointerId: number;
  nodeId?: string;
  startX: number;
  startY: number;
  origTx: number;
  origTy: number;
  origNodeX: number;
  origNodeY: number;
  moved: boolean;
}

export function Graph({
  selectedId,
  onSelect,
  highlightNodes,
  highlightEdges,
  showFact,
  showInfer,
  showGov = true,
  side = "business",
  cluster,
  heightClass = "h-[460px] sm:h-[540px]",
  extraNodes = [],
  extraEdges = [],
  communityColors,
  pulseNodes,
  layout = "preset",
  visibleNodeIds = null,
  inferThreshold = 0,
  flowAnimation = false,
  diffMarks,
  diffEdgeMarks,
  svgId,
}: GraphProps) {
  const baseNodes = side === "business" ? NODES : ALL_NODES;
  const baseEdges = side === "business" ? EDGES : ALL_EDGES;
  const allNodes = [...baseNodes, ...extraNodes];
  const allEdges = [...baseEdges, ...extraEdges];
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const layoutPos = useMemo(
    () => computeLayout(layout, ALL_NODES, ALL_EDGES),
    [layout],
  );
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>(() =>
    Object.fromEntries(ALL_NODES.map((n) => [n.id, { x: n.x, y: n.y }])),
  );
  // 布局切换时按新布局重置坐标（拖拽微调保留到下次切换）
  useEffect(() => {
    setPos((prev) => ({ ...prev, ...layoutPos }));
    setView({ tx: 0, ty: 0, k: 1 });
  }, [layoutPos]);
  const [view, setView] = useState({ tx: 0, ty: 0, k: 1 });
  const dragRef = useRef<DragState | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const hasHighlight = highlightNodes.size > 0;
  const posOf = (id: string) => {
    const p = pos[id];
    if (p) return p;
    const n = nodeMap.get(id);
    return n ? { x: n.x, y: n.y } : { x: 0, y: 0 };
  };
  const nodeVisible = (n: GNode) => {
    if (visibleNodeIds && !visibleNodeIds.has(n.id)) return false;
    if (side === "business" && isGovType(n.type)) return false;
    if (side === "governance" && !isGovType(n.type)) return false;
    // 子图过滤只作用于业务侧；治理侧实体不受团伙/家庭过滤影响
    if (isGovType(n.type)) return true;
    return cluster === "all" || n.cluster === cluster;
  };

  // 屏幕像素 → SVG 坐标单位：preserveAspectRatio="meet" 下实际缩放取
  // 宽高比小者（信箱式留边），只按宽度换算在桌面宽屏会让节点拖拽
  // 明显滞后于手指（实测修正）。
  const viewBoxSize = () =>
    side === "all" ? { w: 1080, h: 1060 } : side === "governance" ? { w: 1080, h: 470 } : { w: 1080, h: 600 };
  const unitsPerPixel = () => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return 1;
    const vb = viewBoxSize();
    const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
    return scale > 0 ? 1 / scale : 1;
  };
  const toViewUnits = (dClient: number) => dClient * unitsPerPixel();

  const onPointerDown = (e: RPointerEvent, nodeId?: string) => {
    if (dragRef.current) return; // 已有手指在拖，忽略第二触点，防跳变
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = nodeId ? posOf(nodeId) : { x: 0, y: 0 };
    dragRef.current = {
      mode: nodeId ? "node" : "pan",
      pointerId: e.pointerId,
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      origTx: view.tx,
      origTy: view.ty,
      origNodeX: p.x,
      origNodeY: p.y,
      moved: false,
    };
  };

  const onPointerMove = (e: RPointerEvent) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = toViewUnits(e.clientX - d.startX);
    const dy = toViewUnits(e.clientY - d.startY);
    if (Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 4) d.moved = true;
    if (d.mode === "pan") {
      setView((v) => ({ ...v, tx: d.origTx + dx, ty: d.origTy + dy }));
    } else if (d.nodeId) {
      const id = d.nodeId;
      // 节点钳制在坐标系内，拖出画布找不回来的问题不再发生
      const nx = Math.min(1040, Math.max(40, d.origNodeX + dx / view.k));
      const ny = Math.min(1020, Math.max(40, d.origNodeY + dy / view.k));
      setPos((prev) => ({ ...prev, [id]: { x: nx, y: ny } }));
    }
  };

  const endDrag = (e: RPointerEvent, cancelled: boolean) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    if (!cancelled && !d.moved) {
      if (d.mode === "node" && d.nodeId) onSelect(d.nodeId);
      else onSelect(null);
    }
  };

  const onWheel = (e: RWheelEvent) => {
    const factor = Math.exp(-e.deltaY * 0.0012);
    const rect = svgRef.current?.getBoundingClientRect();
    setView((v) => {
      const k = Math.min(2.6, Math.max(0.45, v.k * factor));
      if (!rect || k === v.k) return { ...v, k };
      // 以光标为锚缩放：光标下的图谱点保持不动
      const vb = viewBoxSize();
      const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
      const originY = side === "governance" ? 590 : 0;
      const cx = (e.clientX - rect.left - (rect.width - vb.w * scale) / 2) / scale;
      const cy = originY + (e.clientY - rect.top - (rect.height - vb.h * scale) / 2) / scale;
      const ratio = k / v.k;
      return { k, tx: cx - (cx - v.tx) * ratio, ty: cy - (cy - v.ty) * ratio };
    });
  };

  const zoomBy = (factor: number) =>
    setView((v) => ({ ...v, k: Math.min(2.6, Math.max(0.45, v.k * factor)) }));

  const reset = () => {
    setView({ tx: 0, ty: 0, k: 1 });
    setPos((prev) => ({
      ...prev,
      ...layoutPos,
      ...Object.fromEntries(extraNodes.map((n) => [n.id, { x: n.x, y: n.y }])),
    }));
  };

  return (
    <div className={`relative w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--graph-bg)] ${heightClass}`}>
      <div className="absolute right-2 top-2 z-10 flex gap-1">
        <button type="button" aria-label="放大图谱" onClick={() => zoomBy(1.25)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
          <Plus size={16} />
        </button>
        <button type="button" aria-label="缩小图谱" onClick={() => zoomBy(0.8)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
          <Minus size={16} />
        </button>
        <button type="button" aria-label="重置图谱视图" onClick={reset}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
          <Maximize size={15} />
        </button>
      </div>
      <svg
        ref={svgRef}
        id={svgId}
        viewBox={side === "all" ? "0 0 1080 1060" : side === "governance" ? "0 590 1080 470" : "0 0 1080 600"}
        preserveAspectRatio="xMidYMid meet"
        className="h-full w-full touch-none select-none"
        role="img"
        aria-label="实体关系图谱：上半区业务侧（团伙/家庭子图），下半区治理侧（规则、特征、场景、标签、模型、策略、实验）"
        onPointerDown={(e) => onPointerDown(e)}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
        onWheel={onWheel}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--dim)" }} />
          </marker>
          <style>{`
            @keyframes flowdash { to { stroke-dashoffset: -28; } }
            .flow-edge { stroke-dasharray: 7 7; animation: flowdash 0.9s linear infinite; }
            @media (prefers-reduced-motion: reduce) { .flow-edge { animation: none; } }
          `}</style>
        </defs>
        <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
          {/* 子图分区 */}
          {side !== "governance" && (
            <>
              <rect x={14} y={30} width={604} height={540} rx={18} style={{ fill: "rgba(248,113,113,0.05)", stroke: "rgba(248,113,113,0.35)" }} strokeDasharray="6 5" />
              <text x={34} y={58} fontSize={17} fontWeight={700} fill="#f87171">业务侧 · 疑似团伙子图</text>
              <text x={34} y={80} fontSize={12} style={{ fill: "var(--dim)" }}>共享模拟器设备 + 手机号 + 境外 IP，资金归集</text>
              <rect x={634} y={30} width={432} height={540} rx={18} style={{ fill: "rgba(52,211,153,0.05)", stroke: "rgba(52,211,153,0.35)" }} strokeDasharray="6 5" />
              <text x={654} y={58} fontSize={17} fontWeight={700} fill="#34d399">业务侧 · 良性家庭子图（对照）</text>
              <text x={654} y={80} fontSize={12} style={{ fill: "var(--dim)" }}>共享家庭平板 + 宽带，手机号各异，资金规律</text>
            </>
          )}
          {side !== "business" && (
            <>
              <rect x={14} y={596} width={1052} height={458} rx={18} style={{ fill: "rgba(45,212,191,0.04)", stroke: "rgba(45,212,191,0.35)" }} strokeDasharray="6 5" />
              <text x={34} y={624} fontSize={17} fontWeight={700} fill="#2dd4bf">治理侧本体 · 规则 / 特征 / 场景 / 标签 / 模型 / 策略 / 实验</text>
              <text x={34} y={646} fontSize={12} style={{ fill: "var(--dim)" }}>规则/模型→使用→特征 · 覆盖→场景 · 命中/打分→交易（向上连业务侧）· 交易→确认→标签 · 策略→包含→规则/模型 · 实验→比对→策略</text>
            </>
          )}

          {/* 边 */}
          {allEdges.map((edge) => {
            const from = nodeMap.get(edge.from);
            const to = nodeMap.get(edge.to);
            if (!from || !to) return null;
            if (!nodeVisible(from) || !nodeVisible(to)) return null;
            if (edge.kind === "fact" && !showFact) return null;
            if (edge.kind === "infer" && !showInfer) return null;
            if (edge.kind === "infer" && (edge.conf ?? 0) < inferThreshold) return null;
            if (edge.kind === "gov" && !showGov) return null;
            const a = posOf(edge.from);
            const b = posOf(edge.to);
            const dimmed = hasHighlight && !highlightEdges.has(edge.id);
            const highlighted = highlightEdges.has(edge.id);
            const isInfer = edge.kind === "infer";
            const isGov = edge.kind === "gov";
            const diffMark = diffEdgeMarks?.[edge.id];
            const isFund = edge.kind === "fact" && FUND_LABELS.has(edge.label);
            const isCollection = COLLECTION_EDGES.has(edge.id);
            const stroke = diffMark === "removed"
              ? "#64748b"
              : diffMark === "added"
                ? "#34d399"
                : flowAnimation && isFund
                  ? isCollection
                    ? "#ef4444"
                    : "#10b981"
                  : highlighted
                    ? "#22d3ee"
                    : isInfer
                      ? edge.tone === "benign"
                        ? "#34d399"
                        : "#fbbf24"
                      : isGov
                        ? GOV_EDGE_COLOR[edge.rel ?? "uses"]
                        : "var(--edge)";
            // 推断边走弧线，避免与事实边重叠
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const bend = isInfer ? 34 : isGov && (edge.rel === "hits" || edge.rel === "confirms" || edge.rel === "scores") ? 46 : 0;
            const cx = mx + (-dy / len) * bend;
            const cy = my + (dx / len) * bend;
            const labelX = isInfer ? cx : mx;
            const labelY = isInfer ? cy : my;
            return (
              <g key={edge.id} opacity={diffMark === "removed" ? 0.45 : dimmed ? 0.1 : 1}>
                <path
                  id={`edge-path-${edge.id}`}
                  d={`M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`}
                  fill="none"
                  className={flowAnimation && isFund ? "flow-edge" : undefined}
                  style={{ stroke }}
                  strokeWidth={flowAnimation && isFund ? 3 : highlighted || diffMark ? 3 : isInfer ? 2.2 : isGov ? (edge.rel === "hits" || edge.rel === "confirms" || edge.rel === "scores" ? 2.2 : 1.5) : 1.6}
                  strokeDasharray={flowAnimation && isFund ? undefined : diffMark === "removed" ? "4 5" : isInfer ? "7 5" : isGov && edge.rel === "covers" ? "3 4" : undefined}
                  markerEnd={isInfer ? undefined : "url(#arrow)"}
                />
                {flowAnimation && isFund && (
                  <>
                    {[0, 0.55, 1.1].map((begin) => (
                      <circle key={begin} r={isCollection ? 4.6 : 3.8} fill={isCollection ? "#ef4444" : "#10b981"} opacity={0.95}>
                        <animateMotion dur="1.65s" begin={`${begin}s`} repeatCount="indefinite">
                          <mpath href={`#edge-path-${edge.id}`} />
                        </animateMotion>
                      </circle>
                    ))}
                  </>
                )}
                {(!isGov || edge.rel === "hits" || edge.rel === "confirms" || edge.rel === "scores" || highlighted) && (
                  <text
                    x={labelX}
                    y={labelY - 4}
                    textAnchor="middle"
                    fontSize={isInfer ? 12.5 : 11}
                    fontWeight={isInfer || isGov ? 700 : 400}
                    style={{ fill: isInfer || isGov ? stroke : "var(--dim)", paintOrder: "stroke", stroke: "var(--graph-bg)", strokeWidth: 3.5 }}
                  >
                    {isInfer && edge.conf !== undefined ? `${edge.label} ${edge.conf.toFixed(2)}` : edge.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* 节点 */}
          {allNodes.filter(nodeVisible).map((node) => {
            const p = posOf(node.id);
            const r = RADIUS[node.type];
            const dimmed = hasHighlight && !highlightNodes.has(node.id);
            const selected = selectedId === node.id;
            const highlighted = highlightNodes.has(node.id);
            const communityColor = communityColors?.[node.id];
            const pulsing = pulseNodes?.has(node.id) ?? false;
            const diffMark = diffMarks?.[node.id];
            return (
              <g
                key={node.id}
                opacity={diffMark === "removed" ? 0.45 : dimmed ? 0.22 : 1}
                className="cursor-pointer"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onPointerDown(e, node.id);
                }}
              >
                {communityColor && (
                  <circle cx={p.x} cy={p.y} r={r + 13} fill={communityColor} fillOpacity={0.16} stroke={communityColor} strokeWidth={2.4} strokeOpacity={0.85} />
                )}
                {pulsing && (
                  <circle cx={p.x} cy={p.y} r={r + 6} fill="none" stroke="#f87171" strokeWidth={2.5}>
                    <animate attributeName="r" values={`${r + 4};${r + 20}`} dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.95;0" dur="1.1s" repeatCount="indefinite" />
                  </circle>
                )}
                {(selected || highlighted) && (
                  <circle cx={p.x} cy={p.y} r={r + 7} fill="none" stroke="#22d3ee" strokeWidth={2} strokeDasharray="4 4" opacity={0.9} />
                )}
                {diffMark && (
                  <circle
                    cx={p.x} cy={p.y} r={r + 11} fill="none"
                    stroke={diffMark === "added" ? "#34d399" : "#64748b"}
                    strokeWidth={2.6}
                    strokeDasharray={diffMark === "removed" ? "5 5" : undefined}
                  />
                )}
                {isGovType(node.type) ? (
                  <rect
                    x={p.x - r}
                    y={p.y - r}
                    width={r * 2}
                    height={r * 2}
                    rx={11}
                    style={{ fill: "var(--surface)", stroke: NODE_COLOR[node.type] }}
                    strokeWidth={selected ? 3.2 : 2.2}
                  />
                ) : (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={r}
                    style={{ fill: "var(--surface)", stroke: NODE_COLOR[node.type] }}
                    strokeWidth={selected ? 3.2 : 2.2}
                  />
                )}
                <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize={node.type === "ip" ? 13 : 15} fontWeight={700} fill={NODE_COLOR[node.type]}>
                  {NODE_GLYPH[node.type]}
                </text>
                {!isGovType(node.type) && (
                  <circle cx={p.x + r * 0.78} cy={p.y - r * 0.78} r={6} fill={riskColor(node.risk)} style={{ stroke: "var(--graph-bg)" }} strokeWidth={2} />
                )}
                <text x={p.x} y={p.y + r + 17} textAnchor="middle" fontSize={13.5} fontWeight={600}
                  style={{ fill: "var(--text)", paintOrder: "stroke", stroke: "var(--graph-bg)", strokeWidth: 3.5 }}>
                  {node.label}{diffMark === "added" ? " ·新增" : diffMark === "removed" ? " ·消失" : ""}
                </text>
                <text x={p.x} y={p.y + r + 33} textAnchor="middle" fontSize={11}
                  style={{ fill: "var(--dim)", paintOrder: "stroke", stroke: "var(--graph-bg)", strokeWidth: 3.5 }}>
                  {node.sub}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <div className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-[var(--dim)]">
        拖拽平移 · 滚轮/按钮缩放 · 拖动节点 · 点击节点看 360 画像
      </div>
    </div>
  );
}

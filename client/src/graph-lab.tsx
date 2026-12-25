// 实体图谱增强十项：时间轴回放 / 资金流向动画 / 邻居展开 / 异常子图检测 /
// 节点搜索定位 / 置信度过滤 / 中心性排名 / 快照对比 / 布局切换 / 导出。
// 全部基于现有脱敏构造图谱真算（BFS、度中心性、断点影响、结构检测），
// 时间线为构造事件序列，标注口径与主图一致。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Download,
  History,
  LayoutGrid,
  Pause,
  Play,
  Radar,
  RotateCcw,
  Search,
  Share2,
  Trophy,
  Waves,
} from "lucide-react";
import { Graph, type GraphLayout } from "./Graph";
import { Badge } from "./views";
import { NODE_TYPE_LABEL, isGovType, type GNode } from "./data";
import { ALL_EDGES, ALL_NODES, allNodeById, type GraphSide } from "./governance";
import { downloadBlob } from "./download";

// ---------- 时间线（脱敏构造事件序列） ----------

interface TimelineEvent {
  time: string;
  title: string;
  desc: string;
  nodes: string[]; // 本事件新出现的节点
  edges?: string[]; // 本事件才检出的边（推断边等）
}

const FAMILY_NODES = ALL_NODES.filter((n) => n.cluster === "family").map((n) => n.id);
const GOV_NODE_IDS = ALL_NODES.filter((n) => n.cluster === "gov").map((n) => n.id);

const TIMELINE: TimelineEvent[] = [
  {
    time: "基线",
    title: "存量家庭子图 + 治理侧本体",
    desc: "陈*/刘* 为多年存量客户（2017/2018 年开户），家庭共享平板与宽带；规则/特征/场景/标签治理侧常驻。",
    nodes: [...FAMILY_NODES, ...GOV_NODE_IDS],
  },
  { time: "2026-10-21", title: "王* 开户", desc: "卡农疑似账户开立，此时图上孤立、无关联信号。", nodes: ["C3", "A3"] },
  { time: "2026-11-02", title: "张* 开户", desc: "团伙核心账户开立。", nodes: ["C1", "A1"] },
  {
    time: "2026-11-05",
    title: "李* 开户并绑同一手机号",
    desc: "李* 与张* 绑定同一手机号 138 **** 2046（虚拟运营商号段），第一个共享信号出现。",
    nodes: ["C2", "A2", "P1"],
  },
  { time: "2026-11-09", title: "归集账户出现", desc: "6222 **** 9901 首次大额入账（构造事件），后续三路资金汇入。", nodes: ["A4"] },
  { time: "2026-12-01", title: "虚拟商品商户入网", desc: "高风险类目商户入网，20 天后夜间收款占比达 71%。", nodes: ["M1"] },
  {
    time: "2026-12-18",
    title: "模拟器设备 + 境外 IP 首次出现",
    desc: "设备 fp_9c41…e8（模拟器特征）与境外代理 IP 同日出现，张*/李*/王* 三人共用设备——团伙结构成形。",
    nodes: ["D1", "IP1"],
  },
  {
    time: "2026-12-19 01:33",
    title: "改密后转账（AL-006）",
    desc: "王* 异地 IP 登录改密后转账，图引擎检出张*—王* 团伙关联推断边（0.78）。",
    nodes: [],
    edges: ["i2"],
  },
  {
    time: "2026-12-20",
    title: "卡农与商户告警（AL-003 / AL-004）",
    desc: "王* 快进快出资金进归集户、归集户支付至虚拟商户，资金链闭合；李*—王* 推断边检出（0.71）。",
    nodes: [],
    edges: ["i3", "e15", "e16"],
  },
  {
    time: "2026-12-21 03:12",
    title: "夜间大额盗用转账 ¥48,000（AL-001）",
    desc: "张* 新设备+异地 IP 夜间转账至归集户，拦截；张*—李*「疑似同一人操控」推断边检出（0.86）。",
    nodes: ["T1"],
    edges: ["i1"],
  },
  {
    time: "2026-12-21 03:26",
    title: "贴近限额转账 ¥49,500（AL-002）",
    desc: "李* 贴近 5 万限额转账至同一归集户，团伙资金归集完成，图谱达当前全貌。",
    nodes: ["T2"],
  },
];

const NODE_EVENT_IDX = new Map<string, number>();
TIMELINE.forEach((ev, idx) => ev.nodes.forEach((id) => NODE_EVENT_IDX.set(id, idx)));
const EDGE_EVENT_OVERRIDE = new Map<string, number>();
TIMELINE.forEach((ev, idx) => (ev.edges ?? []).forEach((id) => EDGE_EVENT_OVERRIDE.set(id, idx)));

function nodesAt(idx: number): Set<string> {
  const set = new Set<string>();
  TIMELINE.slice(0, idx + 1).forEach((ev) => ev.nodes.forEach((id) => set.add(id)));
  return set;
}
function edgesAt(idx: number, nodeSet: Set<string>): Set<string> {
  const set = new Set<string>();
  for (const e of ALL_EDGES) {
    if (!nodeSet.has(e.from) || !nodeSet.has(e.to)) continue;
    const appearIdx =
      EDGE_EVENT_OVERRIDE.get(e.id) ??
      Math.max(NODE_EVENT_IDX.get(e.from) ?? 0, NODE_EVENT_IDX.get(e.to) ?? 0);
    if (appearIdx <= idx) set.add(e.id);
  }
  return set;
}

// ---------- 图算法（真算） ----------

function adjacency(): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>(ALL_NODES.map((n) => [n.id, new Set()]));
  for (const e of ALL_EDGES) {
    adj.get(e.from)?.add(e.to);
    adj.get(e.to)?.add(e.from);
  }
  return adj;
}
const ADJ = adjacency();

function bfsHops(start: string, hops: number): Set<string> {
  const seen = new Set([start]);
  let frontier = [start];
  for (let h = 0; h < hops; h++) {
    const next: string[] = [];
    for (const id of frontier)
      for (const nb of ADJ.get(id) ?? [])
        if (!seen.has(nb)) {
          seen.add(nb);
          next.push(nb);
        }
    frontier = next;
  }
  return seen;
}

interface CentralityRow {
  node: GNode;
  degree: number;
  weighted: number;
  componentsAfterRemoval: number;
  disconnected: number; // 移除后脱离最大连通分量的节点数
}

function centrality(): CentralityRow[] {
  const rows: CentralityRow[] = ALL_NODES.map((node) => {
    const incident = ALL_EDGES.filter((e) => e.from === node.id || e.to === node.id);
    const weighted = incident.reduce(
      (s, e) => s + (e.kind === "infer" ? (e.conf ?? 0.5) : 1),
      0,
    );
    // 断点影响：移除该节点后剩余图的连通分量
    const rest = ALL_NODES.filter((n) => n.id !== node.id).map((n) => n.id);
    const visited = new Set<string>();
    let components = 0;
    let largest = 0;
    for (const id of rest) {
      if (visited.has(id)) continue;
      components++;
      let size = 0;
      const stack = [id];
      visited.add(id);
      while (stack.length) {
        const cur = stack.pop() ?? "";
        size++;
        for (const nb of ADJ.get(cur) ?? [])
          if (nb !== node.id && !visited.has(nb)) {
            visited.add(nb);
            stack.push(nb);
          }
      }
      largest = Math.max(largest, size);
    }
    return {
      node,
      degree: incident.length,
      weighted: Math.round(weighted * 10) / 10,
      componentsAfterRemoval: components,
      disconnected: rest.length - largest,
    };
  });
  return rows.sort((a, b) => b.degree - a.degree || b.weighted - a.weighted).slice(0, 10);
}

interface AnomalyFinding {
  id: string;
  name: string;
  severity: "高" | "中" | "良性" | "未检出";
  nodes: string[];
  edges: string[];
  desc: string;
}

function detectAnomalies(): AnomalyFinding[] {
  const findings: AnomalyFinding[] = [];
  const label = (id: string) => `${id} ${allNodeById(id)?.label ?? ""}`;

  // 星型归集：资金边入度 ≥3
  const fundIn = new Map<string, string[]>();
  for (const e of ALL_EDGES)
    if (e.kind === "fact" && ["转账至", "支付至"].includes(e.label))
      fundIn.set(e.to, [...(fundIn.get(e.to) ?? []), e.id]);
  for (const [nodeId, edgeIds] of fundIn)
    if (edgeIds.length >= 3)
      findings.push({
        id: `star-${nodeId}`,
        name: `星型归集：${label(nodeId)}`,
        severity: "高",
        nodes: [nodeId, ...edgeIds.map((id) => ALL_EDGES.find((e) => e.id === id)?.from ?? "")],
        edges: edgeIds,
        desc: `${edgeIds.length} 路资金汇入同一账户（入度 ${edgeIds.length}），随后支付至高风险商户——电诈/跑分归集的典型星型结构。处置优先级最高：冻结归集户可同时截断多路资金。`,
      });

  // 共享基础设施簇：设备/手机号/IP 被 ≥2 客户共用
  for (const infraType of ["device", "phone", "ip"] as const) {
    for (const infra of ALL_NODES.filter((n) => n.type === infraType)) {
      const users = ALL_EDGES.filter(
        (e) => e.to === infra.id && allNodeById(e.from)?.type === "customer",
      );
      if (users.length < 2) continue;
      const gang = infra.cluster === "gang";
      findings.push({
        id: `shared-${infra.id}`,
        name: `共享${NODE_TYPE_LABEL[infraType]}簇：${infra.label}`,
        severity: gang ? (users.length >= 3 ? "高" : "中") : "良性",
        nodes: [infra.id, ...users.map((e) => e.from)],
        edges: users.map((e) => e.id),
        desc: gang
          ? `${users.length} 名客户共用${infra.sub}，且手机号/IP 同步共享——一人多号操控信号，与家庭共享的区别在多类基础设施同时重合。`
          : `${users.length} 名客户共用${infra.sub}，但手机号各异、资金规律——良性家庭共享，检测器标注良性避免误报累积。`,
      });
    }
  }

  // 推断边三角（团伙闭合）
  const infer = ALL_EDGES.filter((e) => e.kind === "infer" && e.tone === "risk");
  const inferPairs = new Set(infer.map((e) => [e.from, e.to].sort().join("|")));
  const customers = ALL_NODES.filter((n) => n.type === "customer").map((n) => n.id);
  for (let i = 0; i < customers.length; i++)
    for (let j = i + 1; j < customers.length; j++)
      for (let k = j + 1; k < customers.length; k++) {
        const [a, b, c] = [customers[i] ?? "", customers[j] ?? "", customers[k] ?? ""];
        const pairs = [[a, b], [a, c], [b, c]].map((p) => [...p].sort().join("|"));
        if (pairs.every((p) => inferPairs.has(p)))
          findings.push({
            id: `tri-${a}${b}${c}`,
            name: `推断边三角闭合：${a}·${b}·${c}`,
            severity: "高",
            nodes: [a, b, c],
            edges: infer.filter((e) => [a, b, c].includes(e.from) && [a, b, c].includes(e.to)).map((e) => e.id),
            desc: "三名客户两两存在风险推断边（0.86/0.78/0.71），三角闭合说明不是偶然共享，而是稳定团伙结构；处置应整组联动，单点冻结会被其余成员绕开。",
          });
      }

  // 环形洗钱：资金有向图找环（DFS）
  const fundAdj = new Map<string, string[]>();
  for (const e of ALL_EDGES)
    if (e.kind === "fact" && ["发起", "转账至", "支付至"].includes(e.label))
      fundAdj.set(e.from, [...(fundAdj.get(e.from) ?? []), e.to]);
  let cycle: string[] | null = null;
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const dfs = (u: string): boolean => {
    state.set(u, 1);
    stack.push(u);
    for (const v of fundAdj.get(u) ?? []) {
      if (state.get(v) === 1) {
        cycle = [...stack.slice(stack.indexOf(v)), v];
        return true;
      }
      if (!state.has(v) && dfs(v)) return true;
    }
    stack.pop();
    state.set(u, 2);
    return false;
  };
  for (const id of fundAdj.keys()) if (!state.has(id) && dfs(id)) break;
  const foundCycle = cycle as string[] | null;
  findings.push(
    foundCycle
      ? {
          id: "cycle",
          name: "环形洗钱结构",
          severity: "高",
          nodes: [...new Set(foundCycle)],
          edges: [],
          desc: `资金沿 ${foundCycle.join(" → ")} 回流成环，典型洗钱分层手法。`,
        }
      : {
          id: "cycle",
          name: "环形洗钱结构",
          severity: "未检出",
          nodes: [],
          edges: [],
          desc: "资金有向图 DFS 未发现回流环：本样本资金是单向归集后外付（星型），不是环形分层。检测器如实报未检出，不凑数。",
        },
  );

  // 治理缺口：无规则覆盖的场景
  const uncovered = ALL_NODES.filter(
    (n) => n.type === "scenario" && !ALL_EDGES.some((e) => e.rel === "covers" && e.to === n.id),
  );
  if (uncovered.length)
    findings.push({
      id: "gov-gap",
      name: `治理缺口：${uncovered.map((n) => n.label).join("、")} 无规则覆盖`,
      severity: "中",
      nodes: uncovered.map((n) => n.id),
      edges: [],
      desc: "治理侧结构检测：这两个场景在本体中无在网规则覆盖（覆盖边为空），是规则体系的盲区，应排期补规则或明确接受风险。",
    });

  const order = { 高: 0, 中: 1, 良性: 2, 未检出: 3 } as const;
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

// ---------- 导出 ----------

// PNG 导出（实测修正）：异步等图片真正解码、canvas 真正产出 blob 后
// 才报成功并写审计；失败走 onerror/toBlob 空回调报失败，不再假报成功。
// 导出 SVG 补 font-family（独立文件无页面字体继承时标签会变默认字体），
// CSS 变量替换为当前主题实际颜色，动画元素在静态图里静止呈现。
function exportPng(svgId: string): Promise<boolean> {
  const svg = document.getElementById(svgId);
  if (!svg) return Promise.resolve(false);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const rootStyle = getComputedStyle(document.documentElement);
  const vars = ["--bg", "--surface", "--surface-2", "--graph-bg", "--text", "--dim", "--border", "--edge", "--accent"];
  const viewBox = (svg.getAttribute("viewBox") ?? "0 0 1080 1060").split(/\s+/).map(Number);
  const w = viewBox[2] ?? 1080;
  const h = viewBox[3] ?? 1060;
  clone.setAttribute("width", String(w * 2));
  clone.setAttribute("height", String(h * 2));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute(
    "font-family",
    '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif',
  );
  let markup = new XMLSerializer().serializeToString(clone);
  for (const v of vars) {
    const value = rootStyle.getPropertyValue(v).trim();
    if (value) markup = markup.split(`var(${v})`).join(value);
  }
  const svgUrl = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  return new Promise<boolean>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = w * 2;
        canvas.height = h * 2;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(svgUrl);
          resolve(false);
          return;
        }
        ctx.fillStyle = rootStyle.getPropertyValue("--graph-bg").trim() || "#0d1626";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(svgUrl);
        canvas.toBlob((blob) => {
          if (blob) {
            downloadBlob("anti-fraud-ontology-graph.png", blob);
            resolve(true);
          } else {
            resolve(false);
          }
        }, "image/png");
      } catch {
        URL.revokeObjectURL(svgUrl);
        resolve(false);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      resolve(false);
    };
    img.src = svgUrl;
  });
}

// ---------- 主组件 ----------

const LAYOUTS: { key: GraphLayout; label: string }[] = [
  { key: "preset", label: "预置" },
  { key: "force", label: "力导向" },
  { key: "layered", label: "分层" },
  { key: "circular", label: "环形" },
];

export function GraphLab({
  side,
  cluster,
  showFact,
  showInfer,
  showGov,
  selectedId,
  onSelect,
  highlightNodes,
  highlightEdges,
  onSetHighlight,
  logAudit,
}: {
  side: GraphSide;
  cluster: "all" | "gang" | "family";
  showFact: boolean;
  showInfer: boolean;
  showGov: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  highlightNodes: Set<string>;
  highlightEdges: Set<string>;
  onSetHighlight: (nodes: string[], edges: string[]) => void;
  logAudit: (kind: string, detail: string) => void;
}) {
  const [layout, setLayout] = useState<GraphLayout>("preset");
  const [flow, setFlow] = useState(false);
  const [inferThreshold, setInferThreshold] = useState(0);
  const [search, setSearch] = useState("");
  const [replayOn, setReplayOn] = useState(false);
  const [replayIdx, setReplayIdx] = useState(TIMELINE.length - 1);
  const [playing, setPlaying] = useState(false);
  const [neighborOn, setNeighborOn] = useState(false);
  const [hops, setHops] = useState(1);
  const [panel, setPanel] = useState<"none" | "anomaly" | "centrality" | "snapshot">("none");
  const [snapA, setSnapA] = useState(2);
  const [snapB, setSnapB] = useState(TIMELINE.length - 1);
  const [exportMsg, setExportMsg] = useState("");
  const playRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!playing) return;
    playRef.current = setInterval(() => {
      setReplayIdx((idx) => {
        if (idx >= TIMELINE.length - 1) {
          setPlaying(false);
          return idx;
        }
        return idx + 1;
      });
    }, 1500);
    return () => {
      if (playRef.current) clearInterval(playRef.current);
    };
  }, [playing]);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return ALL_NODES.filter(
      (n) =>
        n.id.toLowerCase().includes(q) ||
        n.label.toLowerCase().includes(q) ||
        n.sub.toLowerCase().includes(q) ||
        NODE_TYPE_LABEL[n.type].includes(q),
    ).slice(0, 8);
  }, [search]);

  const snapshot = useMemo(() => {
    if (panel !== "snapshot") return null;
    const aNodes = nodesAt(snapA);
    const bNodes = nodesAt(snapB);
    const aEdges = edgesAt(snapA, aNodes);
    const bEdges = edgesAt(snapB, bNodes);
    const diffMarks: Record<string, "added" | "removed"> = {};
    const diffEdgeMarks: Record<string, "added" | "removed"> = {};
    for (const id of bNodes) if (!aNodes.has(id)) diffMarks[id] = "added";
    for (const id of aNodes) if (!bNodes.has(id)) diffMarks[id] = "removed";
    for (const id of bEdges) if (!aEdges.has(id)) diffEdgeMarks[id] = "added";
    for (const id of aEdges) if (!bEdges.has(id)) diffEdgeMarks[id] = "removed";
    return {
      union: new Set([...aNodes, ...bNodes]),
      diffMarks,
      diffEdgeMarks,
      addedNodes: Object.entries(diffMarks).filter(([, v]) => v === "added").map(([k]) => k),
      removedNodes: Object.entries(diffMarks).filter(([, v]) => v === "removed").map(([k]) => k),
      addedEdges: Object.values(diffEdgeMarks).filter((v) => v === "added").length,
      removedEdges: Object.values(diffEdgeMarks).filter((v) => v === "removed").length,
    };
  }, [panel, snapA, snapB]);

  const visibleNodeIds = useMemo<Set<string> | null>(() => {
    let set: Set<string> | null = null;
    const intersect = (next: Set<string>) => {
      set = set === null ? next : new Set([...set].filter((id) => next.has(id)));
    };
    if (replayOn) intersect(nodesAt(replayIdx));
    if (snapshot) intersect(snapshot.union);
    if (neighborOn && selectedId) intersect(bfsHops(selectedId, hops));
    return set;
  }, [replayOn, replayIdx, snapshot, neighborOn, selectedId, hops]);

  const anomalies = useMemo(() => (panel === "anomaly" ? detectAnomalies() : []), [panel]);
  const centralityRows = useMemo(() => (panel === "centrality" ? centrality() : []), [panel]);
  const inferEdges = ALL_EDGES.filter((e) => e.kind === "infer");
  const inferShown = inferEdges.filter((e) => (e.conf ?? 0) >= inferThreshold).length;
  const replayEvent = TIMELINE[replayIdx];

  const togglePanel = (p: typeof panel) => {
    const next = panel === p ? "none" : p;
    setPanel(next);
    if (next === "anomaly")
      logAudit("图谱", "运行异常子图检测：星型归集/共享基础设施簇/推断边三角/环形洗钱/治理缺口五类结构真算扫描。");
    if (next === "snapshot")
      logAudit("图谱", `打开图谱快照对比：${TIMELINE[snapA]?.time} vs ${TIMELINE[snapB]?.time}，新增/消失实体与边高亮 diff。`);
  };

  const doExportJson = () => {
    const visible = visibleNodeIds ?? new Set(ALL_NODES.map((n) => n.id));
    const payload = {
      exportedAt: new Date().toISOString(),
      note: "脱敏构造样例图谱导出；阈值/置信度为 PoC 建议值",
      layout,
      side,
      nodes: ALL_NODES.filter((n) => visible.has(n.id)).map((n) => ({
        id: n.id, type: n.type, label: n.label, sub: n.sub, risk: n.risk, cluster: n.cluster,
      })),
      edges: ALL_EDGES.filter((e) => visible.has(e.from) && visible.has(e.to)).map((e) => ({
        id: e.id, from: e.from, to: e.to, label: e.label, kind: e.kind,
        ...(e.conf !== undefined ? { confidence: e.conf } : {}),
        ...(e.rel ? { relation: e.rel } : {}),
        ...(e.attrs ? { attrs: e.attrs } : {}),
      })),
    };
    downloadBlob(
      "anti-fraud-ontology-graph.json",
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    );
    setExportMsg(`已导出 JSON：${payload.nodes.length} 个实体、${payload.edges.length} 条边。`);
    logAudit("图谱", `导出图谱 JSON（${payload.nodes.length} 实体 / ${payload.edges.length} 边，布局 ${layout}）。`);
  };

  const doExportPng = () => {
    setExportMsg("正在生成 PNG…");
    void exportPng("ontology-graph-svg").then((ok) => {
      setExportMsg(ok ? "已导出 PNG 图片（当前视图与布局，2 倍分辨率）。" : "导出失败：图谱画布生成图片失败，请重试或改导出 JSON。");
      if (ok) logAudit("图谱", `导出图谱 PNG 图片（布局 ${layout}，侧别 ${side}）。`);
    });
  };

  const chip = (active: boolean) =>
    `rounded-full border px-3 py-1.5 text-sm font-semibold ${
      active ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] text-[var(--text)]"
    }`;

  return (
    <div className="space-y-3">
      {/* 工具栏 */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-72">
            <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
            <input
              aria-label="搜索节点（客户/账户/设备/规则）"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜节点：张 / A4 / 设备 / R5…"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] py-2 pl-8 pr-3 text-sm text-[var(--text)]"
            />
            {searchResults.length > 0 && (
              <ul className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg">
                {searchResults.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(n.id);
                        onSetHighlight(
                          [n.id, ...[...(ADJ.get(n.id) ?? [])]],
                          ALL_EDGES.filter((e) => e.from === n.id || e.to === n.id).map((e) => e.id),
                        );
                        setSearch("");
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface-2)]"
                    >
                      <Badge tone={isGovType(n.type) ? "cyan" : n.cluster === "gang" ? "red" : "green"}>
                        {NODE_TYPE_LABEL[n.type]}
                      </Badge>
                      <span className="font-semibold">{n.label}</span>
                      <span className="mono text-xs text-[var(--dim)]">{n.id} · {n.sub}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {search.trim() && searchResults.length === 0 && (
              <p className="absolute left-0 right-0 top-full z-30 mt-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--dim)] shadow-lg">
                无匹配节点（共 {ALL_NODES.length} 个实体可搜）。
              </p>
            )}
          </div>

          <div className="flex items-center gap-1" role="group" aria-label="布局切换">
            <LayoutGrid size={15} className="text-[var(--dim)]" />
            {LAYOUTS.map((l) => (
              <button key={l.key} type="button" aria-pressed={layout === l.key} onClick={() => setLayout(l.key)} className={chip(layout === l.key)}>
                {l.label}
              </button>
            ))}
          </div>

          <button type="button" aria-pressed={flow} onClick={() => setFlow(!flow)} className={chip(flow)}>
            <Waves size={14} className="mr-1 inline" /> 资金流向动画
          </button>
          <button
            type="button"
            aria-pressed={replayOn}
            onClick={() => {
              setReplayOn(!replayOn);
              if (!replayOn) setReplayIdx(0);
              setPlaying(false);
            }}
            className={chip(replayOn)}
          >
            <History size={14} className="mr-1 inline" /> 时间轴回放
          </button>
          <button type="button" aria-pressed={panel === "anomaly"} onClick={() => togglePanel("anomaly")} className={chip(panel === "anomaly")}>
            <Radar size={14} className="mr-1 inline" /> 异常子图检测
          </button>
          <button type="button" aria-pressed={panel === "centrality"} onClick={() => togglePanel("centrality")} className={chip(panel === "centrality")}>
            <Trophy size={14} className="mr-1 inline" /> 中心性排名
          </button>
          <button type="button" aria-pressed={panel === "snapshot"} onClick={() => togglePanel("snapshot")} className={chip(panel === "snapshot")}>
            <Camera size={14} className="mr-1 inline" /> 快照对比
          </button>
          <span className="ml-auto flex gap-1">
            <button type="button" onClick={doExportPng} className={chip(false)}>
              <Download size={14} className="mr-1 inline" /> 导出 PNG
            </button>
            <button type="button" onClick={doExportJson} className={chip(false)}>
              <Download size={14} className="mr-1 inline" /> 导出 JSON
            </button>
          </span>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[var(--dim)]">
          <span className="flex items-center gap-1.5">
            <Share2 size={14} /> 邻居展开
            {[1, 2, 3].map((h) => (
              <button
                key={h}
                type="button"
                aria-pressed={neighborOn && hops === h}
                onClick={() => {
                  setHops(h);
                  setNeighborOn(true);
                }}
                className={chip(neighborOn && hops === h)}
              >
                {h} 跳
              </button>
            ))}
            {neighborOn && (
              <button type="button" onClick={() => setNeighborOn(false)} className={chip(false)}>
                收起（看全图）
              </button>
            )}
            <span className="text-xs">
              {neighborOn
                ? selectedId
                  ? `以 ${selectedId} 为中心显示 ${hops} 跳邻居（${visibleNodeIds?.size ?? 0} 个实体），点其他节点换中心`
                  : "先点击一个节点作为展开中心"
                : "点节点后按跳数只看其邻居子图"}
            </span>
          </span>
          <label className="flex items-center gap-2">
            推断边置信度 p ≥
            <input
              type="range" min={0} max={0.95} step={0.05} value={inferThreshold}
              aria-label="推断边置信度下限"
              onChange={(e) => setInferThreshold(Number(e.target.value))}
              className="w-32 accent-amber-500"
            />
            <span className="mono font-bold text-[var(--text)]">{inferThreshold.toFixed(2)}</span>
            <span className="text-xs">显示 {inferShown}/{inferEdges.length} 条推断边</span>
          </label>
          {exportMsg && <span className="text-xs font-semibold text-emerald-500">{exportMsg}</span>}
        </div>

        {replayOn && replayEvent && (
          <div className="mt-3 rounded-lg bg-[var(--surface-2)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-label={playing ? "暂停回放" : "播放回放"}
                onClick={() => {
                  if (!playing && replayIdx >= TIMELINE.length - 1) setReplayIdx(0);
                  setPlaying(!playing);
                }}
                className="flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)]"
              >
                {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? "暂停" : "播放"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setReplayIdx(0);
                  setPlaying(false);
                }}
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
              >
                <RotateCcw size={14} /> 回到基线
              </button>
              <input
                type="range" min={0} max={TIMELINE.length - 1} step={1} value={replayIdx}
                aria-label="时间轴"
                onChange={(e) => {
                  setReplayIdx(Number(e.target.value));
                  setPlaying(false);
                }}
                className="min-w-40 flex-1 accent-cyan-500"
              />
              <span className="mono text-sm font-bold text-[var(--text)]">
                {replayEvent.time} · {replayIdx + 1}/{TIMELINE.length}
              </span>
            </div>
            <p className="mt-2 text-sm leading-6 text-[var(--text)]">
              <b>{replayEvent.title}</b>
              <span className="text-[var(--dim)]"> —— {replayEvent.desc}（当前图上 {nodesAt(replayIdx).size} 个实体，脱敏构造时间线）</span>
            </p>
          </div>
        )}

        {panel === "snapshot" && snapshot && (
          <div className="mt-3 rounded-lg bg-[var(--surface-2)] p-3 text-sm leading-6 text-[var(--text)]">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                快照 A
                <select aria-label="快照 A 时间点" value={snapA} onChange={(e) => setSnapA(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]">
                  {TIMELINE.map((ev, i) => (
                    <option key={i} value={i}>{ev.time} · {ev.title}</option>
                  ))}
                </select>
              </label>
              <span className="font-bold text-[var(--dim)]">→</span>
              <label className="flex items-center gap-1.5">
                快照 B
                <select aria-label="快照 B 时间点" value={snapB} onChange={(e) => setSnapB(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]">
                  {TIMELINE.map((ev, i) => (
                    <option key={i} value={i}>{ev.time} · {ev.title}</option>
                  ))}
                </select>
              </label>
              <Badge tone="green">新增实体 {snapshot.addedNodes.length} · 新增边 {snapshot.addedEdges}</Badge>
              <Badge tone="gray">消失实体 {snapshot.removedNodes.length} · 消失边 {snapshot.removedEdges}</Badge>
            </div>
            <p className="mt-1.5 text-[var(--dim)]">
              绿环 = B 相对 A 新增，灰色虚线幽灵 = A 有 B 无（消失）。
              {snapshot.addedNodes.length > 0 && <>新增：{snapshot.addedNodes.map((id) => `${id} ${allNodeById(id)?.label ?? ""}`).join("、")}。</>}
              {snapshot.removedNodes.length > 0 && <>消失：{snapshot.removedNodes.map((id) => `${id} ${allNodeById(id)?.label ?? ""}`).join("、")}。</>}
              {snapshot.addedNodes.length === 0 && snapshot.removedNodes.length === 0 && "两个时间点实体集合一致。"}
            </p>
          </div>
        )}
      </div>

      <Graph
        svgId="ontology-graph-svg"
        selectedId={selectedId}
        onSelect={onSelect}
        highlightNodes={highlightNodes}
        highlightEdges={highlightEdges}
        showFact={showFact}
        showInfer={showInfer}
        showGov={showGov}
        side={side}
        cluster={cluster}
        layout={layout}
        visibleNodeIds={visibleNodeIds}
        inferThreshold={inferThreshold}
        flowAnimation={flow}
        diffMarks={snapshot?.diffMarks}
        diffEdgeMarks={snapshot?.diffEdgeMarks}
        heightClass={
          side === "all" ? "h-[600px] sm:h-[760px]" : side === "governance" ? "h-[440px] sm:h-[540px]" : "h-[460px] sm:h-[540px]"
        }
      />
      {flow && (
        <p className="text-xs leading-5 text-[var(--dim)]">
          资金流向动画：<span className="font-bold text-red-500">红色流动 = 团伙归集路径</span>（张*/李*/王* → 归集账户 → 虚拟商户），
          <span className="font-bold text-emerald-500">绿色 = 良性资金流</span>（工资/房贷）。光点方向即资金方向。
        </p>
      )}

      {panel === "anomaly" && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="mb-1 text-base font-bold text-[var(--text)]">异常子图检测结果（{anomalies.length} 项）</h3>
          <p className="mb-3 text-sm text-[var(--dim)]">
            五类结构真算扫描：星型归集（资金入度）、共享基础设施簇、推断边三角、环形洗钱（资金图 DFS 找环）、治理覆盖缺口。点「高亮」在图上定位。
          </p>
          <ul className="space-y-2">
            {anomalies.map((f) => (
              <li key={f.id} className="rounded-lg border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={f.severity === "高" ? "red" : f.severity === "中" ? "amber" : f.severity === "良性" ? "green" : "gray"}>
                    {f.severity === "未检出" ? "未检出" : `${f.severity}风险`}
                  </Badge>
                  <span className="font-bold text-[var(--text)]">{f.name}</span>
                  {f.nodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onSetHighlight(f.nodes, f.edges)}
                      className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1 text-sm font-semibold text-[var(--text)]"
                    >
                      高亮定位
                    </button>
                  )}
                </div>
                <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{f.desc}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {panel === "centrality" && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h3 className="mb-1 text-base font-bold text-[var(--text)]">中心性排名（关键节点 Top 10）</h3>
          <p className="mb-3 text-sm leading-6 text-[var(--dim)]">
            度中心性 = 关联边数（加权度：推断边按置信度计）；断点影响 = 假想移除该节点后图分裂成的连通分量数与脱离最大分量的节点数——
            断点影响大的节点是处置杠杆点（冻结归集户）或单点故障（图特征服务依赖的特征实体）。
          </p>
          <ol className="space-y-1.5">
            {centralityRows.map((r, i) => (
              <li key={r.node.id}>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(r.node.id);
                    onSetHighlight(
                      [r.node.id, ...[...(ADJ.get(r.node.id) ?? [])]],
                      ALL_EDGES.filter((e) => e.from === r.node.id || e.to === r.node.id).map((e) => e.id),
                    );
                  }}
                  className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[var(--border)] p-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                >
                  <span className="mono w-6 font-bold text-[var(--dim)]">#{i + 1}</span>
                  <Badge tone={isGovType(r.node.type) ? "cyan" : r.node.cluster === "gang" ? "red" : "green"}>
                    {NODE_TYPE_LABEL[r.node.type]}
                  </Badge>
                  <span className="font-semibold text-[var(--text)]">{r.node.label}</span>
                  <span className="mono text-xs text-[var(--dim)]">{r.node.id}</span>
                  <span className="ml-auto flex flex-wrap gap-x-3 text-xs text-[var(--dim)]">
                    <span>度 <b className="mono text-[var(--text)]">{r.degree}</b></span>
                    <span>加权度 <b className="mono text-[var(--text)]">{r.weighted}</b></span>
                    <span>
                      移除后分裂 <b className={`mono ${r.componentsAfterRemoval > 2 ? "text-red-500" : "text-[var(--text)]"}`}>{r.componentsAfterRemoval}</b> 个分量
                    </span>
                    <span>脱离节点 <b className={`mono ${r.disconnected >= 3 ? "text-red-500" : "text-[var(--text)]"}`}>{r.disconnected}</b></span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            读法：归集账户与共享设备是业务侧杠杆点——处置一个节点截断多条资金/关联路径；规则与特征实体度高说明治理侧耦合紧，改一条规则要评估其特征与场景邻居（见治理指标卡）。
          </p>
        </section>
      )}
    </div>
  );
}

// 统一指标真算引擎：全站共用同一套口径，数字处处对得上。
//
// 统一口径（改口径只改这里，各模块自动跟随）：
// - 样本：6 周脱敏构造交易 HIT_TXNS（2,400 笔，2026-11-09 起）
// - 统计截止：样本结束日（第 42 天）+ 成熟窗口 T+7 = 第 49 天（2026-12-28）
// - 已成熟标注子集：标签已回流且确认时间与成熟窗口都在截止日之前；
//   未命中良性无标签回流，不入分母（查准/误报只看已标注子集内相对变化）
// - 调查员标注回流：标注即确认、不受成熟窗口限制，与构造标签不一致时以标注为准
// - 拦截线 45（策略 v12 合成风险分）；单笔误报成本 ¥26、审核 12 分钟（PoC 建议值）
//
// 各模块（指标看板/规则治理/模型治理/阈值联动/影子对账/规则实验室/
// 案例库/健康度/A/B/成本收益/血缘/调查员影响对照）都从这里取样本与
// 混淆矩阵，不再各自写截止日与成熟判定。

import {
  DEFAULT_CUTOFF_DAY,
  DEFAULT_RULES,
  HIT_TXNS,
  computeRuleMetrics,
  fullDateOfOffset,
  isMatured,
  type GovTxn,
} from "./governance";

export type LabelOverrides = ReadonlyMap<string, "真欺诈" | "良性">;

export const METRIC_CUTOFF_DAY = DEFAULT_CUTOFF_DAY; // 49
export const METRIC_MATURITY_DAYS = 7;
export const FP_UNIT_COST_YUAN = 26;
export const REVIEW_MINUTES_PER_FP = 12;
export const INTERCEPT_THRESHOLD = DEFAULT_RULES.threshold; // 45

/** 应用标注回流后的全量交易（标注结论覆盖构造标签）。 */
export function effectiveTxns(labelOverrides?: LabelOverrides): GovTxn[] {
  if (!labelOverrides?.size) return HIT_TXNS;
  return HIT_TXNS.map((t) => {
    const o = labelOverrides.get(t.id);
    return o ? { ...t, label: o, confirmDelayDays: 0, confirmSource: "调查员标注" } : t;
  });
}

/** 统一成熟判定：标注回流即时成熟；其余按截止日 + T+7 point-in-time。 */
export function isCanonMatured(t: GovTxn, labelOverrides?: LabelOverrides): boolean {
  if (labelOverrides?.has(t.id)) return t.dayOffset < METRIC_CUTOFF_DAY;
  return isMatured(t, METRIC_CUTOFF_DAY, METRIC_MATURITY_DAYS);
}

/** 已成熟标注子集：所有查准/查全/误报指标的共同分母样本。 */
export function maturedSample(labelOverrides?: LabelOverrides): GovTxn[] {
  return effectiveTxns(labelOverrides).filter((t) => isCanonMatured(t, labelOverrides));
}

export interface LabelStats {
  total: number; // 全部构造交易
  labeled: number; // 已回流标签（含标注回流）
  matured: number; // 已成熟
  pending: number; // 已回流未成熟
  fraud: number; // 已成熟真欺诈
  benign: number; // 已成熟良性
  annotated: number; // 标注回流条数（仅计命中交易 GT-*）
}

export function labelStats(labelOverrides?: LabelOverrides): LabelStats {
  const eff = effectiveTxns(labelOverrides);
  const matured = eff.filter((t) => isCanonMatured(t, labelOverrides));
  const labeled = eff.filter((t) => t.confirmDelayDays !== null).length;
  return {
    total: eff.length,
    labeled,
    matured: matured.length,
    pending: labeled - matured.length,
    fraud: matured.filter((t) => t.label === "真欺诈").length,
    benign: matured.filter((t) => t.label === "良性").length,
    annotated: labelOverrides?.size ?? 0,
  };
}

export interface Confusion {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  flagged: number; // 达线量 = 处置队列
  precision: number; // TP / 达线
  recall: number; // TP / 真欺诈
  fpr: number; // FP / 已成熟良性
  f1: number;
  interceptedAmt: number; // 达线真欺诈金额
  missedAmt: number; // 未达线真欺诈金额（资损敞口）
  falseBlockedAmt: number; // 达线良性金额（误拦）
}

/** 混淆矩阵真算：rows 为已成熟子集，scoreOf 为任一打分口径（规则分/模型分/示意分）。 */
export function confusion(
  rows: GovTxn[],
  scoreOf: (t: GovTxn) => number,
  threshold: number,
): Confusion {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  let interceptedAmt = 0, missedAmt = 0, falseBlockedAmt = 0;
  for (const t of rows) {
    const flagged = scoreOf(t) >= threshold;
    if (t.label === "真欺诈") {
      if (flagged) { tp++; interceptedAmt += t.amount; }
      else { fn++; missedAmt += t.amount; }
    } else if (flagged) { fp++; falseBlockedAmt += t.amount; }
    else tn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  return {
    tp, fp, fn, tn,
    flagged: tp + fp,
    precision,
    recall,
    fpr: fp + tn ? fp / (fp + tn) : 0,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    interceptedAmt,
    missedAmt,
    falseBlockedAmt,
  };
}

/** AUC：Mann-Whitney 秩和真算（并列取平均秩）。 */
export function aucOf(rows: GovTxn[], scoreOf: (t: GovTxn) => number): number {
  const scored = rows.map((t) => ({ t, s: scoreOf(t) }));
  const fraudN = scored.filter((r) => r.t.label === "真欺诈").length;
  const benignN = scored.length - fraudN;
  if (!fraudN || !benignN) return 0;
  const ranked = [...scored].sort((a, b) => a.s - b.s);
  let rankSum = 0;
  for (let i = 0; i < ranked.length;) {
    let j = i;
    while (j + 1 < ranked.length && ranked[j + 1]?.s === ranked[i]?.s) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (ranked[k]?.t.label === "真欺诈") rankSum += avgRank;
    i = j + 1;
  }
  return (rankSum - (fraudN * (fraudN + 1)) / 2) / (fraudN * benignN);
}

/** 规则治理指标（统一截止/成熟/成本参数；治理页可调参数时仍直调 computeRuleMetrics）。 */
export function canonicalRuleMetrics(labelOverrides?: LabelOverrides) {
  return computeRuleMetrics({
    cutoffDay: METRIC_CUTOFF_DAY,
    maturityDays: METRIC_MATURITY_DAYS,
    fpUnitCostYuan: FP_UNIT_COST_YUAN,
    labelOverrides,
  });
}

/** 全站统一口径说明（各模块页脚/面板引用同一句，口径变更只改这里）。 */
export function caliberText(labelOverrides?: LabelOverrides): string {
  const s = labelStats(labelOverrides);
  return (
    `统一口径：${s.total.toLocaleString()} 笔脱敏构造交易，统计截止 ${fullDateOfOffset(METRIC_CUTOFF_DAY)}` +
    `（样本结束 + 成熟窗口 T+${METRIC_MATURITY_DAYS}），已成熟标注子集 ${s.matured.toLocaleString()} 笔` +
    `（真欺诈 ${s.fraud} / 良性 ${s.benign}${s.annotated ? `，含调查员标注回流 ${s.annotated} 条即时计入` : ""}）；` +
    `拦截线 ${INTERCEPT_THRESHOLD}，单笔误报成本 ¥${FP_UNIT_COST_YUAN}、审核 ${REVIEW_MINUTES_PER_FP} 分钟为 PoC 建议值。` +
    `未命中良性无标签回流，不入指标分母。`
  );
}

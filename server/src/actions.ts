import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { and, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const dispositionSchema = z.object({
  alertId: z.string(),
  action: z.string(),
  gate: z.string(),
  role: z.string(),
  ticketId: z.string().nullable(),
  note: z.string(),
  createdAt: z.string(),
});

const annotationSchema = z.object({
  caseId: z.string(),
  kind: z.enum(["primary", "review"]),
  label: z.enum(["真欺诈", "误报", "待观察"]),
  reason: z.string(),
  annotator: z.string(),
  role: z.string(),
  createdAt: z.string(),
});

const assignmentSchema = z.object({
  caseId: z.string(),
  assignee: z.string(),
  assignedBy: z.string(),
  createdAt: z.string(),
});

const lifecycleSchema = z.object({
  ruleId: z.string(),
  state: z.enum(["草稿", "影子", "上线", "下线"]),
  reason: z.string(),
  updatedBy: z.string(),
  createdAt: z.string(),
});

const experimentRecordSchema = z.object({
  id: z.number(),
  name: z.string(),
  kind: z.string(),
  strategyId: z.string(),
  verdict: z.string(),
  detail: z.string(),
  role: z.string(),
  createdAt: z.string(),
});

const ontologyVersionSchema = z.object({
  id: z.number(),
  versionLabel: z.string(),
  baseLabel: z.string(),
  kind: z.enum(["edit", "rollback", "branch", "merge"]),
  changeNote: z.string(),
  snapshotJson: z.string(),
  role: z.string(),
  createdAt: z.string(),
});

const auditSchema = z.object({
  id: z.number(),
  kind: z.string(),
  role: z.string(),
  detail: z.string(),
  createdAt: z.string(),
});

export const Actions = {
  getState: defineAction({
    description: "读取已持久化的告警处置、调查员标注与案件分配、规则生命周期状态、实验历史记录、本体版本记录、审计日志（最新 200 条）。",
    request: z.object({}),
    response: z.object({
      dispositions: z.array(dispositionSchema),
      annotations: z.array(annotationSchema),
      assignments: z.array(assignmentSchema),
      lifecycle: z.array(lifecycleSchema),
      experimentRecords: z.array(experimentRecordSchema),
      ontologyVersions: z.array(ontologyVersionSchema),
      audit: z.array(auditSchema),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const dispositions = await db
        .select()
        .from(schema.dispositions)
        .orderBy(desc(schema.dispositions.id));
      const annotations = await db
        .select()
        .from(schema.annotations)
        .orderBy(desc(schema.annotations.id));
      const assignments = await db
        .select()
        .from(schema.caseAssignments)
        .orderBy(desc(schema.caseAssignments.id));
      const lifecycle = await db
        .select()
        .from(schema.ruleLifecycle)
        .orderBy(desc(schema.ruleLifecycle.id));
      const experimentRecords = await db
        .select()
        .from(schema.experimentRecords)
        .orderBy(desc(schema.experimentRecords.id))
        .limit(100);
      const ontologyVersions = await db
        .select()
        .from(schema.ontologyVersionRecords)
        .orderBy(desc(schema.ontologyVersionRecords.id))
        .limit(100);
      const audit = await db
        .select()
        .from(schema.auditLog)
        .orderBy(desc(schema.auditLog.id))
        .limit(200);
      return {
        annotations: annotations.map((a) => ({
          caseId: a.caseId,
          kind: a.kind,
          label: a.label,
          reason: a.reason,
          annotator: a.annotator,
          role: a.role,
          createdAt: a.createdAt.toISOString(),
        })),
        assignments: assignments.map((a) => ({
          caseId: a.caseId,
          assignee: a.assignee,
          assignedBy: a.assignedBy,
          createdAt: a.createdAt.toISOString(),
        })),
        dispositions: dispositions.map((d) => ({
          alertId: d.alertId,
          action: d.action,
          gate: d.gate,
          role: d.role,
          ticketId: d.ticketId,
          note: d.note,
          createdAt: d.createdAt.toISOString(),
        })),
        lifecycle: lifecycle.map((l) => ({
          ruleId: l.ruleId,
          state: l.state,
          reason: l.reason,
          updatedBy: l.updatedBy,
          createdAt: l.createdAt.toISOString(),
        })),
        experimentRecords: experimentRecords.map((e) => ({
          id: e.id,
          name: e.name,
          kind: e.kind,
          strategyId: e.strategyId,
          verdict: e.verdict,
          detail: e.detail,
          role: e.role,
          createdAt: e.createdAt.toISOString(),
        })),
        ontologyVersions: ontologyVersions.map((v) => ({
          id: v.id,
          versionLabel: v.versionLabel,
          baseLabel: v.baseLabel,
          kind: v.kind,
          changeNote: v.changeNote,
          snapshotJson: v.snapshotJson,
          role: v.role,
          createdAt: v.createdAt.toISOString(),
        })),
        audit: audit.map((a) => ({
          id: a.id,
          kind: a.kind,
          role: a.role,
          detail: a.detail,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveDisposition: defineAction({
    description: "保存一条告警处置结果（回写）并写入审计日志；同一告警重复处置会覆盖旧结果。",
    request: z.object({
      alertId: z.string().trim().min(1).max(32),
      action: z.enum(["放行", "限额", "冻结", "上报"]),
      gate: z.enum(["自动执行", "人工确认"]),
      role: z.string().trim().min(1).max(16),
      ticketId: z.string().max(32).nullable().default(null),
      note: z.string().max(500).default(""),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db.delete(schema.dispositions).where(eq(schema.dispositions.alertId, args.alertId)),
        db.insert(schema.dispositions).values({
          alertId: args.alertId,
          action: args.action,
          gate: args.gate,
          role: args.role,
          ticketId: args.ticketId,
          note: args.note,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "处置",
          role: args.role,
          detail: `告警 ${args.alertId} 处置为「${args.action}」（闸门：${args.gate}${args.ticketId ? `，票据 ${args.ticketId}` : ""}），结果已回写。`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  assignCase: defineAction({
    description: "分配或领取一个待标注案件给某位调查员，并写入审计日志；重复分配覆盖旧分配。",
    request: z.object({
      caseId: z.string().trim().min(1).max(32),
      assignee: z.string().trim().min(1).max(32),
      role: z.string().trim().min(1).max(16),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db.delete(schema.caseAssignments).where(eq(schema.caseAssignments.caseId, args.caseId)),
        db.insert(schema.caseAssignments).values({
          caseId: args.caseId,
          assignee: args.assignee,
          assignedBy: args.role,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "标注",
          role: args.role,
          detail: `案件 ${args.caseId} 分配给调查员 ${args.assignee}。`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  saveAnnotation: defineAction({
    description:
      "保存调查员标注结论（主标注或双人复核，结论为真欺诈/误报/待观察）并写入审计日志；同一案件同一类型重复标注覆盖旧结论。主标注结论回流为标签实体。",
    request: z.object({
      caseId: z.string().trim().min(1).max(32),
      kind: z.enum(["primary", "review"]),
      label: z.enum(["真欺诈", "误报", "待观察"]),
      reason: z.string().trim().min(1).max(500),
      annotator: z.string().trim().min(1).max(32),
      role: z.string().trim().min(1).max(16),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db
          .delete(schema.annotations)
          .where(
            and(eq(schema.annotations.caseId, args.caseId), eq(schema.annotations.kind, args.kind)),
          ),
        db.insert(schema.annotations).values({
          caseId: args.caseId,
          kind: args.kind,
          label: args.label,
          reason: args.reason,
          annotator: args.annotator,
          role: args.role,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "标注",
          role: args.role,
          detail:
            args.kind === "primary"
              ? `案件 ${args.caseId} 主标注为「${args.label}」（调查员 ${args.annotator}）：${args.reason} 标签已回流（交易→确认→标签边生成，规则治理指标与进化标签池重算）。`
              : `案件 ${args.caseId} 双人复核标注为「${args.label}」（复核人 ${args.annotator}）：${args.reason}`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  saveLifecycle: defineAction({
    description: "保存一条规则生命周期状态流转（草稿/影子/上线/下线）并写入审计日志；同一规则重复流转覆盖当前状态。",
    request: z.object({
      ruleId: z.string().trim().min(1).max(16),
      fromState: z.enum(["草稿", "影子", "上线", "下线"]),
      toState: z.enum(["草稿", "影子", "上线", "下线"]),
      reason: z.string().trim().max(500).default(""),
      role: z.string().trim().min(1).max(16),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db.delete(schema.ruleLifecycle).where(eq(schema.ruleLifecycle.ruleId, args.ruleId)),
        db.insert(schema.ruleLifecycle).values({
          ruleId: args.ruleId,
          state: args.toState,
          reason: args.reason,
          updatedBy: args.role,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "规则生命周期",
          role: args.role,
          detail: `规则 ${args.ruleId} 生命周期流转：${args.fromState} → ${args.toState}。${args.reason ? `理由：${args.reason}` : "未填写理由。"}`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  saveExperimentRecord: defineAction({
    description: "把一次影子对账/小流量实验/阈值联动模拟结果沉淀为实验历史记录（挂策略版本）并写入审计日志。",
    request: z.object({
      name: z.string().trim().min(1).max(120),
      kind: z.string().trim().min(1).max(32),
      strategyId: z.string().trim().min(1).max(32),
      verdict: z.string().trim().max(300).default(""),
      detail: z.string().trim().max(800).default(""),
      role: z.string().trim().min(1).max(16),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db.insert(schema.experimentRecords).values({
          name: args.name,
          kind: args.kind,
          strategyId: args.strategyId,
          verdict: args.verdict,
          detail: args.detail,
          role: args.role,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "实验沉淀",
          role: args.role,
          detail: `实验「${args.name}」（${args.kind}，挂策略 ${args.strategyId}）结果沉淀为历史：${args.verdict || args.detail}`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  saveOntologyVersion: defineAction({
    description:
      "保存一个本体定义新版本（定义编辑或回滚到历史版本均追加一条留痕记录，含完整定义快照）并写入审计日志；最新一条即当前版本。",
    request: z.object({
      versionLabel: z.string().trim().min(1).max(32),
      baseLabel: z.string().trim().min(1).max(32),
      kind: z.enum(["edit", "rollback", "branch", "merge"]),
      changeNote: z.string().trim().max(500).default(""),
      snapshotJson: z.string().min(2).max(60000),
      role: z.string().trim().min(1).max(16),
    }),
    response: z.object({ ok: z.boolean(), createdAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db.batch([
        db.insert(schema.ontologyVersionRecords).values({
          versionLabel: args.versionLabel,
          baseLabel: args.baseLabel,
          kind: args.kind,
          changeNote: args.changeNote,
          snapshotJson: args.snapshotJson,
          role: args.role,
          createdAt: now,
        }),
        db.insert(schema.auditLog).values({
          kind: "本体版本",
          role: args.role,
          detail:
            args.kind === "rollback"
              ? `本体定义回滚：当前版本由 ${args.baseLabel} 回滚至 ${args.versionLabel} 的定义快照（追加留痕，历史版本保留）。${args.changeNote ? `说明：${args.changeNote}` : ""}`
              : args.kind === "branch"
                ? `本体分支「${args.versionLabel}」（基于 ${args.baseLabel}）：${args.changeNote || "分支变更"}。`
                : args.kind === "merge"
                  ? `本体分支合并：分支「${args.baseLabel}」合并入主干生成 ${args.versionLabel}。${args.changeNote ? `说明：${args.changeNote}` : ""}`
                  : `本体定义新版本 ${args.versionLabel}（基于 ${args.baseLabel}）已保存：${args.changeNote || "定义变更"}。`,
          createdAt: now,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true, createdAt: now.toISOString() };
    },
  }),

  logAudit: defineAction({
    description: "追加一条审计日志（查询、闸门事件、角色切换、决策模拟等）。",
    request: z.object({
      kind: z.string().trim().min(1).max(16),
      role: z.string().trim().min(1).max(16),
      detail: z.string().trim().min(1).max(500),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.auditLog).values({
        kind: args.kind,
        role: args.role,
        detail: args.detail,
        createdAt: new Date(),
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resetDemo: defineAction({
    description: "清空全部处置结果、标注、案件分配、规则生命周期状态、实验历史记录、本体版本记录与审计日志，恢复演示初始状态。",
    request: z.object({ role: z.string().trim().min(1).max(16) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.dispositions),
        db.delete(schema.annotations),
        db.delete(schema.caseAssignments),
        db.delete(schema.ruleLifecycle),
        db.delete(schema.experimentRecords),
        db.delete(schema.ontologyVersionRecords),
        db.delete(schema.auditLog),
        db.insert(schema.auditLog).values({
          kind: "系统",
          role: args.role,
          detail: "演示数据已重置：处置结果、标注、案件分配、规则生命周期、实验历史、本体版本记录与审计日志清空，回到初始状态（本体回到内置 v3.0 基线）。",
          createdAt: new Date(),
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;

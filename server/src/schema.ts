import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One persisted disposition per sample alert (alert definitions themselves are
// desensitized constructed sample data shipped in the client).
export const dispositions = sqliteTable("dispositions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  alertId: text("alert_id").notNull().unique(),
  action: text("action").notNull(),
  gate: text("gate").notNull(),
  role: text("role").notNull(),
  ticketId: text("ticket_id"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Investigator annotations: one primary label + one double-review label per
// case (case definitions are desensitized constructed sample data in the
// client). The primary label feeds back as a confirmed label entity.
export const annotations = sqliteTable("annotations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  caseId: text("case_id").notNull(),
  kind: text("kind", { enum: ["primary", "review"] }).notNull(),
  label: text("label", { enum: ["真欺诈", "误报", "待观察"] }).notNull(),
  reason: text("reason").notNull().default(""),
  annotator: text("annotator").notNull(),
  role: text("role").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Case queue assignment: who claimed / was assigned each case.
export const caseAssignments = sqliteTable("case_assignments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  caseId: text("case_id").notNull().unique(),
  assignee: text("assignee").notNull(),
  assignedBy: text("assigned_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Append-only audit trail: queries, dispositions, gate events, role switches.
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  role: text("role").notNull(),
  detail: text("detail").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Rule lifecycle state overrides (草稿/影子/上线/下线): one row per rule whose
// state was transitioned in the rule lab; rules without a row keep their
// constructed initial state from the client.
export const ruleLifecycle = sqliteTable("rule_lifecycle", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleId: text("rule_id").notNull().unique(),
  state: text("state", { enum: ["草稿", "影子", "上线", "下线"] }).notNull(),
  reason: text("reason").notNull().default(""),
  updatedBy: text("updated_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Ontology definition version records: each definition edit or rollback
// appends one row carrying the full definition snapshot (entity/edge type
// definitions as JSON). Built-in baseline versions ship in the client; the
// latest row here is the current version. Rollback appends a copy of the
// target snapshot instead of deleting history.
export const ontologyVersionRecords = sqliteTable("ontology_version_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  versionLabel: text("version_label").notNull(),
  baseLabel: text("base_label").notNull(),
  kind: text("kind", { enum: ["edit", "rollback", "branch", "merge"] }).notNull(),
  changeNote: text("change_note").notNull().default(""),
  snapshotJson: text("snapshot_json").notNull(),
  role: text("role").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Experiment history records沉淀 from shadow reconciliation / small-traffic
// experiments / threshold simulations run in the UI.
export const experimentRecords = sqliteTable("experiment_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  strategyId: text("strategy_id").notNull(),
  verdict: text("verdict").notNull().default(""),
  detail: text("detail").notNull().default(""),
  role: text("role").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

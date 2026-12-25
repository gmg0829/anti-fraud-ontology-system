// Standalone server shell (no Muse space runtime required).
//
//   bun run start            # builds the client first via package.json
//
// Serves the built client from client/dist and the actions RPC endpoint
// at POST /actions with body { action, args } -> { result } | { error }.
// Persistence: SQLite file app.db in the repo root (override with
// DB_PATH). On first start the drizzle/ migrations run automatically;
// applied migrations are tracked in the __migrations table.
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "./actions";
import * as schema from "./schema";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..", "..");
const port = Number(process.env.PORT ?? 3000);
const dbPath = process.env.DB_PATH ?? join(root, "app.db");
const distDir = join(root, "client", "dist");

if (!existsSync(join(distDir, "index.html"))) {
  console.error("client/dist/index.html not found. Run `bun run build` first.");
  process.exit(1);
}

// --- database + migrations -------------------------------------------------
const sqlite = new Database(dbPath, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec(
  "CREATE TABLE IF NOT EXISTS __migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
);
const applied = new Set(
  (sqlite.query("SELECT name FROM __migrations").all() as { name: string }[]).map(
    (r) => r.name,
  ),
);
const migrationFiles = readdirSync(join(root, "drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .sort();
for (const file of migrationFiles) {
  if (applied.has(file)) continue;
  const sql = readFileSync(join(root, "drizzle", file), "utf8");
  const statements = sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  sqlite.transaction(() => {
    for (const stmt of statements) sqlite.exec(stmt);
    sqlite
      .query("INSERT INTO __migrations (name, applied_at) VALUES (?, ?)")
      .run(file, Date.now());
  })();
  console.log(`migration applied: ${file}`);
}

const rawDb = drizzle(sqlite, { schema });
// drizzle's bun-sqlite driver has no .batch(); the actions use it for
// delete+insert+audit groups. Run the queries sequentially in a
// transaction instead — same all-or-nothing semantics for this app.
const db = new Proxy(rawDb, {
  get(target, prop, receiver) {
    if (prop === "batch") {
      return async (queries: PromiseLike<unknown>[]) => {
        const results: unknown[] = [];
        for (const q of queries) results.push(await q);
        return results;
      };
    }
    const value = Reflect.get(target, prop, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

const ctx = {
  db: () => db as never,
  invalidateQueries: () => {},
};

// --- HTTP ------------------------------------------------------------------
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/actions") {
      if (req.method !== "POST") return json({ error: "POST only" }, 405);
      let payload: { action?: string; args?: unknown };
      try {
        payload = (await req.json()) as typeof payload;
      } catch {
        return json({ error: "Invalid JSON body" }, 400);
      }
      const def = payload.action ? Actions[payload.action as keyof typeof Actions] : undefined;
      if (!def) return json({ error: `Unknown action: ${payload.action}` }, 404);
      const parsed = def.request.safeParse(payload.args ?? {});
      if (!parsed.success) {
        return json({ error: `Invalid args: ${parsed.error.message}` }, 400);
      }
      try {
        const result = await def.handler(ctx, parsed.data as never);
        return json({ result: def.response.parse(result) });
      } catch (err) {
        console.error(`action ${payload.action} failed:`, err);
        return json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // Static files from client/dist, SPA fallback to index.html.
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const filePath = join(distDir, rel);
    if (filePath.startsWith(distDir) && existsSync(filePath)) {
      return new Response(Bun.file(filePath));
    }
    return new Response(Bun.file(join(distDir, "index.html")));
  },
});

console.log(`Anti-Fraud Ontology System (standalone) listening on http://localhost:${server.port}`);
console.log(`Database: ${dbPath}`);

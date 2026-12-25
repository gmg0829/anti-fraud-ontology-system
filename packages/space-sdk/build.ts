// Standalone client build: bundles client/src/main.tsx with Bun.build
// (Tailwind via bun-plugin-tailwind) into client/dist and rewrites
// client/index.html to reference the hashed assets.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";

export async function buildClient(): Promise<void> {
  // Build scripts run from the repo root (see package.json).
  const root = process.cwd();
  const outdir = join(root, "client", "dist");
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  const result = await Bun.build({
    entrypoints: [join(root, "client", "src", "main.tsx")],
    outdir,
    target: "browser",
    minify: true,
    naming: "[name]-[hash].[ext]",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [tailwind],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("Client build failed");
  }

  const js = result.outputs.find((o) => o.path.endsWith(".js"));
  const css = result.outputs.find((o) => o.path.endsWith(".css"));
  if (!js) throw new Error("Client build produced no JS bundle");

  let html = await readFile(join(root, "client", "index.html"), "utf8");
  html = html.replace(
    /<script src="\.\/src\/main\.tsx" type="module"><\/script>/,
    `<script src="./${basename(js.path)}" type="module"></script>`,
  );
  if (css) {
    html = html.replace(
      "</head>",
      `    <link rel="stylesheet" href="./${basename(css.path)}" />\n  </head>`,
    );
  }
  await writeFile(join(outdir, "index.html"), html);
  console.log(
    `client built: ${basename(js.path)}${css ? `, ${basename(css.path)}` : ""}`,
  );
}

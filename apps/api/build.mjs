import { build } from "esbuild";
import { mkdir, copyFile, readdir } from "node:fs/promises";
await mkdir("migrations", { recursive: true });
for (const file of await readdir("../../packages/database/migrations"))
  if (file.endsWith(".sql"))
    await copyFile(
      "../../packages/database/migrations/" + file,
      "migrations/" + file,
    );
await build({
  entryPoints: ["src/server.ts", "src/cli.ts", "src/serverless.ts"],
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  plugins: [
    {
      name: "workspace",
      setup(b) {
        b.onResolve({ filter: /^@accadio\/(contracts|database)$/ }, (a) => ({
          path: new URL(
            `../../packages/${a.path.split("/")[1]}/src/index.ts`,
            import.meta.url,
          ).pathname.replace(/^\/([A-Z]:)/, "$1"),
        }));
      },
    },
  ],
});

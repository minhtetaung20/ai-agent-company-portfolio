// Builds the public portfolio copy of the project in out/portfolio (playbook: nothing private goes public).
// Included: the company code, browser code, rules, tests, starters and the decision log.
// Left out: data and logs, channel content and scripts, map data and fonts (licenses), licensed media,
// the operations playbook and the internal planning docs.
// Usage: node scripts/export-portfolio.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { findSecrets } from "./secret-scan.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.PORTFOLIO_OUT ?? join(root, "out", "portfolio");
const include = [
  "company/src", "company/test", "company/public", "company/rules", "company/package.json", "company/package-lock.json", "company/tsconfig.json",
  "scripts", "docs/DECISIONS.md", "assets/music/README.md", "assets/sfx/README.md", "assets/fonts/README.md",
  "SECURITY.md", "legal", ".github/workflows/ci.yml", "daily.cmd", "make-draft.cmd", "make-voice.cmd", "render-maps.cmd", "keep-awake.cmd", "setup-notify.cmd", "install-daily-task.cmd", "remove-daily-task.cmd", "install-app.cmd", "write-script.cmd", "start-live.cmd", "forget-key.cmd", "rehearsal.cmd", "setup-youtube.cmd", "setup-youtube-myanmar.cmd", "setup-facebook.cmd", "setup-tiktok.cmd", "setup-elevenlabs.cmd",
];
const skip = (path) => /(^|\/)(node_modules|data|\.git)(\/|$)/.test(path) || /\.(ttf|jpg|png|npy|geojson|mp4|wav|mp3)$/i.test(path);

if (existsSync(out)) rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let files = 0;
for (const item of include) {
  const from = join(root, item);
  if (!existsSync(from)) continue;
  cpSync(from, join(out, item), { recursive: true, filter: (src) => !skip(relative(root, src).replaceAll("\\", "/")) });
}
// secret scan of everything copied
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
for (const f of walk(out)) {
  files += 1;
  // the test suite uses one made-up key on purpose (to check that keys are removed from error messages)
  if (findSecrets(readFileSync(f, "utf8")).length > 0) {
    rmSync(out, { recursive: true, force: true });
    throw new Error(`Possible secret in ${relative(out, f)}: portfolio not built.`);
  }
}
const tests = walk(join(out, "company", "test")).filter((f) => f.endsWith(".test.ts")).reduce((n, f) => n + (readFileSync(f, "utf8").match(/^test\(/gm)?.length ?? 0), 0);
const readme = readFileSync(join(root, "docs", "portfolio", "README.md"), "utf8").replace("__TESTS__", String(tests));
writeFileSync(join(out, "README.md"), readme);
writeFileSync(join(out, ".gitignore"), "node_modules/\ncompany/data/\nout/\n");
process.stdout.write(`portfolio: ${files + 2} files in ${out} (${tests} tests)\n`);

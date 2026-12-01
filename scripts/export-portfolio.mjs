// Builds the public portfolio copy of the project in out/portfolio (playbook: nothing private goes public).
// Included: the company code, browser code, rules, tests, starters and the decision log.
// Left out: data and logs, channel content and scripts, map data and fonts (licenses), licensed media,
// the operations playbook and the internal planning docs.
// Usage: node scripts/export-portfolio.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.PORTFOLIO_OUT ?? join(root, "out", "portfolio");
const include = [
  "company/src", "company/test", "company/public", "company/rules", "company/package.json", "company/tsconfig.json",
  "scripts", "docs/DECISIONS.md", "assets/music/README.md", "assets/sfx/README.md", "assets/fonts/README.md",
  "daily.cmd", "make-draft.cmd", "make-voice.cmd", "render-maps.cmd", "keep-awake.cmd", "install-app.cmd", "write-script.cmd", "start-live.cmd", "forget-key.cmd",
];
const SECRET = /(sk-ant-[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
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
  if (SECRET.test(readFileSync(f, "utf8").replaceAll("sk-ant-api03-abcdefghijkl", ""))) {
    rmSync(out, { recursive: true, force: true });
    throw new Error(`Possible secret in ${relative(out, f)}: portfolio not built.`);
  }
}
const tests = walk(join(out, "company", "test")).filter((f) => f.endsWith(".test.ts")).reduce((n, f) => n + (readFileSync(f, "utf8").match(/^test\(/gm)?.length ?? 0), 0);
const readme = readFileSync(join(root, "docs", "portfolio", "README.md"), "utf8").replace("__TESTS__", String(tests));
writeFileSync(join(out, "README.md"), readme);
writeFileSync(join(out, ".gitignore"), "node_modules/\ncompany/data/\nout/\n");
process.stdout.write(`portfolio: ${files + 2} files in ${out} (${tests} tests)\n`);

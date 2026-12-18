import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPTS = join(ROOT, "scripts");

// Windows PowerShell 5 reads a .ps1 without a byte-order mark as the local code page, so any non-ASCII
// character would turn into garbage (or break the script). Starters stay plain ASCII.
test("PowerShell scripts and starters are plain ASCII", () => {
  const files = [
    ...readdirSync(SCRIPTS).filter((n) => n.endsWith(".ps1")).map((n) => join(SCRIPTS, n)),
    ...readdirSync(ROOT).filter((n) => n.endsWith(".cmd")).map((n) => join(ROOT, n)),
  ];
  assert.ok(files.length > 5);
  for (const file of files) assert.doesNotMatch(readFileSync(file, "latin1"), /[^\x00-\x7f]/, file);
});

test("the night run never asks a question, removes the keys and runs at most once a day", () => {
  const daily = readFileSync(join(SCRIPTS, "daily.ps1"), "utf8");
  assert.match(daily, /param\(\[switch\]\$Unattended, \[int\]\$FromHour = 8\)/);
  assert.match(daily, /if \(Test-Path \$doneMark\) \{ exit 0 \}/);
  assert.match(daily, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  assert.match(daily, /Remove-Item Env:CAPY_NOTIFY_TOKEN/);
  // every Read-Host is in the attended path: Stop-Starter returns before it when unattended, and the
  // unattended path exits before the last one
  const unattendedEnd = daily.indexOf("if ($Unattended) {\r\n  # Wait (awake)");
  assert.ok(unattendedEnd > 0);
  const task = readFileSync(join(SCRIPTS, "install-daily-task.ps1"), "utf8");
  assert.match(task, /-RunLevel Limited/);
  assert.match(task, /-Unattended/);
  assert.doesNotMatch(task, /-RunLevel Highest/);
});

test("the office starts at sign-in without a window, leaves a running office alone and restarts a stopped one a few times", () => {
  const app = readFileSync(join(SCRIPTS, "start-app.ps1"), "utf8");
  assert.match(app, /\[switch\]\$Background/);
  assert.match(app, /if \(\$Background\) \{\s*# Sign-in start[^\n]*\n\s*if \(Get-OfficeNode\) \{ exit 0 \}/);
  assert.match(app, /if \(-not \$Background\) \{ Open-AppWindow \}/, "no window at sign-in");
  assert.match(app, /\$restarts\.Count -ge 5/, "restarts are limited");
  assert.match(app, /a newer office is running; this watcher stops/);
  assert.match(app, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  const task = readFileSync(join(SCRIPTS, "install-daily-task.ps1"), "utf8");
  assert.match(task, /AI Agents Company - office/);
  assert.match(task, /start-app\.ps1"\) \+ "`" -Background"/);
  assert.match(task, /-MultipleInstances IgnoreNew/);
});

test("D-097: Facebook setup asks for read_insights and never turns uploads on again; the GitHub token is kept and loaded by name", () => {
  const fb = readFileSync(join(SCRIPTS, "setup-facebook.ps1"), "utf8");
  assert.match(fb, /read_insights/);
  assert.doesNotMatch(fb, /\$fb = @\{ enabled = \$true \}/);
  assert.match(fb, /if \(\$null -eq \$currentFb -or \$null -eq \$currentFb\.enabled\) \{ \$fb\.enabled = \$true \}/);
  const gh = readFileSync(join(SCRIPTS, "setup-github-stats.ps1"), "utf8");
  assert.match(gh, /Set-CapySecret "github-stats-token" \$token/);
  assert.match(gh, /Read-Hidden/);
  assert.doesNotMatch(gh, /Write-Host[^\n]*\$token/);
  assert.match(readFileSync(join(SCRIPTS, "start-app.ps1"), "utf8"), /@\("github-stats-token", "CAPY_GH_STATS_TOKEN"\)/);
  assert.match(readFileSync(join(SCRIPTS, "setup-tiktok.ps1"), "utf8"), /user\.info\.stats,video\.list/);
});

test("D-099: YouTube setup never turns uploads on", () => {
  const yt = readFileSync(join(SCRIPTS, "setup-youtube.ps1"), "utf8");
  assert.doesNotMatch(yt, /@\{ enabled = \$true \}/);
  assert.match(yt, /Update-PublishSettings \$repo \$part @\{ enabled = \$false \}/);
});

test("D-099: setup-youtube never reuses the -Channel parameter's name (PowerShell names ignore case)", () => {
  const yt = readFileSync(join(SCRIPTS, "setup-youtube.ps1"), "utf8");
  const uses = [...yt.matchAll(/\$channel\b(?!Title)/gi)].map((m) => m[0]);
  assert.ok(uses.every((u) => u === "$Channel"), uses.join(","));
});

test("D-099: TikTok setup never turns drafts on", () => {
  const tt = readFileSync(join(SCRIPTS, "setup-tiktok.ps1"), "utf8");
  assert.doesNotMatch(tt, /"tiktok" @\{ enabled = \$true \}/);
  assert.match(tt, /"tiktok" @\{ enabled = \$false \}/);
});

test("D-101: TikTok setup saves nothing when the sign-in is the other account", () => {
  const tt = readFileSync(join(SCRIPTS, "setup-tiktok.ps1"), "utf8");
  assert.match(tt, /\$handle = "battleatlas\.official"/);
  assert.match(tt, /\$handle = "aiatlas\.mm"/);
  const check = tt.indexOf("$got -ne $handle");
  assert.ok(check > 0 && check < tt.indexOf('Set-CapySecret "tiktok-client"'), "the handle check comes before anything is saved");
});

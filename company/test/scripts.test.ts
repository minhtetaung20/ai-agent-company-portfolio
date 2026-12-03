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

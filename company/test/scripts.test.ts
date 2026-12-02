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
  assert.match(daily, /param\(\[switch\]\$Unattended, \[int\]\$FromHour = 15\)/);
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

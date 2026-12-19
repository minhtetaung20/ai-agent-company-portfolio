import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { startOfficeServer } from "../src/office-server.ts";

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

const ICON_SKIP = existsSync(fileURLToPath(new URL("../../assets/app/app-icon.png", import.meta.url))) ? false : "the app icon is not in this copy";

test("the office can listen on a fixed loopback port for the desktop app", async () => {
  const dir = mkdtempSync(join(tmpdir(), "app-"));
  const file = join(dir, "events.jsonl");
  writeFileSync(file, "");
  const port = await freePort();
  const running = await startOfficeServer({ filePath: file, port });
  try {
    assert.equal(running.origin, `http://127.0.0.1:${port}`);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the app starter restarts its own office, keeps the key safe, and the installer only makes shortcuts", () => {
  const starter = readFileSync(new URL("../../scripts/start-app.ps1", import.meta.url), "utf8");
  assert.match(starter, /\$port = 4317/);
  assert.match(starter, /--app=\$appUrl/);
  assert.match(starter, /Get-CapyStoredKey/);
  assert.match(starter, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  assert.ok(!/Write-Host[^\n]*\$plain/.test(starter));
  // Restarts only a Node process on its own port, before the key is read.
  assert.match(starter, /ProcessName -eq "node"/);
  assert.ok(starter.indexOf("Get-NetTCPConnection") < starter.indexOf("Get-CapyStoredKey"));
  const installer = readFileSync(new URL("../../scripts/install-app.ps1", import.meta.url), "utf8");
  assert.match(installer, /CreateShortcut/);
  assert.match(installer, /app-icon\.ico/);
  assert.ok(!/Invoke-WebRequest|Remove-Item|Set-ItemProperty/.test(installer));
  assert.match(readFileSync(new URL("../../setup/install-app.cmd", import.meta.url), "utf8"), /scripts\\install-app\.ps1/);
});

test("the live office is titled AI Agents Company and serves its icon", { skip: ICON_SKIP }, async () => {
  const { liveOfficePage, officePage } = await import("../src/office-page.ts");
  const live = liveOfficePage(officePage([]));
  assert.match(live, /<title>AI Agents Company<\/title>/);
  assert.match(live, /<link rel="icon" href="\/app-icon\.png">/);
  const dir = mkdtempSync(join(tmpdir(), "app-"));
  const file = join(dir, "events.jsonl");
  writeFileSync(file, "");
  const running = await startOfficeServer({ filePath: file });
  try {
    const { get } = await import("node:http");
    const result = await new Promise<{ status: number; type: string; bytes: number }>((resolve, reject) => {
      get(`${running.origin}/app-icon.png`, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, type: String(response.headers["content-type"]), bytes: Buffer.concat(chunks).length }));
      }).on("error", reject);
    });
    assert.equal(result.status, 200);
    assert.equal(result.type, "image/png");
    assert.ok(result.bytes > 1000);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

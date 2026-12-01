import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { recordError, cleanMessage, intactProblems } from "../src/health.ts";
import { readJsonLines, scanJsonLines } from "../src/jsonl.ts";
import { HARDENING_HEADERS, startOfficeServer, type RunningOfficeServer } from "../src/office-server.ts";
// @ts-expect-error plain JavaScript module without types
import { findSecrets } from "../../scripts/secret-scan.mjs";

// Built at run time so this file itself never looks like it holds a key.
const FAKE = ["sk", "ant", "api03-"].join("-");

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

function raw(server: RunningOfficeServer, path: string, options: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: options.method ?? "GET",
        headers: { host: options.host ?? `127.0.0.1:${server.port}`, ...(options.headers ?? {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

async function withOffice(run: (server: RunningOfficeServer, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "company-security-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "", "utf8");
  const server = await startOfficeServer({ filePath: file });
  try {
    await run(server, dir);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("every page carries the hardening headers", async () => {
  await withOffice(async (server) => {
    for (const path of ["/", "/review", "/no-such-page"]) {
      const reply = await raw(server, path);
      for (const [name, value] of Object.entries(HARDENING_HEADERS)) assert.equal(reply.headers[name], value, `${path} ${name}`);
      assert.match(String(reply.headers["content-security-policy"]), /frame-ancestors 'none'/);
    }
  });
});

test("a different Host (DNS rebinding) is refused", async () => {
  await withOffice(async (server) => {
    for (const host of ["evil.example", `localhost.evil.example:${server.port}`, `127.0.0.1:${server.port + 1}`, `localhost:${server.port}`]) {
      const reply = await raw(server, "/", { host });
      assert.equal(reply.status, 403, host);
    }
  });
});

test("posts from another site are refused before anything is written", async () => {
  await withOffice(async (server, dir) => {
    for (const path of ["/review/new", "/budget", "/inbox/new", "/chief", "/lessons/aaaaaaaaaaaa"]) {
      const reply = await raw(server, path, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: "a=1",
      });
      assert.ok(reply.status >= 400 && reply.status < 500, `${path} ${reply.status}`);
    }
    assert.equal(existsSync(join(dir, "reviews.jsonl")), false);
    assert.equal(existsSync(join(dir, "budget-settings.json")), false);
  });
});

test("strange and hostile addresses never crash the office or leak files", async () => {
  await withOffice(async (server, dir) => {
    const paths = [
      "/../../etc/passwd", "/maps/..%2f..%2fpackage.json", "/fonts/%2e%2e/%2e%2e/.env", "/package/x/../../.env",
      "/package/ok/../../../company/package.json", "/voice/a/chunk-001.json%00", "/review/%ff%fe", "/scripts/%",
      "/draft/AAAA", "/render/x/999", "/audio-asset/../../x.json", "//etc/passwd", "/%2e%2e/%2e%2e/",
      `/${"a".repeat(5000)}`, "/review/x/video?x=" + "%".repeat(100), "/lessons/<script>", "/inbox/'\"",
      "/maps/C:\\Windows\\win.ini", "/fonts/\u202e.ttf", "/?q=<script>alert(1)</script>",
    ];
    for (const path of paths) {
      let reply: Reply;
      try {
        reply = await raw(server, path);
      } catch {
        continue; // the client itself refused an unusable path
      }
      assert.ok(reply.status < 500, `${path} -> ${reply.status}`);
      assert.doesNotMatch(reply.body, /root:x:|"name": "@ai-agent-company|\[extensions\]|ANTHROPIC/, path);
      assert.doesNotMatch(reply.body, /<script>alert\(1\)<\/script>/, path);
    }
    for (const method of ["PUT", "DELETE", "PATCH", "TRACE", "OPTIONS"]) {
      const reply = await raw(server, "/review", { method });
      assert.ok(reply.status >= 400 && reply.status < 500, `${method} ${reply.status}`);
    }
    const still = await raw(server, "/");
    assert.equal(still.status, 200, "the office still answers after the hostile requests");
    assert.equal(existsSync(join(dir, "errors.jsonl")), false, "no request caused an internal error");
  });
});

test("a body larger than allowed is refused", async () => {
  await withOffice(async (server) => {
    const reply = await raw(server, "/review/new", {
      method: "POST",
      headers: { origin: `http://127.0.0.1:${server.port}`, "content-type": "application/x-www-form-urlencoded" },
      body: "x=" + "a".repeat(200_000),
    });
    assert.ok(reply.status === 413 || (reply.status >= 400 && reply.status < 500), String(reply.status));
  });
});

test("a log line cut short is skipped and counted, not fatal", () => {
  const dir = mkdtempSync(join(tmpdir(), "company-jsonl-"));
  try {
    const file = join(dir, "reviews.jsonl");
    writeFileSync(file, '{"a":1}\n{"b":2\n[1,2]\n\n{"c":3}\n', "utf8");
    assert.deepEqual(readJsonLines(file), [{ a: 1 }, { c: 3 }]);
    assert.equal(scanJsonLines(file).broken, 2);
    assert.deepEqual(intactProblems(dir), ["reviews.jsonl 2"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keys never reach the error log", () => {
  const dir = mkdtempSync(join(tmpdir(), "company-errors-"));
  try {
    const log = join(dir, "office.jsonl");
    recordError(log, `GET /x?key=${FAKE}REALLOOKINGVALUE123`, new Error(`failed with x-api-key: ${FAKE}abcdefSECRET and Bearer abc.def`));
    const text = readFileSync(join(dir, "errors.jsonl"), "utf8");
    assert.doesNotMatch(text, /sk-ant|SECRET|abc\.def/);
    assert.equal(cleanMessage("line\nbreak\u0007"), "line break ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the secret scan finds real-looking keys and allows the test fake", () => {
  assert.deepEqual(findSecrets("const k = 'sk-ant-api03-abcdefghijkl';"), []);
  assert.deepEqual(findSecrets(`ANTHROPIC_API_KEY=${FAKE}Zx9Qw8Er7Ty6Ui5Op4`), ["Anthropic key"]);
  assert.deepEqual(findSecrets(`token ghp_${"a1".repeat(18)}`), ["GitHub token"]);
  assert.deepEqual(findSecrets(`-----BEGIN RSA ${"PRIVATE"} KEY-----`), ["Private key"]);
  assert.deepEqual(findSecrets("plain text with no keys"), []);
});

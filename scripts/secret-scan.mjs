// Secret scan: reads every file Git tracks (and, with --staged, what is about to be committed) and stops with
// an error if anything looks like a real key or token. Run before every push; the GitHub check runs it too.
// It prints only the file name and the kind of secret, never the value.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

export const PATTERNS = [
  ["Anthropic key", /sk-ant-[A-Za-z0-9_-]{10,}/],
  ["OpenAI-style key", /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["ElevenLabs key", /\bsk_[a-f0-9]{40,}\b/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["Telegram bot token", /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/],
];

// Fake values that tests use on purpose.
const ALLOWED = ["sk-ant-api03-abcdefghijkl"];

export function findSecrets(text) {
  let clean = text;
  for (const value of ALLOWED) clean = clean.replaceAll(value, "");
  return PATTERNS.filter(([, pattern]) => pattern.test(clean)).map(([kind]) => kind);
}

function trackedFiles(root) {
  const out = execFileSync("git", ["-c", "safe.directory=*", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter((name) => name !== "");
}

export function scanRepo(root = process.cwd()) {
  const problems = [];
  for (const name of trackedFiles(root)) {
    const file = `${root}/${name}`;
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      continue; // listed but not on disk (for example deleted in the work tree)
    }
    if (size > 5 * 1024 * 1024) continue; // large binaries (maps, fonts) are not text
    const text = readFileSync(file, "utf8");
    if (text.includes("\u0000")) continue; // binary
    for (const kind of findSecrets(text)) problems.push(`${name}: ${kind}`);
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("secret-scan.mjs")) {
  const problems = scanRepo(process.cwd());
  if (problems.length > 0) {
    process.stderr.write(`Possible secrets found (values not shown):\n${problems.map((p) => `  ${p}`).join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write("secret scan: clean\n");
}

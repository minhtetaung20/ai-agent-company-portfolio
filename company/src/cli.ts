import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { DecisionError, recordOwnerDecision } from "./decisions.ts";
import { replay } from "./replay.ts";
import { StoreError } from "./store.ts";
import { ValidationError } from "./validate.ts";

export type CliResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

// npm runs this script with company/ as its cwd. INIT_CWD is the directory the command was
// launched from, which is the directory the plan's --file path is relative to.
export function resolveLogPath(file: string): string {
  if (isAbsolute(file)) {
    return file;
  }
  const base = process.env.INIT_CWD;
  return resolve(base !== undefined && base.length > 0 ? base : process.cwd(), file);
}

export function runCli(argv: readonly string[]): CliResult {
  if (argv[0] === "decide") {
    return runDecide(argv.slice(1));
  }
  const args = argv[0] === "replay" ? argv.slice(1) : argv;
  let file: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--file") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--") || value.length === 0) {
        return { exitCode: 1, stdout: "", stderr: "missing --file\n" };
      }
      if (file !== undefined) {
        return { exitCode: 1, stdout: "", stderr: "unexpected argument --file\n" };
      }
      file = value;
      index += 1;
      continue;
    }
    return { exitCode: 1, stdout: "", stderr: `unexpected argument ${arg ?? ""}\n` };
  }
  if (file === undefined) {
    return { exitCode: 1, stdout: "", stderr: "missing --file\n" };
  }
  const filePath = resolveLogPath(file);
  if (!existsSync(filePath)) {
    return { exitCode: 1, stdout: "", stderr: "cannot read file\n" };
  }
  try {
    const records = replay(filePath);
    return {
      exitCode: 0,
      stdout: records.map((record) => `${JSON.stringify(record)}\n`).join(""),
      stderr: `records ${records.length}\n`,
    };
  } catch (error) {
    if (error instanceof StoreError) {
      return { exitCode: 2, stdout: "", stderr: `${error.message}\n` };
    }
    return { exitCode: 1, stdout: "", stderr: "cannot read file\n" };
  }
}

const DECIDE_FLAGS = ["--file", "--response-id", "--time", "--request-id", "--decision", "--note"] as const;

function runDecide(args: readonly string[]): CliResult {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined || !(DECIDE_FLAGS as readonly string[]).includes(arg)) {
      return { exitCode: 1, stdout: "", stderr: `unexpected argument ${arg ?? ""}\n` };
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--") || value.length === 0) {
      return { exitCode: 1, stdout: "", stderr: `missing ${arg}\n` };
    }
    if (values.has(arg)) {
      return { exitCode: 1, stdout: "", stderr: `unexpected argument ${arg}\n` };
    }
    values.set(arg, value);
    index += 1;
  }
  for (const flag of ["--file", "--response-id", "--time", "--request-id", "--decision"] as const) {
    if (!values.has(flag)) {
      return { exitCode: 1, stdout: "", stderr: `missing ${flag}\n` };
    }
  }
  const file = values.get("--file");
  const responseId = values.get("--response-id");
  const time = values.get("--time");
  const requestId = values.get("--request-id");
  const decision = values.get("--decision");
  if (
    file === undefined ||
    responseId === undefined ||
    time === undefined ||
    requestId === undefined ||
    decision === undefined
  ) {
    return { exitCode: 1, stdout: "", stderr: "missing --file\n" };
  }
  const filePath = resolveLogPath(file);
  if (!existsSync(filePath)) {
    return { exitCode: 1, stdout: "", stderr: "cannot read file\n" };
  }
  const note = values.get("--note");
  try {
    const response = recordOwnerDecision(filePath, {
      responseId,
      time,
      requestId,
      decision: decision as "approved" | "rejected",
      ...(note === undefined ? {} : { note }),
    });
    return { exitCode: 0, stdout: `${JSON.stringify(response)}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof ValidationError || error instanceof DecisionError) {
      return { exitCode: 1, stdout: "", stderr: `${error.message}\n` };
    }
    if (error instanceof StoreError) {
      return { exitCode: 2, stdout: "", stderr: `${error.message}\n` };
    }
    return { exitCode: 1, stdout: "", stderr: "cannot read file\n" };
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const result = runCli(process.argv.slice(2));
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exit(result.exitCode);
}

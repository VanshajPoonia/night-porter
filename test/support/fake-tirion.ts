import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Stand-in for the tirion binary: it records what it saw, then acts on FAKE_TIRION_MODE.
const OK_RESULT = {
  schema_version: 1,
  session_id: "sess_fake_ok",
  outcome: { status: "completed" },
  exit_code: 0,
  exit_classification: "success",
  final_text: "Changed fake-tirion.txt.",
  effective_model: "claude-haiku-5-5",
  usage: { session: { estimated_usd_micros: 50000, input_tokens: 1000, output_tokens: 100 } }
};

const FAIL_RESULT = {
  ...OK_RESULT,
  session_id: "sess_fake_fail",
  outcome: { status: "failed" },
  exit_code: 1,
  exit_classification: "failure",
  usage: { session: { estimated_usd_micros: 120000, input_tokens: 1000, output_tokens: 100 } }
};

function readStdin(): string {
  return readFileSync(0, "utf8");
}

function noteCall(out: string, stdin: string): number {
  const calls = readdirSync(out).filter((name) => /^seen-\d+\.json$/.test(name)).length + 1;
  const seen = {
    envNames: Object.keys(process.env).sort(),
    settings: process.env.TIRION_SETTINGS_PATH ?? null,
    args: process.argv.slice(2),
    stdin,
    cwd: process.cwd()
  };
  writeFileSync(join(out, `seen-${calls}.json`), JSON.stringify(seen));
  return calls;
}

function finishOk(stdin: string): void {
  writeFileSync("fake-tirion.txt", stdin);
  process.stdout.write(`${JSON.stringify(OK_RESULT)}\n`);
  process.exit(0);
}

function finish(mode: string, call: number, stdin: string): void {
  if (mode === "ok") finishOk(stdin);
  if (mode === "lost-once") {
    if (call === 1) process.exit(75);
    finishOk(stdin);
  }
  if (mode === "fail") {
    process.stdout.write(`${JSON.stringify(FAIL_RESULT)}\n`);
    process.exit(1);
  }
  if (mode === "garbage") {
    process.stdout.write("not json\n");
    process.exit(0);
  }
  if (mode === "replay") {
    const file = process.env.FAKE_TIRION_REPLAY;
    if (file !== undefined && existsSync(file)) process.stdout.write(readFileSync(file, "utf8"));
    process.exit(Number(process.env.FAKE_TIRION_EXIT ?? "0"));
  }
  if (mode === "hang") setInterval(() => {}, 1000);
}

const out = process.env.FAKE_TIRION_OUT ?? "";
const stdin = readStdin();
const call = noteCall(out, stdin);
finish(process.env.FAKE_TIRION_MODE ?? "", call, stdin);

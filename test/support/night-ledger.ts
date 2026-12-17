import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NightLedger } from "../../src/ledger.ts";

export async function withLedger<T>(run: (ledger: NightLedger) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    return await run(NightLedger.open(join(dir, "ledger.json"), { capUsd: 1, night: "2026-01-01" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

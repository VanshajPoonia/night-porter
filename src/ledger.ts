import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type SpendSource = "tirion" | "omega";

export interface SpendEntry {
  at: string;
  source: SpendSource;
  label: string;
  model: string | null;
  micros: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  sessionId: string | null;
}

export interface ModelTotals {
  micros: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

const MICROS_PER_USD = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

// Convert dollars to whole micros; non-finite or negative input means unknown.
function usdToMicros(usd: number): number | null {
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * MICROS_PER_USD) : null;
}

export function formatUsd(micros: number): string {
  return `$${(micros / MICROS_PER_USD).toFixed(4)}`;
}

// Read a Tirion result JSON; a missing or odd usage block gives unknown cost, never a throw.
export function tirionSpend(result: unknown, label: string, now: () => Date = () => new Date()): SpendEntry {
  const root = isRecord(result) ? result : {};
  const usage = isRecord(root.usage) ? root.usage : {};
  const session = isRecord(usage.session) ? usage.session : null;
  return {
    at: now().toISOString(),
    source: "tirion",
    label,
    model: str(root.effective_model),
    micros: session === null ? null : count(session.estimated_usd_micros),
    inputTokens: session === null ? count(root.input_tokens) : (count(session.input_tokens) ?? count(root.input_tokens)),
    outputTokens: session === null ? count(root.output_tokens) : (count(session.output_tokens) ?? count(root.output_tokens)),
    sessionId: str(root.session_id)
  };
}

export function omegaSpend(
  usd: number,
  label: string,
  model: string,
  tokens?: { input: number; output: number },
  now: () => Date = () => new Date()
): SpendEntry {
  return {
    at: now().toISOString(),
    source: "omega",
    label,
    model,
    micros: usdToMicros(usd),
    inputTokens: tokens === undefined ? null : count(tokens.input),
    outputTokens: tokens === undefined ? null : count(tokens.output),
    sessionId: null
  };
}

function nullableCount(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0);
}

function isEntry(value: unknown): value is SpendEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.at === "string" &&
    (value.source === "tirion" || value.source === "omega") &&
    typeof value.label === "string" &&
    (value.model === null || typeof value.model === "string") &&
    nullableCount(value.micros) &&
    nullableCount(value.inputTokens) &&
    nullableCount(value.outputTokens) &&
    (value.sessionId === null || typeof value.sessionId === "string")
  );
}

// Write to a tmp file, fsync, then rename so a crash leaves the previous ledger whole.
function saveAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

export class NightLedger {
  readonly capMicros: number;
  readonly night: string;
  readonly path: string;
  #entries: SpendEntry[];

  private constructor(path: string, night: string, capMicros: number, entries: SpendEntry[]) {
    this.path = path;
    this.night = night;
    this.capMicros = capMicros;
    this.#entries = entries;
  }

  static open(path: string, options: { capUsd: number; night: string }): NightLedger {
    const capMicros = usdToMicros(options.capUsd);
    if (capMicros === null) throw new Error(`invalid ledger cap: ${options.capUsd}`);
    if (!existsSync(path)) return new NightLedger(path, options.night, capMicros, []);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new Error(`corrupt ledger at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!isRecord(parsed) || typeof parsed.night !== "string" || !Array.isArray(parsed.entries) || !parsed.entries.every(isEntry)) {
      throw new Error(`corrupt ledger at ${path}: unexpected shape`);
    }
    if (parsed.night !== options.night) {
      throw new Error(`ledger at ${path} is for night ${parsed.night}, not ${options.night}`);
    }
    return new NightLedger(path, options.night, capMicros, [...parsed.entries]);
  }

  record(entry: SpendEntry): void {
    const next = [...this.#entries, { ...entry }];
    saveAtomic(this.path, `${JSON.stringify({ night: this.night, capMicros: this.capMicros, entries: next }, null, 2)}\n`);
    this.#entries = next;
  }

  spentMicros(): number {
    let total = 0;
    for (const entry of this.#entries) total += entry.micros ?? 0;
    return total;
  }

  unknownCount(): number {
    return this.#entries.filter((entry) => entry.micros === null).length;
  }

  remainingMicros(): number {
    return Math.max(0, this.capMicros - this.spentMicros());
  }

  // True when the estimate plus a worst-case margin per unknown-cost entry still fits.
  canAfford(estimateUsd: number, unknownMarginUsd = 0): boolean {
    const estimate = usdToMicros(estimateUsd);
    const margin = usdToMicros(unknownMarginUsd);
    if (estimate === null || margin === null) return false;
    return this.remainingMicros() >= estimate + this.unknownCount() * margin;
  }

  byModel(): Record<string, ModelTotals> {
    const out: Record<string, ModelTotals> = {};
    for (const entry of this.#entries) {
      const key = entry.model ?? "unknown";
      const totals = (out[key] ??= { micros: 0, inputTokens: 0, outputTokens: 0, calls: 0 });
      totals.micros += entry.micros ?? 0;
      totals.inputTokens += entry.inputTokens ?? 0;
      totals.outputTokens += entry.outputTokens ?? 0;
      totals.calls += 1;
    }
    return out;
  }

  entries(): readonly SpendEntry[] {
    return this.#entries;
  }

  // Sum of omega entries, shaped for Omega's initialSpend.
  omegaInitialSpend(): { inputTokens: number; outputTokens: number; totalTokens: number; usd: number } {
    let inputTokens = 0;
    let outputTokens = 0;
    let micros = 0;
    for (const entry of this.#entries) {
      if (entry.source !== "omega") continue;
      inputTokens += entry.inputTokens ?? 0;
      outputTokens += entry.outputTokens ?? 0;
      micros += entry.micros ?? 0;
    }
    return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, usd: micros / MICROS_PER_USD };
  }
}

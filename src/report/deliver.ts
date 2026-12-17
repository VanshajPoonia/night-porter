import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Scrubber } from "../scrub.ts";
import { writeJsonAtomic } from "../statefiles.ts";
import type { ReportFacts } from "./facts.ts";

// The report goes through a temp file and a rename, so a reader never sees half of it.
export function writeReport(cfg: Config, night: string, markdown: string, facts: ReportFacts, scrubber: Scrubber): { reportPath: string; summaryPath: string } {
  const dir = runDir(cfg, night);
  mkdirSync(dir, { recursive: true });
  const reportPath = join(dir, "report.md");
  const tmp = `${reportPath}.${process.pid}.tmp`;
  writeFileSync(tmp, scrubber.text(markdown));
  renameSync(tmp, reportPath);
  const summaryPath = join(dir, "summary.json");
  writeJsonAtomic(summaryPath, facts, scrubber);
  return { reportPath, summaryPath };
}

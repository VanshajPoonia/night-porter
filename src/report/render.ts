import type { JobRecord } from "../journal.ts";
import { formatUsd } from "../ledger.ts";
import type { SectionKey } from "../omega/agents.ts";
import { formatDuration } from "../verifyLog.ts";
import type { ReportFacts } from "./facts.ts";

export interface ReportProse {
  headline: string;
  notes: Partial<Record<SectionKey, string>>;
  tomorrow: string[];
}

const DIDNT_MAKE_IT = "## Didn't make it";
const MS_PER_MINUTE = 60_000;
const MAX_TOMORROW = 2;
const NEWLINES = /\s*[\r\n]+\s*/g;

function oneLine(text: string): string {
  return text.replace(NEWLINES, " ").trim();
}

function cell(text: string): string {
  return oneLine(text).replace(/\|/g, "\\|");
}

export function plainProse(facts: ReportFacts): ReportProse {
  const made = facts.committed.length;
  const failed = facts.notMade.length;
  const tomorrow: string[] = [];
  if (failed > 0) tomorrow.push("Look at the jobs under Didn't make it first.");
  tomorrow.push(facts.pr === null ? "Nothing waits for you." : "Review the draft pull request and merge what you like.");
  let headline = "A quiet night: no job was planned.";
  const { landed } = facts;
  const onBranch = landed.waiting > 0 ? ` ${landed.pushed} are on the pull request, ${landed.waiting} wait on the local branch.` : "";
  if (made + failed > 0) headline = `${made} of ${made + failed} jobs made it.${onBranch}${failed === 0 ? " Nothing failed." : ` ${failed} did not, see below.`}`;
  return { headline, notes: {}, tomorrow: tomorrow.slice(0, MAX_TOMORROW) };
}

export function hintFor(record: JobRecord): string {
  const reason = record.reason ?? "";
  if (reason.startsWith("check ")) return `Run \`pnpm ${reason.slice("check ".length).split(/\s/)[0]}\` on the branch to see the error.`;
  if (reason.startsWith("touches a forbidden path") || reason.startsWith("changes ")) {
    return "Too big or too sensitive for a night job. A person should make this change.";
  }
  if (reason.startsWith("Tirion")) return "Tirion did not finish. Its session result is in the night's state folder.";
  if (reason.startsWith("night spend cap")) return "The night ran out of budget. It can run tomorrow.";
  if (reason.startsWith("Inspector") || reason.startsWith("could not be replayed")) {
    return "The Inspector dropped it. Read its reason and make the change by hand if it still matters.";
  }
  if (reason === "no change") return "Tirion found nothing to change. Check whether the issue is still real.";
  return "Look at the run log for this job.";
}

function noteLine(prose: ReportProse, key: SectionKey): string[] {
  const note = prose.notes[key];
  return note === undefined || note.trim() === "" ? [] : [`*${oneLine(note)}*`];
}

function section(title: string, prose: ReportProse, key: SectionKey, body: string[]): string {
  return [`## ${title}`, ...noteLine(prose, key), ...body].join("\n");
}

// The first red check's tail, else the Tirion stderr tail that follows the reason's colon.
function failureTail(record: JobRecord): string {
  const red = record.checks.find((check) => check.status === "red");
  if (red !== undefined) return red.tail.trim();
  const reason = record.reason ?? "";
  const at = reason.startsWith("Tirion") ? reason.indexOf("): ") : -1;
  return at < 0 ? "" : reason.slice(at + 3).trim();
}

function failureLines(record: JobRecord): string[] {
  const lines = [
    `- **${oneLine(record.title)}** (\`${record.id}\`), ${record.status}: ${oneLine(record.reason ?? "no reason recorded")}`,
    `  What to do: ${hintFor(record)}`
  ];
  const tail = failureTail(record);
  if (tail === "") return lines;
  return [...lines, "  ```", ...tail.split("\n").map((line) => `  ${line}`), "  ```"];
}

function didntMakeIt(facts: ReportFacts, prose: ReportProse): string {
  const body = facts.notMade.length === 0 ? ["Nothing failed tonight."] : facts.notMade.flatMap(failureLines);
  return section("Didn't make it", prose, "didntMakeIt", body);
}

function checksText(record: JobRecord): string {
  return record.checks.length === 0 ? "none" : record.checks.map((check) => `${check.name} ${check.status}`).join(", ");
}

function jobRow(record: JobRecord, pushedIds: readonly string[]): string {
  const { diff } = record;
  const onPr = pushedIds.includes(record.id) ? "yes" : "no";
  return `| ${cell(record.title)} (\`${record.id}\`) | ${diff === null ? "-" : diff.fileCount} | ${diff === null ? "-" : diff.changedLines} | ${checksText(record)} | ${onPr} |`;
}

function readyTable(facts: ReportFacts): string[] {
  if (facts.committed.length === 0) return ["No job made it tonight."];
  const rows = facts.committed.map((record) => jobRow(record, facts.landed.pushedIds));
  return ["", "| Job | Files | Lines | Checks | On PR |", "| --- | --- | --- | --- | --- |", ...rows];
}

function gateLine(facts: ReportFacts): string {
  const gate = facts.prGate;
  if (gate === null) return "SonarQube gate on the pull request: not computed yet.";
  return `SonarQube gate on the pull request: ${gate.status}, failed: ${gate.failed.length === 0 ? "none" : gate.failed.join(", ")}.`;
}

function ready(facts: ReportFacts, prose: ReportProse): string {
  const { pr, prChecks } = facts;
  const { landed } = facts;
  const body = [pr === null ? "No pull request yet." : `Draft pull request: [#${pr.number}](${pr.url}) on \`${facts.branch}\`.`];
  body.push(`Committed tonight: ${landed.committed}. On the pull request: ${landed.pushed}. Waiting on the local branch: ${landed.waiting}.`);
  body.push(...readyTable(facts), gateLine(facts));
  if (prChecks !== null) body.push(`Checks on the pull request: ${prChecks.pass} pass, ${prChecks.fail} fail, ${prChecks.pending} pending.`);
  return section("Ready for you", prose, "ready", body);
}

function leftForPerson(facts: ReportFacts, prose: ReportProse): string {
  const body = facts.left.length === 0 ? ["Nothing."] : facts.left.map((item) => `- ${oneLine(item.what)}: ${oneLine(item.why)}`);
  return section("Left for a person", prose, "leftForPerson", body);
}

function flakeWatch(facts: ReportFacts, prose: ReportProse): string {
  const { flake } = facts;
  const body = [`${flake.flaky.length} flaky in ${flake.testRuns} test runs over ${flake.samples} samples.`];
  if (flake.flaky.length > 0) body.push(`Flaky: ${flake.flaky.join(", ")}.`);
  if (flake.alwaysFailing.length > 0) body.push(`Always failing: ${flake.alwaysFailing.join(", ")}.`);
  return section("Flake watch", prose, "flakeWatch", body);
}

export function collapseNotes(notes: readonly { round: number; note: string }[]): string[] {
  const runs: { first: number; last: number; note: string }[] = [];
  for (const item of notes) {
    const run = runs[runs.length - 1];
    if (run !== undefined && run.note === item.note && item.round === run.last + 1) run.last = item.round;
    else runs.push({ first: item.round, last: item.round, note: item.note });
  }
  return runs.map((run) =>
    run.first === run.last ? `- Round ${run.first}: ${oneLine(run.note)}` : `- Rounds ${run.first} to ${run.last}: ${oneLine(run.note)}`
  );
}

function interruptionItems(facts: ReportFacts): string[] {
  const { duty } = facts;
  return [
    ...duty.resumes.map((text) => `- Resumed: ${oneLine(text)}`),
    ...duty.wakes.map((text) => `- Woke: ${oneLine(text)}`),
    ...duty.gapsOver25.map((gap) => `- Gap of ${gap.minutes} min from ${gap.from} to ${gap.to}.`),
    ...collapseNotes(facts.modelNotes),
    ...collapseNotes(facts.pushProblems),
    ...facts.clerkDrops.map((drop) => `- The Clerk: ${oneLine(drop)}`),
    ...(facts.clerk === null ? [] : [`- The Clerk: ${oneLine(facts.clerk)}`])
  ];
}

function interruptions(facts: ReportFacts, prose: ReportProse): string {
  const items = interruptionItems(facts);
  return section("Interruptions", prose, "interruptions", items.length === 0 ? ["None. The shift ran straight through."] : items);
}

function modelRows(facts: ReportFacts): string[] {
  if (facts.spend.byModel.length === 0) return ["No model calls were recorded."];
  const rows = facts.spend.byModel.map(
    (row) => `| ${cell(row.model)} | ${formatUsd(row.micros)} | ${row.inputTokens} | ${row.outputTokens} | ${row.calls} |`
  );
  return ["", "| Model | Spend | Input tokens | Output tokens | Calls |", "| --- | --- | --- | --- | --- |", ...rows];
}

function asleepLine(duty: ReportFacts["duty"]): string {
  const asleep = formatDuration(duty.asleepMinutes * MS_PER_MINUTE);
  const awake = formatDuration((duty.spanMinutes - duty.asleepMinutes) * MS_PER_MINUTE);
  return `Asleep for ${asleep} of that (gaps over 25 minutes in the run log), awake for ${awake}.`;
}

function shiftStats(facts: ReportFacts, prose: ReportProse): string {
  const { duty, spend } = facts;
  const unknown = spend.unknown > 0 ? ` ${spend.unknown} sessions had no cost in their result.` : "";
  const asleep = duty.asleepMinutes > 0 ? [asleepLine(duty)] : [];
  const body = [
    `On duty from ${duty.from ?? "unknown"} to ${duty.to ?? "unknown"} (${formatDuration(duty.spanMinutes * MS_PER_MINUTE)}), ${duty.rounds} rounds, ${spend.tirionSessions} Tirion sessions.`,
    ...asleep,
    `Spend: ${formatUsd(spend.spentMicros)} of the ${formatUsd(spend.capMicros)} night cap.${unknown}`,
    ...modelRows(facts)
  ];
  return section("Shift stats", prose, "stats", body);
}

export function renderReport(facts: ReportFacts, prose: ReportProse): string {
  const parts = [
    `# Night Porter report: ${facts.night}`,
    oneLine(prose.headline),
    didntMakeIt(facts, prose),
    ready(facts, prose),
    leftForPerson(facts, prose),
    flakeWatch(facts, prose),
    interruptions(facts, prose),
    shiftStats(facts, prose),
    ["## Tomorrow", ...prose.tomorrow.map((item) => `- ${oneLine(item)}`)].join("\n")
  ];
  return `${parts.join("\n\n")}\n`;
}

export function assertEveryFailureListed(markdown: string, facts: ReportFacts): string {
  const missing = facts.notMade.filter((record) => !markdown.includes(record.id));
  if (missing.length === 0) return markdown;
  const added = missing.map((record) => `- \`${record.id}\`: missing from the report, added by the check`);
  const lines = markdown.split("\n");
  const at = lines.indexOf(DIDNT_MAKE_IT);
  if (at < 0) return `${markdown}\n${DIDNT_MAKE_IT}\n${added.join("\n")}\n`;
  lines.splice(at + 1, 0, ...added);
  return lines.join("\n");
}

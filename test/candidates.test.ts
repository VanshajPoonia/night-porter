import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCandidates, candidateBrief, MAX_CANDIDATES, repairTaskText, shortHash, taskText } from "../src/jobs/candidates.ts";
import type { Candidate, CandidateSet } from "../src/jobs/candidates.ts";
import { JOB_ID } from "../src/jobs/clone.ts";
import { matchesForbidden } from "../src/jobs/limits.ts";
import type { JobRecord } from "../src/journal.ts";
import type { DepBump, HeldDep } from "../src/observe/deps.ts";
import type { Observations } from "../src/observe/index.ts";
import type { SonarIssue } from "../src/observe/sonar.ts";

const FORBIDDEN = [".github/**", ".env*", "next.config.ts", "src/proxy.ts", "package.json", "pnpm-lock.yaml"];
const NONE: ReadonlySet<string> = new Set<string>();
const OFF = { available: false, reason: "off" } as const;

function options(overrides: { finished?: Set<string>; finishedSubjects?: Set<string> } = {}) {
  return { finished: NONE, finishedSubjects: NONE, forbiddenPaths: FORBIDDEN, ...overrides };
}

function bump(name: string, to: string, group: string | null): DepBump {
  return { name, from: "1.0.0", to, specifier: `^${to}`, style: "caret", dependencyType: "dependencies", group };
}

function issue(file: string, n: number, type = "CODE_SMELL"): SonarIssue {
  return {
    key: `${file}#${n}`,
    rule: "typescript:S1234",
    severity: "HIGH",
    type,
    file,
    line: 10 + n,
    message: `message ${n}`,
    effort: null
  };
}

function observations(parts: {
  missing?: string[];
  notInSource?: string[];
  unknownCommands?: string[];
  safe?: DepBump[];
  held?: HeldDep[];
  issues?: SonarIssue[];
}): Observations {
  const missing = parts.missing ?? [];
  const routeFiles = Object.fromEntries(missing.map((route) => [route, `src/app${route}/page.tsx`]));
  return {
    night: "2025-01-01",
    round: 1,
    at: "2025-01-01T00:00:00.000Z",
    deps: { available: true, safe: parts.safe ?? [], held: parts.held ?? [] },
    docsDrift: {
      available: true,
      routesInSource: [],
      routesInReadme: [],
      missingFromReadme: missing,
      notInSource: parts.notInSource ?? [],
      commandsInReadme: [],
      unknownCommands: parts.unknownCommands ?? [],
      undocumentedScripts: [],
      ignoredRoutes: [],
      routeFiles
    },
    flaky: OFF,
    prChecks: OFF,
    sonar: {
      available: true,
      project: "spool",
      pullRequest: null,
      gate: { status: "OK", failedConditions: [] },
      issues: { total: 0, shown: 0, items: parts.issues ?? [], topFiles: [] }
    },
    sonarPr: null
  };
}

function build(parts: Parameters<typeof observations>[0], extra = options()): CandidateSet {
  return buildCandidates(observations(parts), extra);
}

function ids(set: CandidateSet): string[] {
  return set.candidates.map((candidate) => candidate.id);
}

function only(set: CandidateSet): Candidate {
  assert.equal(set.candidates.length, 1);
  return set.candidates[0] as Candidate;
}

function sonarIssues(): SonarIssue[] {
  return [
    issue(".github/workflows/ci.yml", 1, "VULNERABILITY"),
    issue("scripts/readout.mjs", 1, "VULNERABILITY"),
    ...[1, 2, 3, 4].map((n) => issue("src/lib/programs.ts", n)),
    ...[1, 2].map((n) => issue("src/lib/feeds.ts", n)),
    issue("next.config.ts", 1)
  ];
}

test("shortHash is the first 8 hex characters of sha256", () => {
  assert.equal(shortHash("abc"), "ba7816bf");
});

test("docs job lists the missing routes with their sources", () => {
  const routes = ["/board/plan", "/board/programs/gsoc"];
  const candidate = only(build({ missing: routes }));
  assert.equal(candidate.id, `docs-drift/routes-${shortHash(routes.join(","))}`);
  assert.equal(candidate.title, "Add /board/plan, /board/programs/gsoc to the README route table");
  assert.equal(candidate.summary, "2 missing README routes");
  assert.equal(candidate.usesTirion, true);
  assert.deepEqual(candidate.subjects, routes);
  assert.deepEqual(candidate.inputs, {
    kind: "docs-drift",
    routes: routes.map((route) => ({ route, source: `src/app${route}/page.tsx` }))
  });
});

test("docs job title shortens past three routes and the summary is singular for one", () => {
  const five = only(build({ missing: ["/a", "/b", "/c", "/d", "/e"] }));
  assert.equal(five.title, "Add /a, /b, /c and 2 more to the README route table");
  assert.equal(only(build({ missing: ["/a"] })).summary, "1 missing README route");
});

test("docs findings that cannot be fixed go to left", () => {
  const set = build({ notInSource: ["/old"], unknownCommands: ["pnpm nope"] });
  assert.deepEqual(set.candidates, []);
  assert.deepEqual(set.left, [
    { what: "README route /old", why: "the README lists it but no page makes it" },
    { what: "README command pnpm nope", why: "no package.json script matches it" }
  ]);
});

test("dependency jobs group by group name and keep first appearance order", () => {
  const safe = [bump("next", "16.5.2", "next"), bump("gsap", "3.15.1", null), bump("eslint-config-next", "16.5.2", "next")];
  const set = build({ safe });
  assert.deepEqual(ids(set), ["dep-bump/eslint-config-next@16.5.2+next@16.5.2", "dep-bump/gsap@3.15.1"]);
  const [group, single] = set.candidates as [Candidate, Candidate];
  assert.equal(group.title, "Bump eslint-config-next and next (next group)");
  assert.equal(group.summary, "eslint-config-next 1.0.0 to 16.5.2, next 1.0.0 to 16.5.2");
  assert.deepEqual(group.subjects, ["eslint-config-next@16.5.2", "next@16.5.2"]);
  assert.equal(group.usesTirion, false);
  assert.equal(single.title, "Bump gsap from 1.0.0 to 3.15.1");
});

test("a three member group title joins with commas and and", () => {
  const safe = [bump("react-dom", "19.3.4", "react"), bump("react", "19.3.4", "react"), bump("@types/react", "19.3.4", "react")];
  assert.equal(only(build({ safe })).title, "Bump @types/react, react and react-dom (react group)");
});

test("held dependencies go to left with their detail", () => {
  const held: HeldDep = { name: "typescript", from: "5.9.3", to: "7.0.2", reason: "major", detail: "major 5 to 7" };
  assert.deepEqual(build({ held: [held] }).left, [{ what: "typescript 5.9.3 to 7.0.2", why: "major 5 to 7" }]);
});

test("SonarQube jobs group by file, most issues first, capped at three issues", () => {
  const set = build({ issues: sonarIssues() });
  assert.equal(set.candidates.length, 2);
  const [programs, feeds] = set.candidates as [Candidate, Candidate];
  assert.equal(programs.title, "Fix 3 SonarQube issues in src/lib/programs.ts");
  assert.equal(programs.summary, "3 issues in src/lib/programs.ts: typescript:S1234, typescript:S1234, typescript:S1234");
  assert.equal(programs.usesTirion, true);
  assert.equal(programs.subjects.length, 3);
  assert.equal(feeds.title, "Fix 2 SonarQube issues in src/lib/feeds.ts");
  const left = set.left.map((entry) => entry.what);
  assert.deepEqual(left, [
    ".github/workflows/ci.yml:11 typescript:S1234",
    "scripts/readout.mjs:11 typescript:S1234",
    "next.config.ts:11 typescript:S1234"
  ]);
  assert.equal(set.left[0]?.why, "a security issue, a person should review it");
  assert.equal(set.left[2]?.why, "in a file Night Porter may not change");
});

test("a security issue without a line uses a question mark", () => {
  const noLine = { ...issue("src/a.ts", 1, "SECURITY_HOTSPOT"), line: null };
  assert.equal(build({ issues: [noLine] }).left[0]?.what, "src/a.ts:? typescript:S1234");
});

test("handled issue keys are skipped and the next job gets a new id", () => {
  const all = sonarIssues();
  const before = build({ issues: all }).candidates[0] as Candidate;
  const handled = new Set(before.subjects);
  const after = build({ issues: all }, options({ finishedSubjects: handled })).candidates;
  const next = after.find((candidate) => candidate.inputs.kind === "sonar-fix" && candidate.inputs.file === "src/lib/programs.ts");
  assert.equal(next?.subjects.length, 1);
  assert.equal(next?.subjects[0], "src/lib/programs.ts#4");
  assert.notEqual(next?.id, before.id);
});

test("a finished candidate id is left out", () => {
  const parts = { missing: ["/a"] };
  const [id] = ids(build(parts));
  assert.deepEqual(ids(build(parts, options({ finished: new Set([id as string]) }))), []);
});

test("candidates are ordered docs, dependencies, SonarQube and cut at the maximum", () => {
  const parts = { missing: ["/a"], safe: [bump("gsap", "3.15.1", null)], issues: sonarIssues() };
  const kinds = build(parts).candidates.map((candidate) => candidate.kind);
  assert.deepEqual(kinds, ["docs-drift", "dep-bump", "sonar-fix", "sonar-fix"]);
  const safe = Array.from({ length: 30 }, (_, i) => bump(`pkg-${String(i).padStart(2, "0")}`, "2.0.0", null));
  assert.equal(build({ safe }).candidates.length, MAX_CANDIDATES);
});

test("candidateBrief handles empty and filled input", () => {
  assert.equal(candidateBrief([], []), "CANDIDATE JOBS\nnone\nFINISHED TONIGHT\nnone");
  const set = build({ missing: ["/a"], safe: [bump("gsap", "3.15.1", null)] });
  const record = { id: "dep-bump/gsap@3.15.1", status: "committed" } as JobRecord;
  const later = { id: "dep-bump/gsap@3.15.1", status: "failed" } as JobRecord;
  const lines = candidateBrief(set.candidates, [record, later]).split("\n");
  assert.equal(lines[1], `- ${set.candidates[0]?.id} | docs-drift | ${set.candidates[0]?.title}`);
  assert.equal(lines[2], `- dep-bump/gsap@3.15.1 | dep-bump | Bump gsap from 1.0.0 to 3.15.1`);
  assert.deepEqual(lines.slice(3), ["FINISHED TONIGHT", "- dep-bump/gsap@3.15.1: failed"]);
});

test("taskText holds the job details and the rules", () => {
  const docs = only(build({ missing: ["/board/plan"] }));
  const text = taskText(docs);
  assert.ok(text.startsWith(`Night Porter job ${docs.id} for Spool.\n\n`));
  assert.ok(text.includes("- /board/plan, page source src/app/board/plan/page.tsx"));
  assert.ok(text.includes("Change only README.md."));
  assert.ok(text.endsWith("or why you left it."));
  assert.ok(text.includes("Rules for this job:\n- Keep the change small"));
  const sonar = build({ issues: sonarIssues() }).candidates[0] as Candidate;
  const sonarText = taskText(sonar);
  assert.ok(sonarText.includes("- line 11, rule typescript:S1234 (HIGH): message 1"));
  assert.ok(sonarText.includes("Fix these issues in src/lib/programs.ts without changing what the code does."));
});

test("dependency jobs have no task text but have a repair text", () => {
  const dep = only(build({ safe: [bump("gsap", "3.15.1", null)] }));
  assert.throws(() => taskText(dep), /dep-bump jobs have no task text, use repairTaskText/);
  const red = { name: "typecheck", status: "red", code: 2, ms: 5, tail: "error TS2322: bad" } as const;
  const text = repairTaskText(dep, red);
  assert.ok(text.includes("package.json now asks for gsap ^3.15.1."));
  assert.ok(text.includes("`pnpm typecheck`"));
  assert.ok(text.includes("error TS2322: bad"));
  assert.ok(text.endsWith("or why you left it."));
  assert.throws(() => repairTaskText(only(build({ missing: ["/a"] })), red));
});

test("the real Spool observations give valid, safe candidates", () => {
  const obs = JSON.parse(readFileSync("test/fixtures/observations-spool.json", "utf8")) as Observations;
  const set = buildCandidates(obs, options());
  const all = ids(set);
  assert.equal(new Set(all).size, all.length);
  for (const id of all) assert.match(id, JOB_ID);
  const forbidden = (path: string): boolean => FORBIDDEN.some((pattern) => matchesForbidden(path, pattern));
  for (const { inputs } of set.candidates) {
    if (inputs.kind === "sonar-fix") assert.equal(forbidden(inputs.file), false);
    if (inputs.kind === "docs-drift") for (const entry of inputs.routes) assert.equal(forbidden(entry.source), false);
  }
  if (!obs.sonar.available) return;
  const vulnerable = obs.sonar.issues.items.filter((item) => item.type === "VULNERABILITY");
  for (const item of vulnerable) {
    assert.ok(set.left.some((entry) => entry.what === `${item.file}:${item.line ?? "?"} ${item.rule}`));
  }
});

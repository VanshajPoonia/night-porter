import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { observeSonar, type SonarFacts, type SonarObservation } from "../src/observe/sonar.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const GATE_NONE = fixture("sonar-gate-none.json");
const GATE_OK = fixture("sonar-gate-ok.json");
const ISSUES = fixture("sonar-issues-spool.json");
const NOT_FOUND = fixture("sonar-not-found.json");
const PROJECT = "VanshajPoonia_spool";

interface Call {
  url: URL;
  headers: Headers;
}

type Answer = { body: string; status?: number };

// Answers the gate call and the issues call from the two given answers and records every request.
function fakeFetch(gate: Answer, issues: Answer = { body: '{"total":0,"issues":[]}' }) {
  const calls: Call[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, headers: new Headers(init?.headers) });
    const answer = url.pathname.includes("qualitygates") ? gate : issues;
    return new Response(answer.body, { status: answer.status ?? 200 });
  };
  return { calls, fetch: impl as typeof fetch };
}

function issuesBody(issues: unknown[], total = issues.length): string {
  return JSON.stringify({ total, issues });
}

function facts(result: SonarObservation): SonarFacts {
  assert.equal(result.available, true);
  if (!result.available) throw new Error("unreachable");
  return result;
}

function reason(result: SonarObservation): string {
  assert.equal(result.available, false);
  if (result.available) throw new Error("unreachable");
  return result.reason;
}

test("real fixtures give gate NONE and the Spool issues", async () => {
  const { fetch } = fakeFetch({ body: GATE_NONE }, { body: ISSUES });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.equal(result.project, PROJECT);
  assert.equal(result.pullRequest, null);
  assert.equal(result.gate.status, "NONE");
  assert.deepEqual(result.gate.failedConditions, []);
  assert.equal(result.issues.total, 28);
  assert.equal(result.issues.shown, 3);
  const first = result.issues.items[0];
  assert.equal(first.rule, "jssecurity:S8705");
  assert.equal(first.severity, "HIGH");
  assert.equal(first.file, "scripts/readout.mjs");
  assert.equal(first.line, 25);
  assert.equal(first.type, "VULNERABILITY");
  assert.equal(first.effort, "30min");
  assert.deepEqual(
    result.issues.items.map((item) => item.severity),
    ["HIGH", "HIGH", "MEDIUM"]
  );
  assert.deepEqual(result.issues.topFiles, [
    { file: "src/components/landing/Phone.tsx", count: 2 },
    { file: "scripts/readout.mjs", count: 1 }
  ]);
});

test("gate OK with no issues has no failed conditions", async () => {
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: '{"total":0,"issues":[]}' });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.equal(result.gate.status, "OK");
  assert.deepEqual(result.gate.failedConditions, []);
  assert.equal(result.issues.total, 0);
  assert.deepEqual(result.issues.items, []);
});

test("an ERROR condition is listed in failedConditions", async () => {
  const gate = JSON.stringify({
    projectStatus: {
      status: "ERROR",
      conditions: [
        { status: "OK", metricKey: "security_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
        { status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "40.5" },
        { status: "ERROR", metricKey: "new_violations", comparator: "GT" }
      ]
    }
  });
  const { fetch } = fakeFetch({ body: gate });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.equal(result.gate.status, "ERROR");
  assert.deepEqual(result.gate.failedConditions, [
    { metric: "new_coverage", status: "ERROR", actual: "40.5", threshold: "80" },
    { metric: "new_violations", status: "ERROR", actual: null, threshold: null }
  ]);
});

test("an unknown project is unavailable and the issues call never happens", async () => {
  const { fetch, calls } = fakeFetch({ body: NOT_FOUND, status: 404 });
  const text = reason(await observeSonar({ projectKey: "Nope_nothing_here_xyz", fetch }));
  assert.match(text, /Nope_nothing_here_xyz/);
  assert.match(text, /not found/);
  assert.equal(calls.length, 1);
  assert.ok(calls.every((call) => !call.url.pathname.includes("issues")));
});

test("a non 404 error naming a missing component is also not found", async () => {
  const { fetch } = fakeFetch({ body: NOT_FOUND, status: 400 });
  assert.match(reason(await observeSonar({ projectKey: PROJECT, fetch })), /has no project .*not found/);
});

test("a missing pull request is named in the reason", async () => {
  const body = JSON.stringify({ errors: [{ msg: "Pull request '7' not found for project 'X'" }] });
  const { fetch } = fakeFetch({ body, status: 404 });
  const text = reason(await observeSonar({ projectKey: PROJECT, pullRequest: 7, fetch }));
  assert.match(text, /pull request 7/);
});

test("requests carry the expected parameters", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_NONE }, { body: ISSUES });
  await observeSonar({ projectKey: PROJECT, fetch });
  assert.equal(calls.length, 2);
  const [gate, issues] = calls;
  assert.equal(gate.url.origin, "https://sonarcloud.io");
  assert.equal(gate.url.pathname, "/api/qualitygates/project_status");
  assert.equal(gate.url.searchParams.get("projectKey"), PROJECT);
  assert.equal(gate.url.searchParams.has("pullRequest"), false);
  assert.equal(issues.url.pathname, "/api/issues/search");
  assert.equal(issues.url.searchParams.get("componentKeys"), PROJECT);
  assert.equal(issues.url.searchParams.get("resolved"), "false");
  assert.equal(issues.url.searchParams.get("ps"), "100");
  assert.equal(issues.url.searchParams.get("impactSeverities"), "BLOCKER,HIGH,MEDIUM");
  assert.match(issues.url.search, /impactSeverities=BLOCKER%2CHIGH%2CMEDIUM/);
  assert.equal(issues.url.searchParams.has("pullRequest"), false);
  assert.equal(gate.headers.get("Accept"), "application/json");
  assert.equal(gate.headers.has("Authorization"), false);
  assert.equal(issues.headers.has("Authorization"), false);
});

test("a pull request is sent to both calls and reported", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_OK }, { body: ISSUES });
  const result = facts(await observeSonar({ projectKey: PROJECT, pullRequest: 7, fetch }));
  assert.equal(result.pullRequest, 7);
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call.url.searchParams.get("pullRequest"), "7");
});

test("a token goes in a bearer header", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_OK }, { body: ISSUES });
  await observeSonar({ projectKey: PROJECT, token: "fake-sonar-token", fetch });
  for (const call of calls) assert.equal(call.headers.get("Authorization"), "Bearer fake-sonar-token");
});

test("HTTP 401 and 403 ask to check SONAR_TOKEN without leaking the token", async () => {
  for (const status of [401, 403]) {
    const { fetch } = fakeFetch({ body: '{"errors":[{"msg":"Invalid token"}]}', status });
    const result = await observeSonar({ projectKey: PROJECT, token: "fake-sonar-token", fetch });
    assert.equal(reason(result), `SonarCloud refused the request (HTTP ${status}), check SONAR_TOKEN`);
    assert.equal(JSON.stringify(result).includes("fake-sonar-token"), false);
  }
});

test("HTTP 500 gives the HTTP reason", async () => {
  const { fetch } = fakeFetch({ body: "boom", status: 500 });
  assert.equal(reason(await observeSonar({ projectKey: PROJECT, fetch })), "SonarCloud answered HTTP 500");
});

test("an issues call failure is reported after a good gate", async () => {
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: "", status: 503 });
  assert.equal(reason(await observeSonar({ projectKey: PROJECT, fetch })), "SonarCloud answered HTTP 503");
});

test("a rejected fetch is not reachable and hides the token", async () => {
  const failing = (async () => {
    throw new Error("getaddrinfo ENOTFOUND");
  }) as typeof fetch;
  const result = await observeSonar({ projectKey: PROJECT, token: "fake-sonar-token", fetch: failing });
  assert.equal(reason(result), "SonarCloud was not reachable: getaddrinfo ENOTFOUND");
  assert.equal(JSON.stringify(result).includes("fake-sonar-token"), false);
});

test("a fetch error that echoes the token is scrubbed", async () => {
  const failing = (async () => {
    throw new Error("bad header Bearer fake-sonar-token");
  }) as typeof fetch;
  const result = await observeSonar({ projectKey: PROJECT, token: "fake-sonar-token", fetch: failing });
  assert.equal(JSON.stringify(result).includes("fake-sonar-token"), false);
});

test("bodies of the wrong shape are unexpected", async () => {
  const expected = "SonarCloud sent an answer in an unexpected shape";
  const cases: [Answer, Answer][] = [
    [{ body: "<html>not json</html>" }, { body: ISSUES }],
    [{ body: "{}" }, { body: ISSUES }],
    [{ body: "[]" }, { body: ISSUES }],
    [{ body: GATE_OK }, { body: "not json" }],
    [{ body: GATE_OK }, { body: '{"total":3}' }]
  ];
  for (const [gate, issues] of cases) {
    const { fetch } = fakeFetch(gate, issues);
    assert.equal(reason(await observeSonar({ projectKey: PROJECT, fetch })), expected);
  }
});

test("a hung fetch honors the timeout", async () => {
  const hanging = ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted by the signal")));
    })) as typeof fetch;
  const result = await observeSonar({ projectKey: PROJECT, fetch: hanging, timeoutMs: 20 });
  assert.match(reason(result), /^SonarCloud was not reachable: /);
});

test("old severities map when impacts are missing or empty", async () => {
  const issues = [
    { key: "1", rule: "r", severity: "BLOCKER", component: `${PROJECT}:a.ts` },
    { key: "2", rule: "r", severity: "CRITICAL", component: `${PROJECT}:b.ts`, impacts: [] },
    { key: "3", rule: "r", severity: "MAJOR", component: `${PROJECT}:c.ts` },
    { key: "4", rule: "r", severity: "MINOR", component: `${PROJECT}:d.ts` },
    { key: "5", rule: "r", severity: "INFO", component: `${PROJECT}:e.ts` }
  ];
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.deepEqual(
    result.issues.items.map((item) => [item.key, item.severity]),
    [
      ["1", "BLOCKER"],
      ["2", "HIGH"],
      ["3", "MEDIUM"],
      ["4", "LOW"],
      ["5", "INFO"]
    ]
  );
});

test("the highest impact wins and BLOCKER outranks HIGH", async () => {
  const issues = [
    { key: "a", component: `${PROJECT}:a.ts`, severity: "MINOR", impacts: [{ severity: "LOW" }, { severity: "HIGH" }, { severity: "MEDIUM" }] },
    { key: "b", component: `${PROJECT}:b.ts`, severity: "MINOR", impacts: [{ severity: "HIGH" }, { severity: "BLOCKER" }] }
  ];
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.deepEqual(
    result.issues.items.map((item) => [item.key, item.severity]),
    [
      ["b", "BLOCKER"],
      ["a", "HIGH"]
    ]
  );
});

test("components without a colon stay whole and a missing line is null", async () => {
  const issues = [{ key: "a", component: "loose-file.ts", impacts: [{ severity: "HIGH" }] }];
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues) });
  const item = facts(await observeSonar({ projectKey: PROJECT, fetch })).issues.items[0];
  assert.equal(item.file, "loose-file.ts");
  assert.equal(item.line, null);
  assert.equal(item.effort, null);
});

test("items sort by severity, file, then line", async () => {
  const issue = (key: string, file: string, line: number | undefined, severity: string) => ({
    key,
    component: `${PROJECT}:${file}`,
    line,
    impacts: [{ severity }]
  });
  const issues = [
    issue("m1", "a.ts", 5, "MEDIUM"),
    issue("h2", "b.ts", 1, "HIGH"),
    issue("h1", "a.ts", 9, "HIGH"),
    issue("h0", "a.ts", 2, "HIGH")
  ];
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.deepEqual(
    result.issues.items.map((item) => item.key),
    ["h0", "h1", "h2", "m1"]
  );
  assert.deepEqual(result.issues.topFiles, [
    { file: "a.ts", count: 3 },
    { file: "b.ts", count: 1 }
  ]);
});

test("a blocker impact issue is kept and sorted first", async () => {
  const issues = [
    { key: "a", rule: "r", type: "CODE_SMELL", component: `${PROJECT}:src/a.ts`, message: "m", line: 3, impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }] },
    { key: "b", rule: "r", type: "VULNERABILITY", component: `${PROJECT}:src/a.ts`, message: "m", line: 9, impacts: [{ softwareQuality: "SECURITY", severity: "BLOCKER" }] },
    { key: "c", rule: "r", type: "BUG", component: `${PROJECT}:src/a.ts`, message: "m", line: 1, impacts: [{ softwareQuality: "RELIABILITY", severity: "HIGH" }] }
  ];
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues, 3) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.deepEqual(
    result.issues.items.map((item) => item.severity),
    ["BLOCKER", "HIGH", "MEDIUM"]
  );
  assert.equal(result.issues.total, 3);
});

test("topFiles keeps the 5 largest with ties by name", async () => {
  const issues = ["g", "f", "e", "d", "c", "b", "a"].map((name) => ({
    key: name,
    component: `${PROJECT}:${name}.ts`,
    impacts: [{ severity: "HIGH" }]
  }));
  const { fetch } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch }));
  assert.deepEqual(
    result.issues.topFiles.map((entry) => entry.file),
    ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]
  );
});

test("maxIssues caps items but not the total", async () => {
  const issues = ["a", "b", "c", "d"].map((name) => ({
    key: name,
    component: `${PROJECT}:${name}.ts`,
    impacts: [{ severity: "HIGH" }]
  }));
  const { fetch, calls } = fakeFetch({ body: GATE_OK }, { body: issuesBody(issues, 40) });
  const result = facts(await observeSonar({ projectKey: PROJECT, fetch, maxIssues: 2 }));
  assert.equal(result.issues.total, 40);
  assert.equal(result.issues.shown, 2);
  assert.equal(result.issues.items.length, 2);
  assert.equal(calls[1].url.searchParams.get("ps"), "2");
});

test("maxIssues above 500 is capped at 500 in the URL", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_OK });
  await observeSonar({ projectKey: PROJECT, fetch, maxIssues: 9000 });
  assert.equal(calls[1].url.searchParams.get("ps"), "500");
});

test("baseUrl replaces the default host", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_OK });
  await observeSonar({ projectKey: PROJECT, fetch, baseUrl: "http://localhost:9000/" });
  assert.equal(calls[0].url.origin, "http://localhost:9000");
});

test("a baseUrl with 50000 trailing slashes is trimmed fast", async () => {
  const { fetch, calls } = fakeFetch({ body: GATE_OK });
  const started = performance.now();
  await observeSonar({ projectKey: PROJECT, fetch, baseUrl: "https://example.test" + "/".repeat(50000) });
  const elapsed = performance.now() - started;
  assert.ok(calls[0].url.href.startsWith("https://example.test/api/"), calls[0].url.href.slice(0, 60));
  assert.ok(elapsed < 500, `took ${elapsed} ms`);
});

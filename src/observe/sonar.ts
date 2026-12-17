import type { Available } from "./types.ts";

export type SonarSeverity = "BLOCKER" | "HIGH" | "MEDIUM" | "LOW" | "INFO";

export interface SonarIssue {
  key: string;
  rule: string;
  severity: SonarSeverity;
  type: string;
  file: string;
  line: number | null;
  message: string;
  effort: string | null;
}

export interface SonarGateCondition {
  metric: string;
  status: string;
  actual: string | null;
  threshold: string | null;
}

export interface SonarFacts {
  project: string;
  pullRequest: number | null;
  gate: { status: string; failedConditions: SonarGateCondition[] };
  issues: {
    total: number;
    shown: number;
    items: SonarIssue[];
    topFiles: { file: string; count: number }[];
  };
}

export type SonarObservation = Available<SonarFacts>;

export interface SonarOptions {
  projectKey: string;
  pullRequest?: number;
  token?: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  maxIssues?: number;
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = "https://sonarcloud.io";
const DEFAULT_MAX_ISSUES = 100;
const MAX_PAGE_SIZE = 500;
const DEFAULT_TIMEOUT_MS = 15_000;
const TOP_FILES = 5;

const SEVERITY_RANK: Record<SonarSeverity, number> = { BLOCKER: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
const OLD_SEVERITY: Record<string, SonarSeverity> = {
  BLOCKER: "BLOCKER",
  CRITICAL: "HIGH",
  MAJOR: "MEDIUM",
  MINOR: "LOW",
  INFO: "INFO"
};

type Json = Record<string, unknown>;
type Failure = { available: false; reason: string };
type Fetched = { ok: true; body: Json } | { ok: false; failure: Failure };

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isSeverity(value: unknown): value is SonarSeverity {
  return typeof value === "string" && Object.hasOwn(SEVERITY_RANK, value);
}

function issueSeverity(raw: Json): SonarSeverity {
  let best: SonarSeverity | null = null;
  if (Array.isArray(raw.impacts)) {
    for (const impact of raw.impacts) {
      if (!isRecord(impact) || !isSeverity(impact.severity)) continue;
      if (best === null || SEVERITY_RANK[impact.severity] < SEVERITY_RANK[best]) best = impact.severity;
    }
  }
  if (best !== null) return best;
  const old = asString(raw.severity);
  return (old !== null && OLD_SEVERITY[old]) || "INFO";
}

function toIssue(raw: unknown, projectKey: string): SonarIssue | null {
  if (!isRecord(raw)) return null;
  const component = asString(raw.component) ?? "";
  const prefix = `${projectKey}:`;
  let file = component;
  if (component.startsWith(prefix)) file = component.slice(prefix.length);
  else if (component.includes(":")) file = component.slice(component.indexOf(":") + 1);
  return {
    key: asString(raw.key) ?? "",
    rule: asString(raw.rule) ?? "",
    severity: issueSeverity(raw),
    type: asString(raw.type) ?? "",
    file,
    line: typeof raw.line === "number" ? raw.line : null,
    message: asString(raw.message) ?? "",
    effort: asString(raw.effort)
  };
}

function compareIssues(a: SonarIssue, b: SonarIssue): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    (a.line ?? 0) - (b.line ?? 0)
  );
}

function topFiles(items: SonarIssue[]): { file: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.file, (counts.get(item.file) ?? 0) + 1);
  return [...counts]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .slice(0, TOP_FILES);
}

function toCondition(raw: unknown): SonarGateCondition | null {
  if (!isRecord(raw)) return null;
  return {
    metric: asString(raw.metricKey) ?? "",
    status: asString(raw.status) ?? "",
    actual: asString(raw.actualValue),
    threshold: asString(raw.errorThreshold)
  };
}

function apiMessages(body: unknown): string[] {
  if (!isRecord(body) || !Array.isArray(body.errors)) return [];
  const messages: string[] = [];
  for (const error of body.errors) {
    const msg = isRecord(error) ? asString(error.msg) : null;
    if (msg !== null) messages.push(msg);
  }
  return messages;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function failureForStatus(status: number, text: string, options: SonarOptions): Failure {
  const messages = apiMessages(parseJson(text));
  const missing = messages.find((msg) => /not found/i.test(msg));
  if (status === 404 || missing !== undefined) {
    const detail = missing ?? messages[0];
    const pr = options.pullRequest;
    const target =
      pr !== undefined && detail !== undefined && /pull request/i.test(detail)
        ? `pull request ${pr} for project ${options.projectKey}`
        : `project ${options.projectKey}`;
    return {
      available: false,
      reason: `SonarCloud has no ${target} yet${detail === undefined ? "" : ` (${detail})`}`
    };
  }
  if (status === 401 || status === 403) {
    return { available: false, reason: `SonarCloud refused the request (HTTP ${status}), check SONAR_TOKEN` };
  }
  return { available: false, reason: `SonarCloud answered HTTP ${status}` };
}

function scrub(reason: string, token: string | undefined): string {
  return token === undefined || token === "" ? reason : reason.split(token).join("[redacted]");
}

async function getJson(url: string, options: SonarOptions): Promise<Fetched> {
  const doFetch = options.fetch ?? fetch;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.token !== undefined && options.token !== "") headers.Authorization = `Bearer ${options.token}`;
  const unexpected: Fetched = {
    ok: false,
    failure: { available: false, reason: "SonarCloud sent an answer in an unexpected shape" }
  };
  let status: number;
  let text: string;
  try {
    const response = await doFetch(url, {
      headers,
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      failure: { available: false, reason: scrub(`SonarCloud was not reachable: ${message}`, options.token) }
    };
  }
  if (status < 200 || status > 299) return { ok: false, failure: failureForStatus(status, text, options) };
  const body = parseJson(text);
  return isRecord(body) ? { ok: true, body } : unexpected;
}

export async function observeSonar(options: SonarOptions): Promise<SonarObservation> {
  try {
    let baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
    const requested = Math.floor(options.maxIssues ?? DEFAULT_MAX_ISSUES);
    const maxIssues = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.isFinite(requested) ? requested : DEFAULT_MAX_ISSUES));
    const unexpected: Failure = { available: false, reason: "SonarCloud sent an answer in an unexpected shape" };

    const gateParams = new URLSearchParams({ projectKey: options.projectKey });
    if (options.pullRequest !== undefined) gateParams.set("pullRequest", String(options.pullRequest));
    const gate = await getJson(`${baseUrl}/api/qualitygates/project_status?${gateParams}`, options);
    if (!gate.ok) return gate.failure;
    const projectStatus = gate.body.projectStatus;
    if (!isRecord(projectStatus)) return unexpected;
    const gateStatus = asString(projectStatus.status);
    if (gateStatus === null) return unexpected;
    const failedConditions: SonarGateCondition[] = [];
    if (Array.isArray(projectStatus.conditions)) {
      for (const raw of projectStatus.conditions) {
        const condition = toCondition(raw);
        if (condition !== null && condition.status === "ERROR") failedConditions.push(condition);
      }
    }

    const issueParams = new URLSearchParams({
      componentKeys: options.projectKey,
      resolved: "false",
      ps: String(maxIssues),
      impactSeverities: "BLOCKER,HIGH,MEDIUM"
    });
    if (options.pullRequest !== undefined) issueParams.set("pullRequest", String(options.pullRequest));
    const found = await getJson(`${baseUrl}/api/issues/search?${issueParams}`, options);
    if (!found.ok) return found.failure;
    if (!Array.isArray(found.body.issues)) return unexpected;

    const all: SonarIssue[] = [];
    for (const raw of found.body.issues) {
      const issue = toIssue(raw, options.projectKey);
      if (issue !== null) all.push(issue);
    }
    const items = all.sort(compareIssues).slice(0, maxIssues);
    const total = typeof found.body.total === "number" ? found.body.total : all.length;
    return {
      available: true,
      project: options.projectKey,
      pullRequest: options.pullRequest ?? null,
      gate: { status: gateStatus, failedConditions },
      issues: { total, shown: items.length, items, topFiles: topFiles(items) }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { available: false, reason: scrub(`SonarCloud was not reachable: ${message}`, options.token) };
  }
}

import { homedir } from "node:os";

export const SECRET_ENV_NAMES = [
  "NP_ANTHROPIC_API_KEY",
  "ANTHROPIC_API_KEY",
  "SONAR_TOKEN",
  "TIRION_VORTEX_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN"
] as const;

export interface Scrubber {
  text(input: string): string;
  json(value: unknown): string;
}

export interface ScrubberOptions {
  env?: Record<string, string | undefined>;
  home?: string;
}

const MASK = "[secret]";
const HOME_MASK = "~";
const MIN_SECRET_LENGTH = 6;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;

// Secret values are read once here; later env changes do not affect the scrubber.
export function createScrubber(options: ScrubberOptions = {}): Scrubber {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const needles = secretNeedles(env);

  const scrub = (input: string): string => {
    let out = input;
    for (const needle of needles) out = out.split(needle).join(MASK);
    if (home !== "") out = out.split(home).join(HOME_MASK);
    return out;
  };

  return {
    text: scrub,
    json: (value) => scrub(JSON.stringify(value) ?? "")
  };
}

// Longest needles first, so a secret containing a shorter one is fully masked.
function secretNeedles(env: Record<string, string | undefined>): string[] {
  const needles = new Set<string>();
  for (const name of SECRET_ENV_NAMES) {
    const value = env[name];
    if (value === undefined || value.length < MIN_SECRET_LENGTH) continue;
    if (GIT_SHA_PATTERN.test(value)) continue;
    needles.add(value);
    needles.add(JSON.stringify(value).slice(1, -1));
  }
  return [...needles].sort((a, b) => b.length - a.length);
}

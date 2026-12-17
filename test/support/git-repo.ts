// Points git at an empty global config so the user's signing and hooks never apply in tests.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = "Night Porter Test";
process.env.GIT_AUTHOR_EMAIL = "night-porter-test@example.invalid";
process.env.GIT_COMMITTER_NAME = "Night Porter Test";
process.env.GIT_COMMITTER_EMAIL = "night-porter-test@example.invalid";

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FIXTURE_IDENTITY = ["-c", "user.name=Night Porter Test", "-c", "user.email=night-porter-test@example.invalid"];

export function gitIn(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
}

export interface CloneFixture {
  npHome: string;
  cloneDir: string;
  originDir: string;
  baseSha: string;
}

const PACKAGE_JSON = {
  name: "spool",
  dependencies: { next: "16.4.6", gsap: "^3.15.0" },
  devDependencies: { "eslint-config-next": "16.4.6", "@types/react": "^19" }
};

export const DEFAULT_FILES: Record<string, string> = {
  "README.md": "# Spool\n\n| Route | What it does |\n| --- | --- |\n| `/` | Home |\n| `/board` | The board |\n",
  "package.json": `${JSON.stringify(PACKAGE_JSON, null, 2)}\n`,
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "src/app/page.tsx": "export default function Page() { return null; }\n",
  "src/app/board/page.tsx": "export default function Board() { return null; }\n",
  "src/app/board/plan/page.tsx": "export default function Plan() { return null; }\n",
  "src/lib/a.ts": "export const a = 1;\n",
  ".gitignore": "node_modules/\n.next/\n"
};

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

export function makeCloneFixture(npHome: string, files: Record<string, string> = DEFAULT_FILES): CloneFixture {
  const originDir = join(npHome, "origin.git");
  const seedDir = join(npHome, "seed");
  const cloneDir = join(npHome, "spool");
  mkdirSync(originDir, { recursive: true });
  gitIn(originDir, "init", "--bare", "-b", "main");
  mkdirSync(seedDir, { recursive: true });
  gitIn(seedDir, "init", "-b", "main");
  writeFiles(seedDir, files);
  gitIn(seedDir, "add", "-A");
  gitIn(seedDir, ...FIXTURE_IDENTITY, "-c", "commit.gpgsign=false", "commit", "-m", "Seed");
  gitIn(seedDir, "remote", "add", "origin", originDir);
  gitIn(seedDir, "push", "origin", "main");
  gitIn(npHome, "clone", originDir, cloneDir);
  return { npHome, cloneDir, originDir, baseSha: gitIn(cloneDir, "rev-parse", "HEAD").trim() };
}

export function commitFile(cloneDir: string, path: string, text: string, message: string): string {
  writeFiles(cloneDir, { [path]: text });
  gitIn(cloneDir, "add", "-A");
  gitIn(cloneDir, ...FIXTURE_IDENTITY, "-c", "commit.gpgsign=false", "commit", "-m", message);
  return gitIn(cloneDir, "rev-parse", "HEAD").trim();
}

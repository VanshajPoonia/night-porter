# Spike results

Run on Thu 17 Dec 2026 after 00:01 IST. Tirion 0.4.0.980, Omega `@future-agi/omega-core` 1.4.2 (first run on 1.4.0, rerun on 1.4.2, see S1), Node 26.11.1 locally, pnpm 11.1.2. I also ran the test suite once with the Node that `pnpm dlx node@24` fetched here, which printed `v24.24.0`: 71 tests, 0 failures. CI ran green on `ec967c2` (run 49882625776), with the SonarQube step skipped at that time.

## S2: Tirion headless

Settings file: `config/tirion-night.toml`. It carries the Anthropic provider profile (env var name only), the `np-haiku` model profile, `[roles] build = "np-haiku"`, a `$0.50` session cap, telemetry, traces and feedback uploads off, computer use and both browser settings off, and the deny rules for `git push`, `git commit`, `git reset`, `gh`, `curl` and `.env*` reads and searches (root and nested).

Commands, in order:

```
TIRION_SETTINGS_PATH=<repo>/config/tirion-night.toml tirion config validate --strict
  config OK, no unknown fields, out of range values or load warnings (exit 0)

TIRION_SETTINGS_PATH=<repo>/config/tirion-night.toml tirion permissions check shell -- git push origin HEAD
  decision deny, reason: matched User deny rule `Bash(git push *)` (exit 0)

tirion vortex status; echo $?
  Status disabled, Vortex is off in the settings for this folder
  next: set it up with `tirion vortex setup --server <URL> --project <KEY>`
  exit 1

git -C ~/nightshift-work/spool switch -c spike/s2
echo "Add one sentence to README.md under Run it saying tests need Node 24." | \
  TIRION_SETTINGS_PATH=<repo>/config/tirion-night.toml scripts/tirion-np.sh --prompt "Do the task below." \
  --cd ~/nightshift-work/spool --format result-json --access workspace \
  --prompt-permission-mode fail-on-ask --timeout 600 > ~/nightshift-work/state/spike/s2.json
```

Outcome: exit 0, no permission card.

| field | value |
| --- | --- |
| `exit_code` | 0 |
| `exit_classification` | `success` |
| `outcome` | `{"status": "completed"}` |
| `session_id` | `sess_2330d6c507f975a2` |
| `provider`, `effective_model` | `anthropic`, `claude-haiku-5-5` (the night settings worked) |
| `tools` | 2 calls (`read_slice`, `apply_patch`), 0 errors, 0 denials |
| `permissions` | mode `fail-on-ask`, 0 auto approved, 0 denied |
| `vortex` | there is no `vortex` key in the result, because Vortex is not connected |
| `sandbox_degraded` | `false` |
| run time | 7 s |
| cost | $0.003618 (62,794 input, 569 output, 39,239 cached) |

Shapes worth knowing:

- Top level keys: `schema_version`, `session_id`, `outcome`, `exit_code`, `exit_classification`, `turn_ids`, `final_text`, `stop_reason`, `tools`, `permissions`, `usage`, `provider`, `configured_model`, `effective_model`, `memory_extraction_route`, `model_steps`, `sandbox_degraded`, `approval_bypass`. There is no `error` key and no `vortex` key on a success.
- There is no single cost field. The cost is `usage.session.estimated_usd_micros` (an integer, millionths of a dollar). `usage.session.usd_origin` was `local_estimate`. `usage.session` also has `input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `reasoning_output_tokens`, `priced_provider_calls` and a `provider_requests` array with one entry per model call. `usage.turn` has the same totals.
- `usage.pricing_status` is a list. Its `pricing.estimate_only` and `accounting_unavailable` flags tell you whether the number is trustworthy. `src/ledger.ts` treats a missing `usage.session` as an unknown cost.
- stderr carries the session id on its first line (`tirion: session sess_...`), one `tool:` line per call and a last line with time, tool count, model, tokens and cost.
- Two of the later build runs (T04 and T05) printed `tirion: Waiting for the memory pass to end` before they exited. They still exited 0 within the timeout.

`pgrep -fl tirion` after the run printed nothing (exit 1). No background service stayed up.

Differences from the plan:

- The deny rule for `.env` reads uses `Read(.env*)` and `Search(.env*)` plus the nested `**/.env*` forms. The plan only had `Read(**/.env*)`. Tirion's own docs say `Read` does not cover search.
- The plan said `permissions check` would be run "with the night settings". There is no `--settings` flag, so the check needs `TIRION_SETTINGS_PATH`. With the user settings file the same check says `ask`, so the night file is what makes it deny.
- `TIRION_SETTINGS_PATH` replaces the whole user file, so the night file repeats the provider and model profile. The key stays in `~/.config/night-porter/env`, loaded only by `scripts/tirion-np.sh`.
- Vortex is off. Plan section 11 says to fall back to Tirion without Vortex plus SonarQube on the PR if it cannot be used. Nothing blocks yet because the SonarQube token does not exist.

The result is saved unchanged as `test/fixtures/tirion-result.json`. `src/ledger.ts` reads it in `test/ledger.test.ts`.

Cleanup: the Spool clone went back to `main` with a clean tree and the `spike/s2` branch was deleted. Nothing was pushed.

## S1: Omega checkpoint and resume

Written by Tirion (task T01, np-sonnet, session `sess_dc769323430494c4`, $0.1836). Files: `test/support/spike-workflow.ts` and `test/spike-resume.test.ts`.

```
pnpm typecheck
pnpm test
  ✔ a SIGKILLed run resumes from its checkpoint and re-runs only the in-flight step
  ✔ @future-agi/omega-core exports the 18 names the spike relies on
  pass 2, fail 0
```

What the test does: a child process runs a 3 step tool workflow (`step_1`, `step_2`, `step_3`) with a saver on `workflow.checkpointed` that writes `checkpoint.json.tmp` and renames it. `step_2` never returns. The parent waits for the effect line of `step_2`, sends SIGKILL, loads the checkpoint and calls `runner.resume(workflow, { input }, { checkpoint })`.

Outcome:

- The child died with `{ code: null, signal: "SIGKILL" }`. The saved checkpoint had `completedNodeIds` `["input", "step_1"]` and no `.tmp` file left.
- The resumed run had status `succeeded`.
- Effect counts in `effects.jsonl`: `step_1` 1, `step_2` 2, `step_3` 1. So finished steps do not run again, and the step that was in flight runs again, as the Omega docs say.
- All 18 plan exports exist at runtime in 1.4.0 and 1.4.2 as functions or classes: `AgentWorkflowRunner`, `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry`, `defineWorkflow`, `inputStep`, `toolStep`, `agentStep`, `outputStep`, `tool`, `createProviderFromModel`, `SubagentSupervisor`, `createShellSubagentProfile`, `LocalSandbox`, `FileSubagentSessionStore`, `createSpendBudgetLedger`, `createSpendBudgetedModelProvider`, `runAgent`.

Differences from the plan and cookbook 39:

- The package is `@future-agi/omega-core`, the testing helpers are at `@future-agi/omega-core/testing`.
- A workflow of tool steps only needs an empty `ProviderRegistry`. No scripted model is needed. `scriptedModel` and `functionModel` exist for agent steps.
- Omega prints a warning on resume: `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT: tool calls re-run on resume: no durable tool journal`. This is the in flight step running again. It confirms plan 3.3: every job step must be idempotent (look for the `Nightshift-Job` trailer first). A durable tool journal would be an alternative to look at later.
- The saver on `workflow.checkpointed` is synchronous in our code, and the runner waited for it. The checkpoint was on disk before the kill in every run I made.
- A resume is a new workflow run with a new id.

Rerun on 1.4.2 (hand work, Thu 17 Dec): Omega 1.4.2 came out on 16 Dec 15:39Z and the user approved the move from 1.4.0. `pnpm add -E @future-agi/omega-core@1.4.2` pins it, and the lockfile now holds `@future-agi/omega-core@1.4.2` with `@future-agi/omega-memory@1.4.2`. `pnpm typecheck` exits 0. `test/spike-resume.test.ts` passes again (2 tests: the SIGKILL resume and the 18 exports) and the full suite is 71 tests, 0 failures. The `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` warning is unchanged.

## S3: Omega on the Anthropic key

Written by Tirion (task T02, np-sonnet, session `sess_6fcf9eedd8a70ddf`, $0.1657). File: `scripts/spike-s3.ts`. Tirion did not run it.

```
sh -c 'set -a; . "$HOME/.config/night-porter/env"; set +a; exec node scripts/spike-s3.ts'
reply: Hello from the night porter, wishing you a calm and quiet evening.
usage: {"inputTokens":29,"outputTokens":25,"totalTokens":54,"costUsd":0.0000154}
ledger: input=29 output=25 total=54 usd=0.0000154
exit 0
```

Outcome: one real call on `anthropic:claude-haiku-5-5`, cost $0.0000154. The key was handed over with the `apiKey` option of `createProviderFromModel`, so `ANTHROPIC_API_KEY` was never set.

Shapes and differences:

- The provider id is the full spec, `anthropic:claude-haiku-5-5`.
- `knownModelPrice("anthropic:claude-haiku-5-5")` returns `undefined` in 1.4.0 and still in 1.4.2. A hard budget with `maxRunUsd` needs a `priceTable` entry for the provider id. The script adds `inputPerMillionUsd: 0.10` and `outputPerMillionUsd: 0.50`, the same list price Tirion used for the S2 estimate.
- `providerDefaults: false` was accepted.
- `result.usage` is `{ inputTokens, outputTokens, totalTokens, costUsd }`. `ledger.snapshot()` is `{ inputTokens, outputTokens, totalTokens, usd }` and agreed with it.
- The model string `claude-haiku-5-5` with a dash is what the Anthropic API takes. The OpenRouter style `anthropic/claude-haiku-5.5` from the plan does not apply.

## Thursday exit check

Run on Thu 17 Dec 2026 (a second time after the checkpoint scrub fix) against the dedicated Spool clone (`~/nightshift-work/spool`, main at `6ccc84c`). Both commands ran through `sh -c 'set -a; . ~/.config/night-porter/env; set +a; exec node src/cli.ts ...'` so the Anthropic key was in that one process. No model call was made and nothing was pushed. Afterwards the clone was still on main at `6ccc84c` with a clean tree.

### `node src/cli.ts doctor` (exit 0)

```
ok    node: v26.11.1
ok    pnpm: 11.1.2
ok    gh auth: logged in
ok    tirion: tirion 0.4.0.980+ed94bc524628
todo  vortex: not connected: Vortex is off in the settings for this folder
ok    anthropic key: NP_ANTHROPIC_API_KEY is set
ok    sonarcloud: SonarCloud UP
ok    clone: main at 6ccc84c, clean
doctor: 7 ok, 1 todo, 0 fail
```

Vortex shows `todo` because it is off today (see S2). `gh auth` prints only `logged in`, never the account name. In the pasted dry run output the home path was replaced with `~` and the process id with `PID`. The saved `round-01/checkpoint.json` holds no home path (a recursive grep for the home folder prefix on the night's state folder finds nothing), because the observe step's result is scrubbed before Omega saves it.

### `node src/cli.ts round --night 2026-12-17-dry --dry-run` (exit 0, 5.8 s)

```
(node:PID) [OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT] Warning: tool calls re-run on resume: no durable tool journal. Set up a tool journal, or move effects after the last workflowInterrupt() call; see https://docs.futureagi.com/docs/omega/orchestration/workflows-execution#pause-inside-a-tool-step
(Use `node --trace-warnings ...` to show where the warning was created)
Night 2026-12-17-dry round 1 (2026-12-16T20:07:32.977Z)
DEPENDENCIES
safe bumps: gsap 3.15.0 to 3.15.1, lucide-react 1.55.0 to 1.92.0, eslint-config-next 16.4.6 to 16.5.2 (group next), next 16.4.6 to 16.5.2 (group next), playwright-core 1.64.0 to 1.66.0, @types/react 19.3.0 to 19.3.4 (group react), react 19.3.0 to 19.3.1 (group react), react-dom 19.3.0 to 19.3.1 (group react)
held for a person: @types/node 20.19.43 to 26.6.12 (major), @types/three 0.180.0 to 0.187.0 (0.x minor), eslint 9.39.5 to 10.17.0 (major), three 0.180.0 to 0.187.0 (0.x minor), typescript 5.9.3 to 7.0.2 (major)
DOCS DRIFT
README route table is missing: /board/plan, /board/programs/gsoc, /v/[variant]
README routes not in source: none
README commands that match no script: none
SONARQUBE (main)
gate NONE, 28 issues at medium or high impact, top files: src/lib/programs.ts (3), src/components/landing/Inbound.tsx (2), src/components/landing/Phone.tsx (2), src/components/landing/scroll.ts (2), src/lib/feeds.ts (2)
SONARQUBE (night PR)
no night PR yet
PR CHECKS
no open PR for nightshift/2026-12-17-dry yet
FLAKE WATCH
0 flaky in 96 test runs (3 runs of 32 tests)
observations: ~/nightshift-work/state/2026-12-17-dry/observations-01.json
dry run: publish skipped
```

What it shows:
- Held majors: `typescript` 5.9.3 to 7.0.2, `eslint` 9.39.5 to 10.17.0, `@types/node` 20 to 26, and `three` with `@types/three` (0.x minor).
- Safe bumps: `next` and `eslint-config-next` together, `react`, `react-dom` and `@types/react` together, plus `gsap`, `lucide-react` and `playwright-core`.
- Docs drift: `/board/plan` is missing from the README route table, as the plan said. The same check also found `/board/programs/gsoc` and `/v/[variant]`.
- SonarCloud: the Spool project exists and has 28 issues at medium or high impact. The quality gate on Spool main answers `NONE`, which means no gate result has been computed there yet.
- There is no night PR yet, so the PR checks and the PR scan say so and do not fail.
- Flake watch: 0 flaky in 96 test runs. Nothing was planted.
- The run wrote `observations-01.json`, a `round-01/checkpoint.json` with phase `finished` and a `run.log` into `~/nightshift-work/state/2026-12-17-dry/`, and it stopped at the line `dry run: publish skipped`.

Plan differences found on the way:
- `observe` does not fetch `origin/main` yet. The clone is read as it stands. The job code that resets and fetches comes later.
- `pnpm outdated --json` lists only direct dependencies and gives no in range version, so a package whose newest release is a major (typescript, eslint, `@types/node`) is held with no smaller safe bump offered.
- SonarCloud answers an unknown project with HTTP 200 and no issues on the issues call. Only the gate call returns 404, so `observeSonar` asks the gate first.
- `tirion vortex status` prints a different layout now than in the fact sheet. It writes the useful line to stderr, so `doctor` reads both streams.

## Spend today

See the total in `docs/build-log.md` (Tirion sessions) plus S3 at $0.0000154.

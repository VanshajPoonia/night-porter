# Night Porter

Night Porter looks after a repository overnight. A small team of Omega agents plans the upkeep, Tirion makes each code change, and everything lands on one draft pull request per night where SonarQube sets the gate. Nothing is ever pushed to main. In the morning a one page report says what got done, what failed and why.

Built for the Night Shift hackathon (17 to 23 December 2026). The target repository is [Spool](https://github.com/VanshajPoonia/spool).

## Proof, in one place

| What | Where |
| --- | --- |
| The qualifying run, 6h30m unattended | [runs/2026-12-22/run.log](runs/2026-12-22/run.log) and its [morning report](runs/2026-12-22/report.md) |
| Its draft pull request on Spool | [pull request #2](https://github.com/VanshajPoonia/spool/pull/2) |
| The first run, which did not qualify | [runs/2026-12-18](runs/2026-12-18/report.md) and [pull request #1](https://github.com/VanshajPoonia/spool/pull/1) |
| SonarQube Cloud project, default Sonar way gate | [VanshajPoonia_night-porter](https://sonarcloud.io/project/overview?id=VanshajPoonia_night-porter) |
| Every Tirion build session | [docs/build-log.md](docs/build-log.md) and the specs in [docs/tasks](docs/tasks) |
| The pull the plug test | [scripts/plug-test.sh](scripts/plug-test.sh) and its [run log](runs/2026-12-23-dry/run.log) |
| Demo video (2:49, AI narrated) | [youtu.be/Du9hNDSAoOs](https://youtu.be/Du9hNDSAoOs) |

## What it does

One process per night starts with `node src/cli.ts launch --night <id> --hours 7`. It runs a round about every 15 minutes. Each round is an Omega workflow that saves a checkpoint after every step:

```
observe -> plan -> job_1 -> job_2 -> job_3 -> inspect -> publish -> record
  code    Foreman   code     code     code    Inspector   code      code
                    (each job may call Tirion)
```

At the end of the shift a second workflow writes the report: `facts -> write (Clerk) -> deliver`.

- **observe** is plain code. It reads `pnpm outdated`, the README against the real routes and scripts, SonarQube issues and the gate, the night PR's checks, and runs the tests several times for a flaky test watch.
- **Foreman** (Omega agent) picks up to three jobs: `dep-bump`, `sonar-fix`, `docs-drift` or `pr-repair`. Code checks its JSON against a schema and falls back to a fixed order if the answer is invalid.
- **A job** resets the work clone, runs Tirion when code has to be written, runs lint, typecheck, test and build, checks the diff limits and commits with a `Nightshift-Job: <id>` trailer. A red check drops the job.
- **Inspector** (Omega agent) can only drop a job. It never overrides a red check.
- **publish** pushes `nightshift/<night>` and opens or updates one draft pull request, at most 3 pushes a night.
- **Clerk** (Omega agent) writes the prose of the morning report. Every number comes from `facts.json`, and a guard drops any sentence the facts contradict.

## How the three tools fit together

- **Tirion** writes every change. Jobs run it headless with a cost cap and a deny rule on `git push`. It is also the main tool that built Night Porter itself.
- **Omega** runs the agents and the checkpoints. Resume after a crash comes from Omega's checkpoint resume. Night Porter adds idempotent jobs: a finished job is found by its commit trailer and skipped.
- **SonarQube Cloud** is the gate. CI scans Night Porter with a secretless scan, and the night PR on Spool is read back through the SonarCloud API. The quality gate is the default Sonar way gate and was never changed.

Vortex is not connected. The Tirion team said it is not available on the free plan for this event, so the build log says so in its Vortex column.

## Safety rules

- Writes go to `nightshift/<date>` branches on Spool only, through a fixed refspec and an allowlist guard. Never main, never another repo.
- A pull request is always a draft. A person merges.
- Spend caps in code: $2.00 a night, $0.50 a Tirion session.
- Secret values and the home path are masked in everything written to `runs/`.
- One shift per machine, with a lock. A stale lock from a killed shift is taken over and logged.
- `doctor` checks power and the lid before a night. A closed lid on battery forces sleep, which is what ruined the first run.

## The nights

| Night | Result |
| --- | --- |
| 18 Dec | 26 jobs committed, 9 pushed to PR #1. The Mac lost AC power with the lid closed and slept for 3h18m, so the log has a gap over 25 minutes and does not qualify. The report says so. |
| 22 Dec | 01:57 to 08:27, 19 rounds, 26 jobs committed, none failed. 9 are on draft PR #2 and 17 wait on the local branch because the push cap of 3 was reached in round 3. `verify-log`: span 6h30m, longest gap 10 minutes, verdict ok. Spend $0.08 on Claude Haiku 5.5. Spool main was the same commit before and after the run. A person reviewed the pull request later and, on 23 Dec, picked commits from it onto Spool main (7ce05c9), leaving some out on purpose. |

Check any run log with `node src/cli.ts verify-log runs/<night>/run.log`. It needs a 6 hour span and no gap over 25 minutes.

## Pull the plug

`bash scripts/plug-test.sh` runs a dry night (nothing is pushed), kills the whole process group with `kill -9` while job 2 is running, starts the same round again and prints the proof: the `resuming round 1 from checkpoint: done [... job_1], next [job_2]` line, job 2 running again, the round carrying on, and each `Nightshift-Job` trailer once in the git log. It prints `plug test ok` and exits 0 only when job 1 was not redone. Judges can run it with the keys in `~/.config/night-porter/env` and a clone of Spool in `~/nightshift-work/spool`.

## Run it yourself

These checks need no keys and take about 30 seconds:

```bash
git clone https://github.com/VanshajPoonia/night-porter && cd night-porter
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test
node src/cli.ts verify-log runs/2026-12-22/run.log   # verdict: ok, span 6h30m
node src/cli.ts verify-log runs/2026-12-18/run.log   # verdict: not ok, the 3h18m gap
```

The pull the plug test runs a real dry night against a clone of Spool. It needs Node 24 or newer, pnpm 11, git, the `gh` CLI signed in, Tirion 0.4 at `~/.local/bin/tirion` (or set `NP_TIRION_BIN`) and an Anthropic API key. It pushes nothing and costs a few cents on Claude Haiku 5.5.

```bash
mkdir -p ~/.config/night-porter ~/nightshift-work
printf 'NP_ANTHROPIC_API_KEY=<your key>\n' > ~/.config/night-porter/env && chmod 600 ~/.config/night-porter/env
git clone https://github.com/VanshajPoonia/spool ~/nightshift-work/spool
(cd ~/nightshift-work/spool && pnpm install --frozen-lockfile)
bash scripts/plug-test.sh        # the night id defaults to <today>-dry
```

You should see `plug pulled during job_2`, `survivors in the group: 0`, the resume line `resuming round 1 from checkpoint: done [input, observe, plan, vet, job_1], next [job_2]`, each job once in the git log, and `plug test ok`. It takes 2 to 3 minutes. The log is written to `runs/<night>/run.log`. To run it again, give it a new id such as `bash scripts/plug-test.sh 2026-12-30-dry`.

To use your own repo, edit `config/target.json` (repo, SonarQube project key, checks) and clone that repo to `~/nightshift-work/spool` instead. `node src/cli.ts doctor` checks the tools, keys, clone, power and lid. It fails on battery or with a closed lid on purpose, and the plug test does not need it.

## Commands

```bash
node src/cli.ts doctor                           # tools, keys, clone, power, lid
node src/cli.ts round --night <id> --dry-run     # observe only, publishes nothing
node src/cli.ts round --night <id>               # one full round (a -dry night never publishes)
node src/cli.ts launch --night <id> --hours 7    # the shift in the background, kept awake
node src/cli.ts verify-log runs/<id>/run.log     # the 6 hour check
node src/cli.ts report --night <id>              # rebuild the morning report
```

Keys are passed to one process only, from `scripts/np.sh` and `scripts/tirion-np.sh`. They are never exported in a shell profile.

## How to run the tests

You need Node 24 or newer and pnpm 11.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test        # node:test, no model calls and no network
pnpm test:cov    # the same with coverage, writes coverage/lcov.info
```

Tests use scripted stand ins for models and for Tirion. Nothing in `test/` spends money.

## Built with

**Tirion is the main build tool.** Every source and test file in `src/` and `test/` was written by a Tirion session, one session per task, apart from the hand edits listed below. The task specs are in [docs/tasks](docs/tasks) and every session is logged in [docs/build-log.md](docs/build-log.md) with its model, session id, outcome and cost. Tirion ran Claude Sonnet 5.5 for the core modules and Claude Haiku 5.5 for small tasks. The whole build cost about $10 by Tirion's own estimate, on an Anthropic API credit.

**Other AI tools used.**

- **Claude Code** wrote the task specs, read each diff before it was committed, ran the checks and made the hand fixes below. It did not write the observer, CLI or engine modules.
- **Claude Opus 5.5**, called through the Anthropic API, drafted the specs for report v2 (T52 to T60), and reviewed that code before it was committed.

The files in `test/fixtures/` are not written by a model. `tirion-result.json` is the unedited result JSON of the first Tirion headless run. The others are real outputs saved by hand: `pnpm outdated --json` and the `pnpm test` output from the Spool clone, an excerpt of Spool's README, its package.json and its page paths, the output of a throwaway test suite with one failing test, and four SonarCloud API answers.

Made by hand:

- `package.json`, `pnpm-lock.yaml` (from pnpm), `tsconfig.json`, `.nvmrc`, `.gitignore`, `LICENSE` and this README.
- `config/tirion-night.toml`, written after reading the Tirion settings docs.
- `scripts/tirion-np.sh` and `scripts/np.sh`, short wrappers that load the key file into one process.
- Fixes after the first Tirion builds: `scripts/` added to the `tsconfig.json` include list, `mkdir -p coverage` added to `test:cov`, and a wrong hash line in `docs/tasks/T05.md`.
- Four fixes after the rehearsal night, each with a test that failed first: Omega's spend budget cut the Clerk's JSON at 1024 output tokens (now 4096), a hand run of `report` now writes to `state/<night>/report/` so it cannot add a late line to the public run log, `launch` checks the id and hours before it spawns, and "handover started" was logged twice.
- Two fixes the pull the plug test found, each with a test that failed first: after a kill, the restart ran a frozen `pnpm install` on a half edited clone, so `prepareNightBranch` now puts the night branch back to its journaled tip first. The script also wanted a `job_1 already done` line that Omega never writes, because it skips finished steps, so its check now reads the resume line instead.
- The move from Omega 1.4.0 to 1.4.2, the real sample fixtures, and the headers of `docs/build-log.md` and the text of `docs/spikes.md`.
- Small fixes after review, for example `doctor` reading the real `tirion vortex status` text.

## License

Apache-2.0. See [LICENSE](LICENSE).

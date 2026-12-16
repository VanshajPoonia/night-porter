# Night Porter

Night Porter looks after a repository overnight. A small team of Omega agents plans the upkeep, Tirion makes each code change with SonarQube checking it, and everything lands on one draft pull request per night. Nothing is ever pushed to main. In the morning a one page report says what got done, what failed and why.

Built for the Night Shift hackathon (17 to 23 December 2026). The target repository is [Spool](https://github.com/VanshajPoonia/spool).

## What is built so far

Day 1 of the hackathon. The base is in place and the first parts of the engine exist:

- `src/config.ts` and `config/target.json`: the target repo, limits and every path Night Porter uses.
- `src/exec.ts`: runs commands with no shell and a timeout. Tests swap in a fake.
- `src/scrub.ts`: masks secret values and the home path in anything written to disk.
- `src/lock.ts`: one shift per machine, with stale lock takeover.
- `src/runlog.ts`: the timestamped run log and the events file.
- `src/checkpoint.ts`: saves each Omega checkpoint atomically and finds the one to resume.
- `src/ledger.ts`: the night's spend, saved to disk, with a hard cap.
- `config/tirion-night.toml`: the Tirion settings for night jobs (cost cap, deny rules, no secrets).
- `.github/workflows/ci.yml` and `sonar-project.properties`: CI and the SonarQube scan, which is secretless (the job's OIDC token, no stored token).

Three spikes are written up in [docs/spikes.md](docs/spikes.md): Tirion running headless, Omega resuming a killed workflow, and Omega calling a model inside a spend budget.

- `src/observe/`: the five observers. `deps.ts` sorts `pnpm outdated` into safe bumps and held majors, `docsDrift.ts` compares the README with the routes and scripts, `flaky.ts` counts passes and failures per test over repeated runs, `sonar.ts` reads the SonarCloud gate and issues, `prChecks.ts` reads the night PR's checks. `index.ts` runs them and writes `observations-NN.json` plus a short brief for the Foreman.
- `src/doctor.ts`, `src/round.ts` and `src/cli.ts`: `node src/cli.ts doctor` checks the tools, keys and the clone. `node src/cli.ts round --night <id> --dry-run` runs the observe step as an Omega workflow with checkpoints and publishes nothing. The other commands print "not built yet".

Not built yet: the Foreman, Inspector and Clerk agents, the jobs that call Tirion, publishing and the morning report.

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

**Tirion is the main build tool.** Every source and test file in `src/` and `test/` was written by a Tirion session, one session per task. The exceptions are the files in `test/fixtures/`. `tirion-result.json` is the unedited result JSON of the S2 Tirion run (session `sess_2330d6c507f975a2`) and held no key or home path. The others are real outputs saved by hand before the task that uses them: `pnpm outdated --json` and the test output from the Spool clone, Spool's README, package.json and page paths, and three SonarCloud API answers (one assignee field removed). The task specs are in [docs/tasks](docs/tasks) and every session is logged in [docs/build-log.md](docs/build-log.md) with its model, session id, outcome and cost. Tirion ran Claude Sonnet 5.5 for the core modules (lock, checkpoint, ledger) and Claude Haiku 5.5 for the small ones.

**Claude Code** is the other AI tool. It wrote the task specs, read each diff before it was committed and ran the checks. It did not write the source files.

Made by hand:

- `package.json`, `pnpm-lock.yaml` (from pnpm), `tsconfig.json`, `.nvmrc`, `.gitignore`, `LICENSE` and this README.
- `config/tirion-night.toml`, written after reading the Tirion settings docs.
- `scripts/tirion-np.sh`, a five line wrapper that loads the key file into the one Tirion process.
- The two small hand fixes in the build log: `scripts/` added to the `tsconfig.json` include list, and `mkdir -p coverage` added to `test:cov` because Node does not create the folder. The wrong 40 hex line in `docs/tasks/T05.md` was also corrected by hand.
- The headers of `docs/build-log.md` and the text of `docs/spikes.md`.
- The move from Omega 1.4.0 to 1.4.2 (`pnpm add -E`, then the S1 rerun and the notes).
- The real sample fixtures in `test/fixtures/` (see above) and the Spool clone's `pnpm install` that made them.
- Two small fixes after review: a period before the no results sentence in `summarizeFlaky`, and `doctor` reading the real `tirion vortex status` text.

Vortex is not connected yet, so the build log says so in its Vortex column.

## License

Apache-2.0. See [LICENSE](LICENSE).

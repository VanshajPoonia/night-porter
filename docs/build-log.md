# Build log

Every source file in `src/` and `test/` was written by a Tirion session unless the last column says otherwise. Task specs are in `docs/tasks/`. Cost is Tirion's own estimate from `usage.session.estimated_usd_micros`. Vortex is not connected yet.

| date | task | model | session id | outcome | cost | Vortex | hand fixes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-17 | T01 Omega resume spike (S1) | np-sonnet | sess_dc769323430494c4 | completed (success) | $0.1836 | not connected yet | none |
| 2026-12-17 | T02 Omega on the Anthropic key (S3) | np-sonnet | sess_6fcf9eedd8a70ddf | completed (success) | $0.1657 | not connected yet | tsconfig include scripts/ (by hand, before the run) |
| 2026-12-17 | T03 config and target.json | np-haiku | sess_14f5e13998478978 | completed (success) | $0.0127 | not connected yet | none |
| 2026-12-17 | T04 exec and fake exec | np-haiku | sess_3599c65aedca6fba | completed (success) | $0.0090 | not connected yet | none (Tirion fixed its own typo before finishing) |
| 2026-12-17 | T05 scrub | np-haiku | sess_236216d3bc0e6248 | completed (success) | $0.0110 | not connected yet | none |
| 2026-12-17 | T06 runlog | np-haiku | sess_caa8f2d2b15c3504 | completed (success) | $0.0068 | not connected yet | none |
| 2026-12-17 | T07 lock | np-sonnet | sess_5aef563eae195086 | completed (success) | $0.1624 | not connected yet | none |
| 2026-12-17 | T08 checkpoint | np-sonnet | sess_18fd75b517656c3c | completed (success) | $0.1967 | not connected yet | none |
| 2026-12-17 | T09 ledger | np-sonnet | sess_d386bced02927371 | completed (success) | $0.1606 | not connected yet | none (Tirion fixed a wrong expectation in its own test) |
| 2026-12-17 | T10 CI workflow and Sonar config | np-haiku | sess_31d6afb8ea9599c7 | completed (success) | $0.0049 | not connected yet | package.json: test:cov makes coverage/ first (by hand, Node needs the folder) |
| 2026-12-17 | T11 scrub masks a 40 hex secret | np-haiku | sess_1cc6005e7d8fdeb7 | completed (success) | $0.0115 | not connected yet | docs/tasks/T05.md wrong 40 hex line corrected by hand (committed here). Tirion's reply said the test constant was a placeholder, but the file held a real 40 hex string (its view was redacted); I checked it and the new test fails on the old code |
| 2026-12-17 | T12 race safe stale lock takeover (first run stopped on a permission ask for a shell loop, resumed once) | np-sonnet | sess_c574abbed3cad07d | completed (success) | $0.3243 | not connected yet | none (Tirion added a takeover guard file on its own, reviewed and kept) |
| 2026-12-17 | T20 secretless SonarQube analysis in CI | np-haiku | sess_b09cd79dd723f056 | completed (success) | $0.0059 | not connected yet | none (I found the auth action sha with `gh api` and put it in the spec) |
| 2026-12-17 | T13 dependency observer (real pnpm outdated fixture) | np-sonnet | sess_b5fa45164198192a | completed (success) | $0.2065 | not connected yet | none (fixtures were saved by hand from real output before the run) |
| 2026-12-17 | T14 docs drift observer | np-sonnet | sess_bb5c4e22b754178c | completed (success) | $0.2128 | not connected yet | none (Tirion fixed its own fixture path in its test) |
| 2026-12-17 | T15 flake watcher | np-haiku | sess_40d57597d8131a2b | completed (success) | $0.0171 | not connected yet | src/observe/flaky.ts: a period added before the no test results sentence in summarizeFlaky (by hand) |
| 2026-12-17 | T16 SonarCloud observer (real Spool response fixtures) | np-sonnet | sess_4fe7328070e108d3 | completed (success) | $0.2158 | not connected yet | none (fixtures were saved by hand from the real API before the run) |
| 2026-12-17 | T17 night PR checks observer | np-haiku | sess_029403a9d955c230 | completed (success) | $0.0138 | not connected yet | none |
| 2026-12-17 | T18 observe step (runs the five observers, writes observations-NN.json, builds the Foreman brief) | np-sonnet | sess_bbfdb50b5b26a74c | completed (success) | $0.3423 | not connected yet | none |
| 2026-12-17 | T19 cli: doctor and the dry run round (Omega workflow with checkpoints) | np-sonnet | sess_e761c9de868143d6 | completed (success) | $0.4414 | not connected yet | none |
| 2026-12-17 | T21 flake parser stops at the failing tests block (real node --test fixture) | np-sonnet | sess_df4d493f8a1d4b92 | completed (success) | $0.1225 | not connected yet | none. Fixture made by hand from a throwaway node --test suite (one pass, one fail) in a temp dir, temp path replaced. New tests failed on the old parser (fail: 2 where 1 is true) |
| 2026-12-17 | T22 scrub the tool result saved in the checkpoint | np-haiku | sess_e23afc09f096bce5 | stopped (permission_fail): its test made a temp folder under the real home and the sandbox said no. The source change was finished | $0.0094 | not connected yet | `test/cli.test.ts`: the new test uses a temp folder as HOME (`os.homedir()` reads it) instead of the real home (by hand). It failed on the old `round.ts` and passes on the new one |
| 2026-12-17 | T23 fix the 8 SonarQube reliability issues (3 sorts, 5 regexes) | np-sonnet | sess_a4dbde3856e2dcca | completed (success) | $0.2652 | not connected yet | none. Sorts use a code unit compare (not localeCompare) so no saved output or fixture order changed |
| 2026-12-17 | T24 the SonarQube filter asks for blocker impact too | np-haiku | sess_969d2ed8a439c8c1 | completed (success) | $0.0109 | not connected yet | none |
| 2026-12-17 | T25 a prerelease current version is held for a person | np-haiku | sess_a31bee5063bcba42 | completed (success) | $0.0047 | not connected yet | none |
| 2026-12-17 | T26 docs drift ignore list in target.json and a route to page file map | np-haiku | sess_805a49a8e4c231c7 | completed (success) | $0.0142 | not connected yet | none |
| 2026-12-17 | T27 the doctor test reads the real vortex status output | np-haiku | sess_1f2de9b28727e93d | completed (success) | $0.0088 | not connected yet | the two vortex fixtures were saved by hand from `tirion vortex status` (exit 1) before the run |
| 2026-12-17 | T28 the dry run takes the shift lock (one per machine) | np-haiku | sess_4e16cb934e9122d6 | completed (success) | $0.0108 | not connected yet | none |
| 2026-12-17 | T29 night state files, the job and round journal, the runs folder | np-haiku | sess_e7ca04d1937e5723 | completed (success) | $0.0148 | not connected yet | none |
| 2026-12-17 | T47 pnpm warning lines before the outdated JSON are skipped (found in the real dry round) | np-haiku | sess_754b7cb34a63d325 | completed (success) | $0.0051 | not connected yet | task file written by hand after the dry round on the real clone failed on a `[WARN]` line |
| 2026-12-17 | T30 clone helpers part 1: clone root check, night branch, reset inside the clone, trailer search | np-sonnet | sess_812257d2e6f160ee | completed (success) | $0.2342 | not connected yet | none |
| 2026-12-17 | T31 clone helpers part 2: staged numstat, unsigned commit with the trailer, branch rebuild after a drop | np-sonnet | sess_71ca185f88cbcd97 | completed (success) | $0.1786 | not connected yet | none |
| 2026-12-17 | T32 diff limits and forbidden paths | np-haiku | sess_ebbdc5d44402f577 | completed (success) | $0.0090 | not connected yet | none |
| 2026-12-17 | T48 the exec timeout test waits for the child pid (flake under load) | np-haiku | sess_62a87264aa207c6f | completed (success) | $0.0031 | not connected yet | task file written by hand after a full run failed once at load average 11 |
| 2026-12-17 | T33 run the target checks in order, stop at the first red one | np-haiku | sess_d9556e7d1b4a131c | completed (success) after one resume: the first run lost the provider connection (5 reconnects over 88 s) with one test red | $0.0180 ($0.0059 + $0.0121) | not connected yet | `test/verify.test.ts`: one loop changed from single to double quotes to match the file |
| 2026-12-17 | T34 Tirion under the supervisor and the local sandbox, with a fake Tirion and a retry on exit 75 | np-sonnet | sess_52eb875b389d6c49 | completed (success) | $0.3382 | not connected yet | none |
| 2026-12-17 | T49 the git fixture commits with its own identity (CI runner has none) | np-haiku | sess_f94f080d6367c818 | completed (success) | $0.0068 | not connected yet | task file written by hand from CI run 49992695409 (`empty ident name` in the seed commit) |
| 2026-12-17 | T35 candidate jobs with stable ids and the Tirion task text | np-sonnet | sess_b424507caebd4cb7 | completed (success) | $0.2827 | not connected yet | none |
| 2026-12-17 | T36 run_job for docs and SonarQube jobs, with the job test harness | np-sonnet | sess_14451fdd60f2d677 | completed (success) | $0.4744 | not connected yet | none |
| 2026-12-17 | T37 dependency bump jobs with one Tirion repair, and the spend cap across a resume | np-sonnet | sess_626c963be6ddcb2a | completed (success) | $0.4066 | not connected yet | none |
| 2026-12-17 | T38 Foreman, Inspector and Clerk specs, their parsers and the night model with the ledger | np-haiku | sess_2d135cb926dd15c2 | completed (success) | $0.0349 | not connected yet | none |
| 2026-12-17 | T39 publish with assertAllowed, lease pushes, the push cap and one draft PR | np-sonnet | sess_8006470260fca0f1 | completed (success) | $0.5062 | not connected yet | none |
| 2026-12-17 | T40 the round workflow with the vet step and the full round command | np-sonnet | sess_e27911a321458a36 | completed (success) | $0.9090 | not connected yet | none |
| 2026-12-17 | T42 verify-log (span, longest gap, resumes, verdict) | np-haiku | sess_7ec875b1c4b589dd | completed (success) | $0.0134 | not connected yet | none |
| 2026-12-17 | T50 publish checks that the clone origin is the target repo | np-sonnet | sess_9db43372339a2ab9 | completed (success) | $0.1619 | not connected yet | task file written by hand after reading T39: its repo check compared the target with itself |
| 2026-12-17 | T51 night commits carry the identity set in target.json | np-haiku | sess_2db53fd8deb665f9 | completed (success) | $0.0249 | not connected yet | task file written by hand after the rehearsal round committed with the clone identity |
| 2026-12-17 | T41 plug test: SIGKILL during job_2, then resume | np-sonnet | sess_e91b8023d2b16dd8 | completed (success) | $0.3261 | not connected yet | none (run three more times alone: pass, 5 to 7 s) |
| 2026-12-18 | T43 report v1: facts, render and the `report` command | np-sonnet | sess_a7e3b7de4aaabe90 | completed (success) | $0.6153 | not connected yet | none |
| 2026-12-18 | T44 the Clerk and the handover workflow | np-sonnet | sess_63e7adc974c71efa | completed (success) | $0.8421 | not connected yet | `report` run by hand logs to `state/<night>/report/`, not the public run log, so a morning rebuild can't add a late line that verify-log reads as a gap (test added first) |
| 2026-12-18 | T45 the `night` loop and `launch` | np-sonnet | sess_61ce528f2f186252 | completed (success) | $0.4286 | not connected yet | none |

## Hand work outside Tirion sessions

| date | file | what and why |
| --- | --- | --- |
| 2026-12-17 | `tsconfig.json` | `scripts/` added to the include list so `scripts/spike-s3.ts` is typechecked (before T02) |
| 2026-12-17 | `package.json` | `test:cov` runs `mkdir -p coverage` first, because Node does not create the lcov folder (T10) |
| 2026-12-17 | `docs/tasks/T05.md` | the line saying 40 hex strings must pass through now says only a non secret 40 hex string passes (with T11) |
| 2026-12-17 | `scripts/tirion-np.sh` | five line wrapper that loads the key file named by `NP_ENV_FILE` into the one Tirion process |
| 2026-12-17 | `README.md`, `docs/spikes.md` | corrected the fixture note, the Vortex key note, the Node 24 claim and the wrapper path after review |
| 2026-12-17 | `package.json`, `pnpm-lock.yaml`, `docs/spikes.md`, `docs/tasks/T01.md` | Omega moved from 1.4.0 to 1.4.2 with `pnpm add -E` (the user approved). The lockfile pins `omega-core` and `omega-memory` at 1.4.2. S1 rerun passed and the notes were updated |
| 2026-12-17 | `test/fixtures/` | real samples saved by hand before the observer tasks: `pnpm outdated --json` and the Spool test output (from the Spool clone after `pnpm install --frozen-lockfile`), Spool's README, package.json and page paths, four SonarCloud answers (Spool issues with one assignee field removed, Spool gate, gate of the public project SonarSource_sonar-scanner-npm, 404 for an unknown key) |
| 2026-12-17 | `src/observe/flaky.ts` | `summarizeFlaky` now puts a period before the no test results sentence (T15 left it joined with a space) |
| 2026-12-17 | `src/doctor.ts`, `test/doctor.test.ts` | the vortex line reads the `Details` line and stderr, because the real `tirion vortex status` prints `Vortex` first on stdout (T19 had picked that) |
| 2026-12-17 | `docs/spikes.md`, `README.md` | the Thursday exit check section, and the observer and CLI notes |
| 2026-12-17 | `test/doctor.test.ts`, `test/sonar.test.ts` | the fake secret strings renamed so the repo secret scan (Anthropic and SonarQube token prefixes) stays empty |
| 2026-12-17 | `test/fixtures/sonar-gate-ok.json` | provenance: the answer of `curl -s "https://sonarcloud.io/api/qualitygates/project_status?projectKey=SonarSource_sonar-scanner-npm" \| python3 -m json.tool` (a public SonarSource project, status OK, `previous_version` period 4.2.6). A fresh call on 17 Dec gave an identical file. The other sonar fixtures: Spool gate (`projectKey=VanshajPoonia_spool`), Spool issues (`api/issues/search?componentKeys=VanshajPoonia_spool&ps=3&resolved=false&impactSeverities=HIGH,MEDIUM`, assignee removed) and the 404 for `projectKey=Nope_nothing_here_xyz` |
| 2026-12-17 | `test/fixtures/spool-docs/README.md` | trimmed to an excerpt of Spool's README at 6ccc84c (the Run it section and the route table), so it no longer carries unrelated sections. Route and command results are unchanged |
| 2026-12-17 | `src/doctor.ts`, `src/round.ts`, `test/doctor.test.ts` | the clone check runs `git --no-optional-locks status --porcelain`, and the `runDryRound` comment now says the test run writes the clone's ignored build folder |
| 2026-12-17 | `docs/spikes.md`, `README.md` | CI status line corrected (green on ec967c2, Sonar skipped), exit check rerun after T22 with the home path and PID replaced, and the Built with section made to match the commits |
| 2026-12-17 | `test/fixtures/observations-spool.json` | the observations of the dry round on the real clone at 6ccc84c after T47 (`round --night 2026-12-18-dry --dry-run`), checked for no home path and no key |
| 2026-12-17 | `test/fixtures/tirion-result-fail.json` | the real result of the T22 run (exit 1, `permission_fail`, 9383 micros) with the home path replaced by `~` |
| 2026-12-17 | `scripts/np.sh`, `.gitignore` | five line wrapper that loads the key file into one `node src/cli.ts` process, and `runs/*-dry/` ignored so rehearsal logs are never committed |
| 2026-12-18 | `src/omega/models.ts`, `test/agents.test.ts` | the spend budget's output reserve set to 4096 tokens. Omega's 1024 default includes reasoning, and the real Clerk's JSON was cut off in about 1 of 4 calls (`outputTruncation: max_tokens`). After the change 5 of 5 real calls parsed. The test failed with 1024 first |
| 2026-12-18 | `src/launch.ts`, `src/cli.ts`, `test/shift.test.ts` | SonarQube flagged tssecurity:S8705 on `launch`'s spawn (the gate went to security C). `launchNight` now checks the night id and hours before it spawns anything and rebuilds the id from numbers and a fixed suffix. The test failed first: a bad id was spawned before it was checked |
| 2026-12-18 | `src/night.ts` | "handover started" was logged twice in the rehearsal night (by the loop and by `runHandover`); the loop no longer logs it |
| 2026-12-21 | T52 doctor checks power and lid | np-sonnet | sess_a0d893a0f205a515 | completed (success) | $0.1014 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T53 landed counts, pushed and waiting | np-sonnet | sess_d1a13025a9c95c62 | completed (success) | $0.1471 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T54 Left for a person lists only open work, once | np-sonnet | sess_23ab8515e83e8337 | completed (success) | $0.1491 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T55 an honest facts brief and two Clerk rules | np-sonnet | sess_e744d6b2a6e8daa6 | completed (success) | $0.1471 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T56 the prose guard | np-sonnet | sess_2997ab18c411b403 | completed (success) | $0.1843 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T57 one push cap line, one row per model (optional) | np-sonnet | sess_31a5292364cbdfc3 | completed (success) | $0.1011 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T58 a wake line in the run log and the asleep time in the report | np-sonnet | sess_4825569bc5062769 | completed (success) | $0.1588 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T59 verify-log counts wake lines (optional) | np-sonnet | sess_84125dc247103b93 | completed (success) | $0.0738 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-21 | T60 harder prose guard: gap lengths, dollar figures and pushed counts | np-sonnet | sess_0d617e2c59339c54 | completed (success) | $0.1286 | not connected yet | none (task file drafted by Opus through the API from night 1's defects) |
| 2026-12-22 | T61 the pull the plug script (D6) | np-sonnet | sess_2142529e9a4d6cf8 | completed (success) | $0.2093 | not connected yet | the resume check in the script was changed by hand after the first real run, with a test that failed first (see the README) |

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

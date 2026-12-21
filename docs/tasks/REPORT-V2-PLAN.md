# Morning report v2 plan

Written Mon 21 Dec 2026, 14:45 IST. Night run 2 (night id `2026-12-21`) starts at 22:00 IST. The build must be done, committed and green on main by 19:00 IST.

## Ground rules for v2

- Every number in the report comes from `facts.ts` and `render.ts`. The Clerk writes prose only.
- The headline the Clerk writes is used only when it passes the prose guard (T56). Otherwise the code headline is used.
- The prose guard checks four kinds of claim against the facts: a pushed or landed job count, a gap length, a dollar figure and a claim that a list is incomplete. A failing piece is replaced by plain prose or dropped. The drop is named under Interruptions. This is the simplest honest guard. It does not parse free text beyond these four patterns.
- No change to resume, lock, spend cap, push cap or PR only behaviour.
- Night 1's report file stays as it is. It is the record of night 1. The v2 proof is a separate rebuild (see Proof).

## Go or skip per defect

| # | Defect | Decision | Why and how |
| --- | --- | --- | --- |
| 1 | Headline says 26 "landed", only 9 pushed | Go (T53, T56) | Facts gain `landed` (committed, pushed, waiting). A job is pushed when its round is at or before the last round with `pushed: true` in `rounds.jsonl`. Ready for you shows the counts and an "On PR" column. The guard rejects a landed or pushed count that is not the pushed count. |
| 2 | Left for a person lists done skips, duplicates | Go (T54) | `readLeft` drops every id that has a record in `jobs.jsonl` and keeps one line per id, with the newest reason. |
| 3 | Clerk says only 5 of 19 named | Go (T55, T56) | The brief no longer cuts the list to 5. It lists all items and says all are in the report. The guard drops any "only ... named/listed" claim. |
| 4 | Clerk says gap was 25 min, it was 198 | Go (T55, T56) | The brief gives each gap's minutes and times. The guard drops a gap length not in the facts. |
| 5 | Push cap line repeats rounds 4 to 15 | Go (T57) | Render collapses runs of the same note on back to back rounds into `Rounds 4 to 15: ...`. |
| 6 | Spend $0.0748 in prose, $0.0754 in stats | Go (T55, T56) | Cause: the brief is built before the Clerk call is charged. The brief stops quoting spend. The guard drops any dollar figure that is not in the final facts. The stats line stays the one true figure. |
| 7 | Same Haiku under two names | Go (T57) | Facts merge model rows by the name after the last `:`. The ledger is not changed. |
| 8 | "On duty 7h58m" hides 3h18m sleep | Go (T58) | Shift stats add `Asleep for 3h18m of that ..., awake for 4h40m.` from the gaps over 25 minutes. |
| 9 | AC dropped, lid closed, forced sleep | Go (T52) | `doctor` gains `power` (pmset) and `lid` (ioreg) checks. Battery or lid closed is a fail, so the shift does not start. |
| 10 | Loop writes a line on wake | Go (T58) | The heartbeat logs `woke after <duration> without a heartbeat, last beat at <IST>` when a beat comes more than heartbeat plus 5 min after the last one. Facts list these lines under Interruptions. |
| 11 | verify-log states wake lines | Optional (T59) | verify-log already prints the longest gap from facts. The wake count is nice to have. |

Skipped: a live power check every round. It is useful but it touches the round loop tonight. Step up only if T52 to T58 finish before 18:00.

## Task order

Each task passes `pnpm typecheck` and `pnpm test` on its own. Run each as `np-task.sh Tnn sonnet`. Cap about $0.80 each.

| Task | What | Needed tonight | Target done (IST) |
| --- | --- | --- | --- |
| T52 | doctor power and lid checks | Must | 15:20 |
| T53 | landed counts: pushed and waiting | Must | 15:50 |
| T54 | Left for a person: no done items, no duplicates | Must | 16:15 |
| T55 | honest facts brief and Clerk rules | Must | 16:45 |
| T56 | prose guard | Must | 17:20 |
| T57 | collapse repeated notes, merge model names | Optional | 17:45 |
| T58 | wake line and asleep time | Must | 18:15 |
| T59 | verify-log wake count | Optional | 18:35 |

T52 goes first because the doctor change is what decides whether night 2 qualifies. T53 to T56 fix the loudest report lies. If time runs short, drop T59 first, then T57. Never drop T52, T53, T56 or T58.

Hard stop: at 18:30 stop starting tasks. At 18:40 check that main passes `pnpm typecheck` and `pnpm test` and that the SonarQube gate on main is green. Commit by 19:00.

## Edge cases

Same time:
- `report` takes no lock and only reads state. A rebuild during a shift reads a half night and says so through the facts. Nothing new here.
- The wake line comes from the one heartbeat timer in the shift process. Two lines for one wake cannot happen because `last` moves on every beat.
- `doctor` runs inside the shift before the branch is made. A second doctor run from the CLI reads only.

Refused or failed:
- `pmset` or `ioreg` fails or is missing: `power` fails with `cannot read power state`, `lid` gives todo `no lid found`. Not macOS: both are todo, the shift can start.
- The Clerk refuses or gives bad JSON: plain prose, as today.
- The guard drops a piece: plain headline or no note or plain tomorrow. A line under Interruptions says which piece and what it claimed. The report is still written.

Lifetimes:
- A skip in round 2 that is committed in round 9 is gone from Left for a person.
- A commit made in round 3 is pushed when any later round pushed. Pushing sends the whole branch tip.
- A wake line exists only for a sleep inside one shift process. A crash and restart shows as a resume plus a gap, both already in facts.

Half done:
- The report still goes through a temp file and a rename.
- If the Mac sleeps mid round, the round continues after wake. The wake line marks it.
- If a Tirion session in T5x fails mid task, rerun the same task file. Tasks do not depend on partial work from the failed run.

Whose data:
- The report and run log are public. The wake line holds times only. Doctor details are fixed strings and never copy `pmset` or `ioreg` output (which can hold a battery serial).
- Guard drop lines quote at most the matched claim, which came from scrubbed facts.
- No home path, key or other product appears. The scrubber still runs on the report and summary.

## Proof to attach

1. `pnpm typecheck` and `pnpm test` output on main after the last task (`fail 0`).
2. The SonarQube gate on main: passed, with new code coverage.
3. A rebuild of night 1 with v2 code, from night 1's real state, written to a temp `NP_RUNS_DIR` holding a copy of night 1's `run.log`: `report --night 2026-12-18 --no-clerk`. Save it as `docs/proof/report-v2-night1.md` with a first line saying it is a rebuild made on 21 Dec 2026 with v2 code. It must show 26 committed, 9 pushed, 17 waiting, no done skips, field.ts and sound.ts gone from Left, one push cap line for rounds 4 to 15, one Haiku row, and `Asleep for 3h18m`. Do not overwrite `runs/2026-12-18/report.md`. Do not edit any state file.
4. `doctor` output at 21:15 tonight with `power: on AC power` and `lid: lid open`.
5. Tomorrow: `verify-log` on `runs/2026-12-21/run.log` with `verdict: ok`.

## Step up triggers

- A Sonnet build fails its done commands twice, or passes $0.80: rerun the task with Opus (`np-task.sh Tnn opus`), same task file.
- A task needs a change to a file the rules forbid (fixtures, package.json, tsconfig): stop, fix the task file, rerun.
- The SonarQube gate on main goes red: fix before the next task starts.
- Any existing test outside the files named in a task changes its meaning: stop and read the diff by hand.
- By 17:30 T56 is not done: skip T57 and T59, go to T58.

## Tonight checklist (all true by 21:15 IST)

Power and lid:
- [ ] Charger plugged into a wall socket, not a switched strip. Menu bar shows charging.
- [ ] Lid open, all night. Nobody closes it.
- [ ] Energy settings: prevent automatic sleeping when the display is off, on power adapter.
- [ ] `caffeinate` started as on night 1.

Disk:
- [ ] At least 10 GB free on the disk that holds `NP_HOME` and the runs folder.

Pre-checks from FRI-PLAN section 6, with night id `2026-12-21`:
- [ ] Run each item in FRI-PLAN section 6 as written, with night id `2026-12-21`.
- [ ] `doctor` exits 0. Only `vortex` may be todo. `power` and `lid` are ok.
- [ ] The Spool clone is clean on main.
- [ ] No stale shift lock.
- [ ] `NP_ANTHROPIC_API_KEY` is set in the shell that starts the run.
- [ ] No `nightshift/2026-12-21` branch exists yet, local or on Spool.
- [ ] main of Night Porter is at the v2 commit, SonarQube gate green.

Night 1's draft PR #1:
- Facts: PR #1 has 9 pushed commits, gate OK, 5 checks pass. The local branch `nightshift/2026-12-18` holds 17 more commits that the push cap kept back.
- Options: (a) push the 17 by hand, (b) merge PR #1 as it is, (c) leave it.
- Recommendation: (b). Merge PR #1 with its 9 pushed commits before 21:00, after a person reviews it. Do not push the 17 by hand. A hand push would make night 1 look like it did more than its cap allowed, and night 1's report says those 17 waited. Keep the local branch untouched as evidence. Night 2 starts from the new main and can do that work again on its own branch, in the open.
- Question for the owner: "May I merge draft PR #1 (9 pushed commits, SonarQube gate OK, 5 checks pass) into Spool main before 21:00 tonight, and leave the 17 unpushed commits on the local branch nightshift/2026-12-18 unpushed?"
- If the owner says no or does not answer by 21:00: leave PR #1 as it is. Night 2 still starts from main.

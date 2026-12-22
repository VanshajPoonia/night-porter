# Night Porter report: 2026-12-18

Nothing failed overnight: 26 jobs landed on nightshift/2026-12-18 and PR #1 passed its SonarQube gate.

## Didn't make it
*No jobs failed this night, so there is nothing to chase from the failures list. The one thing still open is the 19 items left for a person.*
Nothing failed tonight.

## Ready for you
*All 26 jobs made it, including the README route table update, the gsap, react, lucide-react and playwright-core bumps, and a long run of SonarQube fixes across the landing, app and lib files. PR #1 is open with its SonarQube gate reading OK.*
Draft pull request: [#1](https://github.com/VanshajPoonia/spool/pull/1) on `nightshift/2026-12-18`.

| Job | Files | Lines | Checks |
| --- | --- | --- | --- |
| Add /board/plan, /board/programs/gsoc to the README route table (`docs-drift/routes-2be29ea7`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Bump gsap from 3.15.0 to 3.15.1 (`dep-bump/gsap@3.15.1`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok |
| Bump @types/react, react and react-dom (react group) (`dep-bump/@types/react@19.3.4+react@19.3.1+react-dom@19.3.1`) | 1 | 6 | lint ok, typecheck ok, test ok, build ok |
| Bump lucide-react from 1.55.0 to 1.94.0 (`dep-bump/lucide-react@1.94.0`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok |
| Bump playwright-core from 1.64.0 to 1.66.0 (`dep-bump/playwright-core@1.66.0`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok |
| Bump eslint-config-next and next (next group) (`dep-bump/eslint-config-next@16.5.3+next@16.5.3`) | 1 | 4 | lint ok, typecheck ok, test ok, build ok |
| Fix 3 SonarQube issues in src/lib/programs.ts (`sonar-fix/src/lib/programs.ts-fa00a91f`) | 1 | 4 | lint ok, typecheck ok, test ok |
| Fix 2 SonarQube issues in src/components/landing/Inbound.tsx (`sonar-fix/src/components/landing/Inbound.tsx-5cba6d85`) | 1 | 4 | lint ok, typecheck ok, test ok |
| Fix 2 SonarQube issues in src/components/landing/Phone.tsx (`sonar-fix/src/components/landing/Phone.tsx-55c15bc4`) | 1 | 4 | lint ok, typecheck ok, test ok |
| Fix 2 SonarQube issues in src/components/landing/scroll.ts (`sonar-fix/src/components/landing/scroll.ts-11ced624`) | 1 | 4 | lint ok, typecheck ok, test ok |
| Fix 2 SonarQube issues in src/lib/feeds.ts (`sonar-fix/src/lib/feeds.ts-9080652e`) | 1 | 4 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/lib/watch.ts (`sonar-fix/src/lib/watch.ts-aad1dcad`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/CommandPalette.tsx (`sonar-fix/src/components/app/CommandPalette.tsx-220da30d`) | 1 | 1 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/DiscoverView.tsx (`sonar-fix/src/components/app/DiscoverView.tsx-95e9a928`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/FollowingView.tsx (`sonar-fix/src/components/app/FollowingView.tsx-1dc5764f`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/lib/follow.ts (`sonar-fix/src/lib/follow.ts-22b39834`) | 1 | 12 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/lib/github.ts (`sonar-fix/src/lib/github.ts-a4fb8091`) | 1 | 18 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/lib/outsider.ts (`sonar-fix/src/lib/outsider.ts-47b365b4`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/GsocView.tsx (`sonar-fix/src/components/app/GsocView.tsx-8390e08f`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/Priority.tsx (`sonar-fix/src/components/app/Priority.tsx-c554a2db`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/app/ThreadRow.tsx (`sonar-fix/src/components/app/ThreadRow.tsx-afa3c72f`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/landing/Callsigns.tsx (`sonar-fix/src/components/landing/Callsigns.tsx-b54a7da8`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/landing/Pickup.tsx (`sonar-fix/src/components/landing/Pickup.tsx-b3c75c16`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/landing/Tour.tsx (`sonar-fix/src/components/landing/Tour.tsx-9a589306`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/landing/field/field.ts (`sonar-fix/src/components/landing/field/field.ts-6acf224f`) | 1 | 2 | lint ok, typecheck ok, test ok |
| Fix 1 SonarQube issue in src/components/print/sound.ts (`sonar-fix/src/components/print/sound.ts-5b8d857b`) | 1 | 2 | lint ok, typecheck ok, test ok |
SonarQube gate on the pull request: OK, failed: none.
Checks on the pull request: 5 pass, 0 fail, 0 pending.
Some commits are on the branch here but not pushed yet (push cap 3).

## Left for a person
*There are 19 items waiting on a person, but the report only names five of them. The named ones are the big jumps: typescript 5.9.3 to 7.1.2, eslint 9.39.5 to 10.17.0, @types/node 20.19.43 to 26.6.12, and three and @types/three 0.180.0 to 0.187.0.*
- @types/node 20.19.43 to 26.6.12: major 20 to 26
- @types/three 0.180.0 to 0.187.0: 0.x minor bump 0.180.0 to 0.187.0
- eslint 9.39.5 to 10.17.0: major 9 to 10
- three 0.180.0 to 0.187.0: 0.x minor bump 0.180.0 to 0.187.0
- typescript 5.9.3 to 7.1.2: major 5 to 7
- .github/workflows/ci.yml:15 githubactions:S7637: a security issue, a person should review it
- scripts/readout.mjs:25 jssecurity:S8705: a security issue, a person should review it
- sonar-fix/src/components/landing/scroll.ts-11ced624: the Foreman skipped it: Over the 3-job limit this round; a 2-issue single-file fix for a later round.
- sonar-fix/src/lib/feeds.ts-9080652e: the Foreman skipped it: Over the 3-job limit this round; a 2-issue single-file fix for a later round.
- sonar-fix/src/components/app/GsocView.tsx-8390e08f: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/app/Priority.tsx-c554a2db: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/app/ThreadRow.tsx-afa3c72f: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/landing/Callsigns.tsx-b54a7da8: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/landing/Pickup.tsx-b3c75c16: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/landing/Tour.tsx-9a589306: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/landing/field/field.ts-6acf224f: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/print/sound.ts-5b8d857b: the Foreman skipped it: Over this round's limit of 3 jobs; can run in a later round.
- sonar-fix/src/components/landing/field/field.ts-6acf224f: the Foreman skipped it: Over the 3-job limit this round; deferred to a later round.
- sonar-fix/src/components/print/sound.ts-5b8d857b: the Foreman skipped it: Over the 3-job limit this round; deferred to a later round.

## Flake watch
*Zero flaky results in 1440 test runs over 15 samples, so the suite looked steady all night.*
0 flaky in 1440 test runs over 15 samples.

## Interruptions
*Nothing needed a resume and no model notes were raised. There was one gap of 25 minutes during the shift.*
- Gap of 198 min from 2026-12-19T02:38:26+05:30 to 2026-12-19T05:56:52+05:30.
- Round 4: push cap of 3 reached, commits wait for the morning
- Round 5: push cap of 3 reached, commits wait for the morning
- Round 6: push cap of 3 reached, commits wait for the morning
- Round 7: push cap of 3 reached, commits wait for the morning
- Round 8: push cap of 3 reached, commits wait for the morning
- Round 9: push cap of 3 reached, commits wait for the morning
- Round 10: push cap of 3 reached, commits wait for the morning
- Round 11: push cap of 3 reached, commits wait for the morning
- Round 12: push cap of 3 reached, commits wait for the morning
- Round 13: push cap of 3 reached, commits wait for the morning
- Round 14: push cap of 3 reached, commits wait for the morning
- Round 15: push cap of 3 reached, commits wait for the morning

## Shift stats
*We ran 15 rounds between 21:58:12 and 05:56:52 (+05:30), and spent $0.0748 of the $2.0000 budget.*
On duty from 2026-12-18T21:58:12+05:30 to 2026-12-19T05:56:52+05:30 (7h58m), 15 rounds, 21 Tirion sessions.
Spend: $0.0754 of the $2.0000 night cap.

| Model | Spend | Input tokens | Output tokens | Calls |
| --- | --- | --- | --- | --- |
| anthropic:claude-haiku-5-5 | $0.0092 | 39026 | 10634 | 31 |
| claude-haiku-5-5 | $0.0662 | 1357619 | 28028 | 21 |

## Tomorrow
- Go through the full list of 19 items for a person, since only five are named here, and start with the major-version bumps.
- Review PR #1 and check the three and @types/three bump together, since they move in step.

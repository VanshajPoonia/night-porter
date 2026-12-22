# Night Porter report: 2026-12-22

Nothing failed overnight: all 26 jobs were committed, 9 are on pull request #2 and 17 are waiting on the local branch.

## Didn't make it
*No job was left undone, so there is nothing to carry forward from the failures column.*
Nothing failed tonight.

## Ready for you
*Nine jobs are on pull request #2, which passed the SonarQube gate. The other 17 are committed to the local branch only and have not been pushed.*
Draft pull request: [#2](https://github.com/VanshajPoonia/spool/pull/2) on `nightshift/2026-12-22`.
Committed tonight: 26. On the pull request: 9. Waiting on the local branch: 17.

| Job | Files | Lines | Checks | On PR |
| --- | --- | --- | --- | --- |
| Add /board/plan, /board/programs/gsoc to the README route table (`docs-drift/routes-2be29ea7`) | 1 | 2 | lint ok, typecheck ok, test ok | yes |
| Bump gsap from 3.15.0 to 3.15.1 (`dep-bump/gsap@3.15.1`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok | yes |
| Bump @types/react, react and react-dom (react group) (`dep-bump/@types/react@19.3.4+react@19.3.1+react-dom@19.3.1`) | 1 | 6 | lint ok, typecheck ok, test ok, build ok | yes |
| Bump playwright-core from 1.64.0 to 1.66.1 (`dep-bump/playwright-core@1.66.1`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok | yes |
| Bump lucide-react from 1.55.0 to 1.94.0 (`dep-bump/lucide-react@1.94.0`) | 1 | 2 | lint ok, typecheck ok, test ok, build ok | yes |
| Bump eslint-config-next and next (next group) (`dep-bump/eslint-config-next@16.5.3+next@16.5.3`) | 1 | 4 | lint ok, typecheck ok, test ok, build ok | yes |
| Fix 1 SonarQube issue in src/components/app/CommandPalette.tsx (`sonar-fix/src/components/app/CommandPalette.tsx-220da30d`) | 1 | 1 | lint ok, typecheck ok, test ok | yes |
| Fix 1 SonarQube issue in src/components/app/DiscoverView.tsx (`sonar-fix/src/components/app/DiscoverView.tsx-95e9a928`) | 1 | 2 | lint ok, typecheck ok, test ok | yes |
| Fix 1 SonarQube issue in src/components/app/FollowingView.tsx (`sonar-fix/src/components/app/FollowingView.tsx-1dc5764f`) | 1 | 2 | lint ok, typecheck ok, test ok | yes |
| Fix 3 SonarQube issues in src/lib/programs.ts (`sonar-fix/src/lib/programs.ts-fa00a91f`) | 1 | 4 | lint ok, typecheck ok, test ok | no |
| Fix 2 SonarQube issues in src/components/landing/Inbound.tsx (`sonar-fix/src/components/landing/Inbound.tsx-5cba6d85`) | 1 | 4 | lint ok, typecheck ok, test ok | no |
| Fix 2 SonarQube issues in src/components/landing/Phone.tsx (`sonar-fix/src/components/landing/Phone.tsx-55c15bc4`) | 1 | 4 | lint ok, typecheck ok, test ok | no |
| Fix 2 SonarQube issues in src/components/landing/scroll.ts (`sonar-fix/src/components/landing/scroll.ts-11ced624`) | 1 | 4 | lint ok, typecheck ok, test ok | no |
| Fix 2 SonarQube issues in src/lib/feeds.ts (`sonar-fix/src/lib/feeds.ts-9080652e`) | 1 | 4 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/lib/watch.ts (`sonar-fix/src/lib/watch.ts-aad1dcad`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/app/GsocView.tsx (`sonar-fix/src/components/app/GsocView.tsx-8390e08f`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/app/Priority.tsx (`sonar-fix/src/components/app/Priority.tsx-c554a2db`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/app/ThreadRow.tsx (`sonar-fix/src/components/app/ThreadRow.tsx-afa3c72f`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/landing/Callsigns.tsx (`sonar-fix/src/components/landing/Callsigns.tsx-b54a7da8`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/landing/Pickup.tsx (`sonar-fix/src/components/landing/Pickup.tsx-b3c75c16`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/landing/Tour.tsx (`sonar-fix/src/components/landing/Tour.tsx-9a589306`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/landing/field/field.ts (`sonar-fix/src/components/landing/field/field.ts-6acf224f`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/components/print/sound.ts (`sonar-fix/src/components/print/sound.ts-5b8d857b`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/lib/follow.ts (`sonar-fix/src/lib/follow.ts-22b39834`) | 1 | 6 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/lib/github.ts (`sonar-fix/src/lib/github.ts-a4fb8091`) | 1 | 6 | lint ok, typecheck ok, test ok | no |
| Fix 1 SonarQube issue in src/lib/outsider.ts (`sonar-fix/src/lib/outsider.ts-47b365b4`) | 1 | 2 | lint ok, typecheck ok, test ok | no |
SonarQube gate on the pull request: OK, failed: none.
Checks on the pull request: 5 pass, 0 fail, 0 pending.

## Left for a person
*Seven items need a person: @types/node from 20.19.43 to 26.6.12, @types/three from 0.180.0 to 0.187.0, eslint from 9.39.5 to 10.17.0, three from 0.180.0 to 0.187.0, typescript from 5.9.3 to 7.1.2, a SonarQube githubactions:S7637 issue at .github/workflows/ci.yml line 15, and a SonarQube jssecurity:S8705 issue at scripts/readout.mjs line 25.*
- @types/node 20.19.43 to 26.6.12: major 20 to 26
- @types/three 0.180.0 to 0.187.0: 0.x minor bump 0.180.0 to 0.187.0
- eslint 9.39.5 to 10.17.0: major 9 to 10
- three 0.180.0 to 0.187.0: 0.x minor bump 0.180.0 to 0.187.0
- typescript 5.9.3 to 7.1.2: major 5 to 7
- .github/workflows/ci.yml:15 githubactions:S7637: a security issue, a person should review it
- scripts/readout.mjs:25 jssecurity:S8705: a security issue, a person should review it

## Flake watch
*No flaky tests: 0 flaky in 1824 test runs over 19 samples.*
0 flaky in 1824 test runs over 19 samples.

## Interruptions
*Nothing interrupted the night: 0 resumes and 0 model notes.*
- Rounds 4 to 19: push cap of 3 reached, commits wait for the morning

## Shift stats
*The night ran 19 rounds on duty from 01:57:35 to 08:27:35 on 22 December 2026 (+05:30), committing 26 jobs in total.*
On duty from 2026-12-22T01:57:35+05:30 to 2026-12-22T08:27:35+05:30 (6h30m), 19 rounds, 22 Tirion sessions.
Spend: $0.0801 of the $2.0000 night cap.

| Model | Spend | Input tokens | Output tokens | Calls |
| --- | --- | --- | --- | --- |
| claude-haiku-5-5 | $0.0801 | 1655782 | 39080 | 61 |

## Tomorrow
- Review pull request #2 and merge it once the nine jobs on it are checked.
- Decide on the seven items left for a person before pushing the 17 jobs still waiting on the local branch.

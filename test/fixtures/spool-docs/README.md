<!-- Excerpt of Spool's README.md at 6ccc84c: the Run it section and the route table. Other sections were cut. -->

# Spool

## Run it

```bash
pnpm install
pnpm dev          # http://localhost:3000
pnpm test         # the rules: classifier, changes, claims, follows, outsider report, dates, logbook, parsers
pnpm typecheck
```

Tests live in `tests/`. `pnpm test` compiles them with the repo's own TypeScript (`tsconfig.test.json`, into `.test-build/`) and runs them with Node's built-in test runner, so there's no test framework to install. CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests on every push to main.

Open `/board?demo=1` to explore with sample data, or paste a GitHub token on the landing page (`#connect`) or at `/board`.

### The token

- A **classic** token with no scopes reads public repos. Add `repo` if you want private repos on the board. Fine-grained tokens with public read access also work.
- It is stored in this browser's `localStorage` and sent only to `api.github.com`. Spool never writes to GitHub.

## What's where

Six tabs: Bay, Plan, Find, Repos, Programs, Settings. Find holds Discover and Following, and Repos holds your repos and Orgs, switched at the top of the page.

| Route | What it does |
| --- | --- |
| `/` | Landing page: a live sample bay in the hero, a 3D airfield where sample PRs hold in review and land on main when they merge, a strip printed field by field as you scroll, a sample day you can scrub and open strip by strip, the stalled limit, a free issue followed, checked, claimed and counted in the logbook, callsigns, live repo discovery, the live GSoC/YC/Hacktoberfest schedule beside program news and Product Hunt, the GSoC season drawn as you scroll with a filterable list of this year's organisations, the app on a phone with the feedback link, the sign-on form |
| `/board` | A Today strip (dates coming up in the next 14 days, and what changed since you last looked until you mark it handled; folds to one line), then Your move, Their move, Claims, Watching, Snoozed and Landed. Filter holds type and goal. Pin, snooze, priorities, notes, detail drawer with the GitHub timeline |
| `/board/repos` | Your logbook (merged PRs per month, repos, first and latest merge, a weekly streak, a downloadable card of your year), then every repo you've contributed to: opened, merged, closed, merge rate, median time to merge, your own repos |
| `/board/repos/[owner]/[name]` | Can an outsider land work here? (any repo), then your timetable in it |
| `/board/orgs` | The orgs you're investing in, grouped by goal (job, GSoC, a program, for fun), with status, next step and date, notes and links, and live counts from your board |
| `/board/discover` | Young repos and unclaimed good first issues for your interests, plus a shortlist |
| `/board/following` | Repos, orgs and maintainers you follow, each with a rule. New issues that match, a scan for free issues of any age, skipped issues with your reasons |
| `/board/programs` | GSoC timeline and orgs matching your interests, YC deadline, your October PRs (from a username as a guest), Product Hunt launches, more programs (LFX with its term dates, Outreachy, MLH Fellowship, Summer of Bitcoin, Season of Docs, C4GT, GSSoC, KWoC, SWoC), program news, and the newest open source YC startups |
| `/board/programs/yc` | YC's open source companies from past batches, newest first, with hiring, active and tag filters |
| `/board/settings` | Token, board rules, interests, light theme, motion and sound, export/import/erase |

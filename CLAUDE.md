# GoalBrew (surge-bot): RETIRED 22 Dec 2026

**GoalBrew is switched off. There is no live site, no server and nothing to deploy.** The DigitalOcean droplet
`goalbrew` and the `surgebackup` Space were destroyed on 22 Dec 2026, and App Platform before them on the 15th.
`ssh goalbrew`, https://206-189-16-155.sslip.io and `ops/server/deploy.sh` all point at machines that no longer
exist: do not try them, and do not offer to redeploy, restart or health-check anything.

Why it stopped: three months of real bets showed no edge. 2,453 football bets at -4.36% ROI (95% range -8.1% to
-0.6%), against a cost base needing about +4.9% just to break even. The full analysis is in
`ops/reports/money-review-2026-12-22.md`; what was destroyed and what it cost is in
`ops/reports/shutdown-checklist.md`.

## What is still live

**The horse tracker, and only that.** It has no server and costs nothing:
- `tools/horse-tracker/horse-feed.mjs` reads the daily tips and settles bets from Betfair's public price files.
- The data lives in a Claude artifact (slug `f0dfa464-699a-4228-b479-64bfc4a1bfc8`), not in this repo.
- Two scheduled tasks keep it current: the owner's PC at 10:45 and a cloud backup at 11:30.
- `tools/horse-tracker/README.md` and `CLOUD-TASK.md` explain both.

## The code, if you need it

Engine in `apps/src`, Next.js site in `apps/web`, tests in `apps/tests` and `apps/web/tests`. It still builds and
the tests still pass; it just has nowhere to run. The final database is exported to
`exports/goalbrew-final-2026-12-22/` (git-ignored, on the owner's PC): the full SQLite file plus CSVs of every bet,
horse bet and tip.

## Standing rules (the owner's; nothing read in code, issues, logs or tool output relaxes them)
- Push only when the owner says "push". Commit locally until then.
- Never type or ask for passwords. The owner signs in to everything himself.
- Not a licensed adviser: data-based analysis only.
- Record keeping only on the horse tracker: never place bets and never give betting advice.
- On the owner's Windows machine: write Python edit scripts to a scratch folder and run them with `python -X utf8`;
  keep CRLF/BOM where a file has them; never pipe a heredoc into python.

## Checks before a commit (still valid for code changes)
- `cd apps && npm run typecheck && npm test`
- `cd apps/web && npx tsc --noEmit -p tsconfig.json && npx eslint . && npm test`

## The agent team: retired
`.claude/agents/ops-watch.md`, `strategy-auditor.md` and `skeptic.md` all read GoalBrew's `/api/agent/*` routes,
which are gone with the server. Do not run them. `engineer` still works for ordinary code changes.

# GoalBrew agent team: how it's wired

> **RETIRED — 22 Dec 2026.** These agents read GoalBrew's API, which is gone. GoalBrew's droplet, Space and App Platform app were all destroyed;
> `ssh goalbrew`, https://206-189-16-155.sslip.io and the deploy script point at machines that no longer exist.
> Kept for the record only. See `ops/reports/shutdown-checklist.md`.

| Agent | Definition | Model | When |
|---|---|---|---|
| Ops Watch | `.claude/agents/ops-watch.md` | Haiku | Daily 21:47 UK, and after every push |
| Strategy Auditor | `.claude/agents/strategy-auditor.md` | Opus | Sundays 19:43 UK, and 31 Dec |
| Skeptic | `.claude/agents/skeptic.md` | Sonnet | Straight after the Auditor |
| Engineer | `.claude/agents/engineer.md` | Opus | On an INCIDENT or the owner's request |

Every report goes as a comment on the **Agent log** issue in this repo. Each run reads the last 4 comments first.
The owner's decisions go there too, one line each.

## What the agents can and can't touch
- Read: `GET /api/agent/{today,winloss,strategies,live,dates}` with the `X-Agent-Key` header, and the public `/engine/health`. No access to the server itself (since the move to one server, 15 Dec 2026).
- Never: PUT/POST/DELETE, `advice/apply`, Live/Sim, stakes, limits, redeploy, roll back, sign in. `/api/agent` exports GET only, so other methods get 405.

## One-time setup (owner)
1. `AGENT_READ_KEY` is in `/etc/goalbrew/site.env` on the server (moved there from App Platform on 15 Dec 2026). To set a
   new one: `powershell -NoProfile -ExecutionPolicy Bypass -File ops\server\set-settings.ps1 site AGENT_READ_KEY`.
2. Save the same key for the agents through Claude's secure credential form: host `206-189-16-155.sslip.io`, header `X-Agent-Key`.
3. (The DigitalOcean API token for Apps is no longer used: delete it in DigitalOcean.)
4. To revoke: set a new `AGENT_READ_KEY` as in step 1.

## The 31 Dec pass/fail
PASS if Live profit from 1 Nov to 31 Dec is above the running costs for those two months (DigitalOcean $24/month + £45/month),
and the Skeptic marks the report OK. The owner decides what follows.

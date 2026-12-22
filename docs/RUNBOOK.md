# GoalBrew runbook

> **RETIRED — 22 Dec 2026.** This runbook describes a live system that is switched off. GoalBrew's droplet, Space and App Platform app were all destroyed;
> `ssh goalbrew`, https://206-189-16-155.sslip.io and the deploy script point at machines that no longer exist.
> Kept for the record only. See `ops/reports/shutdown-checklist.md`.

What to do when something needs doing or goes wrong. Written 12 Nov 2026 from the code and from what has actually
happened; where a step has not been tried it says so. Standing rules are in `CLAUDE.md` and come first.

Live site: https://206-189-16-155.sslip.io
Health page (public, read-only): https://206-189-16-155.sslip.io/engine/health

**Since 15 Dec 2026 GoalBrew runs on one DigitalOcean droplet, not App Platform** (`ops/one-server-plan.md`,
`ops/server/README.md`). Where this runbook says "DigitalOcean → seashell-app", the app no longer exists: read the
server notes in sections 4, 5 and 8 instead.

## 1. Is it working? (30 seconds)

Open the health page. All of these should hold:

| Field | Healthy |
|---|---|
| `ok` | `true` |
| `telegram.connected` | `true` |
| `telegram.sessionDead` | `false` |
| `telegram.connectError` | `null` |
| `telegram.lastAlertAt` | recent during matches (it is empty for a few minutes after a deploy) |
| `backup.lastError` | `null` |
| `backup.lastSuccessAt` | within the last few minutes while alerts are arriving |
| `loop.maxMs` | under about 500. Higher means alerts and bets waited that long in the last minute. |
| `stalls` | empty or rare. Each entry is a stretch of a second or more when the thread never paused, newest first: `jobs` names what was running (a timer, a page request, an alert) and `hotspots` where the time went. The first place to look when the site feels slow (stall-profiler.ts). |
| `reportWorker.on` | `true` only if `REPORT_WORKER=1` has been set (section 7) |

GitHub asks the same questions once an hour (Actions → Health watch) and goes red if any fail.

## 2. Pause all betting

On the site: **Betting → Limits and switches**, turn the master switch off. Nothing new is sent to Betfair; bets
already placed carry on. Each strategy also has its own Live / Sim switch on **Strategies**.

This is a real-money setting: an assistant only changes it when the owner says so.

Not yet followed end to end by the owner from this page. Do it once on a quiet day so it is familiar.

## 3. No alerts are arriving

1. Health page: is `telegram.connected` true?
2. If `sessionDead` is true, Telegram has cancelled the session (it happened on 19 Oct 2026 after seven deploys in two
   hours). Retrying cannot revive it. The owner logs in again on **Admin → Settings → Telegram**, chooses the alerts
   chat, and pastes the new `TELEGRAM_SESSION` shown there into DigitalOcean (engine component → environment
   variables). It is a credential: only the owner handles it.
3. If it is connected but `lastAlertAt` is old during matches, check InPlayGuru is sending (its own app or channel)
   before suspecting GoalBrew.
4. Never start a second copy of the engine, or anything else, on the same Telegram session.

## 4. Deploying

**On the server (from 15 Dec 2026):** a push deploys nothing. `bash ops/server/deploy.sh` sends the committed code,
builds it beside the running release, then restarts the site and the engine. The engine stops (uploading its last
copy) and starts again on the same database: about a minute without alerts, so deploy when no matches are in play.
The App Platform notes below are history; the hand-over they describe is what made the move itself safe.

- A push to `main` that touches anything under `apps/` rebuilds the site and the engine, and the engine restarts,
  even when only the site changed. A push that only added a file under `.github/` did not rebuild anything
  (12 Nov 2026); treat any other push as a restart until it has been seen not to be.
- Batch changes into one push. Several engine restarts close together are what got the Telegram session cancelled.
- After a push, watch the site's build id change (`curl -sL <site>/more/admin/login`, the `"b":"..."` value; `/members` was removed on 14 Nov 2026) and then the health
  page until `telegram.connected` is true again.
- From 12 Nov 2026 the new container connects as soon as the old one writes its "let go" note (`release.json` in the
  backup Space), and after 90 seconds if no note comes. The first deploy that carries this change still takes the
  full wait, because the container it replaces is the old code.
- **What happens during a deploy (from 28 Nov 2026).** DigitalOcean runs the old and the new engine side by side for
  a few minutes, and the website keeps talking to the old one until the new one is up. In order:
  1. The new engine claims the backup (`lease.json`, "waiting") before it loads anything.
  2. Within about 10 seconds the old engine stops taking changes. Pages still load, but any change made on the
     website (a setting, an archive, Apply, Bet now) gets "GoalBrew is switching to its new version. Nothing was
     changed: try again in a minute or two." Nothing has changed, so it is safe to do it again once the deploy is done.
     The old engine's `/health` shows `"handingOver": true`.
  3. The old engine uploads its last copy of the database, lets go of Telegram, then writes its "let go" note.
  4. Only then does the new engine load that copy. Everything done on the old engine up to step 2 is kept, so an
     archive or a switch off real money no longer comes back (it did on 28 Nov 2026 at 11:54).
  - Alerts that arrive while the engines swap are fetched by the new engine when it connects. The old engine places no
    bets once it has stopped taking changes (a bet is always recorded before it is sent to Betfair), and it sends no
    notifications then; the new engine sends anything that is due.
  - If the old engine never answers (killed, stuck), the new one waits at most 2.5 minutes, then loads the backup as it
    is (the log says "No word from the outgoing container"), and the old one can no longer upload over it. Changes made
    to the old engine in its last 2 minutes may then be missing: check what you changed.
  - If the new engine never comes up (a failed or rolled-back deploy), the old one takes the backup back within about
    4 minutes and takes changes and alerts again.
  - An engine never starts from an empty database while another one is running: it stops instead, and DigitalOcean
    keeps the old one.
  - The first deploy that carries this change is replaced from old code, so for that one deploy changes made during
    the overlap can still be lost: don't change anything on the website until it is done.
- DigitalOcean can miss a push (21 Oct 2026). If the build id has not changed after about 12 minutes, look at
  DigitalOcean → seashell-app → Activity; if the commit is not listed, Actions → Deploy starts it.
- Avoid match hours when you can.

## 5. A bad deploy

On the server the last three releases are kept in `/opt/goalbrew/releases/`. To go back: `ssh goalbrew`, then
`ls -t /opt/goalbrew/releases`, `ln -sfn /opt/goalbrew/releases/<previous> /opt/goalbrew/current` and
`systemctl restart goalbrew-site goalbrew-engine`. The database is not rolled back with the code.

## 6. Restoring the database

The engine restores `engine.db` from the Space at start-up, and keeps dated daily copies under `daily/` beside it.
Restoring an older day by hand has not been rehearsed. Before trying it for real: stop the engine first, so it cannot
upload over the copy being restored.

## 7. Switching the report worker on (optional, makes pages stop blocking alerts)

The heavy admin reports can be worked out on a second thread. It is off until `REPORT_WORKER=1` is set on the engine
component in DigitalOcean. Before switching it on, note `loop.maxMs` on the health page over a busy hour. After:

- `reportWorker.on` should be `true` and `reportWorker.done` should climb as pages are opened;
- `loop.maxMs` should fall;
- watch the component's memory in DigitalOcean → Insights for a day. The worker holds a second copy of the settled
  picks; if memory nears the limit, remove the variable again.

If the worker fails it restarts itself, and meanwhile reports are worked out the old way. Removing the variable and
redeploying turns it off completely.

## 8. Secrets and where they live

All are in `/etc/goalbrew/engine.env` and `/etc/goalbrew/site.env` on the server (since 15 Dec 2026), set and changed
only by the owner with `ops/server/set-settings.ps1` (a paste box; a site setting restarts the site, an engine
setting takes effect at the engine's next restart). None is in the repository. "Redeploy" below now means restarting
that service.

| Variable | Component | What it is | To change it |
|---|---|---|---|
| `ADMIN_PASSWORD` | site | the admin sign-in | set a new value, redeploy |
| `ADMIN_SESSION_SECRET` | site | signs the admin session cookie | set a new value, redeploy; everyone is signed out |
| `ADMIN_INTERNAL_KEY` | site and engine (same value) | lets the site call the engine | set the same new value on both, redeploy |
| `AGENT_READ_KEY` | site | read-only key for the agent routes | set a new value, redeploy, update the agents |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | engine | the Telegram app the engine connects as | from my.telegram.org |
| `TELEGRAM_SESSION` | engine | the logged-in Telegram session | section 3 |
| `TELEGRAM_SOURCE_CHAT_ID` | engine | the chat alerts are read from | chosen on Admin → Settings → Telegram |
| `INPLAYGURU_WEBHOOK_PATH_TOKEN`, `INPLAYGURU_SIGNING_SECRET` | engine | the webhook address and its signature | from InPlayGuru |
| `SPACES_*` | engine | the backup Space and its keys | DigitalOcean → API → Spaces keys |
| `BETFAIR_*` | engine | Betfair access | see `apps/ENGINE_SERVICE.md` and the admin Betfair page |
| `API_FOOTBALL_KEY` | engine | fixtures and league history (free tier: 100 calls a day) | api-football dashboard |
| `TIPS_*` | engine | the daily horse tips sign-in and page | the tips site |
| `HORSE_IMPORT_KEY` | site | the horse bets import | set a new value, redeploy, update the import tool |
| `WIDGET_KEY` | site | the phone widget's read key | set a new value, redeploy, update the widget |
| `REPORT_WORKER` | engine | `1` = the report worker (section 7); needed | leave as `1` |
| VAPID keys | engine | phone notifications | changing them means re-subscribing each phone |

No code reads these any more (deploy review, 30 Nov 2026), so they can be deleted in DigitalOcean: on the engine
`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `BET_FEED_TOKEN`, `ANTHROPIC_API_KEY`; on the site
`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `BET_FEED_TOKEN`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`,
`ADMIN_EMAILS`.

## 9. Where things are written down

- `CLAUDE.md`: the standing rules for any assistant session.
- `ops/reviews/`: the full site review of 11 Nov 2026 and its work packages (on the owner's machine; not committed).
- `ops/cost-review.md`: running costs and what could be cut.
- `ops/agents/README.md`: the agent team and the 31 Dec pass/fail test.
- `docs/history/`: older handover notes, kept for reference.
- `apps/ENGINE_SERVICE.md`: how the engine component is set up on DigitalOcean.

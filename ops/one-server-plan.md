# Plan: GoalBrew on one small server (9 Dec 2026, owner's request)

Goal: run the engine and the site on one rented server instead of DigitalOcean App Platform, to cut the monthly bill,
without missing alerts or risking a bet being placed twice. Nothing here is done yet; each owner step is marked.

## What it saves

| | Now (App Platform) | One server |
|---|---|---|
| Engine | $12 | one DigitalOcean droplet, London, 2 GB memory: about $12 |
| Site | $12 | (same server) |
| Backups | $5 Space | keep the Space ($5), or a free S3-style store (Cloudflare R2 / Backblaze B2): $0 |
| Web address | free (`…ondigitalocean.app`) | a domain of your own: about £10 a year |
| With 20% VAT | about $35 a month | about $15 to $21 a month |

Saving: about $14 to $20 a month (roughly £130 to £190 a year). Prices are from memory, not quotes: check them on
DigitalOcean's pricing page before deciding. Why 2 GB: the engine alone uses about 580 MB today (its own health check,
9 Dec), the site needs a few hundred MB more, and building the site briefly needs over 1 GB.

Why London and why DigitalOcean: the engine bets on Betfair, and a UK server avoids any question of Betfair refusing
calls from another country. Cheaper providers (e.g. Hetzner, about €5 for 4 GB) have no UK location; only worth it after
confirming Betfair accepts API calls from there.

## What changes for you

- **A new web address.** The `…ondigitalocean.app` address belongs to App Platform. The site needs HTTPS (sign-in
  cookies, the home-screen app, notifications), so it needs a name: a domain you buy (about £10 a year) or a free
  subdomain (e.g. DuckDNS). After the move you add the new site to your phone's home screen again and turn
  notifications on again, because both are tied to the address. The phone widget, the horse-tips import and the agents
  get the new address too.
- **Updates have a short gap.** App Platform starts the new copy before stopping the old one. On one server the first
  version stops the engine and starts the new one: about a minute with no alerts. The engine already catches up on
  Telegram messages it missed when it starts, but a pick that's too old by then isn't bet (the feed's age rule).
  Pushes then go out at quiet times. A later step (stage 2) can bring back no-gap updates using the hand-over the engine
  already has.
- **Looking after the server.** Security updates install themselves (unattended-upgrades), the engine and site restart
  by themselves if they stop (systemd), and a free uptime monitor emails you if `/engine/health` stops answering.
  Nothing else to do day to day.

## What stays the same

Betting rules, stakes, limits, Live / Sim settings and all data: the engine starts from the same backup and the same
database. The code needs no change for stage 1; the new files are the server's setup (below).

## Steps

Owner steps are the sign-ins, purchases and secrets (the standing rules: Claude never types or asks for a password or
key). Claude writes the setup files and checks each stage.

### 1. Prepare (no change to the live system)
1. **Owner:** save every App Platform setting somewhere safe (a password manager): the list is in docs/RUNBOOK.md
   section 8. Encrypted values can't be read back out of DigitalOcean, so this is also the only way back if the move has
   to be undone.
2. **Owner:** in DigitalOcean, App → Settings → App Spec → download it (the way to rebuild the app if needed).
3. **Owner:** choose the web address (buy a domain, or a free subdomain).
4. **Claude:** add the server setup to the repo under `ops/server/` (commit locally; push only on "push"):
   - two systemd services, engine (port 8080) and site (port 3000), each restarting itself if it stops;
   - a Caddy web server config: HTTPS for the new address, `/engine/*` to the engine with the `/engine` prefix
     removed (as App Platform does now), everything else to the site;
   - a deploy script: pull, `npm ci`, build both, then restart the engine and the site;
   - a 2 GB swap file and unattended-upgrades;
   - the settings file template (names only, no values).

### 2. Build the server and rehearse (live system untouched)
1. **Owner:** create the droplet (Ubuntu LTS, London, 2 GB), add your SSH key, point the address at its IP.
2. **Claude:** run the setup on it (if you give it SSH access for this, or you paste the commands).
3. **Owner:** in the backup Space, copy `engine/engine.db` to `rehearsal/engine.db`.
4. **Owner:** fill in the settings file for a **rehearsal**: the Space keys with `SPACES_OBJECT_KEY=rehearsal/engine.db`,
   and leave out the Telegram settings, the VAPID keys and `BF_DIRECT_BETTING`. That way the rehearsal has its own lease
   (it can't touch the live engine's), reads no alerts, sends no notifications, and Live betting stays shadow-only, so
   no real bet can be placed.
5. **Claude:** check the rehearsal: the site loads at the new address and signs in, the pages show the copied figures,
   `/engine/health` is ok, the backup goes to `rehearsal/`, memory and the site's speed on a phone.

### 3. Move over (about 10 minutes, at a quiet time with no matches in play)
1. **Owner:** in App Platform, turn off "deploy on push" for both components, so a later push can't start the old
   engine again.
2. **Owner:** fill in the real settings on the server: the real Space path, Telegram, VAPID, Betfair and
   `BF_DIRECT_BETTING` exactly as they are on App Platform.
3. **Claude:** start the server's engine. The engine's own hand-over does the rest: the App Platform engine stops
   taking writes, uploads its last copy and lets go of Telegram; the server's engine waits for that, then restores and
   takes over (docs: deploy-handover notes, 28 Nov).
4. **Owner, straight after:** delete the App Platform **engine** component. This matters: if App Platform restarted the
   old engine later, it would take the lease back. Keep the site component for a day if you like (it holds no data).
5. **Claude:** check: one engine holding the lease, Telegram connected, the next alert arrives and is handled, the
   backup uploads, the site works at the new address.

### 4. After a week of running well
1. **Owner:** delete the App Platform app (this is when the saving starts).
2. **Owner, optional:** move backups from the Space to a free store; Claude changes `SPACES_ENDPOINT` and checks a
   restore from it first.
3. **Claude:** update CLAUDE.md, docs/RUNBOOK.md and the agents (`ops-watch` reads App Platform's deploys and logs today;
   on the server it reads `/engine/health` and the service logs).

## Undoing it

Until step 4.1 the App Platform app still exists: put the engine component back from the saved App Spec and settings,
and the hand-over moves the data back the same way. After 4.1 the same is possible from the saved spec and settings.

## Risks and how they're covered

| Risk | Cover |
|---|---|
| Two engines at once (bets twice, one Telegram session in two places) | the lease hand-over; deploy-on-push off and the old engine deleted at the move |
| Server lost or broken | backups go to the Space (or another store) within seconds of each change, plus a daily copy; a new server restores from them |
| Missed alerts during an update | about a minute per update, at quiet times; stage 2 removes the gap |
| Running out of memory | 2 GB plus swap; the engine's memory is on `/engine/health` |
| A setting typed wrong | the rehearsal uses the same settings file, minus the live keys |

## Stage 2 (optional, later): updates without a gap

Run the engine as two slots (ports 8081 and 8082). An update starts the new slot while the old one still runs; the
existing lease hand-over moves the data and Telegram across; Caddy switches to the new slot once its `/health` is ok;
the old slot stops. Needs memory for two engines for a minute or so (the swap covers it). No engine code change
expected, but it needs its own test.

## Open questions for the owner

1. A domain of your own, or a free subdomain?
2. Keep the $5 Space for backups, or move them to a free store later?
3. Should Claude get SSH access to the server for setup and checks, or will you run the commands it gives you?
4. What is the £45 a month of other spend (InPlayGuru?), in case anything there can go too?

# Plan: GoalBrew on one small server (9 Dec 2026, owner's request)

> **RETIRED — 22 Dec 2026.** This plan was completed, then the server it built was destroyed. GoalBrew's droplet, Space and App Platform app were all destroyed;
> `ssh goalbrew`, https://206-189-16-155.sslip.io and the deploy script point at machines that no longer exist.
> Kept for the record only. See `ops/reports/shutdown-checklist.md`.

Goal: run the engine and the site on one rented server instead of DigitalOcean App Platform, to cut the monthly bill,
without missing alerts or risking a bet being placed twice. The server files are ready in `ops/server/` (README there);
nothing on the live system has changed yet.

## Decided (owner, 9 Dec 2026)

1. **A free web address**: a DuckDNS subdomain (e.g. `goalbrew-oj.duckdns.org`), with HTTPS from the server itself.
   Done instead (15 Dec): `206-189-16-155.sslip.io`, a free address made from the server's IP that needs no account;
   a DuckDNS name can replace it later (rerun `setup.sh <new address>`).

**Progress (15 Dec 2026):** the server exists (droplet `goalbrew`, London, 206.189.16.155, $12/month), `setup.sh` has
run, and the code is built on it. The site answers at https://206-189-16-155.sslip.io. Rehearsal running since
09:07: the engine restored a copy of the live backup (`rehearsal/engine.db`, its own lease), backs up only there, and
matched live (20,307 alerts, 25,032 picks); about 700 MB of 2 GB in use; the owner signed in on a phone-sized screen.
Push services are blocked in `/etc/hosts` until the move (step 3.3).

**Moved over (15 Dec 2026, 09:39 UK):** the server's engine took over from App Platform through the hand-over (the old
engine uploaded its last copy after 9 s; Telegram connected 09:39:46; 25,033 picks, 20,308 alerts, as before). The
owner destroyed the App Platform engine component at 09:41. Settings came across with a one-time receiver: in App
Platform's console, `env | curl -s --data-binary @- https://<address>/in-<token>/e` (the console garbles pastes until
`bind 'set enable-bracketed-paste off'` is typed, and won't copy).

**Lesson (09:38, first try):** the rehearsal's database was still at `/var/lib/goalbrew/engine.db`, so the engine took
itself for "the same container restarted", kept that copy and skipped the hand-over's wait; the old engine let go of
Telegram without uploading (the new lease wasn't "waiting"), and the new one, stopped after 5 s, uploaded its older
copy over the backup. The old engine took the lease back by itself within a minute (about 40 s without its listener;
the one alert in that time was caught, not on Betfair). Before the real start: **move the rehearsal's database out of
`/var/lib/goalbrew/`** (done here into `/root/rehearsal-db/`).

The owner destroyed the whole App Platform app (`seashell-app`) at about 09:50; its address now answers 404.

Still to do: the phone (home screen and notifications at the new address), the widget, the horse-tips import, the
agents and CLAUDE.md to the new address; the rehearsal's files in the Space (`rehearsal/`); step 4.2-4.3 (backups to
the free store, then delete the Space).
2. **No paid backup storage**: backups move from the $5 Space to a free S3-style store. Suggested: Backblaze B2 (10 GB
   free; check it still asks no card for that). The Space is kept only until the move is done (see step 4).
3. **Claude does the setup** over SSH from this PC (key `~/.ssh/goalbrew_ed25519`). The owner still does every
   sign-in, account and purchase, types every secret, and clicks every delete (the standing rules).

## What it saves

| | Now (App Platform) | One server |
|---|---|---|
| Engine | $12 | one DigitalOcean droplet, London, 2 GB memory: about $12 |
| Site | $12 | (same server) |
| Backups | $5 Space | free store: $0 |
| Web address | free | DuckDNS: free |
| With 20% VAT | about $35 a month | about $14.40 a month |

Saving: about $20 a month, roughly £190 a year. Prices are from memory, not quotes: check them on DigitalOcean's pricing
page. Why 2 GB: the engine alone uses about 580 MB (its health check, 9 Dec), the site a few hundred MB more, and
building the site briefly needs over 1 GB (a 2 GB swap file covers the peak). Why London: the engine bets on Betfair,
and a UK server avoids any question of Betfair refusing calls from another country.

## What changes for you

- **A new web address.** After the move you add the site to your phone's home screen again and turn notifications on
  again (both are tied to the address). The phone widget, the horse-tips import and the agents get the new address.
- **Updates have a short gap.** After a push, Claude runs `ops/server/deploy.sh`: it builds the new version while the old
  one keeps running, then restarts: about a minute with no alerts. The engine catches up on missed Telegram messages
  when it starts, but a pick that's too old by then isn't bet (the feed's age rule), so updates go out when no matches
  are in play. Stage 2 (below) can remove the gap later.
- **Looking after the server**: security updates install themselves (with a restart at 04:30 only when one needs it),
  the engine and site restart themselves if they stop, and the firewall lets in only SSH and the web.

## What stays the same

Betting rules, stakes, limits, Live / Sim settings and all data: the engine starts from the same backup. The only code
change is one optional setting (SPACES_SIGNING_REGION) so backups can go to a store other than DigitalOcean's.

## Steps

### 1. Owner: get ready (about 30 minutes, nothing live changes)
1. **Save every App Platform setting** in your password manager (the names: `ops/server/engine.env.example` and
   `site.env.example`). Encrypted values can't be read back out of DigitalOcean, so this is also the way back. If one
   is already lost: the Telegram session can be made again from Admin → Settings → Telegram (needs a Telegram login
   code), Betfair's from your Betfair account, the Space keys from DigitalOcean → API → Spaces keys, and the other keys
   can simply be new values.
2. **Download the App Spec**: DigitalOcean → the app → Settings → App Spec.
3. **DuckDNS**: sign in at duckdns.org and add the subdomain name you want (the IP comes in step 2).
4. **Create the server**: DigitalOcean → Create → Droplet: Ubuntu 24.04 LTS, London, Basic / Regular, 2 GB / 1 CPU,
   no paid backups, hostname `goalbrew`, and under SSH keys add this one (it's this PC's; the private half never leaves
   it):
   `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIJMcSY34GDNO6NQg1uyEHWx4ytOapNVlYXgXM1vRnZ/ goalbrew-server-access`
5. Tell Claude the server's IP, and type the same IP into DuckDNS for your subdomain.

### 2. Claude: set up the server and rehearse (live system untouched)
1. Runs `setup.sh` (ops/server/README.md): Node 22, Caddy with HTTPS, swap, firewall, automatic updates, the services.
2. **Owner**: in the Space, copy `engine/engine.db` to `rehearsal/engine.db`; then fill in the server's settings for a
   **rehearsal** (Claude gives the one command to open each file): the Space keys with
   `SPACES_OBJECT_KEY=rehearsal/engine.db`, the site's keys, and every Telegram, Betfair, `BF_DIRECT_BETTING`, football
   and tips line left empty.
3. Claude blocks the phone push services on the server for the rehearsal (README), deploys, and checks: the site at the
   new address signs in and shows the copied figures on a phone, `/engine/health` is ok, backups go to `rehearsal/`,
   memory. The rehearsal has its own lease (it can't touch the live engine's), reads no alerts, has no Betfair access
   and sends no notifications, so it cannot bet.

### 3. Move over (about 10 minutes, when no matches are in play)
1. **Owner**: in App Platform, turn off "deploy on push" for both components (so a later push can't start the old
   engine again).
2. **Owner**: fill in the real settings on the server: everything exactly as on App Platform, including the real
   `SPACES_OBJECT_KEY=engine/engine.db` (the same Space for now) and `BF_DIRECT_BETTING`.
3. **Claude**: unblocks the push services, starts the server's engine and watches the hand-over the engine already has:
   the App Platform engine stops taking writes, uploads its last copy and lets go of Telegram; the server's engine waits
   for that, restores, and takes over.
4. **Owner, straight after**: delete the App Platform **engine** component. If App Platform ever restarted the old
   engine it would take the lease back, so this must not wait.
5. **Claude**: checks one engine holds the lease, Telegram is connected, the next alert is handled and bet as before,
   backups upload, the site works at the new address. Owner re-adds the site to the phone's home screen and turns
   notifications on.

### 4. After a week of running well
1. **Owner**: delete the App Platform app (the engine and site bills stop here).
2. **Backups to the free store.** Owner: create the B2 account, a private bucket, a lifecycle rule that deletes files
   under `engine/daily/` 30 days after upload (10 GB free; the daily copies are otherwise kept for ever), and an
   application key for that bucket only; put its values in `/etc/goalbrew/engine.env` under new names Claude gives.
   Claude: stops the engine (it uploads its last copy to the Space), copies the database and lease across with a
   one-off script that reads both sets of keys from the settings file, switches the engine to the new store
   (`SPACES_ENDPOINT`, `SPACES_SIGNING_REGION`, bucket, keys), starts it and checks it restored and backs up there.
3. **Owner**: after a few days of backups on B2, delete the Space (the $5 stops).
4. **Claude**: updates CLAUDE.md, docs/RUNBOOK.md and the agents (`ops-watch` reads App Platform's deploys and logs
   today; on the server it reads `/engine/health` and `journalctl`).

## Undoing it

Before 4.1: put the engine component back from the saved App Spec and settings; the hand-over moves the data back.
After 4.1: recreate the app from the saved spec and settings, the same way.

## Risks and how they're covered

| Risk | Cover |
|---|---|
| Two engines at once (bets twice, one Telegram session in two places) | the lease hand-over; deploy-on-push off and the old engine deleted at the move |
| The rehearsal betting or notifying | its own lease and backup path; no Telegram, Betfair or tips settings; push services blocked |
| Server lost or broken | backups within seconds of each change plus a daily copy; a new server restores from them (setup.sh + deploy.sh) |
| Missed alerts during an update | about a minute per update, deployed when no matches are in play; stage 2 removes the gap |
| Running out of memory | 2 GB plus 2 GB swap; the engine's memory is on `/engine/health` |
| Free address or store going away | both can be swapped without code changes (DNS name, `SPACES_*` settings) |

## Stage 2 (optional, later): updates without a gap

Run the engine as two slots (ports 8081 and 8082). An update starts the new slot while the old one still runs; the
existing lease hand-over moves the data and Telegram across; Caddy switches to the new slot once its `/health` is ok;
the old slot stops. No engine code change expected, but it needs its own test.

## Still open

- What is the £45 a month of other spend (InPlayGuru?), in case anything there can go too.

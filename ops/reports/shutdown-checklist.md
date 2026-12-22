# GoalBrew shutdown checklist (opened 22 Dec 2026)

## DONE — 22 Dec 2026, 22:33–22:55

| Step | Result |
|---|---|
| Final database snapshot + CSVs | `exports/goalbrew-final-2026-12-22/` (OneDrive). 46 tables, 2,651 bets, 304 horse bets, 26,745 alerts. Verified by reopening it. |
| Legacy files rescued from the Space | `legacy-space-files/` — `surge.db` (11,089 evaluations, Sep 2026), `surge/surge.db` (431), plus state.json, stats.json, dashboard. Not in any other backup. |
| Open Betfair exposure checked | **£0** — nothing stranded on the exchange. |
| Engine + site stopped | 22:44, cleanly: final backup uploaded, Telegram disconnected. Services disabled so they cannot restart. **Betting stopped.** |
| Space emptied | all 97 objects (6.55 GB) deleted. |
| Space deleted | scheduled for scrubbing 5 Jan 2027. **Billing already stopped.** |
| Droplet `goalbrew` destroyed | confirmed: SSH times out, health endpoint dead. |
| Account swept | 0 droplets, 0 apps, 0 snapshots, 0 volumes. Nothing left billing. |
| Health watch schedule removed | commit `d516100` — **local only, needs a push to take effect**. |

### The DigitalOcean bill

Estimated December balance **$36.26**, due **1 Jan 2027**, covering 1–22 Dec. That includes $12.34 of
App Platform charges from before it was destroyed on the 15th. After that invoice: **$0**.

## STILL TO DO (yours)

- [ ] **Withdraw £38.78 from Betfair.**
- [ ] **Cancel InPlayGuru** — part of the £45/month.
- [ ] **Cancel API-Football** (dashboard.api-football.com → Subscription) — the other part, probably the bigger half.
      Both are period subscriptions: cancelling stops the next renewal, and you keep access to what you have paid for.
- [ ] **GitHub**: nothing to cancel on the Free plan. Check github.com/settings/billing for Copilot only.
- [ ] Optional tidy: 7 Spaces access keys still exist at Spaces → Access Keys. They are useless now the bucket is
      going, but they are credentials, so worth deleting.

## Deliberately kept

- **andytipster** — feeds the Horse tracker, which runs free and is unaffected by all of the above.
- **The GitHub repo** — free, and it holds the code plus both reports.
- **Horse tracker artifact + its two daily tasks** (PC 10:45, cloud 11:30) — still running, independent of the server.

---

## Original notes

I cannot cancel any of these myself — every one sits behind your sign-in, and billing and account
changes are yours to make. Below is exactly where to go, what it costs, and when each one ends.

## Done already (22 Dec 2026)

- [x] Full database snapshot + readable CSVs saved to
      `exports/goalbrew-final-2026-12-22/` (in OneDrive, so it syncs off this PC).
      46 tables, 2,651 real bets, 304 horse bets, 26,745 alerts. This is now the only copy that
      does not depend on the server.

## Step 1 — stop the engine (ask me, takes a minute)

It is **still running right now** and still placing live bets. Nothing below needs doing first.
Say the word and I will stop both services. Reversible.

## Step 2 — get the money out (yours)

- [ ] **Betfair**: withdraw the remaining **£38.78**. Do this before the account goes quiet.

## Step 3 — cancel the subscriptions (yours)

| Service | What it costs | Where to cancel | When it ends |
|---|---|---|---|
| **DigitalOcean** | $12/mo droplet + $5/mo Space (~£20.40 with VAT) | cloud.digitalocean.com → Droplets / Spaces → Destroy | **Charging stops the moment you destroy it.** Billed hourly in arrears, so you get one final invoice about 1 Jan 2027 covering 1–22 Dec, then nothing. No notice period. |
| **InPlayGuru** | part of the £45/mo "other spend" | your IPG account → billing/subscription | Cancelling stops the **next** renewal; access runs to the end of the period you have already paid for. Check the renewal date on that page. |
| **API-Football** (`v3.football.api-sports.io`, "Ultra" plan) | the other part of the £45/mo — likely the bigger half | dashboard.api-football.com → Subscription → Cancel | Same: runs to the end of the paid period, then stops. |
| **GitHub** | almost certainly **£0** — GitHub Free | github.com/settings/billing | Nothing to cancel on Free. Check that page for Copilot (~$10/mo), which is the only thing likely to be charged. |

**GitHub is worth keeping even so.** The repo costs nothing on Free and it is where all the code and
history lives. Deleting it buys you no saving.

## Step 4 — destroy the DigitalOcean resources (yours, irreversible)

Do this **after** step 1, and only once you are happy with the export in step 0.

- [ ] Empty the Space first — DigitalOcean will not destroy a bucket with objects in it.
      It holds roughly 5.5 GB of nightly database copies, all superseded by the local export.
- [ ] Destroy the Space.
- [ ] Destroy the droplet `goalbrew` (London, 206.189.16.155).
- [ ] Check Billing afterwards: no active resources should be listed.

## Not cancelled on purpose: andytipster

⚠️ **This one is not part of GoalBrew and cancelling it would switch off your horse tracker.**

It feeds the daily tips into the Horse tracker artifact, which now runs free of charge on your PC and in
the cloud and needs no server. The 22 Dec review found the horse **singles** were the only thing across
three months that was not losing money (+4.08% on £3,922), while the EW Yankee lost £260.

So it is a separate decision from shutting GoalBrew down. Tell me either way and I will leave it or
include it.

## What stops working after shutdown

- The admin site at https://206-189-16-155.sslip.io — gone.
- Telegram alerts, automatic bet placement, the health watch, the phone widget — all gone.
- The `ops-watch`, `strategy-auditor` and `skeptic` agent definitions — they read the live site, so they
  would fail. They only run when invoked, so nothing is scheduled and nothing needs switching off.

## Cloud agents: already off (checked 22 Dec)

Nothing to disable — all three were switched off on 18 Dec:

| Scheduled task | State |
|---|---|
| GoalBrew Ops Watch (daily) | off since 18 Dec, last run succeeded |
| GoalBrew Strategy review (weekly) | off |
| GoalBrew 31 Dec pass/fail review | off (would have fired 31 Dec) |
| GoalBrew Sim vs Live gap investigation | off, already fired 9 Dec |

Still scheduled, and deliberately left alone:

| Scheduled task | Why kept |
|---|---|
| Horse tracker: daily backup (cloud), 11:30 | the replacement tracker |
| Widget: Horse bets, 21:01 | your Android widget |
| Weekday inbox triage, 08:17 | nothing to do with GoalBrew |

## The one watch still running: GitHub Actions

`.github/workflows/health-watch.yml` polls the public health page **hourly**. It exists because the
engine twice died silently (14 hours on 19–20 Oct, and the BTTS freebies in Nov) — it cannot report its
own death, so this asks from outside.

It uses about 750 of the 2,000 free minutes a month, so it costs nothing, and with betting left live it
is now the **only** thing watching the engine. I would keep it until the droplet is destroyed, then
delete it with the repo cleanup. Disable it at Actions → Health watch → ⋯ → Disable workflow if you
want it gone sooner.

## What keeps working

- The **Horse tracker artifact** and both its daily tasks (PC 10:45, cloud 11:30). Independent of the
  server — that was the point of building them.
- The repo, the full export, and this review.

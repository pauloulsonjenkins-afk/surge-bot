# GoalBrew server files

> **RETIRED — 22 Dec 2026.** This server was destroyed. GoalBrew's droplet, Space and App Platform app were all destroyed;
> `ssh goalbrew`, https://206-189-16-155.sslip.io and the deploy script point at machines that no longer exist.
> Kept for the record only. See `ops/reports/shutdown-checklist.md`.

The setup for running GoalBrew on one Ubuntu 24.04 server (the plan and its reasons: `ops/one-server-plan.md`).

| File | Where it goes | What it does |
|---|---|---|
| `setup.sh` | run once, as root | Node 22, Caddy, swap, firewall, automatic security updates, the `goalbrew` user and folders, the two services |
| `goalbrew-engine.service` | `/etc/systemd/system/` | runs the engine on 127.0.0.1:8080 and restarts it if it stops |
| `goalbrew-site.service` | `/etc/systemd/system/` | runs the site on 127.0.0.1:3000 |
| `Caddyfile` | `/etc/caddy/Caddyfile` | HTTPS; `/engine/*` to the engine (prefix removed, as App Platform did), the rest to the site |
| `receive-release.sh` | `/usr/local/bin/goalbrew-receive-release` | builds a release beside the running one, then switches and restarts |
| `deploy.sh` | run on the owner's PC | sends the committed code to the server |
| `set-setting.sh` | `/usr/local/bin/goalbrew-set` | saves one secret setting, never printing it (`goalbrew-set engine NAME ...`) |
| `set-settings.ps1` | run on the owner's PC | a Windows box to paste secrets into (the app's terminal won't paste into a hidden prompt), sent to `goalbrew-set` |
| `engine.env.example`, `site.env.example` | `/etc/goalbrew/*.env` | the settings, names only; the owner fills in the values |

## This PC's SSH access

The key is `~/.ssh/goalbrew_ed25519` (made 9 Dec 2026; in DigitalOcean as `goalbrew-server-access`).
The server (15 Dec 2026): droplet `goalbrew`, 206.189.16.155, web address `206-189-16-155.sslip.io`.
`~/.ssh/config` has:

```
Host goalbrew
  HostName 206.189.16.155
  User root
  IdentityFile ~/.ssh/goalbrew_ed25519
```

## First-time setup

```
git -c core.autocrlf=false archive --format=tar HEAD ops/server | ssh goalbrew "mkdir -p /root/goalbrew-setup && tar -x -C /root/goalbrew-setup"
ssh goalbrew "bash /root/goalbrew-setup/ops/server/setup.sh <web address>"
```

Then the owner fills in the secret settings with the paste box, e.g.

```
powershell -NoProfile -ExecutionPolicy Bypass -File ops\server\set-settings.ps1 engine SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY site ADMIN_PASSWORD
```

and `bash ops/server/deploy.sh` builds and starts everything. (Not the Run button with `Get-Clipboard | ssh ...`: Run
puts the command itself on the clipboard first.)

## Rehearsal only: no notifications to the phone

The rehearsal's database is a copy of the live one, which holds the phone's notification subscriptions. While
rehearsing, point the push services nowhere so nothing reaches the phone:

```
printf '0.0.0.0 fcm.googleapis.com\n0.0.0.0 web.push.apple.com\n0.0.0.0 updates.push.services.mozilla.com\n' >> /etc/hosts
```

and remove those three lines from `/etc/hosts` before moving over for real. Also, before the real start, move the
rehearsal's database out of the way (`mv /var/lib/goalbrew/engine.db* /root/rehearsal-db/`): an engine that finds a
database on disk keeps it and skips the hand-over (what happened on the first try, 15 Dec 2026).

## Day to day

- Logs: `ssh goalbrew journalctl -u goalbrew-engine -n 200` (or `-u goalbrew-site`, `-f` to follow).
- Health: `https://<web address>/engine/health`.
- Restart: `ssh goalbrew systemctl restart goalbrew-engine` (about a minute without alerts).
- Deploy: `bash ops/server/deploy.sh` after a push, when no matches are in play.

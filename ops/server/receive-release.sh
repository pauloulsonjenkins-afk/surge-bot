#!/usr/bin/env bash
# Runs on the server (installed as /usr/local/bin/goalbrew-receive-release by setup.sh); deploy.sh pipes a release into
# it over SSH:  goalbrew-receive-release <release id>  < release.tar
# Builds the new release beside the running one, and only once both builds have worked switches to it and restarts the
# site, then the engine. A failed build changes nothing that is running. Keeps the last three releases.
set -euo pipefail

ID="${1:?release id}"
ROOT=/opt/goalbrew
NEW="$ROOT/releases/$ID"
as_goalbrew() { runuser -u goalbrew -- "$@"; }

rm -rf "$NEW"
install -d -o goalbrew -g goalbrew "$NEW"
tar -x -C "$NEW" -f -
chown -R goalbrew:goalbrew "$NEW"

echo "== Building the engine"
as_goalbrew bash -c "cd '$NEW/apps' && npm ci --no-audit --no-fund && npm run build"

echo "== Building the site"
# No settings are needed to build (they are read when the site runs), so none are loaded here.
as_goalbrew bash -c "cd '$NEW/apps/web' && npm ci --no-audit --no-fund && NODE_OPTIONS=--max-old-space-size=1536 npx next build"

echo "== Switching to $ID"
ln -sfn "$NEW" "$ROOT/current.new"
mv -T "$ROOT/current.new" "$ROOT/current"

wait_for() { # url, what
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null --max-time 5 "$1"; then echo "$2 is answering."; return 0; fi
    sleep 2
  done
  echo "$2 did not answer within 3 minutes: see  journalctl -u goalbrew-${2,,} -n 100" >&2
  return 1
}

# The site first (it holds no data), then the engine: stopping it uploads its last backup copy; starting restores it.
systemctl restart goalbrew-site
wait_for http://127.0.0.1:3000/login Site
if systemctl is-enabled --quiet goalbrew-engine && [ -s /etc/goalbrew/engine.env ] && grep -q '^SPACES_ACCESS_KEY_ID=.\+' /etc/goalbrew/engine.env; then
  systemctl restart goalbrew-engine
  wait_for http://127.0.0.1:8080/health Engine
else
  echo "The engine's settings aren't filled in yet: it was not started."
fi

# Keep the three newest releases.
ls -1dt "$ROOT"/releases/*/ | tail -n +4 | xargs -r rm -rf
echo "== Deployed $ID"

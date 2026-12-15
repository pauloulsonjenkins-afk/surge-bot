#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server for GoalBrew (ops/one-server-plan.md).
# Run as root:  bash setup.sh <web address>     e.g.  bash setup.sh goalbrew-oj.duckdns.org
# It installs Node 22, Caddy (HTTPS), a 2 GB swap file, automatic security updates and a firewall, creates the
# goalbrew user and folders, and installs the two services. It starts nothing that bets: the engine only starts once
# its settings file is filled in and a release has been deployed (deploy.sh).
set -euo pipefail

DOMAIN="${1:?Give the web address, e.g. bash setup.sh goalbrew-oj.duckdns.org}"
HERE="$(cd "$(dirname "$0")" && pwd)"

export DEBIAN_FRONTEND=noninteractive
# A new server runs its own first updates at boot: wait for them rather than fail on the package lock.
echo 'DPkg::Lock::Timeout "900";' >/etc/apt/apt.conf.d/51goalbrew-wait-for-lock
apt-get update
apt-get -y upgrade
apt-get -y install ca-certificates curl gnupg build-essential python3 unattended-upgrades ufw debian-keyring debian-archive-keyring apt-transport-https

# Security updates install themselves; the server restarts at 04:30 UK time only when an update needs it.
dpkg-reconfigure -f noninteractive unattended-upgrades
cat >/etc/apt/apt.conf.d/52goalbrew-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
timedatectl set-timezone Europe/London

# Firewall: SSH and the web only. The engine (8080) and the site (3000) are reached through Caddy, never directly.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# 2 GB of swap: building the site needs more than the 2 GB of memory alongside the running engine and site.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo "/swapfile none swap sw 0 0" >>/etc/fstab
fi

# Node 22 (the version both packages ask for).
if ! node --version 2>/dev/null | grep -q '^v22\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get -y install nodejs
fi

# Caddy: HTTPS for the web address (it fetches and renews the certificate itself).
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt >/etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get -y install caddy
fi

# The user the engine and site run as, and their folders.
id goalbrew >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/goalbrew --shell /usr/sbin/nologin goalbrew
install -d -o goalbrew -g goalbrew -m 750 /opt/goalbrew/releases /var/lib/goalbrew
install -d -o root -g goalbrew -m 750 /etc/goalbrew
for f in engine site; do
  [ -f "/etc/goalbrew/$f.env" ] || install -o root -g goalbrew -m 640 "$HERE/$f.env.example" "/etc/goalbrew/$f.env"
done

install -m 644 "$HERE/goalbrew-engine.service" "$HERE/goalbrew-site.service" /etc/systemd/system/
install -m 755 "$HERE/receive-release.sh" /usr/local/bin/goalbrew-receive-release
install -m 755 "$HERE/set-setting.sh" /usr/local/bin/goalbrew-set
sed "s/__DOMAIN__/$DOMAIN/" "$HERE/Caddyfile" >/etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable goalbrew-engine goalbrew-site
systemctl reload caddy || systemctl restart caddy

# SSH by key only (DigitalOcean's images already refuse passwords once a key is added; this makes sure).
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' >/etc/ssh/sshd_config.d/60-goalbrew.conf
systemctl reload ssh

echo
echo "Done. Next: fill in /etc/goalbrew/engine.env and /etc/goalbrew/site.env (the owner), then run deploy.sh."

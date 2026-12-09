#!/usr/bin/env bash
# Deploys the committed code (HEAD) to the GoalBrew server. Run from the repo, in Git Bash, after a push:
#   bash ops/server/deploy.sh
# Needs the "goalbrew" host in ~/.ssh/config (see ops/server/README.md). Only committed files go: nothing in the working
# folder that isn't committed, and no settings (they live on the server in /etc/goalbrew).
# The engine restarts at the end (about a minute without alerts), so deploy when no matches are in play.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
ID="$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
echo "Deploying $(git log -1 --format='%h %s') as $ID"
git -c core.autocrlf=false archive --format=tar HEAD apps ops/server | ssh goalbrew "goalbrew-receive-release $ID"

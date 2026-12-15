#!/usr/bin/env bash
# Sets secret settings without an editor (installed as /usr/local/bin/goalbrew-set by setup.sh). The owner runs, e.g.:
#   ssh -t goalbrew "goalbrew-set engine SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY"
#   ssh -t goalbrew "goalbrew-set site ADMIN_PASSWORD"
# or, where the terminal won't paste into a hidden prompt, uses the Windows paste box (set-settings.ps1), which sends
# each value on stdin.
# It asks for each value in turn (what's pasted isn't shown), and saves it in /etc/goalbrew/<engine|site>.env.
# Only the length is printed, never the value. Pasting nothing leaves a setting as it was.
set -euo pipefail

WHICH="${1:?engine or site}"
shift
FILE="/etc/goalbrew/$WHICH.env"
[ -f "$FILE" ] || { echo "No $FILE: give engine or site." >&2; exit 1; }
[ "$#" -gt 0 ] || { echo "Give the setting names to set." >&2; exit 1; }

for KEY in "$@"; do
  if ! grep -q "^$KEY=" "$FILE"; then
    echo "$KEY isn't in $FILE: skipped." >&2
    continue
  fi
  read -rsp "Paste $KEY and press Enter: " VAL
  echo
  VAL="${VAL//$'\r'/}"
  # Windows PowerShell puts a byte-order mark in front of text piped into ssh: drop it.
  VAL="$(printf '%s' "$VAL" | LC_ALL=C sed '1s/^\xef\xbb\xbf//')"
  VAL="${VAL#"${VAL%%[![:space:]]*}"}"
  VAL="${VAL%"${VAL##*[![:space:]]}"}"
  if [ -z "$VAL" ]; then
    echo "  nothing pasted: $KEY left as it was."
    continue
  fi
  TMP="$(mktemp "$FILE.XXXXXX")"
  KEY="$KEY" VAL="$VAL" awk 'index($0, ENVIRON["KEY"] "=") == 1 { print ENVIRON["KEY"] "=" ENVIRON["VAL"]; next } { print }' "$FILE" >"$TMP"
  chown root:goalbrew "$TMP"
  chmod 640 "$TMP"
  mv "$TMP" "$FILE"
  echo "  $KEY saved (${#VAL} characters)."
  CHANGED=1
done

# The site reads its settings when it starts: restart it so a new value takes effect (it holds no data). The engine
# is left alone: restarting it is a deliberate step (deploy.sh, or systemctl), never a side effect of a setting.
if [ "${CHANGED:-0}" = 1 ] && [ "$WHICH" = site ] && systemctl is-active --quiet goalbrew-site; then
  systemctl restart goalbrew-site
  echo "  the site restarted with the new setting."
fi

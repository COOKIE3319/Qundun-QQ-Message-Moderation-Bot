#!/bin/zsh
set -euo pipefail

ROOT="/Users/y43dz/Work/github/Qqun-check"
LABEL="ai.qqun-check.moderator"
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$HOME/Library/LaunchAgents" "$ROOT/data/media"
cp "$ROOT/launchd/$LABEL.plist" "$TARGET"
chmod 600 "$TARGET" "$ROOT/.env"
launchctl bootout "gui/$UID/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID" "$TARGET"
launchctl enable "gui/$UID/$LABEL"
launchctl kickstart -k "gui/$UID/$LABEL"
echo "Service installed: $LABEL"
echo "Dashboard: http://127.0.0.1:8787"

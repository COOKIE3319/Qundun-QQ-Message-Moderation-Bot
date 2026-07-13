#!/bin/zsh
set -euo pipefail

LABEL="ai.qqun-check.moderator"
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$UID/$LABEL" >/dev/null 2>&1 || true
rm -f "$TARGET"
echo "Service removed: $LABEL"

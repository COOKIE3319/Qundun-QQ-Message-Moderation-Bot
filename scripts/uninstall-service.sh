#!/bin/zsh
set -euo pipefail

for label in ai.qqun-check.moderator ai.qqun-check.llmster; do
  target="$HOME/Library/LaunchAgents/$label.plist"
  launchctl bootout "gui/$UID/$label" >/dev/null 2>&1 || true
  rm -f "$target"
  echo "Service removed: $label"
done

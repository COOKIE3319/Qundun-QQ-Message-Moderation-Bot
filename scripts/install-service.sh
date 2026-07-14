#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="${0:A:h}"
ROOT="${SCRIPT_DIR:h}"
mkdir -p "$HOME/Library/LaunchAgents" "$ROOT/data/media"
chmod 600 "$ROOT/.env"

install_agent() {
  local label="$1"
  local runner="$2"
  local stdout_name="$3"
  local stderr_name="$4"
  local target="$HOME/Library/LaunchAgents/$label.plist"

  cp "$ROOT/launchd/$label.plist" "$target"
  /usr/bin/plutil -remove ProgramArguments.1 "$target"
  /usr/bin/plutil -insert ProgramArguments.1 -string "$ROOT/scripts/$runner" "$target"
  /usr/bin/plutil -replace WorkingDirectory -string "$ROOT" "$target"
  /usr/bin/plutil -replace StandardOutPath -string "$ROOT/data/$stdout_name" "$target"
  /usr/bin/plutil -replace StandardErrorPath -string "$ROOT/data/$stderr_name" "$target"
  chmod 600 "$target"
  launchctl bootout "gui/$UID/$label" >/dev/null 2>&1 || true
  local bootstrapped=0
  for attempt in 1 2 3 4 5; do
    if launchctl bootstrap "gui/$UID" "$target"; then
      bootstrapped=1
      break
    fi
    sleep 1
  done
  if [[ "$bootstrapped" -ne 1 ]]; then
    echo "Failed to bootstrap $label" >&2
    return 1
  fi
  launchctl enable "gui/$UID/$label"
  launchctl kickstart -k "gui/$UID/$label"
  echo "Service installed: $label"
}

install_agent "ai.qqun-check.llmster" "run-llmster.sh" "llmster.stdout.log" "llmster.stderr.log"
install_agent "ai.qqun-check.moderator" "run-service.sh" "service.stdout.log" "service.stderr.log"
echo "Dashboard: http://${DASHBOARD_HOST:-127.0.0.1}:8787"

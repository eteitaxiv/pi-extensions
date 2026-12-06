#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: bash scripts/smoke-install.sh <package-directory> <slash-command>" >&2
  exit 2
fi

package_dir="$(realpath "$1")"
command_text="$2"
agent_dir="$(mktemp -d "${TMPDIR:-/tmp}/pi-package-smoke.XXXXXXXX")"
trap 'rm -rf "$agent_dir"' EXIT

printf 'Installing %s into isolated agent directory %s\n' "$package_dir" "$agent_dir"
pi --agent-dir "$agent_dir" install "$package_dir"
printf 'Running smoke command: %s\n' "$command_text"
if output="$(pi --agent-dir "$agent_dir" --no-session -p "$command_text" 2>&1)"; then
  status=0
else
  status=$?
fi
printf '%s\n' "$output"
if [[ $status -ne 0 ]]; then
  printf 'Smoke command exited with status %s\n' "$status" >&2
  exit "$status"
fi
if grep -q 'Extension error' <<<"$output"; then
  printf 'Smoke command reported an extension error despite exit status zero.\n' >&2
  exit 1
fi

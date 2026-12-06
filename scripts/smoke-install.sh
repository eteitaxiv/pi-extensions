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
pi --agent-dir "$agent_dir" --no-session -p "$command_text"

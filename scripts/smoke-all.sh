#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

run() {
  local package="$1" command="$2"
  printf '\n===== %s =====\n' "$package"
  bash scripts/smoke-install.sh "packages/$package" "$command"
}

run pi-ete-adaptive-reasoning '/adaptive-reasoning status'
PI_SPECIALISTS_AGENTS_DIR="$(realpath packages/pi-ete-specialists/examples)" run pi-ete-specialists '/specialist'
run pi-ete-ocr '/ocr'
knowledge_dir="$(mktemp -d "${TMPDIR:-/tmp}/pi-ete-knowledge-smoke.XXXXXXXX")"
trap 'rm -rf "$knowledge_dir"' EXIT
KNOWLEDGE_DIR="$knowledge_dir" run pi-ete-knowledge '/knowledge'
run pi-ete-scheduler '/scheduler status'
run pi-ete-web '/web'
run pi-ete-time-and-weather '/time-and-weather status'
run pi-ete-sampler-enforcer '/sampler'
run pi-ete-mnemosyne '/mnemosyne'
run pi-ete-imagerouter '/imagerouter status'
run pi-ete-variables '/variables'
run pi-ete-titles '/title-settings'
run pi-ete-ask '/ask-status'
run pi-ete-todo '/todos'

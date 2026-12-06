#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for package_dir in packages/*; do
  [[ -f "$package_dir/package.json" ]] || continue
  printf '\n===== npm pack dry-run: %s =====\n' "$package_dir"
  (cd "$package_dir" && npm pack --dry-run)
done

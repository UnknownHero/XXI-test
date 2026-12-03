#!/usr/bin/env bash
# Only this freshly generated Compose project may be removed, even after an interrupted review.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/clinic-review-XXXXXXXX")
project=$(basename "$scratch" | tr '[:upper:]' '[:lower:]')
export DESK_PORT=0 DESK_BIND=127.0.0.1
cleanup() { docker compose -p "$project" -f compose.yaml -f compose.demo.yaml down --volumes --rmi local >/dev/null 2>&1 || true; rmdir "$scratch"; }
trap cleanup EXIT
node scripts/review.ts "$project"

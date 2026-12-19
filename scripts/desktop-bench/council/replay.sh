#!/usr/bin/env bash
# Reconstruct the frozen comparison outside the current product source.
set -euo pipefail
cd "$(dirname "$0")"
revision=68e2c73b12de8ba379bef5fc3a620ddd8d039860
root="$(cd ../../.. && pwd)"
scratch="$(mktemp -d "$PWD/.replay-XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT

git -C "$root" archive "$revision" src test/fakeResponses.ts tsconfig.json | tar -x -C "$scratch"
study="$scratch/scripts/desktop-bench/council"
mkdir -p "$study"
cp .frozen/*.ts document*.ts drawing*.ts fixture.ts tsconfig.json frozen.sha256 "$study/"
cd "$study"
sha256sum --check frozen.sha256
unset TOMO_WS_RECONNECT_IDLE TOMO_PLAN_PROMPT
"$root/node_modules/.bin/tsc" -p tsconfig.json
bun --no-env-file --no-install test ./*.test.ts
bun --no-env-file --no-install run.ts offline

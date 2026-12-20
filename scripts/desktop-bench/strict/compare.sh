#!/usr/bin/env bash
# Two disposable snapshots, no checkout or writes to the council results.
set -euo pipefail
cd "$(dirname "$0")/../../.."
base=a3be1590e664f58f035c5ae9e3f37e64ca99964b
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
ln -s "$PWD/node_modules" "$scratch/node_modules"
study=scripts/desktop-bench
files=(src test/fakeResponses.ts tsconfig.json "$study"/council/{arms,document,document-font,drawing,drawing-png,fixture,product.test,trial}.ts)
mkdir "$scratch"/{before,strict}
git archive "$base" "${files[@]}" | tar -x -C "$scratch/before"
tar -cf - "${files[@]}" | tar -x -C "$scratch/strict"
for file in "$study"/council/{arms,document,document-font,drawing,drawing-png,fixture,product.test}.ts test/fakeResponses.ts; do
  cmp "$scratch/before/$file" "$scratch/strict/$file"
done
for arm in before strict; do
  (
    mkdir "$scratch/$arm/$study/strict"
    cp "$study"/strict/{*.ts,tsconfig.json} "$scratch/$arm/$study/strict/"
    cd "$scratch/$arm"
    (find src test "$study/council" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) | sha256sum >&2
    # Attach the probe to the scripted transport in the disposable runner only.
    # Each version still constructs its own responses and scores its own trial.
    runner="$study/council/trial.ts"
    test "$(grep -cx '  began = performance.now()' "$runner")" = 1
    sed -i "s|account?: Login) {|account?: Login, observe?: import('../strict/observe').Observe) {|" "$runner"
    grep -Fq "observe?: import('../strict/observe').Observe" "$runner"
    sed -i '/^  began = performance.now()/i\  observe?.(request, script)' "$runner"
    env -i PATH="$PATH" HOME="$scratch" ../node_modules/.bin/tsc -p "$study/strict/tsconfig.json"
    env -i PATH="$PATH" HOME="$scratch" bun --no-env-file --no-install test "./$study/council/product.test.ts" >&2
    env -i PATH="$PATH" HOME="$scratch" bun --no-env-file --no-install "$study/strict/run.ts" "$arm"
  )
done
cd "$scratch/strict"
env -i PATH="$PATH" HOME="$scratch" bun --no-env-file --no-install "$study/strict/pairs.ts" "$scratch/before/$study/council/trial.ts"

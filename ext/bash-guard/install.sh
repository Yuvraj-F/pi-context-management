#!/usr/bin/env bash
# One-time per machine: load bash-guard in every pi project (real folder re-exporting index.ts, not a symlink).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dst="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/bash-guard"
mkdir -p "$dst"
printf 'export { default } from "%s/index.ts";\n' "$here" > "$dst/index.ts"
echo "installed $dst/index.ts -> $here/index.ts; restart pi"

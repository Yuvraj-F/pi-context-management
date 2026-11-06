#!/usr/bin/env bash
# One-time per machine: make the memory extension available in every pi project.
# Then, in any project, run `/memory init` inside pi.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dst="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/memory"
mkdir -p "$(dirname "$dst")"
if [ -e "$dst" ] && [ ! -L "$dst" ]; then echo "refusing: $dst exists and is not a symlink" >&2; exit 1; fi
ln -sfn "$here" "$dst"
echo "linked $dst -> $here"
echo "Restart pi (or /reload). Remove any project-local .pi/extensions/memory.ts to avoid a double load."

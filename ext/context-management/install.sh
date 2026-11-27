#!/usr/bin/env bash
# One-time per machine: make context-management (memory + thinker) available in every pi project.
# Refuses to leave the standalone `memory` / `think` links in place — they would register twice.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ext="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions"
for old in memory think workspace memory-librarian; do
  if [ -e "$ext/$old" ] || [ -L "$ext/$old" ]; then
    echo "remove $ext/$old first (it would double-load with context-management): rm $ext/$old" >&2
    exit 1
  fi
done
dst="$ext/context-management"
mkdir -p "$ext"
if [ -e "$dst" ] && [ ! -L "$dst" ]; then echo "refusing: $dst exists and is not a symlink" >&2; exit 1; fi
ln -sfn "$here" "$dst"
echo "linked $dst -> $here"
echo "Restart pi (or /reload). In a project: \`/memory init\` for memory (auto-on when .pi/memory exists), \`/think on\` for the thinker."

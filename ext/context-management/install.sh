#!/usr/bin/env bash
# One-time per machine: make context-management (memory + thinker + workspace) available in every pi project.
# Refuses to leave the standalone `memory` / `think` / `workspace` links in place — they would register twice.
#
# Installs a real folder containing a one-line re-export of this folder's index.ts, NOT a symlink to the folder:
# index.ts imports its siblings (../memory, ../think, ../workspace), and through a symlinked folder pi resolves
# those relative to the link, where they do not exist. Loading by absolute path resolves them correctly.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ext="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions"
for old in memory think workspace memory-librarian; do
  if [ -e "$ext/$old" ] || [ -L "$ext/$old" ]; then
    echo "remove $ext/$old first (it would double-load with context-management): rm -r $ext/$old" >&2
    exit 1
  fi
done
dst="$ext/context-management"
mkdir -p "$ext"
if [ -L "$dst" ]; then rm "$dst"; fi   # replace an old symlink install
if [ -e "$dst" ] && [ ! -f "$dst/index.ts" ]; then echo "refusing: $dst exists and is not an install of this script" >&2; exit 1; fi
mkdir -p "$dst"
printf 'export { default } from "%s/index.ts";\n' "$here" > "$dst/index.ts"
echo "installed $dst/index.ts -> $here/index.ts"
echo "Restart pi (or /reload). In a project: \`/memory init\` for memory (auto-on when .pi/memory exists), \`/think on\` for the thinker."

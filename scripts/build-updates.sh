#!/usr/bin/env bash
# Rebuild updates/code-all.ts.txt: the verbatim flow-graphs source in ONE delimited file, for the reviewing agent
# (which has no repo access and a hard limit of 20 files for the whole updates/ folder).
#   bash scripts/build-updates.sh [output-path]      # default: updates/code-all.ts.txt
# Order: src modules in dependency order, the adapter (index.ts), then src/validators/*. Fails if a source file is
# not listed here, so a new module cannot be silently left out of the package. The docs in updates/ (README,
# implementation, decisions, open-questions) are hand-written — refresh them when the code changes materially.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ext=ext/flow-graphs
out="${1:-updates/code-all.ts.txt}"

# src/core/ = pure framework (no ExtensionAPI), src/adapter/ = the pi-facing layer.
core_order=(types loader code-worker engine artifacts capture records coverage events jsonl collectors reference reference-gen scan editFlow init seed validators)
adapter_order=(guard runtime drive settle commands)
validator_files=$(cd "$ext/src/core/validators" && ls *.ts | grep -vx 'index.ts' | grep -vx 'util.ts' | sort)
command_files=$(cd "$ext/src/adapter/commands" && ls *.ts | grep -vx 'index.ts' | sort)
tool_files=$(cd "$ext/src/adapter/tools" && ls *.ts | sort)

# every source file must be accounted for
listed_core=" ${core_order[*]/%/.ts} "
listed_adapter=" ${adapter_order[*]/%/.ts} "
for f in "$ext"/src/core/*.ts; do
  b=$(basename "$f")
  case "$listed_core" in *" $b "*) ;; *) echo "build-updates: $f is not in core_order — add it to scripts/build-updates.sh" >&2; exit 1 ;; esac
done
for f in "$ext"/src/adapter/*.ts; do
  b=$(basename "$f")
  case "$listed_adapter" in *" $b "*) ;; *) echo "build-updates: $f is not in adapter_order — add it to scripts/build-updates.sh" >&2; exit 1 ;; esac
done
for b in "${core_order[@]}"; do [ -f "$ext/src/core/$b.ts" ] || { echo "build-updates: missing $ext/src/core/$b.ts" >&2; exit 1; }; done
for b in "${adapter_order[@]}"; do [ -f "$ext/src/adapter/$b.ts" ] || { echo "build-updates: missing $ext/src/adapter/$b.ts" >&2; exit 1; }; done

nval=$(( $(echo "$validator_files" | wc -l) + 2 ))
mkdir -p "$(dirname "$out")"
{
  for b in "${core_order[@]}"; do
    printf '\n/* ==================== FILE: src/core/%s.ts ==================== */\n\n' "$b"
    cat "$ext/src/core/$b.ts"
  done
  for b in "${adapter_order[@]}"; do
    printf '\n/* ==================== FILE: src/adapter/%s.ts ==================== */\n\n' "$b"
    cat "$ext/src/adapter/$b.ts"
  done
  printf '\n/* ==================== FILE: index.ts (the pi adapter) ==================== */\n\n'
  cat "$ext/index.ts"
  printf '\n/* ==================== FILE: src/validators/ (%s files, concatenated below) ==================== */\n' "$nval"
  for b in util.ts $validator_files index.ts; do
    printf '\n/* ---------- validators/%s ---------- */\n\n' "$b"
    cat "$ext/src/core/validators/$b"
  done
  printf '\n/* ==================== FILE: src/commands/ (%s files) + src/tools/ (%s files) ==================== */\n' "$(echo $command_files | wc -w | tr -d ' ')" "$(echo $tool_files | wc -w | tr -d ' ')"
  for b in $command_files index.ts; do
    printf '\n/* ---------- commands/%s ---------- */\n\n' "$b"
    cat "$ext/src/adapter/commands/$b"
  done
  for b in $tool_files; do
    printf '\n/* ---------- tools/%s ---------- */\n\n' "$b"
    cat "$ext/src/adapter/tools/$b"
  done
} > "$out"
echo "wrote $out ($(wc -l < "$out") lines)"

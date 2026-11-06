#!/usr/bin/env bash
# restart.sh <name> <flags...>: kill eval server, start with flags, load model, run speed test
pkill -f "^[^ ]*llama serve" ; sleep 3
"$(dirname "$0")/serve.sh" "$@"; sleep 5
"$(dirname "$0")/speed.sh"

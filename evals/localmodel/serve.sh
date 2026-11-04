#!/usr/bin/env bash
# Usage: serve.sh <name> [extra llama serve flags...]  — starts router on :8080 in background, logs to evals/localmodel/results/server-<name>.log
name=$1; shift
nohup llama serve --no-models-autoload --host 127.0.0.1 --port 8080 -ngl all --jinja "$@" > "$(dirname "$0")/results/server-$name.log" 2>&1 &
echo $! > /tmp/llama-eval.pid

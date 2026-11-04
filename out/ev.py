import sys, json
for line in sys.stdin:
    try: ev = json.loads(line)
    except Exception: continue
    if ev.get("type") in ("tool_execution_start", "tool_execution_end", "turn_end"):
        print(ev["type"], ev.get("toolName", ""), json.dumps((ev.get("result") or {}).get("details", "")))

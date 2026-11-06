#!/usr/bin/env bash
# Loads the model if needed and prints gen/prompt tok/s + draft acceptance over 3 requests.
M="HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P"
curl -s localhost:8080/models/load -H 'content-type: application/json' -d "{\"model\":\"$M\"}" >/dev/null
for i in $(seq 60); do s=$(curl -s localhost:8080/v1/models | python3 -c "import sys,json;print(json.load(sys.stdin)['data'][0]['status']['value'])" 2>/dev/null); [ "$s" = loaded ] && break; sleep 3; done
echo status=$s
for p in "Write a long Python function that parses CSV. No explanation." "Explain TCP slow start in 200 words." "Write a JS function to debounce, with comments."; do
curl -s localhost:8080/v1/chat/completions -H 'content-type: application/json' -d "{\"model\":\"$M\",\"max_tokens\":400,\"chat_template_kwargs\":{\"enable_thinking\":false},\"messages\":[{\"role\":\"user\",\"content\":\"$p\"}]}" | python3 -c "import sys,json;d=json.load(sys.stdin);t=d['timings'];print({k:round(v,1) for k,v in t.items() if k in('predicted_per_second','draft_n','draft_n_accepted')})"
done

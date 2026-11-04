### Verdict Up Front

**The design is exceptionally sound, pragmatic, and well-tailored to a terminal coding agent workflow.** By leaning heavily on the model's context window for short-term memory, leveraging prompt caching via static system-prompt sections, and avoiding heavy vector databases or complex DB layers, this MVP hits the sweet spot between autonomy and control.

**What to change before implementation:**

1. **Enforce an Index-Read Prerequisite:** Do not allow writes to memory files unless the model has inspected the index in the same session/turn, or mandate that the write guard checks for a preceding read/presence in context. Otherwise, the model will hallucinate file paths or overwrite sections blindly.
2. **Standardize Task State Archival:** Add an explicit rule for how a task file is closed and moved to archive so that active task counts don't bloat the index over long horizons.
3. **Guard Against Description Drift:** Supplement the string lint with a minimal automated validation rule for the index descriptions.

---

### 1. Index-First Scheme

* **Is it the right retrieval layer at this scale?** Yes. At dozens to low hundreds of entries, a single flat markdown index loaded into context provides sub-second, zero-latency retrieval with maximum semantic flexibility.
* **What fails first?** **Description quality and staleness.** The model will successfully execute the read protocol, but it will gradually write vague, low-utility index descriptions (e.g., `[decisions](decisions.md) — various architectural choices made over time`) rather than precise, current-state snapshots. When descriptions lose specificity, the model stops trusting them and falls back to whole-file reads.
* **Mitigation:** The post-hoc lint or a lightweight rule should check that descriptions contain concrete keywords rather than generic placeholder phrases.

---

### 2. Protocol Adherence & Enforcement Boundary

* **Residual failure modes:**
* **Blind writes:** The model invents a new subsection without reading the target file first, leading to duplicate or conflicting headings.
* **Sloppy supersession:** Instead of updating an existing line or marking a fact superseded, the model appends conflicting facts elsewhere.


* **Where to draw the line:**
* **Code Enforcement:** Keep enforcing mechanics (index size budgets, orphan file prevention, path existence checks). Additionally, **block any memory write if the extension hasn't registered a prior read of `INDEX.md` or the target file in the current turn sequence**.
* **Model Discretion:** Leave semantic decisions (whether a fact is "durable," how to phrase a pitfall) to the skill text and prompt instructions. Do not attempt to use a small classifier model for write-worthiness in an MVP; it introduces unnecessary moving parts and latency.



---

### 3. Accuracy Invariants & Description Drift

* **Are entry-name == H1 + budget + post-hoc lint sufficient?** Structurally, yes. They prevent orphan files and structural breakage.
* **Is semantic drift in descriptions a real risk?** Extremely real. The name matches the H1, but the description says one thing while the file contents have evolved past it.
* **Cheapest reliable check:** Extend the `turn_end` lint so that if a memory file is modified, the lint requires the corresponding index line to have changed checksum/content in the same commit/turn. This forces the agent to update the description whenever the file changes.

---

### 4. Task Layer

* **Is mixing tasks into the single index right?** Yes. Maintaining a secondary index doubles maintenance overhead and invites desynchronization. Keeping tasks as a designated category within `INDEX.md` maintains a single source of truth.
* **Lifecycle risks:**
* *Tasks never closed:* Agents love opening tasks and abandoning them when context shifts. **Fix:** Add a rule that any task inactive for $>N$ sessions gets automatically flagged or nudged to `status: stale` during startup linting.
* *State overwritten and lost:* Since `State/Next steps` is overwritten per session, if an agent exits mid-thought without capturing final state, progress is lost. **Fix:** Require a mandatory closing summary line before marking a task done or ending a major session arc.



---

### 5. Cost/UX of the Always-Injected Index

* **Sensible size cap:** $\le 50$ lines is ideal. At ~20–30 tokens per line, a 50-line index costs roughly 1,000 tokens—trivial for modern context windows, especially given that Pi’s diffing mechanism makes it **prompt-cache-safe**.
* **Should it be conditional?** No. Injecting a cached ~1,000-token block universally is far cheaper and more robust than trying to heuristically trigger index injection via an external classifier, which risks missing crucial context when the model unexpectedly needs historical memory.

---

### 6. What’s Missing from the MVP

* **Conflict Resolution & Provenance:** When two sessions write conflicting facts, there is currently no tie-breaking mechanism beyond raw chronological order in `facts.md`. A simple `[updated YYYY-MM-DD]` tag on facts helps.
* **Session vs. Project Scoping:** The MVP focuses strictly on project scope (`.pi/memory/`), which is correct. Leave global scope (`~/.pi/memory/`) for post-MVP.

---

### 7. Alternatives at This Scale

* **Is there a clearly better representation?** No. Structured JSON or SQLite introduces syntax-validation overhead, requires custom query tools, and sacrifices human readability. Plain Markdown is editable by both human and agent, git-diffable, and natively transparent.
* **Graduation threshold:** Transition away from flat Markdown and grep-level retrieval only when the index exceeds ~150–200 entries or when cross-file relational querying (e.g., "find all decisions that impacted pitfall X") becomes a frequent bottleneck. That is well beyond MVP scope.

**English** | [简体中文](../zh-CN/design-explained-101.md) | [Français](../fr/design-explained-101.md) | [Русский](../ru/design-explained-101.md) | [日本語](../ja/design-explained-101.md) | [한국어](../ko/design-explained-101.md)

# Wheelbarrow Design Explained (`v1.0.0` · Beginner Edition)

> **How to read this doc**: If you're comfortable with basic code, files, terminals, and Git—but new to MCP, OTLP, ATIF, Shadow Snapshots, TargetProfile, Roundtrip, SFT, DPO, Loss Masking, or Brotli—**this walkthrough is for you**.  
> Every section matches the real **`v1.0.0` (`wheelbarrowforall`) codebase**. For zero-CLI chat prompts see [README.md](../../README.md); for CLI steps see [user-guide-101.md](./user-guide-101.md).

---

## 1. The Big Picture: What Machine Did We Build?

Imagine hiring a **Michelin-star chef (strong model, Harness B: Antigravity / Codex CLI / Claude Code)** while an **apprentice (local small model, Harness A: DSH / OpenCode, etc.)** watches and learns.

`wheelbarrow` (`wheelbarrowforall`) isn't a raw screen recorder—it's a **100% local textbook processor**:
1. Captures the chef's workflow, environment, errors, and your final edits using a **4-layer onion architecture**.
2. Best-effort masks secrets and PII, detects repository licenses, virtualizes local paths, and strips opaque chain-of-thought scratchpads.
3. **Avoids baked-in guesswork** (no hardcoded `1.5x` weights, no turning your Cancel click into a "mistake").
4. **Accurately translates** recipes into any apprentice's tool grammar and **dry-runs edits in memory with 0 LLM calls**.
5. Exports **4 ready-to-use files**: master archive, SFT exercises, DPO preference pairs, and workspace skill notes—with one-step `setup` (background watcher + 22:00 daily report).

```mermaid
flowchart LR
    B["Chef (Harness B: Antigravity / Codex / Claude Code)"] --> CAP["3-Path Capture (A Logs / B Protocols / C Snapshots)"]
    CAP --> CORE["Stable Core (Scrub / ATIF v2.0 / Brotli q6 / SQLite WAL)"]
    CORE --> COMP["Translator (TargetProfile + 0-LLM Roundtrip)"]
    COMP --> OUT["4 Tracks (ATIF / SFT / DPO / SKILL.md)"]
    OUT --> A["Any Apprentice (Harness A: 13 MCP Tools / CLI)"]
```

---

## 2. Why an Onion Architecture Instead of Embedding Inside One Host?

- **Analogy**: Put the camera and workbench in the **shared hallway**, not locked inside one apprentice's closet—with **rock-solid internals (unchanged for years)** and **thin swappable adapters on the outside**.
- **Without this split**:
  1. **Host sandboxing**: Apprentices are often restricted to one project folder and can't read `~/.gemini/antigravity/`, `~/.codex/`, or `~/.claude/`.
  2. **Host lock-in breaks quickly**: Preview plugin APIs churn constantly; **MCP (13 standard tools) + `SKILL.md` + CLI** works across any Harness A.
  3. **Fault isolation**: If one vendor changes its log format tomorrow, only that thin outer adapter errors out—every other source and Path C snapshots keep running.

---

## 3. Capture Paths A / B / C

### 3.1 Path A: Reading the Chef's Logbook (Local Adapters)
- Reads Antigravity `transcript_full.jsonl`, Codex CLI `rollout-*.jsonl`, and Claude Code `projects/*.jsonl`.
- **Battle-tested fixes**:
  - Prefers `transcript_full.jsonl` over compact summaries that shrink over time.
  - **`resolveTranscriptRewinds()`**: When Antigravity retries/rewinds, it appends duplicate `step_index` branches. Wheelbarrow drops overwritten branches and emits dense unique `0..N-1` indices so SQLite never crashes.
  - Links subagent transcripts (`invoke_subagent` / `subagents/`) back to their parent.
  - **Deferred cursors & auto-heal**: Cursors commit only **after** SQLite persistence succeeds; inconsistent legacy rows (`step_count != COUNT(steps)`) auto-heal on the next `sync`.
  - Splits sequential Codex tool calls cleanly, merges Claude Code streaming chunks by `message.id`, handles lowercase `MultiEdit` `edits`, and warns before Claude Code's 30-day log cleanup.

### 3.2 Path B: The Open-Protocol Switchboard (Loopback Proxy + OTLP)
- For Codex CLI, Aider, and Claude Code (API mode), a loopback `127.0.0.1` proxy + OTLP collector captures **all available tool schemas** (including unused distractors), teaching small models *which* tool to pick.
- Strictly loopback with SSRF guards, preserves gateway prefixes (`/openai/v1`), caps memory with ring buffers, and skips decoding truncated compressed streams. For proprietary Antigravity channels, **never uses TLS MITM**—only static catalogs + MCP config enrichment.

### 3.3 Path C: A Second Pocket Snapshot Book (Dual-Backend Shadow Snapshot)
- Takes isolated snapshots at `T0` (start), `T_step` (save), `T_agent_end` (idle), and `T_human_final` (`git commit`) inside `<dataDir>/shadows/`—**never touching your repo's `.git/`**.
- Automatically switches to pure-Node `native-cas` if `git` isn't installed.
- **Two-layer default automation**: Running `wheelbarrow-mcp` automatically turns on **5-min local sync + startup Brotli compaction + 22:00 daily report (with Disk Storage)** without editing OS tasks. For persistence after closing Harness A, use `wheelbarrow setup` (or MCP `wheelbarrow_daemon` / `wheelbarrow_schedule`), which always prints the exact off switches. Windows OS tasks use silent `.vbs` launchers preserving custom data dirs.
- Zero-edit Q&A sessions stay `UNCOMMITTED`, and consecutive tasks chain cleanly without mixing edits.

---

## 4. Storage Core: ATIF v2.0 + Brotli q6 + SQLite WAL + Deduped Blobs

- **ATIF v2.0**: One universal internal currency so cleaning, compiling, and exporting only ever speak one schema.
- **Why default to lossless Brotli q6 instead of truncating content?**
  - Real measurements across 266 sessions showed **81% of observation bytes came from `read_file` source code**. Truncating code observations forces small models to memorize edits without seeing the lines—teaching hallucinations!
  - **Brotli q6** compresses repetitive code across megabyte windows **losslessly** (3.5–5× smaller, ~0.06s decompress).
- **Hygiene & deduplication**: Sync events live in SQLite `sync_events` (no more hundreds of tiny `stream.atif-e.jsonl` files); repeated `candidate_tools` deduplicate into SQLite `tool_catalogs`; `PRAGMA wal_checkpoint(TRUNCATE)` runs automatically after syncs and on close.
- **Commit-before-disk & UTF-8-safe blobs**: SQLite transactions `COMMIT` **before** atomically writing `.jsonl.br`. Payloads > 16 KiB compress into `blobs/sha256/<ab>/<hash>.br` (hash computed on raw bytes), backing off multi-byte UTF-8 boundaries so CJK text never garbles.
- **Export `--gzip` & `--trim-shell-logs`**: HuggingFace/LLaMA-Factory read `.jsonl.gz` natively; `--trim-shell-logs` trims **only** noisy shell logs while keeping source code untouched.

---

## 5. Minimal-Prior Cleaner: Why Less Guesswork Is Better

Early v1 drafts proposed hardcoded `1.5x` weights for recovery fixes and treating `USER_CANCELED` as a negative sample. Real usage showed those are arbitrary assumptions—clicking Cancel might just mean you had a better idea or had to close your laptop. So **`v1.0.0`** records objective facts only and limits automatic pruning to deterministic dead loops (optional via `--no-prune-loops`).

---

## 6. `TargetProfile` Translator & 0-LLM Roundtrip Verification

Different agents name tools differently (`edit_file` vs `edit`, `Target`/`Replacement` vs `old_str`/`new_str`). Wheelbarrow normalizes everything into **8 canonical primitives** (`fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`) plus `mcp.call`, then compiles via declarative YAML/JSON `TargetProfile` tables stored in writable `<dataDir>/profiles/`.

**0-LLM Roundtrip** needs **zero model calls** and **zero unique-answer assumptions**: it simply replays the **translated** `write`/`edit` calls onto `T0` in memory and checks whether the result matches `T_agent_end`. It skips `is_error: true` calls so valuable error→diagnose→fix traces pass cleanly. If a trace fails Roundtrip, only Track 1 (`sft.jsonl`) is skipped—Track 2 (`dpo.jsonl`) stays intact.

---

## 7. Scrubbing, Compliance Gates ②/④ & 3-Layer Blacklist

- **Pre-blob & structured pre-export scrubbing**: Keys, tokens, JWTs, URLs, emails, private IPs, and real paths (including JSON `\\`) are masked before saving blobs. Exports scrub content fields **before** `JSON.stringify` (never corrupting JSON keys or Git SHAs) and block (`COMPLIANCE_BLOCKED`) on unresolved high-risk findings.
- **Gate ② (Licenses)**: Auto-detects `package.json` (incl. `SEE LICENSE IN`), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING`, and dual SPDX expressions (`MIT OR Apache-2.0`). `--license-policy permissive-only` keeps only permissive repos.
- **3-Layer Blacklist**: (1) Workspace `.wheelbarrow-private` / `ignore . --marker` (walks parent dirs); (2) Timed `pause --for 2h`; (3) Per-trajectory `mark <id> --private` (preserved across re-syncs, allowlist-only DPO merge).
- **Safe host config writes**: `.bak` backups, idempotent TOML upsert, refusal to clobber JSONC.

---

## 8. The 4 Export Tracks

1. **`cleaned.atif.jsonl`**: Clean, CoT-stripped, path-virtualized master archive.
2. **`sft.jsonl`**: OpenAI `messages` + `tools` (or ShareGPT). Train with **Assistant-Only Loss Masking**—grade only what the assistant generated, not user prompts or giant tool outputs.
3. **`dpo.jsonl`**: Objective human post-edit pairs (`rejected` = agent diff, `chosen` = final committed diff).
4. **`skills/<project>/SKILL.md`**: Per-workspace verified commands sheet—instant benefit, zero GPU required.

> **Local Eval Replay** (automated holdout test benchmarking of fine-tuned models) is planned for **M4 Roadmap** and is not yet included in `v1.0.0`.

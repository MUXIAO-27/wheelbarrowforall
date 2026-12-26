**English** | [简体中文](../zh-CN/user-guide-101.md) | [Français](../fr/user-guide-101.md) | [Русский](../ru/user-guide-101.md) | [日本語](../ja/user-guide-101.md) | [한국어](../ko/user-guide-101.md)

# Wheelbarrow Quick-Start Guide (`v1.0.0` · Beginner Edition)

> Want zero command-line typing? Jump straight to the **No-CLI Copy-Paste Prompt Playbook** in [README.md](../../README.md).  
> Every command here **strictly matches the real `v1.0.0` (`wheelbarrowforall`) codebase**, with the short CLI command **`wheelbarrow`** (2-letter alias **`wb`**).  
> Note: `v1.0.0` uses **Brotli q6 lossless compression by default** (trajectories `.jsonl.br` + `blobs/*.br` + `tool_catalogs` deduplication + `sync_events` consolidation + automatic SQLite WAL checkpointing). MCP startup automatically compacts legacy uncompressed data and includes a **Disk Storage** breakdown in the daily 22:00 report. **13 `wheelbarrow_*` MCP tools** are included (including `wheelbarrow_compact`).

---

## 1. Understand It in 30 Seconds

Think of Wheelbarrow as a **100% local automatic study assistant** (it never uploads anything to the cloud):
- Keep coding normally with **Antigravity / Codex CLI / Claude Code**—writing code, fixing bugs, running tests.
- Wheelbarrow collects your local sessions (or watches live with `watch` to take isolated snapshots), masks secrets/PII, virtualizes local paths, strips chain-of-thought, resolves transcript rewinds, and optionally prunes dead loops.
- Export produces **4 ready-to-use files**: the clean master archive, SFT exercises, DPO preference pairs, and workspace skill notes.

---

## 2. Three-Step Setup (Node.js >= 22.5)

### Step 1: Install / Build & Initialize

Install **`wheelbarrowforall`** globally directly from GitHub or build from source (on Windows PowerShell, `.\wheelbarrow.cmd` works even when `npm.ps1` is blocked by execution policy; otherwise use `& 'C:\Program Files\nodejs\npm.cmd'`):

```powershell
# Option 1: One-line global install from prebuilt GitHub Release tarball (recommended, no git/build needed)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# Option 2: Build from source (zero runtime dependencies)
npm install
npm run build
.\wheelbarrow.cmd init
```

> **Honest note**: `wheelbarrow init` only creates the data directory without starting a background process. Default data dirs: `%LOCALAPPDATA%\wheelbarrow` (Windows) and `~/.local/share/wheelbarrow` (macOS/Linux). If a legacy `%LOCALAPPDATA%\trajectory-harvester` directory exists, `wheelbarrow status` reports it and stays compatible with `HARVESTER_DATA_DIR` and existing `harvester.db`. To enable the background watcher and 22:00 daily report in one step, run `wheelbarrow setup --host dsh --workspace .` (Step 3 prints the exact disable commands: `wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h`).

### Step 2: Connect Your Local-Model Host (Harness A)

```powershell
# Interactive selector (1–6)
wheelbarrow connect

# Or pass the host directly (add --dry-run first to preview safely)
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

Each host uses its real native config format (**creating a `.bak` backup before writing**):
- **DSH**: auto-detects `~/.dsh/profiles/desktop/cordis.patch.yml` or `web/cordis.patch.yml` (override with `--dsh-profile`), appending `@deepseek-ai/dsh-mcp-client` stdio config idempotently.
- **OpenCode**: merges into `~/.config/opencode/opencode.json` (`mcp.*.type: "local"` command array).
- **Codex CLI**: line-by-line upsert into `~/.codex/config.toml` (`[mcp_servers.wheelbarrow]` and `.env`).
- **Antigravity / Claude Code / Cursor**: merges into `mcpServers` and installs `SKILL.md` (when `--workspace .` is passed, DSH / OpenCode / Codex also write `.agents/skills/wheelbarrow/SKILL.md`).

> **Safety guard**: If an existing JSON config contains comments or trailing commas (JSONC), `connect` **refuses to overwrite it** so other MCP entries are never lost. Copy the `--dry-run` snippet manually in that case.

### Step 3 (Optional): Enable Path B Local Proxy / OTel Collector

Capture complete tool catalogs and timing metrics for **Codex CLI / Aider / Claude Code (API mode)**:

```powershell
# Preview/write config (Codex backs up .bak before safely updating [otel])
wheelbarrow proxy enable codex --dry-run

# Start loopback-only proxy + OTLP collector (127.0.0.1 only; scrubbed into SQLite)
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- Gateways with path prefixes (e.g. `https://proxy.example.com/openai/v1`) keep their `/openai/v1` prefix intact.
- Bounded in-memory ring buffers prevent memory leaks; oversized compressed payloads skip decoding rather than storing garbled bytes; custom words from `redact-words.txt` are scrubbed on ingest.

---

## 3. Daily Usage

### Mode A: Live Snapshots While Working (Recommended for DPO Pairs)

```powershell
wheelbarrow watch --workspace .
```

Records `T0` (start) → `T_step` (each save) → `T_agent_end` (after 10s idle + serialized sync) → `T_human_final` (after `git commit`, computing human post-edit diffs and DPO pairs).
- Consecutive tasks anchor to the prior task's ending snapshot without leaking earlier edits.
- Pressing `Ctrl+C` drains any in-flight sync cleanly before closing SQLite.

### Mode B: Post-Session Sync & Export

```powershell
# 1. Pull the past 24h of local logs
wheelbarrow sync --workspace . --since 24h

# Force re-parse ignoring saved cursors
wheelbarrow sync --workspace . --since 7d --force

# 2. List captured sessions (--verified for passing/committed, --include-private to include private)
wheelbarrow list --workspace .

# 3. Inspect one scrubbed trajectory
wheelbarrow inspect <trajectory_id> --json

# 4. Export all 4 tracks (defaults to <dataDir>/exports/<timestamp>/; optional --gzip & --trim-shell-logs)
wheelbarrow export --workspace . --profile dsh --out ./exports/latest --gzip
```

### Mode C: Control Everything via MCP in Harness A (13 Tools)

Once mounted, **MCP automatically enables 5-minute periodic local sync, startup lossless Brotli compaction, and the built-in 22:00 daily report checker** without modifying OS tasks (`scope: "in_process"` toggles auto-report):

| Tool | Purpose |
| :--- | :--- |
| `wheelbarrow_status` | Version, snapshot backend (`git` / `native-cas`), disk storage stats, pause/daemon/schedule/`mcpRuntime` state, adapter health |
| `wheelbarrow_sync` | Incremental or forced (`force: true`) sync + snapshot correlation |
| `wheelbarrow_list` | List sessions, status tags, and `repo_license` (`onlyVerified`, `includePrivate`) |
| `wheelbarrow_inspect` | Compact scrubbed summary + optional paginated `includeSteps: true` |
| `wheelbarrow_mark` | Tag a trajectory as `private` or `exportable` |
| `wheelbarrow_privacy` | Ignore/unignore/list workspaces, timed pause/resume, add/remove/list custom redact words (`redact-words.txt`) |
| `wheelbarrow_export` | 4-track export (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | Generate `<dataDir>/reports/YYYY-MM-DD.md` (with Disk Storage breakdown) |
| `wheelbarrow_schedule` | Toggle/inspect daily 22:00 local report (`scope: "in_process" \| "os"`; silent `.vbs` launcher on Windows) |
| `wheelbarrow_daemon` | Start/stop/install/uninstall/inspect background watcher daemon (`dryRun`) |
| `wheelbarrow_compact` | Losslessly compact local storage (Brotli q6, dedup catalogs, remove legacy stream files, checkpoint WAL) |
| `wheelbarrow_purge` | Delete old/workspace data (safe dry-run preview unless `confirm: true`) |
| `wheelbarrow_profile_init` | Scaffold a custom `TargetProfile` YAML in writable `<dataDir>/profiles/` |

To run MCP over loopback Streamable HTTP (`Origin`-checked, 5 MiB limit):

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. Other Handy Commands

```powershell
# Capture a manual snapshot
wheelbarrow snapshot --workspace . --phase T0

# Direct import of a standard ATIF v2.0 JSONL file (no adapter needed)
wheelbarrow ingest --atif ./my-session.atif.jsonl --workspace .

# Show proxy environment variable hints for Codex / Claude Code / Aider
wheelbarrow proxy env claude-code

# Scaffold a custom TargetProfile in writable <dataDir>/profiles/
wheelbarrow profile init my-agent --shell bash

# Trigger lossless compaction and space cleanup manually
wheelbarrow compact
```

---

## 5. 3-Layer Blacklist Privacy Controls

| Scenario | Command |
| :--- | :--- |
| Keep a project (and all subdirectories) confidential | `wheelbarrow ignore . --marker` (writes blacklist + `.wheelbarrow-private`) |
| Re-enable capture for a project | `wheelbarrow unignore .` |
| List ignored workspaces | `wheelbarrow ignored` |
| Pause capture temporarily (auto-resumes) | `wheelbarrow pause --for 2h` |
| Resume early | `wheelbarrow resume` |
| Hide one trajectory (preserved across re-syncs) | `wheelbarrow mark <id> --private` (restore with `--exportable`) |
| Review trajectories one by one before export | `wheelbarrow export --workspace . --review` |
| Add/remove/list custom company or client words | `wheelbarrow redact add "SecretClient"` / `remove "SecretClient"` / `list` |
| Purge one workspace + orphan blobs/catalogs/snapshots | `wheelbarrow purge --workspace .` |
| Purge data older than 30 days + GC | `wheelbarrow purge --older-than 30d` |

> **Leak protection**: Even when exporting a subset (`--review`), pre-existing DPO pairs belonging to excluded or `private` trajectories are **never** merged into `dpo.jsonl`.

---

## 6. Understanding the 4 Export Tracks

| File | Plain Meaning | How to Use |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | Scrubbed, CoT-stripped, path-virtualized **master archive** | Keep long-term; recompile for any future harness without re-capturing |
| **`sft.jsonl`** | Translated **exercise set** (OpenAI default, or `--sft-format sharegpt`) | Train with LLaMA-Factory / Unsloth / Axolotl using **assistant-only loss masking** |
| **`dpo.jsonl`** | **Preference pairs** (`rejected` = agent diff, `chosen` = final committed diff) | Generated strictly from objective human post-edits by default; `USER_CANCELED` is never auto-penalized |
| **`skills/<project>/SKILL.md`** | **Per-workspace skill sheet** | Drop directly into your agent's `skills/` directory—no GPU needed |

Export tips:
- Defaults to verified/committed trajectories only; add `--include-unverified` to include everything.
- Defaults to pruning deterministic dead loops; add `--no-prune-loops` to keep them.
- Add `--gzip` to write training-ready `.jsonl.gz` files directly readable by HuggingFace / LLaMA-Factory.
- Add `--trim-shell-logs` to trim only verbose shell outputs while keeping `read_file` / `edit_file` source code 100% lossless.
- Experimental negative pairs require explicit `--dpo-include-loops` or `--dpo-include-interrupts`.

---

## 7. FAQ

**Q1: I forgot to start `watch` before coding. Am I out of luck?**  
As long as Antigravity / Codex / Claude Code still keeps local session logs, run `wheelbarrow sync --workspace . --since 7d` to recover them. Without `T0/T_agent_end` snapshots, Roundtrip reports `SKIPPED_NO_SNAPSHOT` and skips human post-edit DPO pairs.

**Q2: Does it touch my `.git/` folder? Are Unicode filenames and `**` gitignore globs safe?**  
Never touches your repo's `.git/`. Snapshots stay isolated in `<dataDir>/shadows/` (auto-falling back to pure-Node `native-cas` if `git` is absent). Unicode/space paths and `**` globstars are supported; `.env`, `*.pem`, `*.key`, etc. are force-ignored; zero-edit Q&A sessions stay `UNCOMMITTED`.

**Q3: An older version left partial rows in SQLite. How do I fix it?**  
Upgrade to **`v1.0.0`** and run a normal `sync` (or `wheelbarrow_sync`). Inconsistent `step_count != COUNT(steps)` rows trigger automatic self-healing resync bypassing cursors. You can also pass `--force` / `force: true`.

**Q4: Do Antigravity rewinds or retries cause `UNIQUE constraint` errors?**  
No. `resolveTranscriptRewinds()` and `normalizeStepIndices()` keep the latest branch and emit dense unique `0..N-1` indices.

**Q5: Is secret scrubbing 100% infallible?**  
**No automated scrubber is 100% infallible** (best-effort defense). Scrubbing and path virtualization (including JSON-escaped `\\`) run before writing >16 KiB blobs, with UTF-8-safe truncation, plus a pre-export red-light scan (`COMPLIANCE_BLOCKED`). Always review with `inspect` or `export --review` before publishing datasets.

**Q6: If I hit Cancel midway, does Wheelbarrow treat it as an AI mistake?**  
No. It records `USER_CANCELED` factually and excludes it from DPO negatives by default.

**Q7: How do I support a brand-new local coding agent later?**  
Run `wheelbarrow profile init my-agent`, edit the YAML mapping in writable `<dataDir>/profiles/` (supports quoted `#` comments, consistent indentation, or JSON), and re-run `wheelbarrow export --profile my-agent`.

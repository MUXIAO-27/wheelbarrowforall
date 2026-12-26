**English** | [简体中文](./README.zh-CN.md) | [Français](./README.fr.md) | [Русский](./README.ru.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md)

# Wheelbarrow (小推车) — `wheelbarrowforall`

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**Local-first, harness-agnostic coding agent trajectory collector**, privacy & compliance guard, **0-LLM Roundtrip** retargeter, **default Brotli q6 lossless storage**, daily 22:00 reporter (with disk usage), and 4-track exporter (`cleaned.atif.jsonl` / `sft.jsonl` / `dpo.jsonl` / `skills/*/SKILL.md`, optional `--gzip` & safe `--trim-shell-logs`).

> **Zero runtime dependencies**: Runs purely on Node.js built-ins (`node:sqlite`, `node:http`, `node:https`, `node:zlib`, `node:crypto`, `node:fs`). `typescript` and `@types/node` are development-only dependencies.  
> **100% local by default**: Everything stays on your computer. Zero cloud telemetry, zero automatic upload.  
> **Why "Wheelbarrow"?** Read [NAMESTORY.md](./NAMESTORY.md) · **Author's stance:** [MANIFESTO.md](./MANIFESTO.md) · **Legal license:** [MIT License](./LICENSE).

---

## Install (`wheelbarrowforall`)

```bash
# One-line global install from prebuilt GitHub Release tarball (no git or build needed; gives you `wheelbarrow`, `wb`, `wheelbarrowforall`, and `wheelbarrow-mcp`)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# Or run directly without global install
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*(Requires **Node.js `>= 22.5.0`**. Older `@muxiao/wheelbarrow` and `trajectory-harvester` data directories remain seamlessly compatible.)*

---

## No-CLI Copy-Paste Prompt Playbook (Control Everything in Chat)

Don't want to touch a terminal? After connecting Wheelbarrow to your Harness A (DSH, Antigravity, Claude Code, Codex CLI, OpenCode, or Cursor), just copy and paste these prompts:

| What you want to do | Copy & paste this to your AI assistant |
| :--- | :--- |
| **Install & set up (one step)** | `Install Wheelbarrow globally (npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz), run "wheelbarrow setup --host <your-host> --workspace .", and tell me how to turn off the background watcher and 22:00 daily report anytime.` |
| **Check status** | `Check Wheelbarrow status: how many sessions were captured, is the background watcher running, is the 22:00 daily report enabled, and how much disk space is used?` |
| **Sync recent work** | `Use Wheelbarrow to sync my coding trajectories from the past 24 hours in this workspace.` |
| **Force full re-sync** | `Run a forced Wheelbarrow sync (force: true) for the past 7 days and show me any warnings.` |
| **Exclude a secret project** | `This project is confidential. Use Wheelbarrow to ignore this workspace and create a .wheelbarrow-private marker file.` |
| **Pause temporarily** | `Pause Wheelbarrow for 2 hours so I can work on private stuff.` |
| **Hide one trajectory** | `Mark trajectory <trajectory_id> as private in Wheelbarrow so it is never exported.` |
| **Add custom redact word** | `Add "AcmeSecretClient" to Wheelbarrow's custom redact word list.` |
| **Generate today's report** | `Run Wheelbarrow's daily report and summarize today's captured sessions, licenses, disk usage, and adapter health.` |
| **Compact local storage** | `Run Wheelbarrow's lossless storage compaction (Brotli q6 + dedup + WAL cleanup) and tell me how much space was saved.` |
| **Toggle 22:00 schedule** | `Turn on (or turn off) Wheelbarrow's daily 22:00 local report schedule.` |
| **Safe export (permissive only)** | `Export only verified, permissive-licensed trajectories with Wheelbarrow for DSH (use gzip: true if smaller files are helpful). Show me the compliance summary first.` |
| **Clean old data safely** | `Preview how much Wheelbarrow data is older than 30 days. Do NOT delete until I confirm.` |

---

## One-Step Setup (CLI)

```bash
# If installed globally from the GitHub Release tarball:
wheelbarrow setup --host dsh --workspace .

# Or build from source (zero runtime dependencies):
npm install
npm run build
node dist/packages/mcp-cli/src/cli.js setup --host dsh --workspace .

# Windows PowerShell shortcut (from source repo):
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### Step 3 Transparency — How to Stop or Disable Anytime

`wheelbarrow setup` **always** prints these exact one-line controls (you can also pass `--no-daemon`, `--no-schedule`, or `--dry-run` during setup):

```powershell
# Stop the running background watcher right now
wheelbarrow daemon stop

# Remove background watcher login autostart (Task Scheduler / LaunchAgent / systemd --user)
wheelbarrow daemon uninstall

# Turn off the daily 22:00 local report schedule
wheelbarrow schedule off

# Pause all capture temporarily (auto-resumes)
wheelbarrow pause --for 2h
```

> **Note**: Simply loading `wheelbarrow-mcp` inside any Harness A turns on a built-in, zero-intrusion **5-minute local catch-up sync**, **startup lossless Brotli compaction**, and **22:00 local daily report checker** automatically (zero OS tasks modified, zero upload). Run `wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install` only if you also want persistence after closing Harness A.

---

## Compliance & Privacy Safeguards (Gates ② & ④ + 3-Layer Blacklist)

- **Gate ② — Repository License Detection (`detectRepoLicense`)**
  - Automatically scans `package.json` (including `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml`, and `LICENSE` / `COPYING` files (plus SPDX `OR`/`AND`/`WITH` expressions) and tags each session with SPDX ID & category (`permissive` / `weak-copyleft` / `copyleft` / `proprietary_or_unknown`).
  - Export with **`--license-policy permissive-only`** to allow only permissive open-source repositories.
- **Gate ④ — PII & Custom Word Redaction + Pre-Export Block**
  - Built-in zero-dependency scrubber masks API keys, GitHub/AWS/Stripe/Slack/HF/Google tokens, private keys, JWTs, URL basic auth, emails (skipping `example.com`/noreply), **calendar + GB 11643-1999 checksum-validated 18-digit CN Resident IDs**, **IIN + Luhn-validated payment cards**, phone numbers (alphanumeric boundaries protect Git SHAs), private RFC1918 IPv4 addresses (preserving `127.0.0.1`), and user terms from `<dataDir>/redact-words.txt` (`wheelbarrow redact add|remove|list`).
  - Runs structured pre-serialization scrubbing + red-light scanning right before writing exports: unresolved high-risk items **block export** (`COMPLIANCE_BLOCKED`) unless explicitly overridden with `--allow-flagged`.
  - Non-blocking detection of optional OSI-permissive CLI scanners on `PATH`: **`gitleaks`** (MIT), **`scancode`** (Apache-2.0), and **`licensee`** (MIT).
- **3-Layer Blacklist Privacy**
  - Ancestor-walking `.wheelbarrow-private` (backwards-compatible with legacy `.harvester-private`) / `wheelbarrow ignore . --marker`.
  - Timed global pause (`wheelbarrow pause --for 2h`).
  - Per-trajectory `wheelbarrow mark <id> --private` (preserved across re-syncs), allowlist-only DPO merging, and interactive `wheelbarrow export --review`.

---

## Default Lossless Storage (Brotli q6)

No CLI needed — Wheelbarrow compresses and cleans automatically:
- **Trajectories & Blobs**: stored losslessly as **Brotli quality 6** (`trajectory.atif.jsonl.br`, `blobs/sha256/<ab>/<hash>.br`). Legacy uncompressed files are read transparently and **auto-compacted** when MCP starts (or on demand via `wheelbarrow compact` / `wheelbarrow_compact`).
- **Deduplication & Hygiene**: `candidate_tools` schemas are deduplicated into SQLite `tool_catalogs`; sync events live in SQLite `sync_events` (eliminating `stream.atif-e.jsonl` file clutter); SQLite WAL is checkpointed automatically after syncs and on close.
- **Exports**: add **`--gzip`** (`gzip: true`) for training-ready `.jsonl.gz`, and optional **`--trim-shell-logs`** (`trimShellLogs: true`) to trim only verbose shell outputs while keeping `read_file` / `edit_file` source code 100% lossless.
- **Visibility**: `wheelbarrow status` and the daily 22:00 report both show a **Disk Storage** breakdown (total MB, files, compressed/raw counts, DB + WAL size).

---

## MCP Tools (13 Tools)

Exposed by `wheelbarrow-mcp` (Stdio default, or `--http --port 18433` on `127.0.0.1` with `Origin` validation and 5 MiB limit):

| Tool | Purpose |
| :--- | :--- |
| `wheelbarrow_status` | Version, data dir, snapshot backend (`git`/`native-cas`), disk storage stats, pause/daemon/schedule/`mcpRuntime` state, counts, adapter health |
| `wheelbarrow_sync` | Incremental or forced (`force: true`) sync from Harness B logs + snapshot correlation |
| `wheelbarrow_list` | List sessions with status tags, `repo_license`, and privacy labels |
| `wheelbarrow_inspect` | Scrubbed summary + optional paginated `includeSteps: true` |
| `wheelbarrow_mark` | Mark a trajectory `private` or `exportable` |
| `wheelbarrow_privacy` | `ignore`, `unignore`, `list_ignored`, `pause`, `resume`, `add_redact_word`, `remove_redact_word`, `list_redact_words` |
| `wheelbarrow_export` | 4-track export with Gate ② `licensePolicy`, Gate ④ PII/custom-word blocking, optional `gzip`, and `trimShellLogs` |
| `wheelbarrow_report` | Generate `<dataDir>/reports/YYYY-MM-DD.md` daily status report (includes Disk Storage section) |
| `wheelbarrow_schedule` | Manage daily 22:00 local report (`status` / `on` / `off`, optional `scope: "in_process" \| "os"`, `dryRun`) |
| `wheelbarrow_daemon` | Manage local background watcher daemon (`status` / `start` / `stop` / `install` / `uninstall`, `dryRun`) |
| `wheelbarrow_compact` | Losslessly compact local storage (Brotli q6, dedup catalogs, remove legacy stream files, checkpoint WAL) |
| `wheelbarrow_purge` | Delete old/workspace data (safe dry-run preview unless `confirm: true`) |
| `wheelbarrow_profile_init` | Scaffold a custom `TargetProfile` YAML in writable `<dataDir>/profiles/` |

---

## Documentation (6 Languages) & Verification

```bash
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| Document | Description |
| :--- | :--- |
| [NAMESTORY.md](./NAMESTORY.md) | Why "Wheelbarrow" (小推车)? — The 1948 Huaihai Campaign story ([6 languages](./docs/en/NAMESTORY.md)) |
| [MANIFESTO.md](./MANIFESTO.md) | Non-binding author's stance declaration ([6 languages](./docs/en/MANIFESTO.md)) |
| [docs/en/user-guide-101.md](./docs/en/user-guide-101.md) | Beginner-friendly quick-start guide (`v1.0.0`) |
| [docs/en/design-v2-universal.md](./docs/en/design-v2-universal.md) | Universal onion architecture & implementation spec (`v1.0.0`) |
| [docs/en/design-explained-101.md](./docs/en/design-explained-101.md) | Plain-language module-by-module design walkthrough (`v1.0.0`) |

## Backwards Compatibility (from `@muxiao/wheelbarrow` / `trajectory-harvester`)

- Reads both `WHEELBARROW_DATA_DIR` and legacy `HARVESTER_DATA_DIR`.
- Honors both `.wheelbarrow-private` and legacy `.harvester-private`.
- Reuses existing `harvester.db` inside a data directory if `wheelbarrow.db` does not exist yet (and auto-migrates new schema tables/columns safely).
- Reports `legacyDataDirDetected` in `wheelbarrow status` if an old `%LOCALAPPDATA%\trajectory-harvester` directory exists.

## Responsible Use & Non-Affiliation

Independent open-source project, **not affiliated with, endorsed by, or sponsored by** Google (Antigravity / Gemini), OpenAI (Codex CLI), Anthropic (Claude Code), DeepSeek (DeepSeek Harness / DSH), OpenCode, or Cursor.

## License

This software is legally licensed under the pure standard **[MIT License](./LICENSE)** © 2026 MUXIAO. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).  
For the author's non-binding personal statement, see [MANIFESTO.md](./MANIFESTO.md); for the project's naming story, see [NAMESTORY.md](./NAMESTORY.md).

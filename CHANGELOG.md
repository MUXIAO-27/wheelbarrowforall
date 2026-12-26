# Changelog

## [1.0.0] - 2026-12-26

### Changed & Added
- **First stable release (`v1.0.0`) — npm package renamed to `wheelbarrowforall`** (unscoped short name, zero runtime dependencies, Node.js `>= 22.5.0`). `KNOWN_PKG_NAMES` keeps backwards compatibility with `@muxiao/wheelbarrow` and legacy names.
- **Project Manifesto & Name Story**: kept `LICENSE` as pure unmodified standard MIT (`Copyright (c) 2026 MUXIAO`) to preserve GitHub's MIT license detection, and added bundled [`MANIFESTO.md`](./MANIFESTO.md) (author's non-binding open-source distillation stance) and [`NAMESTORY.md`](./NAMESTORY.md) (the 1948 Huaihai Campaign wheelbarrow story) in all 6 languages.
- **Full 6-language documentation suite**: published synchronized READMEs (`README.md`, `README.zh-CN.md`, `README.fr.md`, `README.ru.md`, `README.ja.md`, `README.ko.md`) and symmetric `docs/<lang>/` folders (`MANIFESTO.md`, `NAMESTORY.md`, `user-guide-101.md`, `design-v2-universal.md`, `design-explained-101.md`) with top language-switcher bars. Archived the historical v1 draft under `docs/archive/design-v1-dsh-antigravity.md`.

## [0.5.0] - 2026-12-26

### Added
- **Default lossless Brotli q6 storage (zero-CLI)**: trajectories now persist atomically as `trajectory.atif.jsonl.br` and content-addressed blobs as `blobs/sha256/<ab>/<hash>.br` (SHA-256 stays computed on uncompressed bytes for full backwards compatibility). `readTextAuto()` reads `.br`, `.gz`, and legacy uncompressed `.jsonl` transparently.
- **Storage hygiene & deduplication**: consolidated sync events into SQLite `sync_events` (eliminating `stream.atif-e.jsonl` file clutter); deduplicated repeated `candidate_tools` schemas into SQLite `tool_catalogs` (with automatic hydration on `getTrajectory()` and `garbageCollectToolCatalogs()`); added automatic `PRAGMA wal_checkpoint(TRUNCATE)` after syncs and on close.
- **Zero-CLI auto-compaction & 13th MCP tool `wheelbarrow_compact`**: `wheelbarrow-mcp` automatically compacts legacy uncompressed data (`.jsonl`, raw blobs, `stream.atif-e.jsonl`, or WAL > 2 MiB) on startup (disable with `WHEELBARROW_DISABLE_AUTO_COMPACT=1`), serialized cleanly on `syncQueue`. Added CLI `wheelbarrow compact [--json]` and MCP `wheelbarrow_compact`.
- **Disk Storage dashboard**: added `storage: StorageStats` to `wheelbarrow status` / `wheelbarrow_status` and a `## Disk Storage` section to the daily 22:00 Markdown report (total MB, files, compressed/raw counts, DB + WAL MB, tool catalogs, and legacy migration note).
- **Export `--gzip` & safe `--trim-shell-logs`**: `wheelbarrow export --gzip` (`gzip: true`) outputs training-ready `.jsonl.gz` files; `--trim-shell-logs` (`trimShellLogs: true`) trims only oversized shell command outputs with UTF-8-safe head/tail slicing while keeping `read_file` / `edit_file` / `write_file` source code 100% lossless.

### Fixed
- Updated `garbageCollectBlobs()` and `garbageCollectShadowCas()` to read `.br` trajectories via `readTextAuto()` and strip `.br` suffix before checking live blob hashes.
- Self-audit cleanup inside `compactStorage()`: handles transiently locked raw files on Windows, cleans redundant sibling `trajectory.atif.jsonl` when `.br` exists, and removes stray `.tmp.*` files.

## [0.4.0] - 2026-12-25

### Changed & Rebranded
- Rebranded project to **小推车 / Wheelbarrow** (npm: **`@muxiao/wheelbarrow`** because `wheelbarrow` is already taken on npm; GitHub: `MUXIAO/wheelbarrow`; CLI bins: `wheelbarrow`, `wb`, `wheelbarrow-mcp`; Windows shortcut: `wheelbarrow.cmd`).
- MCP tools renamed to `wheelbarrow_*` and expanded from **7 → 11 tools** (`wheelbarrow_privacy`, `wheelbarrow_report`, `wheelbarrow_schedule`, `wheelbarrow_purge` with safe preview).
- Default data dir moved to `%LOCALAPPDATA%\wheelbarrow` / `~/.local/share/wheelbarrow` and DB to `wheelbarrow.db`, with full backwards compatibility for `HARVESTER_DATA_DIR`, `.harvester-private`, and existing `harvester.db`.

### Added
- **One-step `wheelbarrow setup` (Option 2A watcher + Option 3A 22:00 daily report)**: initializes local storage, registers workspace, connects Harness A MCP config with `.bak` backup, optionally installs/starts local-only background watcher daemon (`wheelbarrow daemon`), optionally schedules daily 22:00 deterministic report (`wheelbarrow schedule`), and **explicitly prints one-line stop/disable commands** at Step 3.
- **MCP startup catch-up sync**: `wheelbarrow-mcp` runs a quiet non-blocking 24h local sync on startup (disable with `WHEELBARROW_DISABLE_AUTO_SYNC=1`).
- **Deterministic daily reporter (`packages/mcp-cli/src/reporter.ts`)**: generates `<dataDir>/reports/YYYY-MM-DD.md` via `wheelbarrow report --daily` or `wheelbarrow_report`.
- **Cross-platform OS scheduler & daemon (`scheduler.ts`, `daemon.ts`)**: Windows Task Scheduler, macOS `launchd`, Linux `crontab` / `systemd --user` with full `--dry-run` preview support.
- **Compliance Gate ② (`detectRepoLicense`)**: auto-tags every session's `repo_license` and `repo_license_category` from `package.json`, `Cargo.toml`, `pyproject.toml`, and `LICENSE`/`COPYING`; export supports `--license-policy permissive-only`.
- **Compliance Gate ④ (PII + Custom Redact Words + Pre-Export Red-Light Block)**: built-in zero-dependency redaction for emails (safe domains skipped), GB 11643-1999 checksum-validated CN Resident IDs, Luhn-validated payment cards, phone numbers, RFC1918 private IPs (preserving `127.0.0.1`), and `<dataDir>/redact-words.txt` (`wheelbarrow redact add/list`). Final export scan blocks (`COMPLIANCE_BLOCKED`) on unresolved sensitive items unless `--allow-flagged` is set. Detects optional external scanners (`gitleaks`, `scancode`, `licensee`).
- **Full Chinese README (`README.zh-CN.md`)** and prominent **No-CLI Copy-Paste Prompt Playbook** in both English and Chinese READMEs.

### Hardened (v0.4.0 Self-Audit Fixes)
- **Per-trajectory Gate ② license detection & SPDX expressions**: `syncWorkspace()` (even without `--workspace`) and `ingestAtif()` now call cached `detectRepoLicense()` per trajectory; added `OR`/`AND`/`WITH` SPDX expression evaluation and `package.json` `SEE LICENSE IN <file>` resolution.
- **Structured pre-serialization export scrubbing**: replaced post-`JSON.stringify` regex scrubbing in `exportFourTracks()` with structured content-field scrubbing (prevents invalid JSONL on quotes/custom words matching JSON keys, and always scrubs soft PII on legacy pre-v0.4 DBs even when `redact-words.txt` is empty while preserving high-risk `COMPLIANCE_BLOCKED` detection).
- **PII scrubber & compliance validation**: switched PII regex boundaries to alphanumeric (`(?<![A-Za-z0-9_])`) so Git/hex SHAs are never corrupted while Chinese-adjacent phones are still masked; validated real calendar dates in `isValidCnResidentId()`; rejected all-same-digit and non-IIN strings in `isValidLuhnCard()`; expanded `scanComplianceFlags()` to cover GitHub/AWS/Stripe/Slack/HF/Google/Bearer tokens.
- **Cross-platform daemon, scheduler & reporter**: added silent Windows `.vbs` launcher preserving custom `--data-dir`/`WHEELBARROW_DATA_DIR` (eliminates visible console window and `/TR` length limit); fixed Linux last-line crontab removal (`crontab -r`); added macOS XML escaping, systemd quoting, single-instance PID guard, graceful `daemon.stop` shutdown, active workspace auto-discovery, and resilient `setup()` error isolation (no duplicate spawn on macOS/Linux); enforced strict ISO date validation and `--workspace` filtering in `generateDailyReport()`.
- **Engine, MCP & CLI polish**: serialized `syncWorkspace()` with graceful MCP shutdown draining (`waitForIdle()`); added custom redact words to proxy/OTLP ingestion; validated `profileId` against path traversal; wrote workspace `SKILL.md` for DSH/OpenCode/Codex; escaped YAML single quotes in DSH patch; added `redact remove` / `remove_redact_word`, strict subcommand errors, and full human-readable `wheelbarrow status` output (Daemon/Schedule/Redact/Report/Legacy); updated leftover `harvester` warning strings.
- **Two-layer MCP defaults & DSH profile detection (real-world DSH install fixes)**: added built-in zero-intrusion 5-min periodic sync and 22:00 local auto daily report inside `wheelbarrow-mcp` (active by default without touching OS tasks; toggleable via `scope: "in_process"` or `WHEELBARROW_DISABLE_AUTO_REPORT=1`); added 12th MCP tool `wheelbarrow_daemon`; exposed `mcpRuntime` & schedule `mode` in status; auto-detected DSH `~/.dsh/profiles/desktop` vs `web` (`--dsh-profile`).

## [0.3.1] - 2026-12-25

### Fixed
- **Antigravity transcript rewind / duplicate `step_index` crash (`UNIQUE constraint failed: steps.trajectory_id, steps.step_index`)**: added `resolveTranscriptRewinds()` to collapse rewound/retried transcript branches onto the latest branch cleanly, and switched Antigravity emitted steps to dense sequential `0..N-1` indexing (keeping subagent `parentStepIndex` aligned).
- **Defensive step-index normalization & commit ordering**: added shared `normalizeStepIndices()` in `packages/core/src/cleaner.ts`, invoked in `HarvesterStore.saveTrajectory()` (recomputing signals if renumbered) and `ingestAtifFile()`. Disk `trajectory.atif.jsonl` is now written only **after** SQLite `COMMIT` succeeds.
- **Deferred cursor commits**: `syncWorkspace()` now buffers adapter `setCursor()` updates and writes them only after all trajectories for that adapter persist cleanly without throwing.
- **Force resync & automatic self-healing**: added `--force` to `harvester sync` and `force: true` to `harvester_sync` MCP tool; `syncWorkspace()` automatically detects legacy inconsistent `sessions.step_count != COUNT(steps)` rows via `hasInconsistentSessions()` and triggers a self-healing resync.
- Updated `smoke-dist.ts` and `mcp-cli-e2e.test.ts` to assert against `getPackageVersion()` dynamically instead of hardcoded version strings.

## [0.3.0] - 2026-12-25

### Hardened (pre-GitHub Audit Fixes)
- **Node 22 CI compatibility**: switched `build` cleanup to plain JS `scripts/clean-dist.mjs`, switched `license-check` / `test:dist` / CI to run compiled `dist/scripts/*.js`, and fixed `check-licenses.ts` self-skip path under `dist/`.
- **Safe host config updates**: rewrote `upsertTomlSection` with a line-by-line parser (fixes duplicate `[otel]` / `[mcp_servers.*]` sections on repeated `connect`/`proxy enable`), split Codex `.env` upsert, added `.bak` backups across hosts, and refused to clobber unparseable JSONC configs.
- **Privacy & DPO hardening**: `exportFourTracks` and `exportDataset` now use allowlist-only merging for pre-existing `dpo_pairs` (never leaking private/unselected records), `isWorkspaceExcluded` walks ancestor directories, and `saveTrajectory` preserves disk `privacy: 'private'` on re-sync inside a SQLite transaction.
- **Shadow snapshot & Roundtrip fixes**: fixed `.gitignore` `**` globstar escaping, switched `git` `loadTreeFiles` to `ls-tree -z` + chunked `cat-file --batch` (handles Chinese/Unicode paths safely), excluded zero-edit sessions from `COMMITTED_AS_IS`, and skipped failed (`is_error`) edit calls in 0-LLM Roundtrip replay so error-then-fix trajectories survive export.
- **Proxy, OTLP, MCP HTTP, CLI & Adapters**: preserved `--upstream` base path prefix, skipped decoding truncated compressed streams, added ring-buffer caps for proxy/OTLP retention, added `Origin` check + `aborted` 413 guard on HTTP MCP, serialized `watch` sync on `SIGINT`, validated unknown CLI commands before creating `harvester.db`, fixed Claude Code `MultiEdit` lowercase `edits`, Codex post-tool text ordering, Antigravity per-workspace spool cleanup, quote-aware YAML comments/indentation, UTF-8-safe blob truncation, `$&`/`$$` escaping in `renderSystemPrompt`, and listed `harvester_mark` in `SKILL.md`.

### Added
- TypeScript build pipeline (`tsconfig.json` -> `dist/*.js`, `npm run typecheck`, `npm run build`, `npm run test:dist`) with zero runtime dependencies and Node `>= 22.5.0` support.
- `LICENSE` (MIT, MUXIAO), `SECURITY.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `.editorconfig`, `.gitattributes`, and GitHub Actions CI workflow (Ubuntu/Windows/macOS × Node 22/24/26).
- **3-layer blacklist privacy controls**: `.harvester-private` marker file, `harvester ignore` / `unignore` / `ignored`, timed `harvester pause --for <dur>`, per-trajectory `harvester mark <id> --private|--exportable`, `harvester_mark` MCP tool, and interactive `harvester export --review`.
- **Full snapshot-to-DPO pipeline**: `harvester snapshot`, idle `T_agent_end` + `.git/logs/HEAD` `T_human_final` tracking in `watch`, automatic `evaluateAcceptance()` correlation during `sync`, and `final_diff_blob` (`diff(T0, T_human_final)`) as DPO `chosen`.
- **Path B persistence & protocol coverage**: `proxy start` now scrubs and persists captured exchanges and OTLP events into SQLite; added `gzip`/`br`/`deflate` decompression, OpenAI `/v1/responses`, Anthropic SSE streaming, SSRF origin check, and body/capture byte limits.
- **Streamable HTTP MCP transport**: `harvester-mcp --http` (`POST /mcp`, `GET /healthz`, loopback-only) and protocol version negotiation.
- `harvester proxy enable <target>` (safe TOML backup + `[otel]` setup for Codex CLI).
- Interactive TTY host selector in `harvester connect` with accurate DSH `cordis.patch.yml`, OpenCode `opencode.json`, and Codex `config.toml` formats.

### Fixed
- Relative `--workspace .` and Windows case-insensitive `workspaceId` normalization.
- Cross-workspace cursor swallowing in Antigravity, Codex, and Claude Code adapters.
- Antigravity subagent lineage being overwritten by main loop, interleaved `SYSTEM_MESSAGE` pairing, and dead compact fallback branch.
- Codex multi-turn sequential tool calls collapsing into one assistant step.
- Claude Code streaming assistant rows sharing `message.id` splitting into consecutive assistant turns.
- DSH `mcp_name_template` placeholder mismatch (`{{server}}` vs `{server}`).
- Roundtrip verifier now validates translated `mappedArgs` instead of pre-translation canonical args.
- DPO `chosen` changed from incremental post-edit diff to full `diff(T0, T_human_final)` with `pair_id` deduplication; Track 3 `SKILL.md` grouped per workspace.
- Secret scrubbing now runs BEFORE writing >16 KiB observation blobs; Track 0 strips `workspace_root_real`; Shadow snapshots force-ignore `.env`, `*.pem`, `*.key`, and credential files.
- `git` shadow backend resets isolated index and uses NUL-delimited stdin pathspec (fixes phantom deleted files and Windows 32KB `ENAMETOOLONG`); binary files skipped safely.
- SQLite `PRAGMA busy_timeout = 5000`, unlimited export queries, orphan blob garbage collection on `purge`.
- CLI `parseFlags` explicit boolean flag set so `--json` never swallows positional arguments; `initProfile` writes to writable `<dataDir>/profiles/`.
- Centralized version reading from `package.json` and `#!/usr/bin/env node` shebangs on CLI and MCP server.

## [0.2.0] - 2026-12-25

- Initial zero-dependency v2 universal architecture prototype.

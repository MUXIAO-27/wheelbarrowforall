**English** | [简体中文](../zh-CN/design-v2-universal.md) | [Français](../fr/design-v2-universal.md) | [Русский](../ru/design-v2-universal.md) | [日本語](../ja/design-v2-universal.md) | [한국어](../ko/design-v2-universal.md)

# Wheelbarrow v2 Architecture & Engineering Spec (Universal · `v1.0.0`)

> **Project**: **Wheelbarrow (小推车)** (npm: **`wheelbarrowforall`**, GitHub: `MUXIAO-27/wheelbarrowforall`, stable release: **`v1.0.0`**)  
> **Evolution**: Re-architected from [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md) (historical archive, Chinese) around: **harness-agnostic A & B, onion-layered resilience, minimal-prior fidelity, default Brotli q6 lossless storage, 3-layer blacklist privacy + compliance Gates ②/④, one-step `setup` + daily 22:00 reporting (with disk usage), and 4-track export**.  
> **Status**: All M1–M3 capabilities and v0.4.0–v1.0.0 features—default Brotli q6 storage (`trajectory.atif.jsonl.br`, `blobs/*.br`), `sync_events` consolidation, `tool_catalogs` deduplication, automatic SQLite WAL checkpointing, MCP startup auto-compaction & `wheelbarrow compact` / `wheelbarrow_compact`, export `--gzip` & safe `--trim-shell-logs`, **13 `wheelbarrow_*` MCP tools** (Stdio + Streamable HTTP with built-in 5-min sync & 22:00 report), compliance Gates ②/④, and full 6-language documentation—are **shipped in `v1.0.0`**. Automated community parser subprocess invocation and M4 Local Eval Replay remain on the roadmap.  
> **Notice**: Repository license checks apply strictly to **bundled/referenced open-source dependencies** (blocking non-OSI riders). For the author's personal stance and the project's naming story, see [MANIFESTO.md](./MANIFESTO.md) and [NAMESTORY.md](./NAMESTORY.md).

---

## 1. Core Principles

Compared with v1 (coupled to DSH Cordis plugins and hardcoded `1.5x` weights), `v1.0.0` enforces four hard principles:

1. **Harness-Agnostic A & B**
   - **Harness A (Consumer)**: Never locked to one host's preview plugin API; connects universally via **`MCP Server (Stdio / Streamable HTTP) + standard SKILL.md + CLI`**.
   - **Target Retargeting**: Declarative **`TargetProfile`** (YAML/JSON + 8 canonical semantic primitives + `mcp.call` passthrough). `wheelbarrow profile init` writes drafts to writable `<dataDir>/profiles/` (with path-traversal validation).
2. **Onion-Layered Update Resilience**
   - **Stable Core Inside**: ATIF v2.0 + Brotli q6 + SQLite WAL + SHA-256 Blob Store + scrubbing + Shadow Snapshots (`git` / `native-cas`) + open protocols (OpenAI/Anthropic HTTP proxy, OTLP, MCP).
   - **Thin Fault-Isolated Adapters Outside**: Vendor log parsers live on the outermost ring; any single adapter failure marks only that adapter `status: 'error'` without affecting other sources or the core.
3. **Minimal-Prior Fidelity**
   - **Zero hardcoded sampling weights** (removed v1's `1.5x` `RECOVERY_FIX` weight); `USER_CANCELED` is never auto-penalized as a negative sample.
   - Wheelbarrow records objective facts only: `had_tool_error`, `error_resolved_later`, `user_interrupted`, `final_verifier_status`, `acceptance_status`.
4. **4-Track Export**
   - Always emits **Track 0 (`cleaned.atif.jsonl`)** alongside `sft.jsonl`, `dpo.jsonl`, and `skills/<slug>/SKILL.md` so any dataset can be recompiled for future targets without re-capturing.

### 1.1 Four-Layer Onion Architecture

```mermaid
flowchart TD
    subgraph L3["Layer 3: Hot-Swappable Harness B Adapters (Volatile Ring)"]
        A1["Tier 1: Antigravity / Codex CLI / Claude Code"]
        A2["Tier 2 Roadmap: OpenCode / Cline / Gemini CLI / Aider / Windsurf"]
        A3["Community Bridge: Direct ATIF Import + MIT Parser Discovery"]
    end

    subgraph L1["Layer 1: Low-Maintenance Universal Capture (Open Standards)"]
        PC["Path C: Dual-Backend Shadow Snapshot (git / native-cas) + FS Watcher + Env Probe"]
        PB["Path B: 127.0.0.1 HTTP Reverse Proxy + OTLP/HTTP Collector"]
        DI["Direct Ingest: wheelbarrow ingest --atif"]
    end

    subgraph L0["Layer 0: Stable Core wheelbarrowforall (Zero Runtime Deps)"]
        CORR["Snapshot Correlation & normalizeStepIndices"]
        SCRUB["SecretScrubber / PathVirtualizer / Compliance Gates 2 & 4"]
        STORE["ATIF v2.0 + Brotli q6 + SQLite WAL + Deduped Blobs"]
        CLN["Minimal-Prior Cleaner (Objective Tags + Optional Dead-Loop Prune)"]
    end

    subgraph L2["Layer 2: Harness A Integration & Compiler"]
        RET["Declarative TargetProfile Compiler (8 Primitives + mcp.call)"]
        RT["0-LLM Roundtrip Verifier (Replay Passing Mapped Edits)"]
        IFACE["MCP Server (13 Tools, Stdio / HTTP) + SKILL.md + CLI"]
        EXP["4-Track Export: cleaned.atif / sft / dpo / skills"]
    end

    A1 --> CORR
    A2 --> CORR
    A3 --> CORR
    PC --> CORR
    PB --> CORR
    DI --> CORR

    CORR --> SCRUB
    SCRUB --> STORE
    STORE --> CLN
    CLN --> RET
    RET --> RT
    RT --> EXP
    CLN --> EXP
    EXP --> IFACE
```

---

## 2. Outer Ring: Adapters & License Gate

### 2.1 Implemented Tier 1 Adapters & Roadmap

| Tier | Harness B | Status | Implementation Strategy (`v1.0.0`) |
| :---: | :--- | :---: | :--- |
| **Tier 1** | **Antigravity** | ✅ Shipped | Prefers `transcript_full.jsonl` (falls back to `transcript.jsonl`); header-fingerprint & size rewrite detection; **`resolveTranscriptRewinds()` collapses duplicate `step_index` rewind branches** into dense `0..N-1` indices keeping `childRefs.parentStepIndex` aligned; skips interleaved `SYSTEM_MESSAGE` rows during tool pairing; Path B degrades to static schema catalog + MCP config scan (`registry_enrichment`, zero TLS MITM); cleans only emitted workspace `spool/` files |
| **Tier 1** | **Codex CLI** | ✅ Shipped | Parses `rollout-*.jsonl` under `~/.codex/sessions` and `archived_sessions`; splits multi-turn sequential tool calls; preserves post-tool assistant text ordering; subdirectory workspace matching; `proxy enable codex` safely upserts `[otel]` (with `.bak`) |
| **Tier 1** | **Claude Code** | ✅ Shipped | Parses `~/.claude/projects/` JSONL; merges streaming rows sharing `message.id`; supports `MultiEdit` lowercase `edits`; subdirectory workspace matching; links `subagents/`; warns past 25 days (before 30-day auto-cleanup) |
| **Bridge** | **Direct ATIF / Community Parsers** | ✅ Import / Experimental | `wheelbarrow ingest --atif <file>` forces `strip_cot: true` and normalizes `step_index`; detects MIT parsers on `PATH`; subprocess bridge on roadmap |
| **Tier 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 Roadmap (Path B/C ready) | Any tool supporting `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` already works via Path B proxy + Path C snapshots |

> **Contract**: All adapters implement `SourceAdapter` (`name`, `tier`, `detect()`, `sync()`) and honor `isWorkspaceExcluded` without advancing cursors for skipped/excluded workspaces.

### 2.2 Community Allowlist & Zero-Dependency License Gate

| Repository / Spec | License | Policy | Notes |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ Adopted | `.atif.jsonl`, 16 KiB inline preview + SHA-256 blob refs |
| **`majiayu000/agent-sessions`** | MIT | ✅ Allowed bridge | Truncated JSONL tail handling inspiration |
| **`x0c/seshkit`** | MIT | ✅ Allowed bridge | Optional external parser |
| **`grapeot/ai_session_export`** | MIT | ✅ Allowed bridge | Optional external parser |
| **`sybil-solutions/skill-distill`** | MIT | ✅ Inspiration | `SKILL.md` extraction pattern |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + non-OSI rider | ❌ **Hard-blocked** | Explicitly blocked in `community-bridge` and `scripts/check-licenses.ts` |

**CI License Gate**: Zero-dependency [scripts/check-licenses.ts](../../scripts/check-licenses.ts) (`npm run license-check`) scans `package.json`, `node_modules/`, and source directories against the OSI-permissive allowlist (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`).

---

## 3. Data Schema, Lossless Storage & Self-Healing

### 3.1 `v1.0.0` Schema (`packages/core/src/types.ts`)

```typescript
export interface HarvesterTrajectoryV2 {
  schema_version: 'atif-v2.0+harvester-2.1';
  trajectory_id: string;
  session_id: string;
  started_at: string;
  updated_at: string;
  privacy: 'exportable' | 'private';
  lineage: {
    parent_trajectory_id?: string;
    parent_step_index?: number;
    relation: 'root' | 'subagent' | 'retry' | 'fork';
  };
  provenance: {
    source_harness: string;
    source_harness_version?: string;
    source_model?: string;
    adapter_used: string;
    capture_paths: Array<'A' | 'B' | 'C' | 'DIRECT'>;
    path_b_mode: 'http_proxy' | 'otel' | 'registry_enrichment' | 'none';
    strip_cot: true;
  };
  environment: {
    workspace_id: string;
    workspace_root_virtual: string;      // e.g. /workspace/repo
    workspace_root_real?: string;        // local only; stripped before Track 0 export
    os: string;
    arch: string;
    shell: string;
    git_branch?: string;
    git_head_sha?: string;
    git_dirty_at_start: boolean;
    runtime_versions: Record<string, string>;
    lockfile_hashes: Record<string, string>;
    repo_license?: string;
    repo_license_category?: 'permissive' | 'weak-copyleft' | 'copyleft' | 'proprietary_or_unknown';
  };
  workspace_rules: Array<{ path: string; sha256: string; content_preview: string; blob_ref?: string }>;
  candidate_tools: CandidateToolSchema[];
  candidate_tools_ref?: string;          // on-disk dedup ref into SQLite tool_catalogs
  git_snapshots: {
    t0_tree?: string;
    t_agent_end_tree?: string;
    t_human_final_tree?: string;
    agent_diff_blob?: string;
    human_post_edit_diff_blob?: string;
    final_diff_blob?: string;            // diff(T0, T_human_final), DPO chosen
    overlap_ratio?: number;
    acceptance_status: 'COMMITTED_AS_IS' | 'COMMITTED_WITH_EDITS' | 'REVERTED' | 'ABANDONED' | 'UNCOMMITTED';
  };
  observed_signals: {
    final_verifier_status: 'VERIFIED_PASS' | 'VERIFIED_FAIL' | 'UNVERIFIED';
    had_tool_error: boolean;
    error_resolved_later: boolean;
    user_interrupted: boolean;
    dead_loop_spans: Array<{ start_step: number; end_step: number; reason: string; pruned: boolean }>;
    verification_events: Array<{
      step_index: number;
      category: 'test' | 'lint' | 'typecheck' | 'build';
      command: string;
      exit_code: number;
      error_fingerprint?: string;
    }>;
  };
  steps: HarvesterStepV2[];
  artifacts?: Array<{ path: string; sha256: string; preview: string }>;
  warnings?: string[];
}
```

### 3.2 Minimal-Prior Cleaning Rules

| Signal | `v1.0.0` Behavior |
| :--- | :--- |
| Error followed by fix & passing check | Objective flags `had_tool_error: true`, `error_resolved_later: true`, `final_verifier_status: 'VERIFIED_PASS'`; **no default weight** |
| `USER_CANCELED` control events | Records `control_event: { kind, raw_reason }` and `user_interrupted: true`; **excluded from DPO negatives by default** |
| Mechanical dead loops | `detectDeadLoops()` flags (1) ≥ 3 consecutive identical tool calls with token similarity ≥ 0.95 & matching error fingerprint, or (2) `A→B→A→B` `shadow_tree_after` oscillation; `pruneDeadLoops` defaults to `true` |
| Human post-edit before commit | Computes `agentDiff`, `humanPostEditDiff`, `finalDiff`, and `overlap_ratio`; zero-edit sessions remain `UNCOMMITTED` |

### 3.3 Storage Reliability, Brotli q6, Commit Ordering & Self-Healing

- **Default Brotli q6 (zero CLI)**: Trajectories write atomically to `trajectory.atif.jsonl.br`; blobs > 16 KiB write atomically to `blobs/sha256/<ab>/<hash>.br` (SHA-256 computed on **uncompressed** bytes). `readTextAuto()` and `BlobStore.get()` / `has()` read `.br`, `.gz`, and legacy uncompressed files transparently.
- **Clutter elimination & deduplication**: Sync events store inside SQLite `sync_events` (no more `stream.atif-e.jsonl` sprawl); repeated `candidate_tools` deduplicate into SQLite `tool_catalogs` and hydrate automatically in `getTrajectory()`.
- **SQLite WAL + commit-before-disk**: `journal_mode = WAL`, `busy_timeout = 5000`, automatic `PRAGMA wal_checkpoint(TRUNCATE)` after syncs and on close. `saveTrajectory()` runs `normalizeStepIndices()`, commits SQLite transaction first, then writes `.jsonl.br` atomically and removes legacy `.jsonl` / `stream.atif-e.jsonl`.
- **Deferred cursors & auto-heal**: `syncWorkspace()` buffers `setCursor()` in `pendingCursors` until persistence succeeds; `hasInconsistentSessions()` auto-bypasses cursors when `step_count != COUNT(steps)`.
- **Auto-compaction & GC**: MCP startup serially runs `compactStorage()` when legacy uncompressed files or WAL > 2 MiB are detected (also callable via `wheelbarrow compact` / `wheelbarrow_compact`). `garbageCollectBlobs()` and `garbageCollectShadowCas()` read `.br` trajectories via `readTextAuto()`; `garbageCollectBlobs()` strips `.br` before checking live hashes; `garbageCollectToolCatalogs()` cleans unreferenced catalogs.
- **UTF-8-safe blob previews**: Walks back multi-byte continuation bytes at the 16 KiB boundary so CJK characters are never split.

---

## 4. Capture Engineering Details

### 4.1 Path C: Dual-Backend Shadow Snapshot (`packages/shadow-git`)
- Uses isolated `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` when `git` is installed (NUL-delimited stdin pathspecs avoid Windows 32KB limits; `ls-tree -z` + chunked `cat-file --batch` handle Unicode/space paths safely), falling back to pure-Node `native-cas` otherwise. **Never touches user `.git/`**.
- Supports `**` globstar `.gitignore` rules and force-excludes `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, `.harvester-private`, and binaries (>5 MiB skipped).
- `correlateSnapshotsAndEvaluate()` anchors to the latest prior baseline and bounds `T_human_final` before the next `T_agent_end`.
- `wheelbarrow daemon` auto-discovers active workspaces, honors `daemon.stop` graceful shutdown, uses silent Windows `.vbs` launchers preserving `--data-dir` / `WHEELBARROW_DATA_DIR`, XML-escapes macOS plists, quotes Linux systemd units, and enforces single-instance PID locking.

### 4.2 Path B: Loopback Reverse Proxy & OTLP Collector (`packages/proxy-otel`)
- Strictly binds loopback (`127.0.0.1` / `localhost` / `::1`); blocks SSRF (`//host`, `://` paths, mismatched origins).
- Preserves `--upstream` base path prefixes (e.g., `/openai/v1`).
- Handles OpenAI Chat Completions, `/v1/responses`, Anthropic Messages + SSE, `gzip`/`deflate`/`br` decompression (skipping decode on truncated compressed captures), body limits, and bounded ring buffers (200 proxy / 500 OTLP).

---

## 5. Declarative `TargetProfile` & 0-LLM Roundtrip

- **8 Canonical Primitives + `mcp.call`**: `fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`, plus `mcp.call` (`mcp_name_template` supporting `{{server}}`/`{server}` and `{{tool}}`/`{tool}`).
- **Loading & Parsing**: Searches `<dataDir>/profiles/` → custom dir → bundled `profiles/` (`dsh.yaml`, `opencode.yaml`, `antigravity.yaml`). Supports quote-aware `#` YAML subset and JSON. `renderSystemPrompt()` uses function replacers so `$&`/`$$` survive untouched.
- **0-LLM Roundtrip**: Replays **translated `mappedArgs`** in memory, skipping `is_error === true` calls so error-then-fix trajectories survive. Roundtrip `FAILED` removes only Track 1 (`sft.jsonl`), preserving Track 2 (`dpo.jsonl`).

---

## 6. 3-Layer Blacklist Privacy & Host Config Safety

1. **Workspace blacklist**: Ancestor-walking check for `ignored_workspaces` or `.wheelbarrow-private` (backwards-compatible with `.harvester-private`), without advancing cursors.
2. **Timed global pause**: `wheelbarrow pause --for 2h` auto-resumes when expired.
3. **Per-trajectory privacy**: `wheelbarrow mark <id> --private` / `wheelbarrow_mark` persisted in SQLite and `.jsonl.br` (preserved across re-syncs); `export --review`; allowlist-only DPO merging.
4. **Pre-blob & structured pre-export scrubbing**: `SecretScrubber` (secrets + entropy + calendar-validated CN ID + non-zero IIN/Luhn card + alphanumeric boundaries protecting Git SHAs + `redact-words.txt`) and `PathVirtualizer` (handles JSON `\\`) run before blob persistence. Exports run structured content-only re-scrubbing before `JSON.stringify` and block (`COMPLIANCE_BLOCKED`) on unresolved high-risk findings (static tool schemas checked for secrets/IDs/cards only).
5. **Gate ② License Detection**: `detectRepoLicense()` parses `package.json` (including `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING`, and SPDX `OR`/`AND`/`WITH` expressions—even during full syncs without `--workspace`.
6. **Safe host config writes**: `.bak` backups, YAML single-quote escaping for DSH, line-by-line `upsertTomlSection()` for Codex, refusal to overwrite JSONC, and `.agents/skills/wheelbarrow/SKILL.md` installation when `--workspace` is provided.

---

## 7. Harness A MCP Tools & 4-Track Export

### 7.1 13 `wheelbarrow_*` MCP Tools (Stdio + Streamable HTTP)
`wheelbarrow-mcp --http` binds loopback only (`GET /healthz`, `POST /mcp`, `Origin` check, 5 MiB limit). Built-in timers run **5-min local sync + startup lossless auto-compaction + 22:00 daily report** with zero OS changes (disable via `WHEELBARROW_DISABLE_AUTO_SYNC=1`, `WHEELBARROW_DISABLE_AUTO_REPORT=1`, `WHEELBARROW_DISABLE_AUTO_COMPACT=1`).

| Tool | Purpose |
| :--- | :--- |
| `wheelbarrow_status` | Version, data dir, backend, `storage` stats, pause/daemon/schedule/`mcpRuntime`, adapter health |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — sync & snapshot correlation |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — sessions & `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — scrubbed summary & paginated steps |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | 4-track export (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — `<dataDir>/reports/YYYY-MM-DD.md` (with Disk Storage) |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` |
| `wheelbarrow_compact` | Lossless Brotli q6 compaction, catalog dedup, stream cleanup, WAL checkpoint |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?` (dry-run preview unless `confirm: true`) |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — draft YAML in `<dataDir>/profiles/` |

**`wheelbarrow connect` targets**:
- `dsh`: auto-detects `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml` (`--dsh-profile` override)
- `opencode`: `~/.config/opencode/opencode.json`
- `codex`: `~/.codex/config.toml`
- `antigravity`: `~/.gemini/config/mcp_config.json` (plus global `SKILL.md`)
- `claude-code`: `~/.claude.json`
- `cursor`: `~/.cursor/mcp.json`

### 7.2 4-Track Export Spec

| Track | File | Content & Defaults |
| :---: | :--- | :--- |
| **Track 0** | `cleaned.atif.jsonl` (opt. `.gz`) | Scrubbed, CoT-stripped, `workspace_root_real` removed, zero prior weights |
| **Track 1** | `sft.jsonl` (opt. `.gz`) | OpenAI `messages` + `tools` (or `--sft-format sharegpt`), `loss_mask_roles: ["assistant"]` |
| **Track 2** | `dpo.jsonl` (opt. `.gz`) | Default `HUMAN_POST_EDIT` only (`rejected = diff(T0, T_agent_end)`, `chosen = diff(T0, T_human_final)`), deduplicated, allowlist-filtered |
| **Track 3** | `skills/<workspace-slug>/SKILL.md` | Per-workspace verified test/lint/typecheck/build commands |

---

## 8. Repository Layout & Milestones

```text
wheelbarrowforall/
├── packages/
│   ├── core/                 # ATIF v2.0, SQLite WAL, Brotli q6, self-healing, scrubbing, Gates 2 & 4
│   ├── shadow-git/           # Dual-backend Shadow Snapshot (git / native-cas), diff, env-probe, watcher
│   ├── proxy-otel/           # 127.0.0.1 HTTP proxy & OTLP collector
│   ├── retarget/             # YAML/JSON profile loader, compiler, 0-LLM Roundtrip, 4-track exporter
│   └── mcp-cli/              # Engine, CLI, daemon, scheduler, reporter, Stdio/HTTP MCP (13 tools)
├── adapters/
│   ├── antigravity/          # transcript_full.jsonl + rewind resolution + subagents + static catalog
│   ├── codex/                # rollout-*.jsonl + multi-turn split + post-tool ordering
│   ├── claude-code/          # message.id merge + MultiEdit + subagents + 30-day warning
│   └── community-bridge/     # Direct ATIF import + MIT allowlist (blocks CASS)
├── profiles/                 # dsh.yaml / opencode.yaml / antigravity.yaml + catalogs/*.json
├── scripts/                  # clean-dist.mjs / check-licenses.ts / smoke-dist.ts
├── tests/                    # 6 test suites (31 tests)
├── docs/
│   ├── zh-CN/ en/ fr/ ru/ ja/ ko/  # 6-language docs (MANIFESTO / NAMESTORY / 101 / design-v2 / explained)
│   └── archive/              # Historical archive: design-v1-dsh-antigravity.md
├── LICENSE                   # Pure standard MIT License (© 2026 MUXIAO)
├── MANIFESTO.md              # Non-binding author stance
├── NAMESTORY.md              # The 1948 Huaihai Campaign wheelbarrow story
├── README*.md                # 6-language root READMEs
├── wheelbarrow.cmd           # Windows PowerShell launcher
└── package.json              # wheelbarrowforall v1.0.0, 0 runtime deps, engines >= 22.5.0
```

| Milestone | Scope | Status |
| :--- | :--- | :---: |
| **M1 (Core + Path C)** | `core` + `shadow-git` + privacy blacklist + Gates ②/④ + Brotli q6 lossless storage + license gate | ✅ Shipped (`v1.0.0`) |
| **M2 (Path B + Tier 1 Adapters)** | `proxy-otel` + Antigravity/Codex/Claude Code + rewind resolution + deferred cursors & self-heal | ✅ Shipped (`v1.0.0`) |
| **M3 (Retarget + Export + MCP + i18n)** | `retarget` + 0-LLM Roundtrip + `--gzip`/`--trim-shell-logs` + 13-tool MCP + `setup`/`daemon`/`schedule`/`report`/`compact` + 6-language docs | ✅ Shipped (`v1.0.0`) |
| **M4 (Optional Enhancements)** | Subprocess community bridges, Tier 2 adapters, holdout test-based Local Eval Replay | 📋 Roadmap |

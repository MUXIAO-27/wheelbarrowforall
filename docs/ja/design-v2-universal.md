[English](../en/design-v2-universal.md) | [简体中文](../zh-CN/design-v2-universal.md) | [Français](../fr/design-v2-universal.md) | [Русский](../ru/design-v2-universal.md) | **日本語** | [한국어](../ko/design-v2-universal.md)

# Wheelbarrow v2 アーキテクチャおよびエンジニアリング仕様（汎用版・`v1.0.0`）

> **プロジェクト**: **Wheelbarrow（小推車）**（npm: **`wheelbarrowforall`**、GitHub: `MUXIAO-27/wheelbarrowforall`、安定リリース: **`v1.0.0`**）  
> **沿革**: [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md)（歴史的アーカイブ・中国語）から、以下の柱を中心に再設計: **A・B 両側のハーネス非依存、オニオン層による更新耐性、最小事前知識（Minimal-Prior）の忠実性、デフォルトの Brotli q6 可逆圧縮ストレージ、3 層ブラックリストによるプライバシー保護 + コンプライアンスゲート ②/④、ワンステップ `setup` + 毎日 22:00 の日報（ディスク使用量付き）、および 4 トラック出力**。  
> **ステータス**: M1〜M3 の全機能および v0.4.0〜v1.0.0 の全機能——デフォルトの Brotli q6 ストレージ（`trajectory.atif.jsonl.br`, `blobs/*.br`）、`sync_events` 統合、`tool_catalogs` 重複排除、SQLite WAL 自動チェックポイント、MCP 起動時の自動圧縮および `wheelbarrow compact` / `wheelbarrow_compact`、エクスポートの `--gzip` および安全な `--trim-shell-logs`、**13 個の `wheelbarrow_*` MCP ツール**（Stdio + Streamable HTTP、組み込みの 5 分同期 & 22:00 日報付き）、コンプライアンスゲート ②/④、6 言語の完全なドキュメント——は **`v1.0.0` でリリース済み**です。コミュニティパーサーの自動サブプロセス呼び出しと M4 Local Eval Replay はロードマップに残っています。  
> **注意**: リポジトリライセンスチェックは**同梱・参照されるオープンソース依存関係**にのみ厳格に適用されます（非 OSI 付帯条項をブロック）。作者個人の立場声明およびプロジェクト名の由来については、[MANIFESTO.md](./MANIFESTO.md) と [NAMESTORY.md](./NAMESTORY.md) をご覧ください。

---

## 1. コア原則

v1（DSH Cordis プラグインに密結合し、`1.5x` の重み付けをハードコードしていた）と比較して、`v1.0.0` では次の 4 つのハード原則を徹底しています。

1. **A・B 両側のハーネス非依存**
   - **Harness A（利用側）**: 特定ホストのプレビュープラグイン API にロックインされず、**`MCP Server (Stdio / Streamable HTTP) + 標準 SKILL.md + CLI`** 経由で汎用的に接続します。
   - **ターゲットリターゲティング**: 宣言的な **`TargetProfile`**（YAML/JSON + 8 つの正規セマンティックプリミティブ + `mcp.call` パススルー）。`wheelbarrow profile init` は書き込み可能な `<dataDir>/profiles/` にドラフトを書き込みます（パストラバーサル検証付き）。
2. **オニオン層による更新耐性**
   - **内側の安定コア**: ATIF v2.0 + Brotli q6 + SQLite WAL + SHA-256 Blob Store + スクラビング + Shadow Snapshots（`git` / `native-cas`）+ オープンプロトコル（OpenAI/Anthropic HTTP プロキシ、OTLP、MCP）。
   - **外側の薄い障害隔離アダプター**: ベンダー固有ログパーサーは最外周に配置。単一のアダプターが失敗してもそのアダプターが `status: 'error'` になるだけで、他のソースやコアには影響しません。
3. **最小事前知識（Minimal-Prior）の忠実性**
   - **ハードコードされたサンプリング重み付けゼロ**（v1 の `1.5x` `RECOVERY_FIX` 重みを削除）。`USER_CANCELED` が自動で負例にされることはありません。
   - Wheelbarrow は客観的な事実のみを記録します: `had_tool_error`, `error_resolved_later`, `user_interrupted`, `final_verifier_status`, `acceptance_status`。
4. **4 トラック出力**
   - 将来のどんなターゲット向けにも再収集なしで再コンパイルできるよう、`sft.jsonl`、`dpo.jsonl`、`skills/<slug>/SKILL.md` とともに常に **Track 0 (`cleaned.atif.jsonl`)** を出力します。

### 1.1 4 層オニオンアーキテクチャ

```mermaid
flowchart TD
    subgraph L3["Layer 3: ホットスワップ可能な Harness B アダプター (変動しやすい外周)"]
        A1["Tier 1: Antigravity / Codex CLI / Claude Code"]
        A2["Tier 2 ロードマップ: OpenCode / Cline / Gemini CLI / Aider / Windsurf"]
        A3["コミュニティブリッジ: 直接 ATIF インポート + MIT パーサー検出"]
    end

    subgraph L1["Layer 1: 低保守な汎用収集 (オープン標準)"]
        PC["Path C: デュアルバックエンド Shadow Snapshot (git / native-cas) + FS 監視 + 環境プローブ"]
        PB["Path B: 127.0.0.1 HTTP リバースプロキシ + OTLP/HTTP コレクター"]
        DI["直接取り込み: wheelbarrow ingest --atif"]
    end

    subgraph L0["Layer 0: 安定コア wheelbarrowforall (ランタイム依存ゼロ)"]
        CORR["スナップショット紐付け & normalizeStepIndices"]
        SCRUB["SecretScrubber / PathVirtualizer / コンプライアンスゲート 2 & 4"]
        STORE["ATIF v2.0 + Brotli q6 + SQLite WAL + 重複排除 Blob"]
        CLN["最小事前知識クリーナー (客観タグ + 任意のデッドループ枝刈り)"]
    end

    subgraph L2["Layer 2: Harness A 統合 & コンパイラ"]
        RET["宣言的 TargetProfile コンパイラ (8 プリミティブ + mcp.call)"]
        RT["0-LLM Roundtrip 検証器 (成功したマッピング済み編集のリプレイ)"]
        IFACE["MCP Server (13 ツール, Stdio / HTTP) + SKILL.md + CLI"]
        EXP["4 トラック出力: cleaned.atif / sft / dpo / skills"]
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

## 2. 外周リング: アダプターとライセンスゲート

### 2.1 実装済み Tier 1 アダプターとロードマップ

| Tier | Harness B | 状態 | 実装戦略 (`v1.0.0`) |
| :---: | :--- | :---: | :--- |
| **Tier 1** | **Antigravity** | ✅ リリース済み | `transcript_full.jsonl` を優先（`transcript.jsonl` にフォールバック）。ヘッダーフィンガープリントとサイズによる書き換え検知。**`resolveTranscriptRewinds()` が重複する `step_index` の巻き戻しブランチを折りたたんで**密な `0..N-1` インデックスに正規化し、`childRefs.parentStepIndex` の整合性を維持。ツールペアリング中に割り込んだ `SYSTEM_MESSAGE` 行をスキップ。Path B は静的スキーマカタログ + MCP 設定スキャン（`registry_enrichment`、TLS MITM ゼロ）に縮退。出力済みワークスペースの `spool/` ファイルのみを削除 |
| **Tier 1** | **Codex CLI** | ✅ リリース済み | `~/.codex/sessions` および `archived_sessions` 配下の `rollout-*.jsonl` をパース。マルチターンの連続ツール呼び出しを分割。ツール後のアシスタントテキスト順序を保持。サブディレクトリ単位のワークスペース一致。`proxy enable codex` が `[otel]` を安全に upsert（`.bak` 付き） |
| **Tier 1** | **Claude Code** | ✅ リリース済み | `~/.claude/projects/` の JSONL をパース。同じ `message.id` を共有するストリーミング行をマージ。`MultiEdit` の小文字 `edits` をサポート。サブディレクトリ単位のワークスペース一致。`subagents/` をリンク。25 日超過時（30 日自動削除の前）に警告 |
| **Bridge** | **直接 ATIF / コミュニティパーサー** | ✅ インポート / 実験的 | `wheelbarrow ingest --atif <file>` が `strip_cot: true` を強制し `step_index` を正規化。`PATH` 上の MIT パーサーを検出。サブプロセスブリッジはロードマップ |
| **Tier 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 ロードマップ（Path B/C 対応済み） | `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` に対応するツールは既に Path B プロキシ + Path C スナップショットで動作可能 |

> **契約**: すべてのアダプターは `SourceAdapter`（`name`, `tier`, `detect()`, `sync()`）を実装し、スキップ／除外されたワークスペースのカーソルを進めずに `isWorkspaceExcluded` を尊重します。

### 2.2 コミュニティ許可リストとゼロ依存ライセンスゲート

| リポジトリ / 仕様 | ライセンス | ポリシー | 備考 |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ 採用 | `.atif.jsonl`、16 KiB インラインプレビュー + SHA-256 blob 参照 |
| **`majiayu000/agent-sessions`** | MIT | ✅ ブリッジ許可 | 切り詰められた JSONL 末尾処理の着想元 |
| **`x0c/seshkit`** | MIT | ✅ ブリッジ許可 | 任意の外部パーサー |
| **`grapeot/ai_session_export`** | MIT | ✅ ブリッジ許可 | 任意の外部パーサー |
| **`sybil-solutions/skill-distill`** | MIT | ✅ 参考 | `SKILL.md` 抽出パターン |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + 非 OSI 付帯条項 | ❌ **厳格にブロック** | `community-bridge` および `scripts/check-licenses.ts` で明示的にブロック |

**CI ライセンスゲート**: ゼロ依存の [scripts/check-licenses.ts](../../scripts/check-licenses.ts)（`npm run license-check`）が `package.json`、`node_modules/`、ソースディレクトリを OSI パーミッシブ許可リスト（`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`）に対してスキャンします。

---

## 3. データスキーマ、可逆ストレージおよび自己修復

### 3.1 `v1.0.0` スキーマ (`packages/core/src/types.ts`)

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

### 3.2 最小事前知識クリーニングルール

| シグナル | `v1.0.0` の挙動 |
| :--- | :--- |
| エラー後の修正および検証通過 | 客観フラグ `had_tool_error: true`, `error_resolved_later: true`, `final_verifier_status: 'VERIFIED_PASS'` を記録。**デフォルトの重み付けなし** |
| `USER_CANCELED` 制御イベント | `control_event: { kind, raw_reason }` と `user_interrupted: true` を記録。**デフォルトで DPO 負例から除外** |
| 機械的なデッドループ | `detectDeadLoops()` が (1) トークン類似度 >= 0.95 かつ同一エラーフィンガープリントの連続 3 回以上の同一ツール呼び出し、または (2) `A→B→A→B` の `shadow_tree_after` 振動を検出。`pruneDeadLoops` のデフォルトは `true` |
| コミット前の人間の事後編集 | `agentDiff`, `humanPostEditDiff`, `finalDiff`, `overlap_ratio` を計算。編集ゼロのセッションは `UNCOMMITTED` のまま |

### 3.3 ストレージの信頼性、Brotli q6、コミット順序および自己修復

- **デフォルトの Brotli q6（CLI 不要）**: 軌跡は `trajectory.atif.jsonl.br` にアトミック書き込み。16 KiB 超の blob は `blobs/sha256/<ab>/<hash>.br` にアトミック書き込み（SHA-256 は**非圧縮**バイト列で計算）。`readTextAuto()` と `BlobStore.get()` / `has()` は `.br`、`.gz`、旧非圧縮ファイルを透過的に読み込みます。
- **散乱解消と重複排除**: 同期イベントは SQLite の `sync_events` に保存（`stream.atif-e.jsonl` の散乱を廃止）。重複する `candidate_tools` は SQLite の `tool_catalogs` に重複排除し、`getTrajectory()` で自動復元します。
- **SQLite WAL + ディスク書き込み前コミット**: `journal_mode = WAL`, `busy_timeout = 5000`、同期後およびクローズ時に `PRAGMA wal_checkpoint(TRUNCATE)` を自動実行。`saveTrajectory()` は `normalizeStepIndices()` を実行し、先に SQLite トランザクションをコミットしてから `.jsonl.br` をアトミック書き込みし、旧 `.jsonl` / `stream.atif-e.jsonl` を削除します。
- **遅延カーソルと自己修復**: `syncWorkspace()` は永続化が成功するまで `setCursor()` を `pendingCursors` にバッファリング。`hasInconsistentSessions()` は `step_count != COUNT(steps)` を検出した際にカーソルを自動バイパスします。
- **自動圧縮と GC**: MCP 起動時に旧非圧縮ファイルまたは WAL > 2 MiB を検出すると、`compactStorage()` を直列実行（`wheelbarrow compact` / `wheelbarrow_compact` からも呼び出し可能）。`garbageCollectBlobs()` と `garbageCollectShadowCas()` は `readTextAuto()` で `.br` 軌跡を読み込み、`garbageCollectBlobs()` は生存ハッシュ確認前に `.br` を除去。`garbageCollectToolCatalogs()` は未参照のカタログを削除します。
- **UTF-8 セーフな blob プレビュー**: 16 KiB 境界でマルチバイト継続バイトを巻き戻し、日中韓（CJK）文字が途中で分割されないようにします。

---

## 4. 収集エンジニアリングの詳細

### 4.1 Path C: デュアルバックエンド Shadow Snapshot (`packages/shadow-git`)
- `git` がインストールされている場合は隔離された `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` を使用（NUL 区切りの標準入力 pathspec により Windows の 32KB 制限を回避。`ls-tree -z` + チャンク分割した `cat-file --batch` により Unicode／スペース含むパスを安全に処理）。それ以外は純 Node の `native-cas` にフォールバックします。**ユーザーの `.git/` には一切触れません**。
- `**` globstar `.gitignore` ルールに対応し、`.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, `.harvester-private` およびバイナリ（5 MiB 超はスキップ）を強制除外します。
- `correlateSnapshotsAndEvaluate()` は直前の最新ベースラインを基準点とし、`T_human_final` を次の `T_agent_end` の手前までに限定します。
- `wheelbarrow daemon` はアクティブなワークスペースを自動検出し、`daemon.stop` によるグレースフルシャットダウンを尊重。Windows では `--data-dir` / `WHEELBARROW_DATA_DIR` を保持するサイレント `.vbs` ランチャーを使用し、macOS では plist を XML エスケープ、Linux では systemd unit をクォートし、単一インスタンス PID ロックを強制します。

### 4.2 Path B: ループバックリバースプロキシと OTLP コレクター (`packages/proxy-otel`)
- ループバック（`127.0.0.1` / `localhost` / `::1`）のみに厳格にバインドし、SSRF（`//host`、`://` パス、Origin 不一致）をブロックします。
- `--upstream` のベースパスプレフィックス（例: `/openai/v1`）を保持します。
- OpenAI Chat Completions、`/v1/responses`、Anthropic Messages + SSE、`gzip`/`deflate`/`br` 解凍（切り詰められた圧縮キャプチャではデコードをスキップ）、ボディサイズ上限、および上限付きリングバッファ（プロキシ 200 / OTLP 500）を処理します。

---

## 5. 宣言的 `TargetProfile` と 0-LLM Roundtrip

- **8 つの正規プリミティブ + `mcp.call`**: `fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate` および `mcp.call`（`{{server}}`/`{server}` と `{{tool}}`/`{tool}` をサポートする `mcp_name_template`）。
- **読み込みとパース**: `<dataDir>/profiles/` → カスタムディレクトリ → 同梱 `profiles/`（`dsh.yaml`, `opencode.yaml`, `antigravity.yaml`）の順に検索。クォート認識の `#` コメント付き YAML サブセットおよび JSON をサポート。`renderSystemPrompt()` は置換関数を使用するため、`$&`/`$$` がそのまま維持されます。
- **0-LLM Roundtrip**: **翻訳後の `mappedArgs`** をメモリ上でリプレイし、エラー後の修正軌跡が生き残るよう `is_error === true` の呼び出しをスキップします。Roundtrip が `FAILED` となった場合は Track 1（`sft.jsonl`）のみを除外し、Track 2（`dpo.jsonl`）は保持します。

---

## 6. 3 層ブラックリストプライバシーとホスト設定の安全性

1. **ワークスペースブラックリスト**: 親ディレクトリを遡って `ignored_workspaces` または `.wheelbarrow-private`（`.harvester-private` と後方互換）をチェックし、該当する場合はカーソルを進めずに除外します。
2. **時間指定グローバル一時停止**: `wheelbarrow pause --for 2h` は期限切れ後に自動再開します。
3. **軌跡単位のプライバシー**: `wheelbarrow mark <id> --private` / `wheelbarrow_mark` は SQLite と `.jsonl.br` に永続化されます（再同期しても保持）。`export --review` および許可リスト方式の DPO マージに対応。
4. **Blob 書き込み前およびエクスポート前の構造化スクラビング**: `SecretScrubber`（シークレット + エントロピー + カレンダー検証済み中国居民身分証 + 非ゼロ IIN/Luhn カード + Git SHA を保護する英数字境界 + `redact-words.txt`）と `PathVirtualizer`（JSON の `\\` を処理）を blob 永続化前に実行。エクスポートでは `JSON.stringify` の前にコンテンツのみを対象とした構造化再スクラビングを実行し、未解決の高リスク検出事項がある場合はブロック（`COMPLIANCE_BLOCKED`）します（静的なツールスキーマはシークレット／身分証／カードのみ検査）。
5. **ゲート ② ライセンス検出**: `detectRepoLicense()` が `package.json`（`SEE LICENSE IN <file>` を含む）、`Cargo.toml`、`pyproject.toml`、`LICENSE`/`COPYING`、および SPDX の `OR`/`AND`/`WITH` 式を解析します（`--workspace` なしのフル同期時にも動作）。
6. **安全なホスト設定書き込み**: `.bak` バックアップ、DSH 用 YAML シングルクォートエスケープ、Codex 用行単位 `upsertTomlSection()`、JSONC の上書き拒否、および `--workspace` 指定時の `.agents/skills/wheelbarrow/SKILL.md` インストール。

---

## 7. Harness A MCP ツールと 4 トラック出力

### 7.1 13 個の `wheelbarrow_*` MCP ツール（Stdio + Streamable HTTP）
`wheelbarrow-mcp --http` はループバックのみにバインドします（`GET /healthz`, `POST /mcp`, `Origin` チェック, 5 MiB 上限）。組み込みタイマーは OS を一切変更せずに **5 分ごとのローカル同期 + 起動時の可逆自動圧縮 + 22:00 日報** を実行します（`WHEELBARROW_DISABLE_AUTO_SYNC=1`, `WHEELBARROW_DISABLE_AUTO_REPORT=1`, `WHEELBARROW_DISABLE_AUTO_COMPACT=1` で無効化可能）。

| ツール | 用途 |
| :--- | :--- |
| `wheelbarrow_status` | バージョン、データディレクトリ、バックエンド、`storage` 統計、pause/daemon/schedule/`mcpRuntime`、アダプター健全性 |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — 同期およびスナップショット紐付け |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — セッション一覧および `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — マスク済みサマリーおよびページネーション付きステップ |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | 4 トラック出力（`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`） |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — `<dataDir>/reports/YYYY-MM-DD.md`（Disk Storage 付き） |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` |
| `wheelbarrow_compact` | 可逆 Brotli q6 圧縮、カタログ重複排除、stream ファイル削除、WAL チェックポイント |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?`（`confirm: true` がなければドライランプレビュー） |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — `<dataDir>/profiles/` に YAML ドラフトを作成 |

**`wheelbarrow connect` の対象**:
- `dsh`: `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml` を自動検出（`--dsh-profile` で上書き可能）
- `opencode`: `~/.config/opencode/opencode.json`
- `codex`: `~/.codex/config.toml`
- `antigravity`: `~/.gemini/config/mcp_config.json`（＋グローバル `SKILL.md`）
- `claude-code`: `~/.claude.json`
- `cursor`: `~/.cursor/mcp.json`

### 7.2 4 トラック出力仕様

| トラック | ファイル | 内容とデフォルト |
| :---: | :--- | :--- |
| **Track 0** | `cleaned.atif.jsonl`（任意で `.gz`） | マスク済み、CoT 除去済み、`workspace_root_real` 削除済み、事前重み付けゼロ |
| **Track 1** | `sft.jsonl`（任意で `.gz`） | OpenAI の `messages` + `tools`（または `--sft-format sharegpt`）、`loss_mask_roles: ["assistant"]` |
| **Track 2** | `dpo.jsonl`（任意で `.gz`） | デフォルトは `HUMAN_POST_EDIT` のみ（`rejected = diff(T0, T_agent_end)`, `chosen = diff(T0, T_human_final)`）、重複排除・許可リストフィルタ済み |
| **Track 3** | `skills/<workspace-slug>/SKILL.md` | ワークスペース別の検証済み test/lint/typecheck/build コマンド |

---

## 8. リポジトリ構成とマイルストーン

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

| マイルストーン | 範囲 | 状態 |
| :--- | :--- | :---: |
| **M1 (Core + Path C)** | `core` + `shadow-git` + プライバシーブラックリスト + ゲート ②/④ + Brotli q6 可逆ストレージ + ライセンスゲート | ✅ リリース済み (`v1.0.0`) |
| **M2 (Path B + Tier 1 アダプター)** | `proxy-otel` + Antigravity/Codex/Claude Code + 巻き戻し解決 + 遅延カーソルと自己修復 | ✅ リリース済み (`v1.0.0`) |
| **M3 (Retarget + Export + MCP + 多言語化)** | `retarget` + 0-LLM Roundtrip + `--gzip`/`--trim-shell-logs` + 13 ツール MCP + `setup`/`daemon`/`schedule`/`report`/`compact` + 6 言語ドキュメント | ✅ リリース済み (`v1.0.0`) |
| **M4 (任意の機能拡張)** | サブプロセス型コミュニティブリッジ、Tier 2 アダプター、ホールドアウトテストに基づく Local Eval Replay | 📋 ロードマップ |

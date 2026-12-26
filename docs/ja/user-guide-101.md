[English](../en/user-guide-101.md) | [简体中文](../zh-CN/user-guide-101.md) | [Français](../fr/user-guide-101.md) | [Русский](../ru/user-guide-101.md) | **日本語** | [한국어](../ko/user-guide-101.md)

# Wheelbarrow クイックスタートガイド（`v1.0.0`・初心者向け）

> コマンドライン入力を一切したくない場合は、[README.ja.md](../../README.ja.md) の **CLI 不要のコピペ用プロンプト集** に直接進んでください。  
> ここに記載されたすべてのコマンドは **実際の `v1.0.0`（`wheelbarrowforall`）コードベースに厳密に一致**しており、短い CLI コマンド **`wheelbarrow`**（2 文字のエイリアス **`wb`**）を使用します。  
> 補足: `v1.0.0` は**デフォルトで Brotli q6 可逆圧縮**を使用します（軌跡 `.jsonl.br` + `blobs/*.br` + `tool_catalogs` 重複排除 + `sync_events` 統合 + SQLite WAL 自動チェックポイント）。MCP 起動時に旧形式の非圧縮データを自動圧縮し、毎日 22:00 の日報に **Disk Storage（ディスクストレージ）** の内訳を含めます。**13 個の `wheelbarrow_*` MCP ツール**（`wheelbarrow_compact` を含む）が同梱されています。

---

## 1. 30 秒で理解する

Wheelbarrow を **100% ローカルの自動学習アシスタント**（クラウドへのアップロードは一切なし）だと考えてください。
- 普段どおり **Antigravity / Codex CLI / Claude Code** でコードを書いたり、バグを修正したり、テストを実行したりするだけです。
- Wheelbarrow がローカルセッションを収集（または `watch` でライブ監視して隔離スナップショットを取得）し、シークレット/PII をマスクし、ローカルパスを仮想化し、思考連鎖（CoT）を除去し、トランスクリプトの巻き戻し（rewind）を解決し、任意でデッドループを枝刈りします。
- エクスポートすると、**すぐに使える 4 種類のファイル**（クリーンなマスターアーカイブ、SFT 問題集、DPO 選好ペア、ワークスペース別スキルノート）が生成されます。

---

## 2. 3 ステップセットアップ（Node.js >= 22.5）

### ステップ 1: インストール／ビルドと初期化

GitHub から **`wheelbarrowforall`** をワンライナーでグローバルインストールするか、ソースからビルドします（Windows PowerShell では、実行ポリシーで `npm.ps1` がブロックされている場合でも `.\wheelbarrow.cmd` が動作します。それ以外の場合は `& 'C:\Program Files\nodejs\npm.cmd'` を使用してください）。

```powershell
# Option 1: One-line global install from prebuilt GitHub Release tarball (recommended, no git/build needed)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# Option 2: Build from source (zero runtime dependencies)
npm install
npm run build
.\wheelbarrow.cmd init
```

> **正直な補足**: `wheelbarrow init` はデータディレクトリを作成するだけで、バックグラウンドプロセスは起動しません。デフォルトのデータディレクトリは `%LOCALAPPDATA%\wheelbarrow`（Windows）および `~/.local/share/wheelbarrow`（macOS/Linux）です。旧 `%LOCALAPPDATA%\trajectory-harvester` ディレクトリが存在する場合、`wheelbarrow status` がそれを報告し、`HARVESTER_DATA_DIR` および既存の `harvester.db` との互換性を維持します。バックグラウンド監視と 22:00 の日報をワンステップで有効にするには、`wheelbarrow setup --host dsh --workspace .` を実行してください（ステップ 3 で正確な停止コマンド `wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h` が表示されます）。

### ステップ 2: ローカルモデルホスト（Harness A）を接続

```powershell
# Interactive selector (1–6)
wheelbarrow connect

# Or pass the host directly (add --dry-run first to preview safely)
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

各ホスト固有のネイティブ設定形式を使用します（**書き込み前に `.bak` バックアップを作成**）。
- **DSH**: `~/.dsh/profiles/desktop/cordis.patch.yml` または `web/cordis.patch.yml` を自動検出（`--dsh-profile` で上書き可能）し、`@deepseek-ai/dsh-mcp-client` の stdio 設定を冪等に追記します。
- **OpenCode**: `~/.config/opencode/opencode.json`（`mcp.*.type: "local"` コマンド配列）にマージします。
- **Codex CLI**: `~/.codex/config.toml`（`[mcp_servers.wheelbarrow]` および `.env`）を行単位で upsert します。
- **Antigravity / Claude Code / Cursor**: `mcpServers` にマージし、`SKILL.md` をインストールします（`--workspace .` を指定すると、DSH / OpenCode / Codex でも `.agents/skills/wheelbarrow/SKILL.md` を書き込みます）。

> **安全ガード**: 既存の JSON 設定ファイルにコメントや末尾カンマ（JSONC）が含まれている場合、`connect` は他の MCP エントリを失わないよう**上書きを拒否**します。その場合は `--dry-run` の出力スニペットを手動でコピーしてください。

### ステップ 3（任意）: Path B ローカルプロキシ / OTel コレクターを有効化

**Codex CLI / Aider / Claude Code（API モード）** の完全なツールカタログとタイミング指標を取得します。

```powershell
# Preview/write config (Codex backs up .bak before safely updating [otel])
wheelbarrow proxy enable codex --dry-run

# Start loopback-only proxy + OTLP collector (127.0.0.1 only; scrubbed into SQLite)
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- パスプレフィックスを持つゲートウェイ（例: `https://proxy.example.com/openai/v1`）でも `/openai/v1` プレフィックスをそのまま保持します。
- 上限付きインメモリリングバッファによりメモリリークを防止します。過大な圧縮ペイロードは文字化けしたバイト列を保存する代わりにデコードをスキップします。`redact-words.txt` のカスタムワードは取り込み時にマスクされます。

---

## 3. 日常の使い方

### モード A: 作業中にライブスナップショットを取得（DPO ペア作成に推奨）

```powershell
wheelbarrow watch --workspace .
```

`T0`（開始）→ `T_step`（各保存時）→ `T_agent_end`（10 秒アイドル後＋直列化同期）→ `T_human_final`（`git commit` 後、人間の事後編集差分と DPO ペアを計算）を記録します。
- 連続するタスクは前のタスクの終了スナップショットを基準点とするため、それ以前の編集が混入しません。
- `Ctrl+C` を押すと、実行中の同期を安全に完了させてから SQLite を閉じます。

### モード B: セッション後の同期とエクスポート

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

### モード C: Harness A 内で MCP からすべてを操作（13 ツール）

マウントされると、**MCP は OS タスクを変更せずに 5 分ごとの定期ローカル同期、起動時の可逆 Brotli 圧縮、および組み込みの 22:00 日報チェッカーを自動で有効化します**（`scope: "in_process"` で自動日報を切り替えられます）。

| ツール | 用途 |
| :--- | :--- |
| `wheelbarrow_status` | バージョン、スナップショットバックエンド（`git` / `native-cas`）、ディスク使用量統計、pause/daemon/schedule/`mcpRuntime` の状態、アダプター健全性 |
| `wheelbarrow_sync` | 差分同期または強制同期（`force: true`）＋スナップショット紐付け |
| `wheelbarrow_list` | セッション一覧、ステータスタグ、`repo_license`（`onlyVerified`, `includePrivate`） |
| `wheelbarrow_inspect` | コンパクトなマスク済みサマリー＋任意のページネーション付き `includeSteps: true` |
| `wheelbarrow_mark` | 軌跡を `private` または `exportable` としてタグ付け |
| `wheelbarrow_privacy` | ワークスペースの除外/解除/一覧、時間指定一時停止/再開、カスタム伏せ字ワード（`redact-words.txt`）の追加/削除/一覧 |
| `wheelbarrow_export` | 4 トラック出力（`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`） |
| `wheelbarrow_report` | `<dataDir>/reports/YYYY-MM-DD.md` の日報を生成（Disk Storage の内訳付き） |
| `wheelbarrow_schedule` | 毎日 22:00 のローカル日報の切り替え・確認（`scope: "in_process" \| "os"`、Windows ではサイレント `.vbs` ランチャー） |
| `wheelbarrow_daemon` | バックグラウンド監視デーモンの起動/停止/インストール/アンインストール/確認（`dryRun`） |
| `wheelbarrow_compact` | ローカルストレージの可逆圧縮（Brotli q6、カタログ重複排除、旧 stream ファイル削除、WAL チェックポイント） |
| `wheelbarrow_purge` | 古いデータ／ワークスペースデータの削除（`confirm: true` を付けない限り安全なドライランプレビュー） |
| `wheelbarrow_profile_init` | 書き込み可能な `<dataDir>/profiles/` にカスタム `TargetProfile` YAML の雛形を作成 |

ループバック上の Streamable HTTP で MCP を実行する場合（`Origin` チェック付き、5 MiB 上限）：

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. その他の便利なコマンド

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

## 5. 3 層ブラックリストによるプライバシー管理

| シナリオ | コマンド |
| :--- | :--- |
| プロジェクト（および全サブディレクトリ）を機密にする | `wheelbarrow ignore . --marker`（ブラックリスト＋`.wheelbarrow-private` を書き込み） |
| プロジェクトの収集を再開する | `wheelbarrow unignore .` |
| 除外済みワークスペースを一覧表示 | `wheelbarrow ignored` |
| 収集を一時停止（自動再開） | `wheelbarrow pause --for 2h` |
| 早期に再開する | `wheelbarrow resume` |
| 1 件の軌跡を非表示にする（再同期しても保持） | `wheelbarrow mark <id> --private`（戻すには `--exportable`） |
| エクスポート前に軌跡を 1 件ずつ確認する | `wheelbarrow export --workspace . --review` |
| 会社名や顧客名などのカスタム伏せ字ワードを管理 | `wheelbarrow redact add "SecretClient"` / `remove "SecretClient"` / `list` |
| 1 つのワークスペース＋孤立 blob/catalog/snapshot を削除 | `wheelbarrow purge --workspace .` |
| 30 日以上前のデータを削除＋GC | `wheelbarrow purge --older-than 30d` |

> **漏洩防止**: サブセットのみをエクスポートする場合（`--review`）でも、除外された軌跡や `private` な軌跡に属する既存の DPO ペアが `dpo.jsonl` にマージされることは**ありません**。

---

## 6. 4 つのエクスポートトラックを理解する

| ファイル | やさしい意味 | 使い方 |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | マスク済み・CoT 除去済み・パス仮想化済みの**マスターアーカイブ** | 長期保存用。再収集なしで将来のどんなハーネス向けにも再コンパイル可能 |
| **`sft.jsonl`** | 翻訳済みの**練習問題集**（デフォルトは OpenAI 形式、または `--sft-format sharegpt`） | LLaMA-Factory / Unsloth / Axolotl などで **assistant-only loss masking** を使って学習 |
| **`dpo.jsonl`** | **選好ペア**（`rejected` = エージェントの差分、`chosen` = 最終コミット差分） | デフォルトでは客観的な人間の事後編集のみから生成。`USER_CANCELED` は自動で減点されません |
| **`skills/<project>/SKILL.md`** | **ワークスペース別スキルシート** | エージェントの `skills/` ディレクトリにそのまま配置可能。GPU 不要 |

エクスポートのヒント:
- デフォルトでは検証済み／コミット済みの軌跡のみを対象にします。すべて含めるには `--include-unverified` を付けます。
- デフォルトでは決定的なデッドループを枝刈りします。残す場合は `--no-prune-loops` を付けます。
- `--gzip` を付けると、HuggingFace / LLaMA-Factory が直接読み込める `.jsonl.gz` ファイルを出力します。
- `--trim-shell-logs` を付けると、`read_file` / `edit_file` のソースコードを 100% 可逆で保ったまま、冗長なシェル出力のみをトリミングします。
- 実験的な負例ペアを含めるには、明示的に `--dpo-include-loops` または `--dpo-include-interrupts` を指定する必要があります。

---

## 7. よくある質問（FAQ）

**Q1: コーディング前に `watch` を起動し忘れました。もう手遅れですか？**  
Antigravity / Codex / Claude Code にまだローカルセッションログが残っていれば、`wheelbarrow sync --workspace . --since 7d` で復元できます。`T0/T_agent_end` スナップショットがない場合、Roundtrip は `SKIPPED_NO_SNAPSHOT` を報告し、人間の事後編集 DPO ペアはスキップされます。

**Q2: 自分の `.git/` フォルダを触りますか？Unicode ファイル名や `**` の gitignore glob は安全ですか？**  
リポジトリの `.git/` には一切触れません。スナップショットは `<dataDir>/shadows/` に隔離されます（`git` がなければ純 Node の `native-cas` に自動フォールバック）。Unicode／スペースを含むパスや `**` globstar にも対応しており、`.env`、`*.pem`、`*.key` などは強制除外されます。編集ゼロの Q&A セッションは `UNCOMMITTED` のままになります。

**Q3: 旧バージョンで SQLite に不完全な行が残ってしまいました。どう直せばいいですか？**  
**`v1.0.0`** にアップグレードし、通常の `sync`（または `wheelbarrow_sync`）を実行してください。`step_count != COUNT(steps)` となっている不整合行は、カーソルをバイパスして自動的に自己修復再同期されます。`--force` / `force: true` を指定することもできます。

**Q4: Antigravity の巻き戻し（rewind）やリトライで `UNIQUE constraint` エラーは起きませんか？**  
起きません。`resolveTranscriptRewinds()` と `normalizeStepIndices()` が最新ブランチのみを残し、密で一意な `0..N-1` インデックスを出力します。

**Q5: シークレットのマスキングは 100% 完璧ですか？**  
**自動スクラバーはどれも 100% 完璧ではありません**（ベストエフォートの防御です）。>16 KiB の blob 書き込み前にマスキングとパス仮想化（JSON エスケープされた `\\` を含む）を実行し、UTF-8 セーフな切り詰めとエクスポート前のレッドライトスキャン（`COMPLIANCE_BLOCKED`）を行いますが、データセットを公開する前には必ず `inspect` または `export --review` で確認してください。

**Q6: 途中でキャンセルボタンを押したら、Wheelbarrow はそれを AI の失敗として扱いますか？**  
いいえ。事実として `USER_CANCELED` を記録するだけで、デフォルトでは DPO の負例から除外します。

**Q7: 後からまったく新しいローカルコーディングエージェントに対応させるには？**  
`wheelbarrow profile init my-agent` を実行し、書き込み可能な `<dataDir>/profiles/` の YAML マッピングを編集（クォート内の `#` コメント、一貫したインデント、または JSON をサポート）して、`wheelbarrow export --profile my-agent` を再実行してください。

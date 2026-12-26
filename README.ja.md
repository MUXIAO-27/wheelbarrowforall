[English](./README.md) | [简体中文](./README.zh-CN.md) | [Français](./README.fr.md) | [Русский](./README.ru.md) | **日本語** | [한국어](./README.ko.md)

# Wheelbarrow (小推車) — `wheelbarrowforall`

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**ローカルファーストかつハーネス非依存のコーディングエージェント軌跡（Trajectory）コレクター**。プライバシー・コンプライアンス保護、**0-LLM Roundtrip** リターゲター、**デフォルトの Brotli q6 可逆圧縮ストレージ**、毎日 22:00 のローカル日報（ディスク使用量付き）、および 4 トラック出力（`cleaned.atif.jsonl` / `sft.jsonl` / `dpo.jsonl` / `skills/*/SKILL.md`、任意の `--gzip` と安全な `--trim-shell-logs`）を備えています。

> **ランタイム依存ゼロ**: Node.js 組み込みモジュール（`node:sqlite`, `node:http`, `node:https`, `node:zlib`, `node:crypto`, `node:fs`）のみで動作します。`typescript` と `@types/node` は開発専用依存です。  
> **デフォルトで 100% ローカル**: すべてのデータはお使いのコンピューター内に留まります。クラウドテレメトリなし、自動アップロードなし。  
> **なぜ「Wheelbarrow（小推車）」なのか？** [NAMESTORY.md](./docs/ja/NAMESTORY.md) をご覧ください · **作者の立場声明:** [MANIFESTO.md](./docs/ja/MANIFESTO.md) · **法的ライセンス:** [MIT License](./LICENSE)。

---

## インストール (`wheelbarrowforall`)

```bash
# ビルド済み GitHub Release アーカイブからワンライナーでグローバルインストール（git・ビルド不要、`wheelbarrow` / `wb` / `wheelbarrowforall` / `wheelbarrow-mcp` を追加）
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# またはグローバルインストールなしで直接実行
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*(**Node.js `>= 22.5.0`** が必要です。旧 `@muxiao/wheelbarrow` および `trajectory-harvester` のデータディレクトリとは引き続きシームレスに互換性があります。)*

---

## CLI 不要のコピペ用プロンプト集（チャットだけですべてを操作）

ターミナルを触りたくないですか？Harness A（DSH、Antigravity、Claude Code、Codex CLI、OpenCode、Cursor）に Wheelbarrow を接続したら、以下のプロンプトをそのままコピー＆ペーストしてください。

| やりたいこと | AI アシスタントにコピペする内容 |
| :--- | :--- |
| **インストールとセットアップ（ワンステップ）** | `"npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz" でグローバルにインストールして "wheelbarrow setup --host <your-host> --workspace ." を実行し、バックグラウンド監視と 22:00 の日報をいつでも停止する方法を教えてください。` |
| **ステータス確認** | `Wheelbarrow のステータスを確認してください。何件のセッションが収集されたか、バックグラウンド監視は動作中か、22:00 の日報は有効か、ディスク容量をどれくらい使っているか教えてください。` |
| **最近の作業を同期** | `Wheelbarrow を使って、このワークスペースの過去 24 時間のコーディング軌跡を同期してください。` |
| **強制フル再同期** | `過去 7 日分について Wheelbarrow の強制同期 (force: true) を実行し、警告があれば教えてください。` |
| **機密プロジェクトを除外** | `このプロジェクトは機密です。Wheelbarrow を使ってこのワークスペースを除外し、.wheelbarrow-private マーカーファイルを作成してください。` |
| **一時停止** | `プライベートな作業をするので、Wheelbarrow を 2 時間一時停止してください。` |
| **1 件の軌跡を非公開にする** | `軌跡 <trajectory_id> を今後絶対にエクスポートされないよう、Wheelbarrow で private にマークしてください。` |
| **カスタム伏せ字ワードを追加** | `Wheelbarrow のカスタム伏せ字ワードリストに "AcmeSecretClient" を追加してください。` |
| **今日のレポートを生成** | `Wheelbarrow の日報を実行し、今日収集されたセッション、ライセンス、ディスク使用量、アダプターの健全性を要約してください。` |
| **ローカルストレージを圧縮** | `Wheelbarrow の可逆ストレージ圧縮（Brotli q6 + 重複排除 + WAL クリーンアップ）を実行し、どれだけ容量が節約されたか教えてください。` |
| **22:00 スケジュールを切り替え** | `Wheelbarrow の毎日 22:00 ローカル日報スケジュールを有効（または無効）にしてください。` |
| **安全なエクスポート（パーミッシブのみ）** | `Wheelbarrow を使って、検証済みかつパーミッシブライセンスの軌跡だけを DSH 向けにエクスポートしてください（ファイルサイズを抑えたい場合は gzip: true）。先にコンプライアンスの要約を見せてください。` |
| **古いデータを安全にクリーンアップ** | `30 日以上前の Wheelbarrow データがどれくらいあるかプレビューしてください。私が確認するまで削除しないでください。` |

---

## ワンステップセットアップ（CLI）

```bash
# GitHub Release アーカイブからグローバルインストールした場合:
wheelbarrow setup --host dsh --workspace .

# Or build from source (zero runtime dependencies):
npm install
npm run build
node dist/packages/mcp-cli/src/cli.js setup --host dsh --workspace .

# Windows PowerShell shortcut (from source repo):
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### ステップ 3 の透明性 — いつでも停止・無効化する方法

`wheelbarrow setup` は**常に**以下のワンライナー停止コマンドをそのまま表示します（セットアップ時に `--no-daemon`、`--no-schedule`、`--dry-run` を指定することもできます）。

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

> **補足**: 任意の Harness A 内で `wheelbarrow-mcp` を読み込むだけで、組み込みの非侵入型 **5 分ごとのローカルキャッチアップ同期**、**起動時の可逆 Brotli 圧縮**、および **22:00 ローカル日報チェッカー** が自動的に有効になります（OS のタスク変更なし、アップロードなし）。Harness A を閉じた後も常駐・永続化させたい場合にのみ、`wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install` を実行してください。

---

## コンプライアンスとプライバシー保護（ゲート ②・④ + 3 層ブラックリスト）

- **ゲート ② — リポジトリライセンス検出 (`detectRepoLicense`)**
  - `package.json`（`SEE LICENSE IN <file>` を含む）、`Cargo.toml`、`pyproject.toml`、`LICENSE` / `COPYING` ファイル（および SPDX の `OR`/`AND`/`WITH` 式）を自動スキャンし、各セッションに SPDX ID とカテゴリ（`permissive` / `weak-copyleft` / `copyleft` / `proprietary_or_unknown`）を付与します。
  - **`--license-policy permissive-only`** を付けてエクスポートすると、パーミッシブなオープンソースリポジトリのみを許可します。
- **ゲート ④ — PII・カスタムワードのマスキング + エクスポート前ブロック**
  - 組み込みのゼロ依存スクラバーにより、API キー、GitHub/AWS/Stripe/Slack/HF/Google トークン、秘密鍵、JWT、URL Basic 認証、メールアドレス（`example.com`/noreply を除く）、**カレンダー検証および GB 11643-1999 チェックサム検証済みの 18 桁中国居民身分証番号**、**IIN + Luhn 検証済みのクレジットカード番号**、電話番号（英数字境界で Git SHA を保護）、RFC1918 プライベート IPv4 アドレス（`127.0.0.1` は保持）、および `<dataDir>/redact-words.txt` のユーザー指定語句（`wheelbarrow redact add|remove|list`）をマスクします。
  - エクスポートの書き込み直前に構造化されたシリアライズ前マスキングとレッドライトスキャンを実行し、未解決の高リスク項目がある場合はエクスポートを**ブロック**します（`COMPLIANCE_BLOCKED`。明示的に `--allow-flagged` を指定した場合のみ上書き）。
  - `PATH` 上に存在する任意の OSI パーミッシブ CLI スキャナー（**`gitleaks`** (MIT)、**`scancode`** (Apache-2.0)、**`licensee`** (MIT)）を非ブロッキングで検出します。
- **3 層ブラックリストによるプライバシー保護**
  - 親ディレクトリを遡って確認する `.wheelbarrow-private`（旧 `.harvester-private` と後方互換） / `wheelbarrow ignore . --marker`。
  - 時間指定のグローバル一時停止（`wheelbarrow pause --for 2h`）。
  - 軌跡単位の `wheelbarrow mark <id> --private`（再同期しても保持）、許可リスト方式の DPO マージ、対話型の `wheelbarrow export --review`。

---

## デフォルトの可逆圧縮ストレージ（Brotli q6）

CLI 操作は不要です。Wheelbarrow が自動的に圧縮・クリーンアップします。
- **軌跡と Blob**: **Brotli quality 6** で可逆圧縮保存されます（`trajectory.atif.jsonl.br`、`blobs/sha256/<ab>/<hash>.br`）。旧形式の非圧縮ファイルは透過的に読み込まれ、MCP 起動時（または `wheelbarrow compact` / `wheelbarrow_compact` 実行時）に**自動圧縮**されます。
- **重複排除と衛生管理**: `candidate_tools` スキーマは SQLite の `tool_catalogs` に重複排除して保存されます。同期イベントは SQLite の `sync_events` に集約されます（`stream.atif-e.jsonl` ファイルの散乱を解消）。SQLite WAL は同期後および終了時に自動的にチェックポイントされます。
- **エクスポート**: **`--gzip`**（`gzip: true`）を付けると学習にそのまま使える `.jsonl.gz` が出力され、任意の **`--trim-shell-logs`**（`trimShellLogs: true`）を付けると `read_file` / `edit_file` のソースコードは 100% 可逆で保持しつつ、冗長なシェル出力のみをトリミングします。
- **可視化**: `wheelbarrow status` と毎日 22:00 の日報の両方に **Disk Storage（ディスクストレージ）** の内訳（合計 MB、ファイル数、圧縮/非圧縮数、DB + WAL サイズ）が表示されます。

---

## MCP ツール（13 ツール）

`wheelbarrow-mcp` が公開します（デフォルトは Stdio、または `Origin` 検証および 5 MiB 上限付きの `127.0.0.1` 上の `--http --port 18433`）。

| ツール | 用途 |
| :--- | :--- |
| `wheelbarrow_status` | バージョン、データディレクトリ、スナップショットバックエンド（`git`/`native-cas`）、ディスク使用量統計、pause/daemon/schedule/`mcpRuntime` の状態、件数、アダプター健全性 |
| `wheelbarrow_sync` | Harness B ログからの差分同期または強制同期（`force: true`）＋スナップショット紐付け |
| `wheelbarrow_list` | ステータスタグ、`repo_license`、プライバシーラベル付きのセッション一覧 |
| `wheelbarrow_inspect` | マスク済みサマリー＋任意のページネーション付き `includeSteps: true` |
| `wheelbarrow_mark` | 軌跡に `private` または `exportable` をマーク |
| `wheelbarrow_privacy` | `ignore`, `unignore`, `list_ignored`, `pause`, `resume`, `add_redact_word`, `remove_redact_word`, `list_redact_words` |
| `wheelbarrow_export` | ゲート ② `licensePolicy`、ゲート ④ PII/カスタムワードブロック、任意の `gzip` および `trimShellLogs` 付きの 4 トラック出力 |
| `wheelbarrow_report` | `<dataDir>/reports/YYYY-MM-DD.md` の日報を生成（Disk Storage セクション付き） |
| `wheelbarrow_schedule` | 毎日 22:00 のローカル日報を管理（`status` / `on` / `off`、任意の `scope: "in_process" \| "os"`、`dryRun`） |
| `wheelbarrow_daemon` | ローカルバックグラウンド監視デーモンを管理（`status` / `start` / `stop` / `install` / `uninstall`、`dryRun`） |
| `wheelbarrow_compact` | ローカルストレージを可逆圧縮（Brotli q6、カタログ重複排除、旧 stream ファイル削除、WAL チェックポイント） |
| `wheelbarrow_purge` | 古いデータやワークスペースデータを削除（`confirm: true` を付けない限り安全なドライランプレビュー） |
| `wheelbarrow_profile_init` | 書き込み可能な `<dataDir>/profiles/` にカスタム `TargetProfile` YAML の雛形を作成 |

---

## ドキュメント（6 言語）と検証

```bash
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| ドキュメント | 説明 |
| :--- | :--- |
| [NAMESTORY.md](./docs/ja/NAMESTORY.md) | なぜ「Wheelbarrow（小推車）」なのか？ — 1948 年淮海戦役の物語（[6 言語](./docs/ja/NAMESTORY.md)） |
| [MANIFESTO.md](./docs/ja/MANIFESTO.md) | 法的拘束力のない作者の立場声明（[6 言語](./docs/ja/MANIFESTO.md)） |
| [docs/ja/user-guide-101.md](./docs/ja/user-guide-101.md) | 初心者向けクイックスタートガイド（`v1.0.0`） |
| [docs/ja/design-v2-universal.md](./docs/ja/design-v2-universal.md) | 汎用オニオンアーキテクチャと実装仕様（`v1.0.0`） |
| [docs/ja/design-explained-101.md](./docs/ja/design-explained-101.md) | やさしく解説するモジュール別設計ガイド（`v1.0.0`） |

## 後方互換性（`@muxiao/wheelbarrow` / `trajectory-harvester` から）

- `WHEELBARROW_DATA_DIR` と旧 `HARVESTER_DATA_DIR` の両方を読み込みます。
- `.wheelbarrow-private` と旧 `.harvester-private` の両方を尊重します。
- `wheelbarrow.db` がまだ存在しない場合、データディレクトリ内の既存の `harvester.db` を再利用します（新しいスキーマのテーブルや列は安全に自動マイグレーションされます）。
- 旧 `%LOCALAPPDATA%\trajectory-harvester` ディレクトリが存在する場合、`wheelbarrow status` が `legacyDataDirDetected` を報告します。

## 責任ある利用と非提携について

独立したオープンソースプロジェクトであり、Google（Antigravity / Gemini）、OpenAI（Codex CLI）、Anthropic（Claude Code）、DeepSeek（DeepSeek Harness / DSH）、OpenCode、Cursor とは**一切の提携、推奨、後援関係はありません**。

## ライセンス

本ソフトウェアは法的には純粋な標準 **[MIT License](./LICENSE)** © 2026 MUXIAO の下でライセンスされています。[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) をご覧ください。  
法的拘束力のない作者個人の声明については [MANIFESTO.md](./docs/ja/MANIFESTO.md)、プロジェクト名の由来については [NAMESTORY.md](./docs/ja/NAMESTORY.md) をご覧ください。

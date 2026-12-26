[English](../en/design-explained-101.md) | [简体中文](../zh-CN/design-explained-101.md) | [Français](../fr/design-explained-101.md) | [Русский](../ru/design-explained-101.md) | **日本語** | [한국어](../ko/design-explained-101.md)

# Wheelbarrow 設計解説（`v1.0.0`・初心者向け）

> **このドキュメントの読み方**: 基本的なコード、ファイル、ターミナル、Git に馴染みはあるものの、MCP・OTLP・ATIF・Shadow Snapshot・TargetProfile・Roundtrip・SFT・DPO・Loss Masking・Brotli は初めてという方——**この解説はそんなあなたのためのものです**。  
> すべてのセクションは実際の **`v1.0.0`（`wheelbarrowforall`）コードベース**と一致しています。CLI 不要のチャット用プロンプトは [README.ja.md](../../README.ja.md)、CLI の手順は [user-guide-101.md](./user-guide-101.md) をご覧ください。

---

## 1. 全体像: どんな機械を作ったのか？

**ミシュランの星付きシェフ（強力なモデル、Harness B: Antigravity / Codex CLI / Claude Code）**を雇い、その横で**見習い（ローカルの小規模モデル、Harness A: DSH / OpenCode など）**が見て学んでいるところを想像してください。

`wheelbarrow`（`wheelbarrowforall`）は単なる画面録画ツールではなく、**100% ローカルの教材加工機**です。
1. **4 層オニオンアーキテクチャ**を用いて、シェフの作業手順、実行環境、エラー、そしてあなたの最終編集を記録します。
2. ベストエフォートでシークレットや PII をマスクし、リポジトリのライセンスを検出し、ローカルパスを仮想化し、不透明な思考連鎖（CoT）のメモ書きを除去します。
3. **根拠のない決め打ちを避けます**（ハードコードされた `1.5x` の重み付けなし、キャンセル操作を「ミス」扱いすることなし）。
4. レシピを見習いのツール文法に**正確に翻訳**し、**0 LLM 呼び出しでメモリ上の編集ドライラン**を行います。
5. **すぐに使える 4 種類のファイル**（マスターアーカイブ、SFT 問題集、DPO 選好ペア、ワークスペース別スキルノート）を出力します。さらにワンステップの `setup`（バックグラウンド監視＋毎日 22:00 の日報）も備えています。

```mermaid
flowchart LR
    B["シェフ (Harness B: Antigravity / Codex / Claude Code)"] --> CAP["3 経路収集 (A ログ / B プロトコル / C スナップショット)"]
    CAP --> CORE["安定コア (スクラビング / ATIF v2.0 / Brotli q6 / SQLite WAL)"]
    CORE --> COMP["翻訳機 (TargetProfile + 0-LLM Roundtrip)"]
    COMP --> OUT["4 トラック (ATIF / SFT / DPO / SKILL.md)"]
    OUT --> A["任意の見習い (Harness A: 13 MCP ツール / CLI)"]
```

---

## 2. なぜ 1 つのホストに埋め込まずオニオン構造にするのか？

- **たとえ**: カメラと作業台は、1 人の見習いのクローゼットの中に閉じ込めるのではなく、**共有の廊下**に置くべきです。**内部は堅牢に（何年も変わらず）**、**外側に交換可能な薄いアダプター**を配置します。
- **この分離がないと困ること**:
  1. **ホストのサンドボックス制限**: 見習い側は 1 つのプロジェクトフォルダしか読めないことが多く、`~/.gemini/antigravity/`、`~/.codex/`、`~/.claude/` にアクセスできません。
  2. **ホストロックインはすぐ壊れる**: プレビュー版プラグイン API は頻繁に変わりますが、**MCP（13 の標準ツール）+ `SKILL.md` + CLI** ならどんな Harness A でも動きます。
  3. **障害隔離**: 明日どこかのベンダーがログ形式を変えても、外側の薄いアダプター 1 つがエラーになるだけで、他のソースや Path C のスナップショットは止まりません。

---

## 3. 収集経路 A / B / C

### 3.1 Path A: シェフの日誌を読む（ローカルアダプター）
- Antigravity の `transcript_full.jsonl`、Codex CLI の `rollout-*.jsonl`、Claude Code の `projects/*.jsonl` を読み込みます。
- **実戦から生まれた修正**:
  - 時間経過で要約が縮むことがあるため、`transcript_full.jsonl` を優先します。
  - **`resolveTranscriptRewinds()`**: Antigravity がリトライや巻き戻しを行うと、重複する `step_index` のブランチが追記されます。Wheelbarrow は上書きされたブランチを捨て、密で一意な `0..N-1` インデックスを出力するため、SQLite がクラッシュしません。
  - サブエージェントのトランスクリプト（`invoke_subagent` / `subagents/`）を親へ紐付けます。
  - **遅延カーソルと自己修復**: カーソルは SQLite への永続化が成功した**後**でのみコミットされます。不整合な古い行（`step_count != COUNT(steps)`）は次回の `sync` で自動修復されます。
  - Codex の連続ツール呼び出しをきれいに分割し、Claude Code のストリーミングチャンクを `message.id` ごとにマージし、`MultiEdit` の小文字 `edits` を処理し、Claude Code の 30 日ログ自動削除の前に警告を出します。

### 3.2 Path B: オープンプロトコルの交換機（ループバックプロキシ + OTLP）
- Codex CLI、Aider、Claude Code（API モード）向けに、ループバック `127.0.0.1` 上のプロキシと OTLP コレクターが**利用可能なすべてのツールスキーマ**（使われなかったダミーツールを含む）を記録し、小規模モデルに「*どのツールを選ぶべきか*」を教えます。
- SSRF ガード付きの厳格なループバック動作で、ゲートウェイのプレフィックス（`/openai/v1`）を保持し、リングバッファでメモリ上限を守り、切り詰められた圧縮ストリームのデコードをスキップします。プロプライエタリな Antigravity の通信経路には **TLS MITM を絶対に使わず**、静的カタログ＋MCP 設定の補完のみを行います。

### 3.3 Path C: 第 2 のポケットスナップショット帳（デュアルバックエンド Shadow Snapshot）
- `T0`（開始）、`T_step`（保存時）、`T_agent_end`（アイドル時）、`T_human_final`（`git commit` 時）に、`<dataDir>/shadows/` 内へ隔離スナップショットを取得します。**リポジトリの `.git/` には一切触れません**。
- `git` がインストールされていない場合は純 Node の `native-cas` に自動切り替えします。
- **2 層のデフォルト自動化**: `wheelbarrow-mcp` を起動するだけで、OS のタスクを変更せずに **5 分ごとのローカル同期 + 起動時の Brotli 圧縮 + 22:00 日報（Disk Storage 付き）** が自動で有効になります。Harness A を閉じた後も永続化したい場合は `wheelbarrow setup`（または MCP の `wheelbarrow_daemon` / `wheelbarrow_schedule`）を使います。これらはいずれも正確な停止コマンドを常に表示します。Windows の OS タスクはカスタムデータディレクトリを保持するサイレント `.vbs` ランチャーを使います。
- 編集ゼロの Q&A セッションは `UNCOMMITTED` のまま維持され、連続タスクも編集内容が混ざらずきれいに連結されます。

---

## 4. ストレージコア: ATIF v2.0 + Brotli q6 + SQLite WAL + 重複排除 Blob

- **ATIF v2.0**: 共通の内部通貨として機能するため、クリーニング・コンパイル・エクスポートは常に 1 つのスキーマだけを扱えば済みます。
- **なぜ内容を切り詰めるのではなくデフォルトで可逆の Brotli q6 にするのか？**
  - 266 セッションの実測では、**観測データ（observation）のバイト数の 81% が `read_file` のソースコード**でした。コードの観測データを切り詰めると、小規模モデルは該当行を見ずに編集結果を暗記する羽目になり、ハルシネーションを学習してしまいます！
  - **Brotli q6** は数メガバイトのウィンドウをまたいで繰り返しの多いコードを**可逆のまま**圧縮できます（3.5〜5 分の 1 に縮小、解凍は約 0.06 秒）。
- **衛生管理と重複排除**: 同期イベントは SQLite の `sync_events` に保存されるため、何百もの小さな `stream.atif-e.jsonl` ファイルが増えません。繰り返される `candidate_tools` は SQLite の `tool_catalogs` に重複排除され、`PRAGMA wal_checkpoint(TRUNCATE)` が同期後および終了時に自動実行されます。
- **ディスク書き込み前コミットと UTF-8 セーフな blob**: `.jsonl.br` をアトミック書き込みする**前**に SQLite トランザクションを `COMMIT` します。16 KiB を超えるペイロードは `blobs/sha256/<ab>/<hash>.br` に圧縮され（ハッシュは非圧縮バイト列で計算）、CJK 文字が文字化けしないようマルチバイト UTF-8 境界を巻き戻して切り詰めます。
- **エクスポートの `--gzip` と `--trim-shell-logs`**: HuggingFace や LLaMA-Factory は `.jsonl.gz` をネイティブに読み込めます。`--trim-shell-logs` はソースコードに一切触れず、冗長なシェルログ**だけ**をトリミングします。

---

## 5. 最小事前知識クリーナー: なぜ推測が少ないほど良いのか

初期の v1 ドラフトでは、エラーからの回復修正に `1.5x` の固定重みを付けたり、`USER_CANCELED` を負例として扱ったりする案がありました。しかし実際の運用では、それらは根拠のない決め打ちにすぎないことが分かりました。キャンセルボタンを押した理由は、もっと良いアイデアが浮かんだからかもしれませんし、単にノート PC を閉じる時間だったからかもしれません。そのため **`v1.0.0`** では客観的な事実のみを記録し、自動枝刈りは決定的なデッドループのみに限定しています（`--no-prune-loops` で無効化可能）。

---

## 6. `TargetProfile` 翻訳機と 0-LLM Roundtrip 検証

エージェントごとにツールの名前は異なります（`edit_file` vs `edit`、`Target`/`Replacement` vs `old_str`/`new_str`）。Wheelbarrow はすべてを **8 つの正規プリミティブ**（`fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`）＋ `mcp.call` に正規化し、書き込み可能な `<dataDir>/profiles/` に保存された宣言的 YAML/JSON `TargetProfile` テーブルでコンパイルします。

**0-LLM Roundtrip** は**モデル呼び出しゼロ**かつ**正解は一意であるという前提もゼロ**で動作します。単に**翻訳後**の `write`/`edit` 呼び出しをメモリ上で `T0` にリプレイし、結果が `T_agent_end` と一致するか確認するだけです。貴重な「エラー → 診断 → 修正」の軌跡が通るように `is_error: true` の呼び出しはスキップします。Roundtrip に失敗した軌跡は Track 1（`sft.jsonl`）のみがスキップされ、Track 2（`dpo.jsonl`）はそのまま保持されます。

---

## 7. スクラビング、コンプライアンスゲート ②/④ と 3 層ブラックリスト

- **Blob 書き込み前およびエクスポート前の構造化スクラビング**: キー、トークン、JWT、URL、メールアドレス、プライベート IP、実パス（JSON の `\\` を含む）は blob 保存前にマスクされます。エクスポートでは `JSON.stringify` の**前**にコンテンツフィールドのみをスクラビング（JSON キーや Git SHA を壊さない）し、未解決の高リスク検出事項があればブロック（`COMPLIANCE_BLOCKED`）します。
- **ゲート ②（ライセンス）**: `package.json`（`SEE LICENSE IN` を含む）、`Cargo.toml`、`pyproject.toml`、`LICENSE`/`COPYING`、およびデュアル SPDX 式（`MIT OR Apache-2.0`）を自動検出します。`--license-policy permissive-only` でパーミッシブなリポジトリのみを残せます。
- **3 層ブラックリスト**: (1) ワークスペースの `.wheelbarrow-private` / `ignore . --marker`（親ディレクトリを遡って検査）、(2) 時間指定の `pause --for 2h`、(3) 軌跡単位の `mark <id> --private`（再同期しても保持、許可リスト方式の DPO マージ）。
- **安全なホスト設定書き込み**: `.bak` バックアップ、冪等な TOML upsert、JSONC の上書き拒否。

---

## 8. 4 つのエクスポートトラック

1. **`cleaned.atif.jsonl`**: クリーンで CoT 除去済み・パス仮想化済みのマスターアーカイブ。
2. **`sft.jsonl`**: OpenAI 形式の `messages` + `tools`（または ShareGPT）。**Assistant-Only Loss Masking** で学習してください——ユーザープロンプトや巨大なツール出力ではなく、アシスタントが生成した部分だけを評価します。
3. **`dpo.jsonl`**: 客観的な人間の事後編集ペア（`rejected` = エージェント差分、`chosen` = 最終コミット差分）。
4. **`skills/<project>/SKILL.md`**: ワークスペース別の検証済みコマンドシート——GPU 不要で即座に役立ちます。

> **Local Eval Replay**（ファインチューニング済みモデルに対するホールドアウトテストの自動ベンチマーク）は **M4 ロードマップ** に計画されており、`v1.0.0` にはまだ含まれていません。

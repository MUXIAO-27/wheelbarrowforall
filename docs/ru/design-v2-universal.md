[English](../en/design-v2-universal.md) | [简体中文](../zh-CN/design-v2-universal.md) | [Français](../fr/design-v2-universal.md) | **Русский** | [日本語](../ja/design-v2-universal.md) | [한국어](../ko/design-v2-universal.md)

# Архитектура и инженерная спецификация Wheelbarrow v2 (универсальная · `v1.0.0`)

> **Проект**: **Wheelbarrow (小推车)** (npm: **`wheelbarrowforall`**, GitHub: `MUXIAO-27/wheelbarrowforall`, стабильный релиз: **`v1.0.0`**)  
> **Эволюция**: Перепроектирован на основе [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md) (исторический архив, на китайском) вокруг принципов: **независимость от харнесса A и B, «луковичная» устойчивость к обновлениям, достоверность с минимумом априорных допущений, сжатие без потерь Brotli q6 по умолчанию, 3-уровневый чёрный список конфиденциальности + комплаенс-барьеры ②/④, настройка в один шаг `setup` + ежедневный отчёт в 22:00 (с учётом диска) и 4-трековый экспорт**.  
> **Статус**: Все возможности M1–M3 и функции v0.4.0–v1.0.0 — хранение Brotli q6 по умолчанию (`trajectory.atif.jsonl.br`, `blobs/*.br`), консолидация `sync_events`, дедупликация `tool_catalogs`, автоматический checkpoint SQLite WAL, стартовое автосжатие в MCP и `wheelbarrow compact` / `wheelbarrow_compact`, экспорт `--gzip` и безопасный `--trim-shell-logs`, **13 инструментов MCP `wheelbarrow_*`** (Stdio + Streamable HTTP со встроенной 5-минутной синхронизацией и отчётом в 22:00), комплаенс-барьеры ②/④ и полная документация на 6 языках — **реализованы и выпущены в `v1.0.0`**. Автоматический запуск внешних парсеров сообщества в подпроцессах и M4 Local Eval Replay остаются в дорожной карте.  
> **Примечание**: Проверки лицензий репозитория применяются строго к **встроенным/упомянутым open-source зависимостям** (блокируя не-OSI оговорки). Личную позицию автора и историю названия проекта см. в [MANIFESTO.md](./MANIFESTO.md) и [NAMESTORY.md](./NAMESTORY.md).

---

## 1. Ключевые принципы

По сравнению с v1 (жёстко привязанной к плагинам DSH Cordis и фиксированным весам `1.5x`), `v1.0.0` закрепляет четыре жёстких принципа:

1. **Независимость от харнесса A и B**
   - **Harness A (потребитель)**: Никогда не привязывается к нестабильному preview-API одного хоста; подключается универсально через **`MCP Server (Stdio / Streamable HTTP) + стандартный SKILL.md + CLI`**.
   - **Перекомпиляция под цель**: Декларативный **`TargetProfile`** (YAML/JSON + 8 канонических семантических примитивов + проброс `mcp.call`). `wheelbarrow profile init` создаёт черновики в доступном для записи `<dataDir>/profiles/` (с защитой от path traversal).
2. **«Луковичная» устойчивость к обновлениям**
   - **Стабильное ядро внутри**: ATIF v2.0 + Brotli q6 + SQLite WAL + хранилище блобов SHA-256 + очистка + теневые снимки (`git` / `native-cas`) + открытые протоколы (HTTP-прокси OpenAI/Anthropic, OTLP, MCP).
   - **Тонкие изолированные адаптеры снаружи**: Парсеры логов конкретных вендоров находятся на самом внешнем кольце; сбой любого отдельного адаптера помечает только этот адаптер как `status: 'error'`, не затрагивая остальные источники и ядро.
3. **Достоверность с минимумом априорных допущений**
   - **Ноль жёстко заданных весов выборки** (удалён вес `1.5x` `RECOVERY_FIX` из v1); `USER_CANCELED` никогда автоматически не штрафуется как негативный пример.
   - Wheelbarrow записывает только объективные факты: `had_tool_error`, `error_resolved_later`, `user_interrupted`, `final_verifier_status`, `acceptance_status`.
4. **4-трековый экспорт**
   - Всегда формирует **Трек 0 (`cleaned.atif.jsonl`)** вместе с `sft.jsonl`, `dpo.jsonl` и `skills/<slug>/SKILL.md`, чтобы любой датасет можно было перекомпилировать под будущие цели без повторного захвата.

### 1.1 Четырёхслойная «луковичная» архитектура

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

## 2. Внешнее кольцо: адаптеры и лицензионный барьер

### 2.1 Реализованные адаптеры Tier 1 и дорожная карта

| Уровень | Harness B | Статус | Стратегия реализации (`v1.0.0`) |
| :---: | :--- | :---: | :--- |
| **Tier 1** | **Antigravity** | ✅ Готово | Предпочитает `transcript_full.jsonl` (откат на `transcript.jsonl`); обнаружение перезаписи по отпечатку заголовка и размеру; **`resolveTranscriptRewinds()` схлопывает дублирующиеся ветки отката по `step_index`** в плотные индексы `0..N-1`, сохраняя согласованность `childRefs.parentStepIndex`; пропускает перемежающиеся строки `SYSTEM_MESSAGE` при сопоставлении вызовов инструментов; Путь B деградирует до статического каталога схем + сканирования MCP-конфига (`registry_enrichment`, ноль TLS MITM); очищает только выгруженные файлы `spool/` рабочего пространства |
| **Tier 1** | **Codex CLI** | ✅ Готово | Разбирает `rollout-*.jsonl` в `~/.codex/sessions` и `archived_sessions`; разделяет многошаговые последовательные вызовы инструментов; сохраняет порядок текста ассистента после инструментов; сопоставляет подкаталоги рабочих пространств; `proxy enable codex` безопасно обновляет `[otel]` (с `.bak`) |
| **Tier 1** | **Claude Code** | ✅ Готово | Разбирает JSONL из `~/.claude/projects/`; объединяет потоковые строки с общим `message.id`; поддерживает `MultiEdit` со строчным полем `edits`; сопоставляет подкаталоги рабочих пространств; связывает `subagents/`; предупреждает после 25 дней (до 30-дневной автоочистки) |
| **Bridge** | **Direct ATIF / парсеры сообщества** | ✅ Импорт / эксперим. | `wheelbarrow ingest --atif <file>` принудительно выставляет `strip_cot: true` и нормализует `step_index`; обнаруживает MIT-парсеры в `PATH`; мост запуска подпроцессов в дорожной карте |
| **Tier 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 В планах (Путь B/C готов) | Любой инструмент с поддержкой `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` уже работает через прокси Пути B и снимки Пути C |

> **Контракт**: Все адаптеры реализуют `SourceAdapter` (`name`, `tier`, `detect()`, `sync()`) и соблюдают `isWorkspaceExcluded`, не продвигая курсоры для пропущенных/исключённых рабочих пространств.

### 2.2 Белый список сообщества и лицензионный барьер без зависимостей

| Репозиторий / спецификация | Лицензия | Политика | Примечания |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ Принято | `.atif.jsonl`, встроенный предпросмотр 16 KiB + ссылки на блобы SHA-256 |
| **`majiayu000/agent-sessions`** | MIT | ✅ Разрешённый мост | Идея обработки усечённого хвоста JSONL |
| **`x0c/seshkit`** | MIT | ✅ Разрешённый мост | Опциональный внешний парсер |
| **`grapeot/ai_session_export`** | MIT | ✅ Разрешённый мост | Опциональный внешний парсер |
| **`sybil-solutions/skill-distill`** | MIT | ✅ Вдохновение | Паттерн извлечения `SKILL.md` |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + non-OSI rider | ❌ **Жёстко заблокировано** | Явно заблокирован в `community-bridge` и `scripts/check-licenses.ts` |

**Лицензионный барьер CI**: Не имеющий зависимостей [scripts/check-licenses.ts](../../scripts/check-licenses.ts) (`npm run license-check`) сканирует `package.json`, `node_modules/` и каталоги исходников по белому списку разрешительных OSI-лицензий (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`).

---

## 3. Схема данных, хранение без потерь и самовосстановление

### 3.1 Схема `v1.0.0` (`packages/core/src/types.ts`)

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

### 3.2 Правила очистки с минимумом априорных допущений

| Сигнал | Поведение `v1.0.0` |
| :--- | :--- |
| Ошибка, за которой последовало исправление и успешная проверка | Объективные флаги `had_tool_error: true`, `error_resolved_later: true`, `final_verifier_status: 'VERIFIED_PASS'`; **нет веса по умолчанию** |
| Управляющие события `USER_CANCELED` | Записывает `control_event: { kind, raw_reason }` и `user_interrupted: true`; **по умолчанию исключается из негативных примеров DPO** |
| Механические зацикливания | `detectDeadLoops()` отмечает (1) ≥ 3 последовательных идентичных вызова инструментов со сходством токенов ≥ 0.95 и совпадающим отпечатком ошибки, либо (2) осцилляцию `shadow_tree_after` вида `A→B→A→B`; `pruneDeadLoops` по умолчанию равен `true` |
| Правки человека перед коммитом | Вычисляет `agentDiff`, `humanPostEditDiff`, `finalDiff` и `overlap_ratio`; сессии без правок остаются в статусе `UNCOMMITTED` |

### 3.3 Надёжность хранилища, Brotli q6, порядок коммитов и самовосстановление

- **Brotli q6 по умолчанию (без CLI)**: Траектории атомарно записываются в `trajectory.atif.jsonl.br`; блобы > 16 KiB атомарно записываются в `blobs/sha256/<ab>/<hash>.br` (SHA-256 вычисляется по **несжатым** байтам). `readTextAuto()` и `BlobStore.get()` / `has()` прозрачно читают `.br`, `.gz` и старые несжатые файлы.
- **Устранение лишних файлов и дедупликация**: События синхронизации хранятся в SQLite `sync_events` (больше нет россыпи файлов `stream.atif-e.jsonl`); повторяющиеся `candidate_tools` дедуплицируются в SQLite `tool_catalogs` и автоматически подставляются в `getTrajectory()`.
- **SQLite WAL + коммит перед диском**: `journal_mode = WAL`, `busy_timeout = 5000`, автоматический `PRAGMA wal_checkpoint(TRUNCATE)` после синхронизаций и при закрытии. `saveTrajectory()` вызывает `normalizeStepIndices()`, сначала фиксирует транзакцию SQLite, затем атомарно записывает `.jsonl.br` и удаляет устаревшие `.jsonl` / `stream.atif-e.jsonl`.
- **Отложенные курсоры и автовосстановление**: `syncWorkspace()` буферизирует `setCursor()` в `pendingCursors` до успешного сохранения; `hasInconsistentSessions()` автоматически обходит курсоры при `step_count != COUNT(steps)`.
- **Автосжатие и GC**: При запуске MCP последовательно вызывается `compactStorage()`, если обнаружены старые несжатые файлы или WAL > 2 MiB (также вызывается через `wheelbarrow compact` / `wheelbarrow_compact`). `garbageCollectBlobs()` и `garbageCollectShadowCas()` читают `.br`-траектории через `readTextAuto()`; `garbageCollectBlobs()` отбрасывает `.br` перед проверкой живых хэшей; `garbageCollectToolCatalogs()` удаляет неиспользуемые каталоги.
- **UTF-8-безопасный предпросмотр блобов**: На границе 16 KiB откатывается назад по байтам продолжения многобайтовых символов, чтобы символы CJK никогда не разрывались.

---

## 4. Инженерные детали захвата

### 4.1 Путь C: Двухбэкендный теневой снимок (`packages/shadow-git`)
- Использует изолированные `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE`, когда установлен `git` (pathspecs с разделителем NUL через stdin позволяют избежать лимита 32KB в Windows; `ls-tree -z` + пакетный `cat-file --batch` безопасно обрабатывают пути в Unicode и с пробелами), иначе переключается на чистый Node.js `native-cas`. **Никогда не затрагивает пользовательский `.git/`**.
- Поддерживает правила `.gitignore` с маской `**` и принудительно исключает `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, `.harvester-private`, а также бинарные файлы (пропускаются при размере >5 MiB).
- `correlateSnapshotsAndEvaluate()` привязывается к последнему предшествующему базовому снимку и ограничивает `T_human_final` временем до следующего `T_agent_end`.
- `wheelbarrow daemon` автоматически обнаруживает активные рабочие пространства, корректно обрабатывает плавное завершение через `daemon.stop`, использует скрытые лаунчеры `.vbs` в Windows с сохранением `--data-dir` / `WHEELBARROW_DATA_DIR`, экранирует XML в plist для macOS, заключает в кавычки юниты systemd для Linux и обеспечивает блокировку одного экземпляра по PID.

### 4.2 Путь B: Локальный обратный прокси и OTLP-коллектор (`packages/proxy-otel`)
- Строго привязывается к loopback (`127.0.0.1` / `localhost` / `::1`); блокирует SSRF (`//host`, пути с `://`, несовпадающие Origin).
- Сохраняет базовые префиксы пути `--upstream` (например, `/openai/v1`).
- Поддерживает OpenAI Chat Completions, `/v1/responses`, Anthropic Messages + SSE, распаковку `gzip`/`deflate`/`br` (пропуская декодирование при усечённых сжатых захватах), лимиты размера тела и ограниченные кольцевые буферы (200 для proxy / 500 для OTLP).

---

## 5. Декларативный `TargetProfile` и 0-LLM Roundtrip

- **8 канонических примитивов + `mcp.call`**: `fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`, плюс `mcp.call` (`mcp_name_template` с поддержкой `{{server}}`/`{server}` и `{{tool}}`/`{tool}`).
- **Загрузка и разбор**: Ищет в `<dataDir>/profiles/` → пользовательском каталоге → встроенных `profiles/` (`dsh.yaml`, `opencode.yaml`, `antigravity.yaml`). Поддерживает подмножество YAML с учётом кавычек для `#` и JSON. `renderSystemPrompt()` использует функции-заменители, чтобы последовательности `$&`/`$$` сохранялись нетронутыми.
- **0-LLM Roundtrip**: Воспроизводит **переведённые `mappedArgs`** в памяти, пропуская вызовы с `is_error === true`, чтобы траектории вида «ошибка → исправление» сохранялись. Статус Roundtrip `FAILED` удаляет только Трек 1 (`sft.jsonl`), сохраняя Трек 2 (`dpo.jsonl`).

---

## 6. 3-уровневый чёрный список конфиденциальности и безопасность конфигов хоста

1. **Чёрный список рабочих пространств**: Обход родительских каталогов для `ignored_workspaces` или `.wheelbarrow-private` (обратная совместимость с `.harvester-private`) без продвижения курсоров.
2. **Временная глобальная пауза**: `wheelbarrow pause --for 2h` автоматически возобновляется по истечении времени.
3. **Конфиденциальность отдельной траектории**: `wheelbarrow mark <id> --private` / `wheelbarrow_mark` сохраняется в SQLite и `.jsonl.br` (сохраняется при повторных синхронизациях); `export --review`; слияние DPO только по белому списку.
4. **Очистка до записи блобов и структурированная очистка перед экспортом**: `SecretScrubber` (секреты + энтропия + календарная проверка ID КНР + ненулевой IIN/проверка Луна для карт + буквенно-цифровые границы для защиты Git SHA + `redact-words.txt`) и `PathVirtualizer` (обрабатывает JSON `\\`) запускаются до сохранения блобов. При экспорте выполняется повторная структурированная очистка только содержимого до `JSON.stringify` и блокировка (`COMPLIANCE_BLOCKED`) при неразрешённых срабатываниях высокого риска (статические схемы инструментов проверяются только на секреты/ID/карты).
5. **Барьер ② — определение лицензии**: `detectRepoLicense()` разбирает `package.json` (включая `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING` и выражения SPDX `OR`/`AND`/`WITH` — даже при полной синхронизации без `--workspace`.
6. **Безопасная запись конфигов хоста**: Резервные копии `.bak`, экранирование одинарных кавычек YAML для DSH, построчный `upsertTomlSection()` для Codex, отказ перезаписывать JSONC и установка `.agents/skills/wheelbarrow/SKILL.md` при указании `--workspace`.

---

## 7. Инструменты MCP для Harness A и 4-трековый экспорт

### 7.1 13 инструментов MCP `wheelbarrow_*` (Stdio + Streamable HTTP)
`wheelbarrow-mcp --http` привязывается только к loopback (`GET /healthz`, `POST /mcp`, проверка `Origin`, лимит 5 MiB). Встроенные таймеры запускают **локальную синхронизацию каждые 5 минут + стартовое автосжатие без потерь + ежедневный отчёт в 22:00** без изменений в ОС (отключаются через `WHEELBARROW_DISABLE_AUTO_SYNC=1`, `WHEELBARROW_DISABLE_AUTO_REPORT=1`, `WHEELBARROW_DISABLE_AUTO_COMPACT=1`).

| Инструмент | Назначение |
| :--- | :--- |
| `wheelbarrow_status` | Версия, каталог данных, бэкенд, статистика `storage`, пауза/демон/расписание/`mcpRuntime`, здоровье адаптеров |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — синхронизация и сопоставление снимков |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — сессии и `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — очищенная сводка и постраничные шаги |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | 4-трековый экспорт (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — `<dataDir>/reports/YYYY-MM-DD.md` (с Disk Storage) |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` |
| `wheelbarrow_compact` | Сжатие Brotli q6 без потерь, дедупликация каталогов, очистка stream-файлов, checkpoint WAL |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?` (предпросмотр dry-run без `confirm: true`) |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — черновик YAML в `<dataDir>/profiles/` |

**Цели `wheelbarrow connect`**:
- `dsh`: автоматически находит `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml` (переопределяется `--dsh-profile`)
- `opencode`: `~/.config/opencode/opencode.json`
- `codex`: `~/.codex/config.toml`
- `antigravity`: `~/.gemini/config/mcp_config.json` (плюс глобальный `SKILL.md`)
- `claude-code`: `~/.claude.json`
- `cursor`: `~/.cursor/mcp.json`

### 7.2 Спецификация 4-трекового экспорта

| Трек | Файл | Содержание и значения по умолчанию |
| :---: | :--- | :--- |
| **Трек 0** | `cleaned.atif.jsonl` (опц. `.gz`) | Очищен, без CoT, удалено `workspace_root_real`, ноль априорных весов |
| **Трек 1** | `sft.jsonl` (опц. `.gz`) | OpenAI `messages` + `tools` (или `--sft-format sharegpt`), `loss_mask_roles: ["assistant"]` |
| **Трек 2** | `dpo.jsonl` (опц. `.gz`) | По умолчанию только `HUMAN_POST_EDIT` (`rejected = diff(T0, T_agent_end)`, `chosen = diff(T0, T_human_final)`), дедуплицирован, отфильтрован по белому списку |
| **Трек 3** | `skills/<workspace-slug>/SKILL.md` | Проверенные команды test/lint/typecheck/build для каждого рабочего пространства |

---

## 8. Структура репозитория и этапы развития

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

| Этап | Содержание | Статус |
| :--- | :--- | :---: |
| **M1 (Core + Path C)** | `core` + `shadow-git` + чёрный список конфиденциальности + барьеры ②/④ + сжатие без потерь Brotli q6 + лицензионный барьер | ✅ Готово (`v1.0.0`) |
| **M2 (Path B + адаптеры Tier 1)** | `proxy-otel` + Antigravity/Codex/Claude Code + разрешение откатов + отложенные курсоры и самовосстановление | ✅ Готово (`v1.0.0`) |
| **M3 (Retarget + Export + MCP + i18n)** | `retarget` + 0-LLM Roundtrip + `--gzip`/`--trim-shell-logs` + 13 инструментов MCP + `setup`/`daemon`/`schedule`/`report`/`compact` + документация на 6 языках | ✅ Готово (`v1.0.0`) |
| **M4 (опциональные улучшения)** | Мосты сообщества в подпроцессах, адаптеры Tier 2, локальная оценка Local Eval Replay на отложенных тестах | 📋 В планах |

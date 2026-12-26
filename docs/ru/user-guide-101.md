[English](../en/user-guide-101.md) | [简体中文](../zh-CN/user-guide-101.md) | [Français](../fr/user-guide-101.md) | **Русский** | [日本語](../ja/user-guide-101.md) | [한국어](../ko/user-guide-101.md)

# Руководство по быстрому старту Wheelbarrow (`v1.0.0` · для новичков)

> Хотите обойтись без ввода команд в терминале? Сразу переходите к разделу **Набор промптов без CLI** в [README.ru.md](../../README.ru.md).  
> Каждая команда здесь **строго соответствует реальной кодовой базе `v1.0.0` (`wheelbarrowforall`)**, с короткой CLI-командой **`wheelbarrow`** (и двухбуквенным псевдонимом **`wb`**).  
> Примечание: в `v1.0.0` **по умолчанию используется сжатие без потерь Brotli q6** (траектории `.jsonl.br` + `blobs/*.br` + дедупликация `tool_catalogs` + консолидация `sync_events` + автоматический checkpoint SQLite WAL). При запуске MCP автоматически сжимаются старые несжатые данные, а в ежедневный отчёт в 22:00 включается разбивка **Disk Storage**. Включены **13 инструментов MCP `wheelbarrow_*`** (включая `wheelbarrow_compact`).

---

## 1. Понять за 30 секунд

Представьте Wheelbarrow как **на 100% локального автоматического ассистента для обучения** (он никогда ничего не загружает в облако):
- Продолжайте обычно программировать в **Antigravity / Codex CLI / Claude Code** — писать код, исправлять баги, запускать тесты.
- Wheelbarrow собирает ваши локальные сессии (или отслеживает их вживую с помощью `watch`, делая изолированные снимки), маскирует секреты/ПДн, виртуализирует локальные пути, вырезает цепочки рассуждений, разрешает откаты в транскриптах и по желанию отсекает зацикливания.
- На выходе экспорт создаёт **4 готовых к использованию файла**: чистый мастер-архив, упражнения SFT, пары предпочтений DPO и заметки навыков рабочего пространства.

---

## 2. Настройка в три шага (Node.js >= 22.5)

### Шаг 1: Установка / сборка и инициализация

Установите **`wheelbarrowforall`** глобально напрямую с GitHub или соберите из исходников (в Windows PowerShell команда `.\wheelbarrow.cmd` работает даже тогда, когда `npm.ps1` заблокирован политикой выполнения; в противном случае используйте `& 'C:\Program Files\nodejs\npm.cmd'`):

```powershell
# Option 1: One-line global install from prebuilt GitHub Release tarball (recommended, no git/build needed)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# Option 2: Build from source (zero runtime dependencies)
npm install
npm run build
.\wheelbarrow.cmd init
```

> **Честное примечание**: `wheelbarrow init` только создаёт каталог данных без запуска фонового процесса. Каталоги данных по умолчанию: `%LOCALAPPDATA%\wheelbarrow` (Windows) и `~/.local/share/wheelbarrow` (macOS/Linux). Если существует старый каталог `%LOCALAPPDATA%\trajectory-harvester`, `wheelbarrow status` сообщит об этом и сохранит совместимость с `HARVESTER_DATA_DIR` и существующим `harvester.db`. Чтобы включить фоновый наблюдатель и ежедневный отчёт в 22:00 в один шаг, выполните `wheelbarrow setup --host dsh --workspace .` (шаг 3 выведет точные команды отключения: `wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h`).

### Шаг 2: Подключите хост локальной модели (Harness A)

```powershell
# Interactive selector (1–6)
wheelbarrow connect

# Or pass the host directly (add --dry-run first to preview safely)
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

Каждый хост использует свой настоящий нативный формат конфигурации (**с созданием резервной копии `.bak` перед записью**):
- **DSH**: автоматически находит `~/.dsh/profiles/desktop/cordis.patch.yml` или `web/cordis.patch.yml` (переопределяется флагом `--dsh-profile`), идемпотентно добавляя stdio-конфигурацию `@deepseek-ai/dsh-mcp-client`.
- **OpenCode**: объединяет запись в `~/.config/opencode/opencode.json` (массив команд `mcp.*.type: "local"`).
- **Codex CLI**: построчное обновление `~/.codex/config.toml` (`[mcp_servers.wheelbarrow]` и `.env`).
- **Antigravity / Claude Code / Cursor**: объединяет запись в `mcpServers` и устанавливает `SKILL.md` (при передаче `--workspace .` DSH / OpenCode / Codex также записывают `.agents/skills/wheelbarrow/SKILL.md`).

> **Защита данных**: Если существующий JSON-конфиг содержит комментарии или висячие запятые (JSONC), `connect` **откажется перезаписывать его**, чтобы не потерять другие записи MCP. В этом случае скопируйте фрагмент из `--dry-run` вручную.

### Шаг 3 (необязательно): Включение локального прокси / OTel-коллектора пути B

Захватывайте полные каталоги инструментов и метрики таймингов для **Codex CLI / Aider / Claude Code (в режиме API)**:

```powershell
# Preview/write config (Codex backs up .bak before safely updating [otel])
wheelbarrow proxy enable codex --dry-run

# Start loopback-only proxy + OTLP collector (127.0.0.1 only; scrubbed into SQLite)
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- Шлюзы с префиксами пути (например, `https://proxy.example.com/openai/v1`) сохраняют свой префикс `/openai/v1` без изменений.
- Ограниченные кольцевые буферы в памяти предотвращают утечки памяти; слишком большие сжатые полезные нагрузки пропускаются при декодировании, чтобы не сохранять битые байты; пользовательские слова из `redact-words.txt` редактируются при приёме.

---

## 3. Ежедневное использование

### Режим A: Живые снимки во время работы (рекомендуется для пар DPO)

```powershell
wheelbarrow watch --workspace .
```

Записывает фазы `T0` (начало) → `T_step` (каждое сохранение) → `T_agent_end` (после 10 с простоя + сериализованная синхронизация) → `T_human_final` (после `git commit`, вычисление диффов правок человека и пар DPO).
- Последовательные задачи привязываются к финальному снимку предыдущей задачи без подмешивания более ранних правок.
- Нажатие `Ctrl+C` корректно завершает текущую синхронизацию перед закрытием SQLite.

### Режим B: Синхронизация и экспорт после сессии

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

### Режим C: Управление всем через MCP в Harness A (13 инструментов)

После подключения **MCP автоматически включает периодическую локальную синхронизацию каждые 5 минут, стартовое сжатие Brotli без потерь и встроенную проверку ежедневного отчёта в 22:00** без изменения задач ОС (`scope: "in_process"` переключает автоотчёт):

| Инструмент | Назначение |
| :--- | :--- |
| `wheelbarrow_status` | Версия, бэкенд снимков (`git` / `native-cas`), статистика диска, состояние паузы/демона/расписания/`mcpRuntime`, здоровье адаптеров |
| `wheelbarrow_sync` | Инкрементальная или принудительная (`force: true`) синхронизация и сопоставление снимков |
| `wheelbarrow_list` | Список сессий, тегов статуса и `repo_license` (`onlyVerified`, `includePrivate`) |
| `wheelbarrow_inspect` | Компактная очищенная сводка + опциональные постраничные шаги `includeSteps: true` |
| `wheelbarrow_mark` | Пометить траекторию как `private` или `exportable` |
| `wheelbarrow_privacy` | Игнорировать/вернуть/вывести список рабочих пространств, временная пауза/возобновление, добавление/удаление/список пользовательских слов редактирования (`redact-words.txt`) |
| `wheelbarrow_export` | 4-трековый экспорт (`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | Сформировать `<dataDir>/reports/YYYY-MM-DD.md` (с разбивкой Disk Storage) |
| `wheelbarrow_schedule` | Переключить/проверить ежедневный локальный отчёт в 22:00 (`scope: "in_process" \| "os"`; скрытый лаунчер `.vbs` в Windows) |
| `wheelbarrow_daemon` | Запустить/остановить/установить/удалить/проверить фоновый демон наблюдения (`dryRun`) |
| `wheelbarrow_compact` | Сжать локальное хранилище без потерь (Brotli q6, дедупликация каталогов, удаление старых stream-файлов, checkpoint WAL) |
| `wheelbarrow_purge` | Удалить старые данные или данные рабочего пространства (безопасный предпросмотр dry-run без `confirm: true`) |
| `wheelbarrow_profile_init` | Создать шаблон пользовательского `TargetProfile` в формате YAML в доступном для записи `<dataDir>/profiles/` |

Для запуска MCP поверх локального Streamable HTTP (с проверкой `Origin` и лимитом 5 MiB):

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. Другие полезные команды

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

## 5. 3-уровневый чёрный список конфиденциальности

| Сценарий | Команда |
| :--- | :--- |
| Сохранить проект (и все подкаталоги) конфиденциальным | `wheelbarrow ignore . --marker` (пишет чёрный список + `.wheelbarrow-private`) |
| Снова включить захват для проекта | `wheelbarrow unignore .` |
| Список игнорируемых рабочих пространств | `wheelbarrow ignored` |
| Временно приостановить захват (автовозобновление) | `wheelbarrow pause --for 2h` |
| Возобновить раньше срока | `wheelbarrow resume` |
| Скрыть одну траекторию (сохраняется при повторных синхронизациях) | `wheelbarrow mark <id> --private` (восстановить через `--exportable`) |
| Проверять траектории по одной перед экспортом | `wheelbarrow export --workspace . --review` |
| Добавить/удалить/вывести пользовательские слова компании или клиента | `wheelbarrow redact add "SecretClient"` / `remove "SecretClient"` / `list` |
| Удалить одно рабочее пространство + осиротевшие блобы/каталоги/снимки | `wheelbarrow purge --workspace .` |
| Удалить данные старше 30 дней + GC | `wheelbarrow purge --older-than 30d` |

> **Защита от утечек**: Даже при экспорте подмножества (`--review`) ранее существовавшие пары DPO, относящиеся к исключённым или `private` траекториям, **никогда** не подмешиваются в `dpo.jsonl`.

---

## 6. Как устроены 4 трека экспорта

| Файл | Простой смысл | Как использовать |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | Очищенный, без CoT, с виртуализированными путями **мастер-архив** | Хранить долгосрочно; перекомпилировать под любой будущий харнесс без повторного захвата |
| **`sft.jsonl`** | Переведённый **набор упражнений** (по умолчанию OpenAI, либо `--sft-format sharegpt`) | Обучать в LLaMA-Factory / Unsloth / Axolotl с **маскированием потерь только на assistant** |
| **`dpo.jsonl`** | **Пары предпочтений** (`rejected` = дифф агента, `chosen` = итоговый закоммиченный дифф) | По умолчанию генерируются строго из объективных правок человека; `USER_CANCELED` никогда не штрафуется автоматически |
| **`skills/<project>/SKILL.md`** | **Шпаргалка навыков для рабочего пространства** | Поместите прямо в каталог `skills/` вашего агента — GPU не требуется |

Советы по экспорту:
- По умолчанию включаются только проверенные/закоммиченные траектории; добавьте `--include-unverified`, чтобы включить все.
- По умолчанию отсекаются детерминированные зацикливания; добавьте `--no-prune-loops`, чтобы оставить их.
- Добавьте `--gzip`, чтобы записать готовые к обучению файлы `.jsonl.gz`, напрямую читаемые HuggingFace / LLaMA-Factory.
- Добавьте `--trim-shell-logs`, чтобы обрезать только многословный вывод shell, сохраняя исходный код `read_file` / `edit_file` на 100% без потерь.
- Экспериментальные негативные пары требуют явного указания `--dpo-include-loops` или `--dpo-include-interrupts`.

---

## 7. Частые вопросы (FAQ)

**В1: Я забыл запустить `watch` перед тем, как начать писать код. Всё потеряно?**  
Пока Antigravity / Codex / Claude Code ещё хранят локальные логи сессий, выполните `wheelbarrow sync --workspace . --since 7d`, чтобы восстановить их. Без снимков `T0/T_agent_end` этап Roundtrip сообщит `SKIPPED_NO_SNAPSHOT` и пропустит пары DPO по правкам человека.

**В2: Затрагивает ли инструмент мою папку `.git/`? Безопасны ли имена файлов в Unicode и маски `**` в gitignore?**  
Он никогда не трогает `.git/` вашего репозитория. Снимки хранятся изолированно в `<dataDir>/shadows/` (автоматически переключаясь на чистый Node.js `native-cas`, если `git` отсутствует). Поддерживаются пути в Unicode/с пробелами и шаблоны `**`; `.env`, `*.pem`, `*.key` и т. п. игнорируются принудительно; сессии вопросов и ответов без правок остаются в статусе `UNCOMMITTED`.

**В3: Старая версия оставила частичные строки в SQLite. Как это исправить?**  
Обновитесь до **`v1.0.0`** и выполните обычный `sync` (или `wheelbarrow_sync`). Несогласованные строки с `step_count != COUNT(steps)` запускают автоматическую самовосстанавливающуюся пересинхронизацию в обход курсоров. Вы также можете передать `--force` / `force: true`.

**В4: Вызывают ли откаты или повторы в Antigravity ошибки `UNIQUE constraint`?**  
Нет. `resolveTranscriptRewinds()` и `normalizeStepIndices()` сохраняют последнюю ветку и формируют плотные уникальные индексы `0..N-1`.

**В5: Даёт ли очистка секретов 100% гарантию?**  
**Ни один автоматический очиститель не является на 100% безошибочным** (это защита по принципу best-effort). Очистка и виртуализация путей (включая экранированные в JSON `\\`) выполняются до записи блобов >16 KiB с UTF-8-безопасным усечением, плюс перед экспортом запускается сканирование «красного света» (`COMPLIANCE_BLOCKED`). Всегда проверяйте данные через `inspect` или `export --review` перед публикацией датасетов.

**В6: Если я нажал «Отмена» посреди работы, считает ли Wheelbarrow это ошибкой ИИ?**  
Нет. Он фактически фиксирует `USER_CANCELED` и по умолчанию исключает такие шаги из негативных примеров DPO.

**В7: Как позже добавить поддержку совершенно нового локального coding-агента?**  
Выполните `wheelbarrow profile init my-agent`, отредактируйте YAML-маппинг в доступном для записи `<dataDir>/profiles/` (поддерживаются комментарии `#` с учётом кавычек, согласованные отступы или JSON) и повторно запустите `wheelbarrow export --profile my-agent`.

[English](./README.md) | [简体中文](./README.zh-CN.md) | [Français](./README.fr.md) | **Русский** | [日本語](./README.ja.md) | [한국어](./README.ko.md)

# Wheelbarrow (小推车) — `wheelbarrowforall`

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**Локальный, независимый от харнесса сборщик траекторий coding-агентов**, защита конфиденциальности и комплаенса, перекомпиляция с верификацией **0-LLM Roundtrip**, **сжатие без потерь Brotli q6 по умолчанию**, ежедневный отчёт в 22:00 (с учётом использования диска) и 4-трековый экспорт (`cleaned.atif.jsonl` / `sft.jsonl` / `dpo.jsonl` / `skills/*/SKILL.md`, опционально `--gzip` и безопасный `--trim-shell-logs`).

> **Ноль зависимостей времени выполнения**: Работает исключительно на встроенных модулях Node.js (`node:sqlite`, `node:http`, `node:https`, `node:zlib`, `node:crypto`, `node:fs`). `typescript` и `@types/node` нужны только для разработки.  
> **100% локально по умолчанию**: Всё остаётся на вашем компьютере. Никакой облачной телеметрии, никакой автоматической загрузки.  
> **Почему «Wheelbarrow» (Тачка)?** Читайте [NAMESTORY.md](./docs/ru/NAMESTORY.md) · **Позиция автора:** [MANIFESTO.md](./docs/ru/MANIFESTO.md) · **Юридическая лицензия:** [MIT License](./LICENSE).

---

## Установка (`wheelbarrowforall`)

```bash
# Глобальная установка одной строкой из готового архива GitHub Release (без git и сборки; даёт `wheelbarrow`, `wb`, `wheelbarrowforall` и `wheelbarrow-mcp`)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# Или запуск напрямую без глобальной установки
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*(Требуется **Node.js `>= 22.5.0`**. Более старые каталоги данных `@muxiao/wheelbarrow` и `trajectory-harvester` остаются полностью совместимыми.)*

---

## Набор промптов без CLI (управление всем прямо в чате)

Не хотите работать в терминале? После подключения Wheelbarrow к вашему Harness A (DSH, Antigravity, Claude Code, Codex CLI, OpenCode или Cursor) просто скопируйте и вставьте эти запросы:

| Что вы хотите сделать | Скопируйте и вставьте это своему AI-ассистенту |
| :--- | :--- |
| **Установить и настроить (в один шаг)** | `Install Wheelbarrow globally (npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz), run "wheelbarrow setup --host <your-host> --workspace .", and tell me how to turn off the background watcher and 22:00 daily report anytime.` |
| **Проверить статус** | `Check Wheelbarrow status: how many sessions were captured, is the background watcher running, is the 22:00 daily report enabled, and how much disk space is used?` |
| **Синхронизировать недавнюю работу** | `Use Wheelbarrow to sync my coding trajectories from the past 24 hours in this workspace.` |
| **Принудительная полная синхронизация** | `Run a forced Wheelbarrow sync (force: true) for the past 7 days and show me any warnings.` |
| **Исключить секретный проект** | `This project is confidential. Use Wheelbarrow to ignore this workspace and create a .wheelbarrow-private marker file.` |
| **Временно поставить на паузу** | `Pause Wheelbarrow for 2 hours so I can work on private stuff.` |
| **Скрыть одну траекторию** | `Mark trajectory <trajectory_id> as private in Wheelbarrow so it is never exported.` |
| **Добавить пользовательское слово для редактирования** | `Add "AcmeSecretClient" to Wheelbarrow's custom redact word list.` |
| **Сформировать сегодняшний отчёт** | `Run Wheelbarrow's daily report and summarize today's captured sessions, licenses, disk usage, and adapter health.` |
| **Сжать локальное хранилище** | `Run Wheelbarrow's lossless storage compaction (Brotli q6 + dedup + WAL cleanup) and tell me how much space was saved.` |
| **Включить/выключить расписание на 22:00** | `Turn on (or turn off) Wheelbarrow's daily 22:00 local report schedule.` |
| **Безопасный экспорт (только разрешительные лицензии)** | `Export only verified, permissive-licensed trajectories with Wheelbarrow for DSH (use gzip: true if smaller files are helpful). Show me the compliance summary first.` |
| **Безопасно очистить старые данные** | `Preview how much Wheelbarrow data is older than 30 days. Do NOT delete until I confirm.` |

---

## Настройка в один шаг (CLI)

```bash
# Если установлено глобально из архива GitHub Release:
wheelbarrow setup --host dsh --workspace .

# Or build from source (zero runtime dependencies):
npm install
npm run build
node dist/packages/mcp-cli/src/cli.js setup --host dsh --workspace .

# Windows PowerShell shortcut (from source repo):
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### Прозрачность на шаге 3 — как остановить или отключить в любой момент

`wheelbarrow setup` **всегда** выводит именно эти однострочные команды управления (при настройке также можно передать `--no-daemon`, `--no-schedule` или `--dry-run`):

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

> **Примечание**: Простая загрузка `wheelbarrow-mcp` внутри любого Harness A автоматически включает встроенную, ненавязчивую **локальную догоняющую синхронизацию каждые 5 минут**, **стартовое сжатие Brotli без потерь** и **проверку ежедневного локального отчёта в 22:00** (системные задачи ОС не изменяются, ничего не загружается в сеть). Запускайте `wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install`, только если вам также нужна постоянная работа после закрытия Harness A.

---

## Защита комплаенса и конфиденциальности (барьеры ② и ④ + 3-уровневый чёрный список)

- **Барьер ② — Определение лицензии репозитория (`detectRepoLicense`)**
  - Автоматически сканирует `package.json` (включая `SEE LICENSE IN <file>`), `Cargo.toml`, `pyproject.toml` и файлы `LICENSE` / `COPYING` (а также выражения SPDX `OR`/`AND`/`WITH`) и помечает каждую сессию идентификатором SPDX и категорией (`permissive` / `weak-copyleft` / `copyleft` / `proprietary_or_unknown`).
  - Выполняйте экспорт с флагом **`--license-policy permissive-only`**, чтобы разрешить только репозитории с разрешительными open-source лицензиями.
- **Барьер ④ — Редактирование ПДн и пользовательских слов + блокировка перед экспортом**
  - Встроенный очиститель без внешних зависимостей маскирует API-ключи, токены GitHub/AWS/Stripe/Slack/HF/Google, приватные ключи, JWT, basic auth в URL, email-адреса (пропуская `example.com`/noreply), **18-значные идентификационные номера резидентов КНР с проверкой календаря и контрольной суммы GB 11643-1999**, **платёжные карты с проверкой IIN и алгоритма Луна**, номера телефонов (буквенно-цифровые границы защищают Git SHA), приватные IPv4-адреса RFC1918 (сохраняя `127.0.0.1`) и пользовательские термины из `<dataDir>/redact-words.txt` (`wheelbarrow redact add|remove|list`).
  - Непосредственно перед записью экспорта выполняется структурированная очистка до сериализации и сканирование «красного света»: неразрешённые элементы высокого риска **блокируют экспорт** (`COMPLIANCE_BLOCKED`), если это явно не переопределено флагом `--allow-flagged`.
  - Неблокирующее обнаружение необязательных CLI-сканеров с разрешительными OSI-лицензиями в `PATH`: **`gitleaks`** (MIT), **`scancode`** (Apache-2.0) и **`licensee`** (MIT).
- **3-уровневый чёрный список конфиденциальности**
  - Поиск по родительским каталогам маркера `.wheelbarrow-private` (обратная совместимость с устаревшим `.harvester-private`) / `wheelbarrow ignore . --marker`.
  - Временная глобальная пауза (`wheelbarrow pause --for 2h`).
  - Пометка отдельной траектории `wheelbarrow mark <id> --private` (сохраняется при повторных синхронизациях), слияние DPO только по белому списку и интерактивный `wheelbarrow export --review`.

---

## Хранилище без потерь по умолчанию (Brotli q6)

CLI не требуется — Wheelbarrow сжимает и очищает данные автоматически:
- **Траектории и блобы**: хранятся без потерь с использованием **Brotli quality 6** (`trajectory.atif.jsonl.br`, `blobs/sha256/<ab>/<hash>.br`). Старые несжатые файлы читаются прозрачно и **автоматически сжимаются** при запуске MCP (или по требованию через `wheelbarrow compact` / `wheelbarrow_compact`).
- **Дедупликация и гигиена**: схемы `candidate_tools` дедуплицируются в таблице SQLite `tool_catalogs`; события синхронизации хранятся в SQLite `sync_events` (устраняя накопление файлов `stream.atif-e.jsonl`); журнал SQLite WAL автоматически проходит контрольную точку после синхронизаций и при закрытии.
- **Экспорт**: добавьте **`--gzip`** (`gzip: true`) для получения готовых к обучению `.jsonl.gz`, а также опциональный **`--trim-shell-logs`** (`trimShellLogs: true`), чтобы обрезать только многословный вывод shell, сохраняя исходный код `read_file` / `edit_file` на 100% без потерь.
- **Наглядность**: `wheelbarrow status` и ежедневный отчёт в 22:00 показывают разбивку **Disk Storage** (общий объём в МБ, количество файлов, число сжатых и несжатых файлов, размер DB + WAL).

---

## Инструменты MCP (13 инструментов)

Предоставляются через `wheelbarrow-mcp` (по умолчанию Stdio, либо `--http --port 18433` на `127.0.0.1` с проверкой `Origin` и лимитом 5 MiB):

| Инструмент | Назначение |
| :--- | :--- |
| `wheelbarrow_status` | Версия, каталог данных, бэкенд снимков (`git`/`native-cas`), статистика диска, состояние паузы/демона/расписания/`mcpRuntime`, счётчики, здоровье адаптеров |
| `wheelbarrow_sync` | Инкрементальная или принудительная (`force: true`) синхронизация логов Harness B и сопоставление снимков |
| `wheelbarrow_list` | Список сессий с тегами статуса, `repo_license` и метками конфиденциальности |
| `wheelbarrow_inspect` | Очищенная сводка + опциональные постраничные шаги `includeSteps: true` |
| `wheelbarrow_mark` | Пометить траекторию как `private` или `exportable` |
| `wheelbarrow_privacy` | `ignore`, `unignore`, `list_ignored`, `pause`, `resume`, `add_redact_word`, `remove_redact_word`, `list_redact_words` |
| `wheelbarrow_export` | 4-трековый экспорт с барьером ② `licensePolicy`, блокировкой барьера ④ по ПДн и пользовательским словам, опциональными `gzip` и `trimShellLogs` |
| `wheelbarrow_report` | Сформировать ежедневный отчёт `<dataDir>/reports/YYYY-MM-DD.md` (включая раздел Disk Storage) |
| `wheelbarrow_schedule` | Управление ежедневным локальным отчётом в 22:00 (`status` / `on` / `off`, опционально `scope: "in_process" \| "os"`, `dryRun`) |
| `wheelbarrow_daemon` | Управление локальным фоновым демоном наблюдения (`status` / `start` / `stop` / `install` / `uninstall`, `dryRun`) |
| `wheelbarrow_compact` | Сжатие локального хранилища без потерь (Brotli q6, дедупликация каталогов, удаление старых stream-файлов, checkpoint WAL) |
| `wheelbarrow_purge` | Удаление старых данных или данных рабочего пространства (безопасный предпросмотр dry-run без `confirm: true`) |
| `wheelbarrow_profile_init` | Создание шаблона пользовательского `TargetProfile` в формате YAML в доступном для записи `<dataDir>/profiles/` |

---

## Документация (6 языков) и проверка

```bash
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| Документ | Описание |
| :--- | :--- |
| [NAMESTORY.md](./docs/ru/NAMESTORY.md) | Почему «Wheelbarrow» (小推车)? — История Хуайхайского сражения 1948 года (6 языков) |
| [MANIFESTO.md](./docs/ru/MANIFESTO.md) | Не имеющее юридической силы заявление о позиции автора (6 языков) |
| [docs/ru/user-guide-101.md](./docs/ru/user-guide-101.md) | Дружественное для новичков руководство по быстрому старту (`v1.0.0`) |
| [docs/ru/design-v2-universal.md](./docs/ru/design-v2-universal.md) | Универсальная «луковичная» архитектура и спецификация реализации (`v1.0.0`) |
| [docs/ru/design-explained-101.md](./docs/ru/design-explained-101.md) | Понятный разбор архитектуры модуль за модулем (`v1.0.0`) |

## Обратная совместимость (с `@muxiao/wheelbarrow` / `trajectory-harvester`)

- Читает как `WHEELBARROW_DATA_DIR`, так и устаревшую `HARVESTER_DATA_DIR`.
- Учитывает как `.wheelbarrow-private`, так и устаревший `.harvester-private`.
- Повторно использует существующий `harvester.db` в каталоге данных, если `wheelbarrow.db` ещё не создан (и безопасно применяет миграции для новых таблиц/колонок схемы).
- Сообщает `legacyDataDirDetected` в `wheelbarrow status`, если обнаружен старый каталог `%LOCALAPPDATA%\trajectory-harvester`.

## Ответственное использование и отсутствие аффилиации

Независимый open-source проект, **не аффилированный, не одобренный и не спонсируемый** Google (Antigravity / Gemini), OpenAI (Codex CLI), Anthropic (Claude Code), DeepSeek (DeepSeek Harness / DSH), OpenCode или Cursor.

## Лицензия

Данное программное обеспечение юридически лицензировано под чистой стандартной **[MIT License](./LICENSE)** © 2026 MUXIAO. См. [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).  
Не имеющее юридической силы личное заявление автора см. в [MANIFESTO.md](./docs/ru/MANIFESTO.md); историю названия проекта см. в [NAMESTORY.md](./docs/ru/NAMESTORY.md).

[English](../en/user-guide-101.md) | [简体中文](../zh-CN/user-guide-101.md) | [Français](../fr/user-guide-101.md) | [Русский](../ru/user-guide-101.md) | [日本語](../ja/user-guide-101.md) | **한국어**

# Wheelbarrow 빠른 시작 가이드 (`v1.0.0` · 입문자용)

> 명령줄을 직접 입력하고 싶지 않다면 [README.md](../../README.ko.md)의 **No-CLI 복사-붙여넣기 프롬프트 플레이북**으로 바로 이동하세요.  
> 여기의 모든 명령어는 **실제 `v1.0.0` (`wheelbarrowforall`) 코드베이스와 정확히 일치**하며, 짧은 CLI 명령어 **`wheelbarrow`**(2글자 별칭 **`wb`**)를 사용합니다.  
> 참고: `v1.0.0`은 **기본으로 Brotli q6 무손실 압축**을 사용합니다(궤적 `.jsonl.br` + `blobs/*.br` + `tool_catalogs` 중복 제거 + `sync_events` 통합 + 자동 SQLite WAL 체크포인트). MCP 시작 시 기존 비압축 데이터를 자동으로 압축하며, 매일 22:00 리포트에 **Disk Storage** 세부 내역을 포함합니다. **`wheelbarrow_*` MCP 도구 13개**(`wheelbarrow_compact` 포함)가 기본 제공됩니다.

---

## 1. 30초 만에 이해하기

Wheelbarrow를 **100% 로컬 자동 학습 보조 도구**(클라우드로 아무것도 업로드하지 않음)라고 생각해 보세요:
- 평소처럼 **Antigravity / Codex CLI / Claude Code**로 코드를 작성하고, 버그를 수정하고, 테스트를 실행하세요.
- Wheelbarrow는 로컬 세션을 수집하거나(`watch`로 실시간 감시하며 격리된 스냅샷 촬영), 비밀키/개인정보(PII)를 마스킹하고, 로컬 경로를 가상화하며, 사고 과정(chain-of-thought)을 제거하고, 트랜스크립트 되감기(rewind)를 정리하고, 선택적으로 무한 루프를 가지치기합니다.
- 내보내기를 실행하면 **바로 활용할 수 있는 4개의 파일**(정제된 마스터 아카이브, SFT 문제집, DPO 선호도 쌍, 워크스페이스 스킬 노트)이 생성됩니다.

---

## 2. 3단계 설정 (Node.js >= 22.5)

### 1단계: 설치 / 빌드 및 초기화

GitHub에서 **`wheelbarrowforall`**을 한 줄로 전역 설치하거나 소스에서 빌드하세요(Windows PowerShell에서 실행 정책으로 `npm.ps1`이 차단되어도 `.\wheelbarrow.cmd`는 정상 동작하며, 그렇지 않으면 `& 'C:\Program Files\nodejs\npm.cmd'`를 사용하세요):

```powershell
# 옵션 1: 사전 빌드된 GitHub Release 아카이브에서 한 줄 전역 설치 (권장, git·빌드 불필요)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# 옵션 2: 소스에서 빌드 (런타임 의존성 제로)
npm install
npm run build
.\wheelbarrow.cmd init
```

> **정직한 안내**: `wheelbarrow init`은 백그라운드 프로세스를 시작하지 않고 데이터 디렉터리만 생성합니다. 기본 데이터 디렉터리는 `%LOCALAPPDATA%\wheelbarrow`(Windows) 및 `~/.local/share/wheelbarrow`(macOS/Linux)입니다. 레거시 `%LOCALAPPDATA%\trajectory-harvester` 디렉터리가 있으면 `wheelbarrow status`가 이를 보고하며 `HARVESTER_DATA_DIR` 및 기존 `harvester.db`와 계속 호환됩니다. 백그라운드 워처와 22:00 일일 리포트를 한 번에 켜려면 `wheelbarrow setup --host dsh --workspace .`를 실행하세요(Step 3에서 정확한 비활성화 명령어 `wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h`를 출력합니다).

### 2단계: 로컬 모델 호스트(Harness A) 연결

```powershell
# 대화형 선택기 (1–6)
wheelbarrow connect

# 또는 호스트를 직접 지정 (먼저 --dry-run으로 안전하게 미리보기 권장)
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

각 호스트는 실제 네이티브 설정 형식을 사용하며(**쓰기 전에 `.bak` 백업을 생성**합니다):
- **DSH**: `~/.dsh/profiles/desktop/cordis.patch.yml` 또는 `web/cordis.patch.yml`을 자동 감지(`--dsh-profile`로 재정의 가능)하고 `@deepseek-ai/dsh-mcp-client` stdio 설정을 멱등(idempotent)하게 추가합니다.
- **OpenCode**: `~/.config/opencode/opencode.json`(`mcp.*.type: "local"` 명령 배열)에 병합합니다.
- **Codex CLI**: `~/.codex/config.toml`(`[mcp_servers.wheelbarrow]` 및 `.env`)에 줄 단위로 upsert합니다.
- **Antigravity / Claude Code / Cursor**: `mcpServers`에 병합하고 `SKILL.md`를 설치합니다(`--workspace .`를 지정하면 DSH / OpenCode / Codex도 `.agents/skills/wheelbarrow/SKILL.md`를 작성합니다).

> **안전 장치**: 기존 JSON 설정 파일에 주석이나 후행 쉼표(JSONC)가 포함되어 있으면 다른 MCP 항목이 손실되지 않도록 `connect`가 **덮어쓰기를 거부**합니다. 이 경우 `--dry-run` 스니펫을 직접 복사해 반영하세요.

### 3단계 (선택): Path B 로컬 프록시 / OTel 수집기 활성화

**Codex CLI / Aider / Claude Code(API 모드)**의 전체 도구 카탈로그와 타이밍 지표를 수집합니다:

```powershell
# 설정 미리보기/기록 (Codex는 [otel]을 안전하게 갱신하기 전 .bak 백업 생성)
wheelbarrow proxy enable codex --dry-run

# 루프백 전용 프록시 + OTLP 수집기 시작 (127.0.0.1 전용; 마스킹 후 SQLite 저장)
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- 경로 접두사가 있는 게이트웨이(예: `https://proxy.example.com/openai/v1`)는 `/openai/v1` 접두사를 그대로 유지합니다.
- 크기가 제한된 인메모리 링 버퍼가 메모리 누수를 방지하고, 과도하게 큰 압축 페이로드는 깨진 바이트를 저장하지 않도록 디코딩을 건너뛰며, `redact-words.txt`의 사용자 지정 단어는 수집 시 마스킹됩니다.

---

## 3. 일상 사용법

### 모드 A: 작업 중 실시간 스냅샷 (DPO 쌍 생성에 권장)

```powershell
wheelbarrow watch --workspace .
```

`T0`(시작) → `T_step`(각 저장) → `T_agent_end`(10초 유휴 후 + 직렬화된 동기화) → `T_human_final`(`git commit` 이후, 사람의 후속 편집 diff 및 DPO 쌍 계산)을 기록합니다.
- 연속 작업은 이전 편집 내용을 섞지 않고 직전 작업의 종료 스냅샷을 기준으로 연결됩니다.
- `Ctrl+C`를 누르면 진행 중인 동기화를 깔끔하게 마무리한 뒤 SQLite를 닫습니다.

### 모드 B: 세션 종료 후 동기화 및 내보내기

```powershell
# 1. 지난 24시간의 로컬 로그 가져오기
wheelbarrow sync --workspace . --since 24h

# 저장된 커서를 무시하고 강제 재파싱
wheelbarrow sync --workspace . --since 7d --force

# 2. 수집된 세션 목록 조회 (--verified: 검증 통과/커밋됨, --include-private: private 포함)
wheelbarrow list --workspace .

# 3. 마스킹된 단일 궤적 상세 확인
wheelbarrow inspect <trajectory_id> --json

# 4. 4개 트랙 전체 내보내기 (기본값: <dataDir>/exports/<timestamp>/; 선택적 --gzip 및 --trim-shell-logs)
wheelbarrow export --workspace . --profile dsh --out ./exports/latest --gzip
```

### 모드 C: Harness A에서 MCP로 모든 기능 제어 (도구 13개)

마운트되면 **MCP가 OS 작업을 변경하지 않고 5분 주기 로컬 동기화, 시작 시 무손실 Brotli 압축, 내장 22:00 일일 리포트 체커를 자동으로 활성화**합니다(`scope: "in_process"`로 자동 리포트 토글 가능):

| 도구 | 용도 |
| :--- | :--- |
| `wheelbarrow_status` | 버전, 스냅샷 백엔드(`git` / `native-cas`), 디스크 스토리지 통계, 일시 중지/데몬/스케줄/`mcpRuntime` 상태, 어댑터 상태 |
| `wheelbarrow_sync` | 증분 또는 강제(`force: true`) 동기화 + 스냅샷 상관관계 분석 |
| `wheelbarrow_list` | 세션, 상태 태그, `repo_license` 목록(`onlyVerified`, `includePrivate`) |
| `wheelbarrow_inspect` | 간결한 마스킹 요약 + 선택적 페이지네이션 `includeSteps: true` |
| `wheelbarrow_mark` | 궤적을 `private` 또는 `exportable`로 태그 |
| `wheelbarrow_privacy` | 워크스페이스 무시/해제/목록, 시간제한 일시 중지/재개, 사용자 지정 마스킹 단어 추가/삭제/목록(`redact-words.txt`) |
| `wheelbarrow_export` | 4-트랙 내보내기(`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | `<dataDir>/reports/YYYY-MM-DD.md` 생성(Disk Storage 세부 내역 포함) |
| `wheelbarrow_schedule` | 매일 22:00 로컬 리포트 전환/조회(`scope: "in_process" \| "os"`; Windows는 조용한 `.vbs` 런처 사용) |
| `wheelbarrow_daemon` | 백그라운드 워처 데몬 시작/중지/설치/제거/조회(`dryRun`) |
| `wheelbarrow_compact` | 로컬 스토리지 무손실 압축(Brotli q6, 카탈로그 중복 제거, 레거시 스트림 파일 제거, WAL 체크포인트) |
| `wheelbarrow_purge` | 오래된 데이터/워크스페이스 데이터 삭제(`confirm: true`가 없으면 안전한 dry-run 미리보기) |
| `wheelbarrow_profile_init` | 쓰기 가능한 `<dataDir>/profiles/`에 사용자 지정 `TargetProfile` YAML 초안 생성 |

루프백 Streamable HTTP로 MCP를 실행하려면(`Origin` 검증, 5 MiB 제한):

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. 기타 유용한 명령어

```powershell
# 수동 스냅샷 촬영
wheelbarrow snapshot --workspace . --phase T0

# 표준 ATIF v2.0 JSONL 파일 직접 가져오기 (어댑터 불필요)
wheelbarrow ingest --atif ./my-session.atif.jsonl --workspace .

# Codex / Claude Code / Aider용 프록시 환경 변수 안내 보기
wheelbarrow proxy env claude-code

# 쓰기 가능한 <dataDir>/profiles/에 사용자 지정 TargetProfile 초안 생성
wheelbarrow profile init my-agent --shell bash

# 수동으로 무손실 압축 및 공간 정리 실행
wheelbarrow compact
```

---

## 5. 3계층 블랙리스트 프라이버시 제어

| 상황 | 명령어 |
| :--- | :--- |
| 프로젝트(및 모든 하위 디렉터리)를 기밀로 유지 | `wheelbarrow ignore . --marker` (블랙리스트 + `.wheelbarrow-private` 기록) |
| 프로젝트 수집 다시 활성화 | `wheelbarrow unignore .` |
| 무시된 워크스페이스 목록 보기 | `wheelbarrow ignored` |
| 일시적으로 수집 중지 (자동 재개) | `wheelbarrow pause --for 2h` |
| 일찍 재개 | `wheelbarrow resume` |
| 특정 궤적 숨기기 (재동기화 후에도 유지) | `wheelbarrow mark <id> --private` (`--exportable`로 복원) |
| 내보내기 전에 궤적을 하나씩 검토 | `wheelbarrow export --workspace . --review` |
| 사용자 지정 회사/고객사 단어 추가/삭제/목록 | `wheelbarrow redact add "SecretClient"` / `remove "SecretClient"` / `list` |
| 한 워크스페이스 + 고아 블롭/카탈로그/스냅샷 삭제 | `wheelbarrow purge --workspace .` |
| 30일 이상 지난 데이터 삭제 + GC | `wheelbarrow purge --older-than 30d` |

> **유출 방지**: 일부만 내보낼 때(`--review`)도 제외되었거나 `private`인 궤적에 속한 기존 DPO 쌍은 `dpo.jsonl`에 **절대** 병합되지 않습니다.

---

## 6. 4개 내보내기 트랙 이해하기

| 파일 | 쉬운 의미 | 활용 방법 |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | 마스킹·CoT 제거·경로 가상화가 끝난 **마스터 아카이브** | 장기 보관용; 다시 수집하지 않고도 미래의 어떤 하니스로든 재컴파일 가능 |
| **`sft.jsonl`** | 번역된 **연습 문제집** (기본 OpenAI, 또는 `--sft-format sharegpt`) | **assistant-only loss masking**을 적용해 LLaMA-Factory / Unsloth / Axolotl로 학습 |
| **`dpo.jsonl`** | **선호도 쌍** (`rejected` = 에이전트 diff, `chosen` = 최종 커밋 diff) | 기본적으로 객관적인 사람의 후속 편집에서만 생성; `USER_CANCELED`는 자동 감점하지 않음 |
| **`skills/<project>/SKILL.md`** | **워크스페이스별 스킬 노트** | 에이전트의 `skills/` 디렉터리에 바로 복사 — GPU 불필요 |

내보내기 팁:
- 기본적으로 검증 완료/커밋된 궤적만 내보냅니다. 모두 포함하려면 `--include-unverified`를 추가하세요.
- 기본적으로 결정론적 데드 루프를 가지치기합니다. 유지하려면 `--no-prune-loops`를 추가하세요.
- `--gzip`을 추가하면 HuggingFace / LLaMA-Factory가 바로 읽을 수 있는 `.jsonl.gz` 파일을 생성합니다.
- `--trim-shell-logs`를 추가하면 `read_file` / `edit_file` 소스 코드는 100% 무손실로 유지하면서 장황한 셸 출력만 정리합니다.
- 실험적 부정 쌍(negative pairs)을 포함하려면 `--dpo-include-loops` 또는 `--dpo-include-interrupts`를 명시해야 합니다.

---

## 7. 자주 묻는 질문 (FAQ)

**Q1: 코딩하기 전에 `watch`를 켜는 것을 잊었습니다. 복구할 수 없나요?**  
Antigravity / Codex / Claude Code에 로컬 세션 로그가 아직 남아 있다면 `wheelbarrow sync --workspace . --since 7d`로 복구할 수 있습니다. 다만 `T0/T_agent_end` 스냅샷이 없으면 Roundtrip은 `SKIPPED_NO_SNAPSHOT`으로 보고되고 사람 후속 편집 DPO 쌍은 건너뜁니다.

**Q2: 내 `.git/` 폴더를 건드리나요? 유니코드 파일명과 `**` gitignore 글롭도 안전한가요?**  
저장소의 `.git/` 폴더는 절대 건드리지 않습니다. 스냅샷은 `<dataDir>/shadows/`에 격리되며(`git`이 없으면 순수 Node `native-cas`로 자동 폴백), 유니코드/공백 경로와 `**` globstar를 지원합니다. `.env`, `*.pem`, `*.key` 등은 강제 무시되며 편집 없는 질의응답 세션은 `UNCOMMITTED`로 유지됩니다.

**Q3: 이전 버전이 SQLite에 불완전한 행을 남겼습니다. 어떻게 해결하나요?**  
**`v1.0.0`**으로 업그레이드한 뒤 일반 `sync`(또는 `wheelbarrow_sync`)를 실행하세요. `step_count != COUNT(steps)` 불일치 행은 커서를 우회하여 자동 자가 치유 재동기화를 트리거합니다. `--force` / `force: true`를 전달할 수도 있습니다.

**Q4: Antigravity 되감기나 재시도 때문에 `UNIQUE constraint` 오류가 발생하나요?**  
아니요. `resolveTranscriptRewinds()`와 `normalizeStepIndices()`가 최신 브랜치만 유지하고 조밀한 고유 인덱스 `0..N-1`을 생성합니다.

**Q5: 비밀키 마스킹은 100% 완벽한가요?**  
**어떤 자동 스크러버도 100% 완벽할 수 없습니다**(최선 노력 방어). >16 KiB 블롭을 기록하기 전에 마스킹과 경로 가상화(JSON 이스케이프 `\\` 포함), UTF-8 안전 절단, 그리고 내보내기 전 적신호 스캔(`COMPLIANCE_BLOCKED`)이 수행됩니다. 데이터셋을 공개하기 전에는 항상 `inspect` 또는 `export --review`로 검토하세요.

**Q6: 중간에 취소(Cancel)를 누르면 Wheelbarrow가 AI의 실수로 간주하나요?**  
아니요. `USER_CANCELED`를 사실 그대로 기록하고 기본적으로 DPO 부정 샘플에서 제외합니다.

**Q7: 나중에 완전히 새로운 로컬 코딩 에이전트를 지원하려면 어떻게 하나요?**  
`wheelbarrow profile init my-agent`를 실행하고, 쓰기 가능한 `<dataDir>/profiles/` 안의 YAML 매핑(따옴표 인식 `#` 주석, 일관된 들여쓰기, 또는 JSON 지원)을 편집한 뒤 `wheelbarrow export --profile my-agent`를 다시 실행하세요.

[English](./README.md) | [简体中文](./README.zh-CN.md) | [Français](./README.fr.md) | [Русский](./README.ru.md) | [日本語](./README.ja.md) | **한국어**

# Wheelbarrow (小推车) — `wheelbarrowforall`

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**로컬 우선, 하니스 무관(harness-agnostic) 코딩 에이전트 궤적(trajectory) 수집기**로, 프라이버시 및 컴플라이언스 가드, **0-LLM Roundtrip** 리타게터, **기본 Brotli q6 무손실 스토리지**, 매일 22:00 리포터(디스크 사용량 포함), 4-트랙 내보내기(`cleaned.atif.jsonl` / `sft.jsonl` / `dpo.jsonl` / `skills/*/SKILL.md`, 선택적 `--gzip` 및 안전한 `--trim-shell-logs`)를 제공합니다.

> **런타임 의존성 제로**: 순수 Node.js 내장 모듈(`node:sqlite`, `node:http`, `node:https`, `node:zlib`, `node:crypto`, `node:fs`)만으로 동작합니다. `typescript`와 `@types/node`는 개발 전용 의존성입니다.  
> **기본 100% 로컬**: 모든 데이터는 사용자의 컴퓨터에만 저장됩니다. 클라우드 텔레메트리 없음, 자동 업로드 없음.  
> **왜 이름이 "Wheelbarrow(손수레)"인가요?** [NAMESTORY.md](./docs/ko/NAMESTORY.md) · **작성자의 입장:** [MANIFESTO.md](./docs/ko/MANIFESTO.md) · **법적 라이선스:** [MIT License](./LICENSE).

---

## 설치 (`wheelbarrowforall`)

```bash
# 사전 빌드된 GitHub Release 아카이브에서 한 줄로 전역 설치 (git·빌드 불필요, `wheelbarrow`, `wb`, `wheelbarrowforall`, `wheelbarrow-mcp` 명령어 제공)
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# 또는 전역 설치 없이 바로 실행
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*(**Node.js `>= 22.5.0`**이 필요합니다. 기존 `@muxiao/wheelbarrow` 및 `trajectory-harvester` 데이터 디렉터리와 원활하게 호환됩니다.)*

---

## No-CLI 복사-붙여넣기 프롬프트 플레이북 (채팅으로 모든 기능 제어)

터미널을 직접 다루고 싶지 않으신가요? Harness A(DSH, Antigravity, Claude Code, Codex CLI, OpenCode, 또는 Cursor)에 Wheelbarrow를 연결한 뒤 아래 프롬프트를 그대로 복사해 붙여넣으세요:

| 원하는 작업 | AI 어시스턴트에 복사해 붙여넣기 |
| :--- | :--- |
| **설치 및 설정 (원스텝)** | `"npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz"로 전역 설치하고 "wheelbarrow setup --host <your-host> --workspace ."를 실행해 줘. 그리고 백그라운드 워처와 22:00 일일 리포트를 언제든 끄는 방법도 알려 줘.` |
| **상태 확인** | `Wheelbarrow 상태를 확인해 줘: 수집된 세션 수, 백그라운드 워처 실행 여부, 22:00 일일 리포트 활성화 여부, 디스크 사용량을 알려 줘.` |
| **최근 작업 동기화** | `Wheelbarrow를 사용해 이 워크스페이스에서 지난 24시간 동안의 코딩 궤적을 동기화해 줘.` |
| **강제 전체 재동기화** | `지난 7일간 Wheelbarrow 강제 동기화(force: true)를 실행하고 경고가 있으면 보여 줘.` |
| **기밀 프로젝트 제외** | `이 프로젝트는 기밀이야. Wheelbarrow로 이 워크스페이스를 무시하고 .wheelbarrow-private 마커 파일을 생성해 줘.` |
| **일시 중지** | `비공개 작업을 할 수 있도록 Wheelbarrow를 2시간 동안 일시 중지해 줘.` |
| **특정 궤적 숨기기** | `내보내기에서 제외되도록 Wheelbarrow에서 궤적 <trajectory_id>를 private로 표시해 줘.` |
| **사용자 지정 마스킹 단어 추가** | `Wheelbarrow의 사용자 지정 마스킹 단어 목록에 "AcmeSecretClient"를 추가해 줘.` |
| **오늘의 리포트 생성** | `Wheelbarrow 일일 리포트를 실행하고 오늘 수집된 세션, 라이선스, 디스크 사용량, 어댑터 상태를 요약해 줘.` |
| **로컬 스토리지 압축** | `Wheelbarrow의 무손실 스토리지 압축(Brotli q6 + 중복 제거 + WAL 정리)을 실행하고 얼마나 공간이 절약됐는지 알려 줘.` |
| **22:00 스케줄 전환** | `Wheelbarrow의 매일 22:00 로컬 리포트 스케줄을 켜 줘(또는 꺼 줘).` |
| **안전한 내보내기 (허용형 라이선스만)** | `Wheelbarrow로 검증된 permissive 라이선스 궤적만 DSH용으로 내보내 줘(파일 크기를 줄이려면 gzip: true 사용). 먼저 컴플라이언스 요약을 보여 줘.` |
| **오래된 데이터 안전하게 정리** | `30일이 지난 Wheelbarrow 데이터가 얼마나 있는지 미리보기만 해 줘. 내가 확인하기 전에는 절대 삭제하지 마.` |

---

## 원스텝 설정 (CLI)

```bash
# GitHub Release 아카이브로 전역 설치한 경우:
wheelbarrow setup --host dsh --workspace .

# 또는 소스에서 빌드 (런타임 의존성 제로):
npm install
npm run build
node dist/packages/mcp-cli/src/cli.js setup --host dsh --workspace .

# Windows PowerShell 단축 실행 (소스 저장소 기준):
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### Step 3 투명성 안내 — 언제든 중지·비활성화하는 방법

`wheelbarrow setup`은 **항상** 아래의 한 줄 제어 명령어를 출력합니다(설정 시 `--no-daemon`, `--no-schedule`, `--dry-run` 옵션도 전달할 수 있습니다):

```powershell
# 실행 중인 백그라운드 워처를 즉시 중지
wheelbarrow daemon stop

# 백그라운드 워처 로그인 자동 실행 제거 (Task Scheduler / LaunchAgent / systemd --user)
wheelbarrow daemon uninstall

# 매일 22:00 로컬 리포트 스케줄 끄기
wheelbarrow schedule off

# 모든 수집을 일시 중지 (자동 재개)
wheelbarrow pause --for 2h
```

> **참고**: 어떤 Harness A에서든 `wheelbarrow-mcp`를 로드하기만 하면 OS 작업을 건드리지 않고 업로드도 없는 내장 무침투 **5분 주기 로컬 보충 동기화**, **시작 시 무손실 Brotli 압축**, **22:00 로컬 일일 리포트 체커**가 자동으로 켜집니다. Harness A를 닫은 뒤에도 계속 동작하게 하고 싶을 때만 `wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install`을 실행하세요.

---

## 컴플라이언스 및 프라이버시 보호 장치 (Gate ② & ④ + 3계층 블랙리스트)

- **Gate ② — 저장소 라이선스 감지 (`detectRepoLicense`)**
  - `package.json`(`SEE LICENSE IN <file>` 포함), `Cargo.toml`, `pyproject.toml`, `LICENSE` / `COPYING` 파일(SPDX `OR`/`AND`/`WITH` 표현식 포함)을 자동으로 스캔하고 각 세션에 SPDX ID 및 카테고리(`permissive` / `weak-copyleft` / `copyleft` / `proprietary_or_unknown`) 태그를 부여합니다.
  - **`--license-policy permissive-only`** 옵션으로 내보내면 허용형(permissive) 오픈소스 저장소만 포함됩니다.
- **Gate ④ — 개인정보(PII) 및 사용자 지정 단어 마스킹 + 내보내기 전 차단**
  - 내장 무의존성 스크러버가 API 키, GitHub/AWS/Stripe/Slack/HF/Google 토큰, 개인 키, JWT, URL 기본 인증 정보, 이메일(`example.com`/noreply 제외), **달력 + GB 11643-1999 체크섬 검증을 거친 18자리 중국 주민등록번호**, **IIN + Luhn 검증을 거친 결제 카드 번호**, 전화번호(영숫자 경계 검사로 Git SHA 보호), RFC1918 사설 IPv4 주소(`127.0.0.1` 보존), 그리고 `<dataDir>/redact-words.txt`의 사용자 지정 단어(`wheelbarrow redact add|remove|list`)를 마스킹합니다.
  - 내보내기 파일을 기록하기 직전에 구조화된 직렬화 전 마스킹과 적신호 스캔을 수행합니다. 해결되지 않은 고위험 항목이 있으면 `--allow-flagged`로 명시적으로 재정의하지 않는 한 **내보내기를 차단**(`COMPLIANCE_BLOCKED`)합니다.
  - `PATH`에 설치된 선택적 OSI 허용형 CLI 스캐너(**`gitleaks`**(MIT), **`scancode`**(Apache-2.0), **`licensee`**(MIT))를 비차단 방식으로 감지합니다.
- **3계층 블랙리스트 프라이버시**
  - 상위 디렉터리를 거슬러 올라가며 확인하는 `.wheelbarrow-private`(기존 `.harvester-private`와 하위 호환) / `wheelbarrow ignore . --marker`.
  - 시간제한 전역 일시 중지(`wheelbarrow pause --for 2h`).
  - 궤적별 `wheelbarrow mark <id> --private`(재동기화 후에도 유지), 허용 목록 기반 DPO 병합, 대화형 `wheelbarrow export --review`.

---

## 기본 무손실 스토리지 (Brotli q6)

CLI 조작이 필요 없습니다 — Wheelbarrow가 자동으로 압축하고 정리합니다:
- **궤적 및 블롭**: **Brotli quality 6**(`trajectory.atif.jsonl.br`, `blobs/sha256/<ab>/<hash>.br`)으로 무손실 저장됩니다. 기존 비압축 파일은 투명하게 읽히며 MCP 시작 시(또는 `wheelbarrow compact` / `wheelbarrow_compact`로 수동 실행 시) **자동 압축**됩니다.
- **중복 제거 및 정리**: `candidate_tools` 스키마는 SQLite `tool_catalogs`에 중복 제거되어 저장되며, 동기화 이벤트는 SQLite `sync_events`에 저장됩니다(`stream.atif-e.jsonl` 파일 난립 제거). SQLite WAL은 동기화 후 및 종료 시 자동으로 체크포인트됩니다.
- **내보내기**: **`--gzip`**(`gzip: true`)을 추가하면 학습에 바로 사용할 수 있는 `.jsonl.gz` 파일을 생성하며, 선택적 **`--trim-shell-logs`**(`trimShellLogs: true`)는 `read_file` / `edit_file` 소스 코드를 100% 무손실로 유지하면서 장황한 셸 출력만 정리합니다.
- **가시성**: `wheelbarrow status`와 매일 22:00 리포트 모두 **Disk Storage** 세부 내역(총 MB, 파일 수, 압축/원본 수, DB + WAL 크기)을 표시합니다.

---

## MCP 도구 (13개)

`wheelbarrow-mcp`가 노출합니다(기본 Stdio, 또는 `Origin` 검증 및 5 MiB 제한이 적용된 `127.0.0.1` 기반 `--http --port 18433`):

| 도구 | 용도 |
| :--- | :--- |
| `wheelbarrow_status` | 버전, 데이터 디렉터리, 스냅샷 백엔드(`git`/`native-cas`), 디스크 스토리지 통계, 일시 중지/데몬/스케줄/`mcpRuntime` 상태, 개수, 어댑터 상태 |
| `wheelbarrow_sync` | Harness B 로그에서 증분 또는 강제(`force: true`) 동기화 + 스냅샷 상관관계 분석 |
| `wheelbarrow_list` | 상태 태그, `repo_license`, 프라이버시 레이블과 함께 세션 목록 조회 |
| `wheelbarrow_inspect` | 마스킹된 요약 + 선택적 페이지네이션 `includeSteps: true` |
| `wheelbarrow_mark` | 궤적을 `private` 또는 `exportable`로 표시 |
| `wheelbarrow_privacy` | `ignore`, `unignore`, `list_ignored`, `pause`, `resume`, `add_redact_word`, `remove_redact_word`, `list_redact_words` |
| `wheelbarrow_export` | Gate ② `licensePolicy`, Gate ④ PII/사용자 지정 단어 차단, 선택적 `gzip` 및 `trimShellLogs`를 지원하는 4-트랙 내보내기 |
| `wheelbarrow_report` | `<dataDir>/reports/YYYY-MM-DD.md` 일일 상태 리포트 생성(Disk Storage 섹션 포함) |
| `wheelbarrow_schedule` | 매일 22:00 로컬 리포트 관리(`status` / `on` / `off`, 선택적 `scope: "in_process" \| "os"`, `dryRun`) |
| `wheelbarrow_daemon` | 로컬 백그라운드 워처 데몬 관리(`status` / `start` / `stop` / `install` / `uninstall`, `dryRun`) |
| `wheelbarrow_compact` | 로컬 스토리지 무손실 압축(Brotli q6, 카탈로그 중복 제거, 레거시 스트림 파일 제거, WAL 체크포인트) |
| `wheelbarrow_purge` | 오래된 데이터/워크스페이스 데이터 삭제(`confirm: true`가 없으면 안전한 dry-run 미리보기) |
| `wheelbarrow_profile_init` | 쓰기 가능한 `<dataDir>/profiles/`에 사용자 지정 `TargetProfile` YAML 초안 생성 |

---

## 문서 (6개 언어) 및 검증

```bash
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| 문서 | 설명 |
| :--- | :--- |
| [NAMESTORY.md](./docs/ko/NAMESTORY.md) | 왜 이름이 "Wheelbarrow(小推车)"인가요? — 1948년 화이하이 전역 이야기 ([6개 언어](./docs/ko/NAMESTORY.md)) |
| [MANIFESTO.md](./docs/ko/MANIFESTO.md) | 법적 구속력이 없는 작성자의 입장 선언 ([6개 언어](./docs/ko/MANIFESTO.md)) |
| [docs/ko/user-guide-101.md](./docs/ko/user-guide-101.md) | 입문자용 빠른 시작 가이드 (`v1.0.0`) |
| [docs/ko/design-v2-universal.md](./docs/ko/design-v2-universal.md) | 범용 양파 아키텍처 및 구현 명세서 (`v1.0.0`) |
| [docs/ko/design-explained-101.md](./docs/ko/design-explained-101.md) | 모듈별로 쉽게 풀어쓴 설계 해설서 (`v1.0.0`) |

## 하위 호환성 (`@muxiao/wheelbarrow` / `trajectory-harvester`에서 업그레이드)

- `WHEELBARROW_DATA_DIR`와 레거시 `HARVESTER_DATA_DIR`를 모두 읽습니다.
- `.wheelbarrow-private`와 레거시 `.harvester-private`를 모두 인식합니다.
- `wheelbarrow.db`가 아직 없으면 데이터 디렉터리 안의 기존 `harvester.db`를 재사용합니다(새 스키마 테이블/컬럼도 안전하게 자동 마이그레이션).
- 이전 `%LOCALAPPDATA%\trajectory-harvester` 디렉터리가 존재하면 `wheelbarrow status`에서 `legacyDataDirDetected`를 보고합니다.

## 책임 있는 사용 및 비제휴 안내

독립 오픈소스 프로젝트이며 Google (Antigravity / Gemini), OpenAI (Codex CLI), Anthropic (Claude Code), DeepSeek (DeepSeek Harness / DSH), OpenCode, 또는 Cursor와 **제휴, 보증 또는 후원 관계가 없습니다**.

## 라이선스

이 소프트웨어는 순수 표준 **[MIT License](./LICENSE)** © 2026 MUXIAO 하에 법적으로 라이선스가 부여됩니다. 자세한 내용은 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)를 참조하세요.  
법적 구속력이 없는 작성자의 개인 성명은 [MANIFESTO.md](./docs/ko/MANIFESTO.md)에서, 프로젝트 이름에 얽힌 이야기는 [NAMESTORY.md](./docs/ko/NAMESTORY.md)에서 확인하실 수 있습니다.

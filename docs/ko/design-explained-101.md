[English](../en/design-explained-101.md) | [简体中文](../zh-CN/design-explained-101.md) | [Français](../fr/design-explained-101.md) | [Русский](../ru/design-explained-101.md) | [日本語](../ja/design-explained-101.md) | **한국어**

# Wheelbarrow 설계 쉽게 이해하기 (`v1.0.0` · 입문자용)

> **이 문서 읽는 법**: 기본적인 코드, 파일, 터미널, Git은 익숙하지만 MCP, OTLP, ATIF, Shadow Snapshots, TargetProfile, Roundtrip, SFT, DPO, Loss Masking, Brotli가 낯설다면 **이 해설서가 딱 맞습니다**.  
> 모든 섹션은 실제 **`v1.0.0` (`wheelbarrowforall`) 코드베이스와 일치**합니다. CLI 없는 채팅 프롬프트는 [README.md](../../README.ko.md)를, CLI 단계는 [user-guide-101.md](./user-guide-101.md)를 확인하세요.

---

## 1. 큰 그림: 우리는 어떤 기계를 만들었을까?

**미슐랭 스타 셰프(강력한 모델, Harness B: Antigravity / Codex CLI / Claude Code)**를 고용하고, **견습생(로컬 소형 모델, Harness A: DSH / OpenCode 등)**이 옆에서 보고 배운다고 상상해 보세요.

`wheelbarrow`(`wheelbarrowforall`)는 단순한 화면 녹화기가 아니라 **100% 로컬 교재 가공 공장**입니다:
1. **4계층 양파 아키텍처**로 셰프의 작업 흐름, 환경, 실수, 그리고 사용자의 최종 편집을 수집합니다.
2. 최선 노력으로 비밀키와 개인정보(PII)를 마스킹하고, 저장소 라이선스를 감지하고, 로컬 경로를 가상화하며, 불투명한 사고 과정 메모를 제거합니다.
3. **끼워 맞춘 추측을 피합니다**(하드코딩된 `1.5x` 가중치 없음, 사용자의 취소 클릭을 "실수"로 바꾸지 않음).
4. 레시피를 모든 견습생의 도구 문법으로 **정확히 번역**하고, **LLM 호출 0회로 메모리에서 편집을 시험 실행**해 봅니다.
5. 마스터 아카이브, SFT 문제집, DPO 선호도 쌍, 워크스페이스 스킬 노트 등 **바로 쓸 수 있는 4개 파일**을 내보내며, 원스텝 `setup`(백그라운드 워처 + 22:00 일일 리포트)을 제공합니다.

```mermaid
flowchart LR
    B["Chef (Harness B: Antigravity / Codex / Claude Code)"] --> CAP["3-Path Capture (A Logs / B Protocols / C Snapshots)"]
    CAP --> CORE["Stable Core (Scrub / ATIF v2.0 / Brotli q6 / SQLite WAL)"]
    CORE --> COMP["Translator (TargetProfile + 0-LLM Roundtrip)"]
    COMP --> OUT["4 Tracks (ATIF / SFT / DPO / SKILL.md)"]
    OUT --> A["Any Apprentice (Harness A: 13 MCP Tools / CLI)"]
```

---

## 2. 왜 특정 호스트 안에 내장하지 않고 양파 아키텍처로 만들었을까?

- **비유**: 카메라와 작업대를 한 견습생의 옷장 안에 가두지 말고 **공용 복도**에 두고, **내부는 단단하게(수년간 변하지 않게)**, **외부는 얇게 교체 가능한 어댑터로** 구성하는 것입니다.
- **이렇게 나누지 않으면 생기는 문제**:
  1. **호스트 샌드박싱**: 견습생은 보통 한 프로젝트 폴더 안에 갇혀 있어 `~/.gemini/antigravity/`, `~/.codex/`, `~/.claude/`를 읽지 못합니다.
  2. **호스트 종속은 금방 망가짐**: 프리뷰 플러그인 API는 수시로 바뀌지만, **MCP(표준 도구 13개) + `SKILL.md` + CLI**는 어떤 Harness A에서도 동작합니다.
  3. **장애 격리**: 내일 한 벤더가 로그 형식을 바꿔도 바깥의 얇은 어댑터 하나만 오류를 낼 뿐, 나머지 소스와 Path C 스냅샷은 계속 정상 작동합니다.

---

## 3. 수집 경로 A / B / C

### 3.1 Path A: 셰프의 작업 일지 읽기 (로컬 어댑터)
- Antigravity의 `transcript_full.jsonl`, Codex CLI의 `rollout-*.jsonl`, Claude Code의 `projects/*.jsonl`을 읽습니다.
- **실전에서 검증된 수정 사항**:
  - 시간이 지날수록 축약되는 요약본 대신 `transcript_full.jsonl`을 우선합니다.
  - **`resolveTranscriptRewinds()`**: Antigravity가 재시도하거나 되감을 때 중복된 `step_index` 브랜치를 덧붙입니다. Wheelbarrow는 덮어씌워진 브랜치를 버리고 조밀한 고유 인덱스 `0..N-1`을 생성하므로 SQLite가 절대 충돌하지 않습니다.
  - 서브에이전트 트랜스크립트(`invoke_subagent` / `subagents/`)를 부모에 다시 연결합니다.
  - **지연 커서 및 자가 치유**: 커서는 SQLite 영속화가 성공한 **뒤에만** 커밋됩니다. 불일치하는 레거시 행(`step_count != COUNT(steps)`)은 다음 `sync`에서 자동 치유됩니다.
  - 순차 Codex 도구 호출을 깔끔하게 분리하고, `message.id` 기준으로 Claude Code 스트리밍 청크를 병합하며, 소문자 `MultiEdit` `edits`를 처리하고, Claude Code의 30일 로그 자동 삭제 전에 경고합니다.

### 3.2 Path B: 개방형 프로토콜 교환대 (루프백 프록시 + OTLP)
- Codex CLI, Aider, Claude Code(API 모드)에서는 루프백 `127.0.0.1` 프록시 + OTLP 수집기가 **사용 가능한 모든 도구 스키마**(사용되지 않은 방해 도구 포함)를 수집해 소형 모델이 *어떤* 도구를 골라야 하는지 학습할 수 있게 합니다.
- 엄격하게 루프백 전용으로 SSRF 보호 장치가 적용되고, 게이트웨이 접두사(`/openai/v1`)를 보존하며, 링 버퍼로 메모리 사용량을 제한하고, 잘린 압축 스트림 디코딩을 건너뜁니다. 독점적인 Antigravity 채널에서는 **절대 TLS MITM을 사용하지 않고** 정적 카탈로그 + MCP 설정 보강만 수행합니다.

### 3.3 Path C: 두 번째 주머니 스냅샷 수첩 (듀얼 백엔드 Shadow Snapshot)
- 저장소의 `.git/`을 **절대 건드리지 않고**, `<dataDir>/shadows/` 안에 `T0`(시작), `T_step`(저장), `T_agent_end`(유휴), `T_human_final`(`git commit`) 시점의 격리된 스냅샷을 촬영합니다.
- `git`이 설치되어 있지 않으면 순수 Node `native-cas`로 자동 전환됩니다.
- **2계층 기본 자동화**: `wheelbarrow-mcp`를 실행하면 OS 작업을 수정하지 않고 **5분 로컬 동기화 + 시작 시 Brotli 압축 + 22:00 일일 리포트(Disk Storage 포함)**가 자동으로 켜집니다. Harness A를 닫은 뒤에도 유지하려면 `wheelbarrow setup`(또는 MCP `wheelbarrow_daemon` / `wheelbarrow_schedule`)을 사용하세요. 항상 정확한 끄기 명령어를 출력합니다. Windows OS 작업은 사용자 지정 데이터 디렉터리를 보존하는 조용한 `.vbs` 런처를 사용합니다.
- 편집 없는 질의응답 세션은 `UNCOMMITTED`로 유지되며, 연속된 작업은 편집 내용이 섞이지 않게 깔끔하게 연결됩니다.

---

## 4. 스토리지 코어: ATIF v2.0 + Brotli q6 + SQLite WAL + 중복 제거 블롭

- **ATIF v2.0**: 정제, 컴파일, 내보내기가 모두 하나의 스키마만 다루면 되도록 하는 공통 내부 통화입니다.
- **왜 내용을 자르는 대신 무손실 Brotli q6를 기본으로 쓸까?**
  - 실제 266개 세션을 측정한 결과 **관찰 바이트의 81%가 `read_file` 소스 코드**에서 나왔습니다. 코드 관찰을 잘라 버리면 소형 모델이 줄을 보지 못한 채 편집만 암기하게 되어 환각을 학습하게 됩니다!
  - **Brotli q6**는 메가바이트 창에서 반복되는 코드를 **무손실**로 압축합니다(3.5–5× 축소, 약 0.06초 압축 해제).
- **위생 및 중복 제거**: 동기화 이벤트는 SQLite `sync_events`에 저장되고(수백 개의 작은 `stream.atif-e.jsonl` 파일 제거), 반복되는 `candidate_tools`는 SQLite `tool_catalogs`에 중복 제거되며, `PRAGMA wal_checkpoint(TRUNCATE)`가 동기화 후 및 종료 시 자동 실행됩니다.
- **디스크 기록 전 커밋 & UTF-8 안전 블롭**: SQLite 트랜잭션은 `.jsonl.br`을 원자적으로 쓰기 **전에** `COMMIT`됩니다. >16 KiB 페이로드는 `blobs/sha256/<ab>/<hash>.br`(원본 바이트 기준 해시)로 압축되며, CJK 텍스트가 깨지지 않도록 멀티바이트 UTF-8 경계에서 되돌아갑니다.
- **내보내기 `--gzip` & `--trim-shell-logs`**: HuggingFace/LLaMA-Factory는 `.jsonl.gz`를 네이티브로 읽으며, `--trim-shell-logs`는 소스 코드는 손대지 않고 시끄러운 셸 로그**만** 정리합니다.

---

## 5. 최소 사전 가정 정제기: 왜 추측이 적을수록 좋을까?

초기 v1 초안은 복구 수정에 하드코딩된 `1.5x` 가중치를 주고 `USER_CANCELED`를 부정 샘플로 취급하자고 제안했습니다. 하지만 실제 사용 결과 그것들은 자의적인 가정에 불과했습니다 — 취소 버튼을 누른 이유는 더 좋은 아이디어가 떠올랐거나 노트북을 닫아야 했기 때문일 수도 있습니다. 그래서 **`v1.0.0`**은 객관적 사실만 기록하고 자동 가지치기는 결정론적 데드 루프(`--no-prune-loops`로 선택 가능)로만 제한합니다.

---

## 6. `TargetProfile` 번역기와 0-LLM Roundtrip 검증

에이전트마다 도구 이름이 다릅니다(`edit_file` vs `edit`, `Target`/`Replacement` vs `old_str`/`new_str`). Wheelbarrow는 모든 도구를 **8개 정규 프리미티브**(`fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`)와 `mcp.call`로 정규화한 뒤, 쓰기 가능한 `<dataDir>/profiles/`의 선언적 YAML/JSON `TargetProfile` 테이블을 통해 컴파일합니다.

**0-LLM Roundtrip**은 **모델 호출 0회**, **유일 정답 가정 제로**입니다. 단순히 **번역된** `write`/`edit` 호출을 메모리에서 `T0` 위에 재실행하고 결과가 `T_agent_end`와 일치하는지 확인합니다. 오류→진단→수정이라는 귀중한 궤적이 통과하도록 `is_error: true` 호출은 건너뜁니다. Roundtrip에 실패한 궤적은 Track 1(`sft.jsonl`)만 건너뛰고 Track 2(`dpo.jsonl`)는 온전히 유지됩니다.

---

## 7. 마스킹, 컴플라이언스 Gate ②/④ 및 3계층 블랙리스트

- **블롭 전 및 구조화된 내보내기 전 마스킹**: 키, 토큰, JWT, URL, 이메일, 사설 IP, 실제 경로(JSON `\\` 포함)는 블롭 저장 전에 마스킹됩니다. 내보내기는 `JSON.stringify` **전에** 콘텐츠 필드를 마스킹해(JSON 키나 Git SHA를 훼손하지 않음), 해결되지 않은 고위험 항목이 있으면 차단(`COMPLIANCE_BLOCKED`)합니다.
- **Gate ② (라이선스)**: `package.json`(`SEE LICENSE IN` 포함), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING`, 이중 SPDX 표현식(`MIT OR Apache-2.0`)을 자동 감지합니다. `--license-policy permissive-only`는 허용형 저장소만 유지합니다.
- **3계층 블랙리스트**: (1) 워크스페이스 `.wheelbarrow-private` / `ignore . --marker` (상위 디렉터리 탐색); (2) 시간제한 `pause --for 2h`; (3) 궤적별 `mark <id> --private` (재동기화 후에도 유지, 허용 목록 기반 DPO 병합).
- **안전한 호스트 설정 기록**: `.bak` 백업, 멱등 TOML upsert, JSONC 덮어쓰기 거부.

---

## 8. 4개 내보내기 트랙

1. **`cleaned.atif.jsonl`**: 깔끔하고 CoT가 제거되며 경로가 가상화된 마스터 아카이브.
2. **`sft.jsonl`**: OpenAI `messages` + `tools`(또는 ShareGPT). **Assistant-Only Loss Masking**을 적용해 사용자 프롬프트나 거대한 도구 출력이 아니라 어시스턴트가 생성한 부분만 채점하며 학습하세요.
3. **`dpo.jsonl`**: 객관적인 사람의 후속 편집 쌍(`rejected` = 에이전트 diff, `chosen` = 최종 커밋 diff).
4. **`skills/<project>/SKILL.md`**: 워크스페이스별 검증된 명령어 요약집 — GPU 없이도 즉시 효과.

> **Local Eval Replay**(파인튜닝된 모델의 자동 holdout 테스트 벤치마킹)는 **M4 로드맵**에 계획되어 있으며 `v1.0.0`에는 아직 포함되어 있지 않습니다.

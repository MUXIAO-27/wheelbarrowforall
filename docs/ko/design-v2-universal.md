[English](../en/design-v2-universal.md) | [简体中文](../zh-CN/design-v2-universal.md) | [Français](../fr/design-v2-universal.md) | [Русский](../ru/design-v2-universal.md) | [日本語](../ja/design-v2-universal.md) | **한국어**

# Wheelbarrow v2 아키텍처 및 엔지니어링 명세서 (범용 · `v1.0.0`)

> **프로젝트**: **Wheelbarrow (小推车)** (npm: **`wheelbarrowforall`**, GitHub: `MUXIAO-27/wheelbarrowforall`, 안정 릴리스: **`v1.0.0`**)  
> **진화 과정**: [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md)(과거 아카이브, 중국어)를 다음 원칙을 중심으로 재설계했습니다: **하니스 무관 A & B, 양파 계층 복원력, 최소 사전 가정(minimal-prior) 충실도, 기본 Brotli q6 무손실 스토리지, 3계층 블랙리스트 프라이버시 + 컴플라이언스 Gate ②/④, 원스텝 `setup` + 매일 22:00 리포팅(디스크 사용량 포함), 4-트랙 내보내기**.  
> **상태**: 모든 M1–M3 기능과 v0.4.0–v1.0.0 기능 — 기본 Brotli q6 스토리지(`trajectory.atif.jsonl.br`, `blobs/*.br`), `sync_events` 통합, `tool_catalogs` 중복 제거, 자동 SQLite WAL 체크포인트, MCP 시작 시 자동 압축 및 `wheelbarrow compact` / `wheelbarrow_compact`, 내보내기 `--gzip` 및 안전한 `--trim-shell-logs`, **`wheelbarrow_*` MCP 도구 13개**(Stdio + 내장 5분 동기화 & 22:00 리포트가 포함된 Streamable HTTP), 컴플라이언스 Gate ②/④, 6개 언어 전체 문서 — 가 **`v1.0.0`에 배포 완료**되었습니다. 자동 커뮤니티 파서 서브프로세스 호출과 M4 Local Eval Replay는 로드맵에 남아 있습니다.  
> **고지**: 저장소 라이선스 검사는 **번들/참조되는 오픈소스 의존성**에만 엄격하게 적용됩니다(비-OSI 부속 조항 차단). 작성자의 개인적 입장과 프로젝트 이름 이야기는 [MANIFESTO.md](./MANIFESTO.md) 및 [NAMESTORY.md](./NAMESTORY.md)를 참조하세요.

---

## 1. 핵심 원칙

v1(DSH Cordis 플러그인에 결합되고 `1.5x` 가중치가 하드코딩되어 있던 설계)과 비교하여 `v1.0.0`은 다음 네 가지 확고한 원칙을 강제합니다:

1. **하니스 무관 A & B**
   - **Harness A (소비 측)**: 특정 호스트의 프리뷰 플러그인 API에 종속되지 않으며, **`MCP Server (Stdio / Streamable HTTP) + 표준 SKILL.md + CLI`**로 범용 연결합니다.
   - **타깃 리타게팅**: 선언적 **`TargetProfile`**(YAML/JSON + 8개 정규 시맨틱 프리미티브 + `mcp.call` 패스스루). `wheelbarrow profile init`은 쓰기 가능한 `<dataDir>/profiles/`에 초안을 작성합니다(경로 탐색 검증 포함).
2. **양파 계층 업데이트 복원력**
   - **내부의 안정적인 코어**: ATIF v2.0 + Brotli q6 + SQLite WAL + SHA-256 Blob Store + 마스킹 + Shadow Snapshots(`git` / `native-cas`) + 개방형 프로토콜(OpenAI/Anthropic HTTP 프록시, OTLP, MCP).
   - **외부의 얇은 장애 격리 어댑터**: 벤더 로그 파서는 최외곽 링에 위치하며, 단일 어댑터 장애는 다른 소스나 코어에 영향을 주지 않고 해당 어댑터만 `status: 'error'`로 표시합니다.
3. **최소 사전 가정 충실도**
   - **하드코딩된 샘플링 가중치 제로**(v1의 `1.5x` `RECOVERY_FIX` 가중치 제거). `USER_CANCELED`는 절대 부정 샘플로 자동 감점하지 않습니다.
   - Wheelbarrow는 객관적 사실만 기록합니다: `had_tool_error`, `error_resolved_later`, `user_interrupted`, `final_verifier_status`, `acceptance_status`.
4. **4-트랙 내보내기**
   - 미래의 어떤 타깃으로도 재수집 없이 재컴파일할 수 있도록 `sft.jsonl`, `dpo.jsonl`, `skills/<slug>/SKILL.md`와 함께 항상 **Track 0 (`cleaned.atif.jsonl`)**을 생성합니다.

### 1.1 4계층 양파 아키텍처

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

## 2. 외부 링: 어댑터 및 라이선스 게이트

### 2.1 구현된 Tier 1 어댑터 및 로드맵

| 티어 | Harness B | 상태 | 구현 전략 (`v1.0.0`) |
| :---: | :--- | :---: | :--- |
| **Tier 1** | **Antigravity** | ✅ 배포됨 | `transcript_full.jsonl` 우선(`transcript.jsonl` 폴백); 헤더 지문 및 크기 재작성 감지; **`resolveTranscriptRewinds()`가 중복 `step_index` 되감기 브랜치를 병합**해 `childRefs.parentStepIndex` 정렬을 유지하며 조밀한 `0..N-1` 인덱스 생성; 도구 매칭 중 끼어든 `SYSTEM_MESSAGE` 행 건너뜀; Path B는 정적 스키마 카탈로그 + MCP 설정 스캔(`registry_enrichment`, TLS MITM 제로)으로 축소 동작; 내보낸 워크스페이스 `spool/` 파일만 정리 |
| **Tier 1** | **Codex CLI** | ✅ 배포됨 | `~/.codex/sessions` 및 `archived_sessions` 아래의 `rollout-*.jsonl` 파싱; 다중 턴 순차 도구 호출 분리; 도구 호출 이후 어시스턴트 텍스트 순서 보존; 하위 디렉터리 워크스페이스 매칭; `proxy enable codex`가 `[otel]`을 안전하게 upsert(`.bak` 포함) |
| **Tier 1** | **Claude Code** | ✅ 배포됨 | `~/.claude/projects/` JSONL 파싱; `message.id`를 공유하는 스트리밍 행 병합; `MultiEdit` 소문자 `edits` 지원; 하위 디렉터리 워크스페이스 매칭; `subagents/` 연결; 25일 경과 시 경고(30일 자동 삭제 전) |
| **Bridge** | **Direct ATIF / 커뮤니티 파서** | ✅ 가져오기 / 실험적 | `wheelbarrow ingest --atif <file>`가 `strip_cot: true`를 강제하고 `step_index` 정규화; `PATH`에서 MIT 파서 감지; 서브프로세스 브리지는 로드맵 |
| **Tier 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 로드맵 (Path B/C 준비 완료) | `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL`을 지원하는 도구는 이미 Path B 프록시 + Path C 스냅샷으로 동작 가능 |

> **계약**: 모든 어댑터는 `SourceAdapter`(`name`, `tier`, `detect()`, `sync()`)를 구현하고, 건너뛰거나 제외된 워크스페이스의 커서를 전진시키지 않은 채 `isWorkspaceExcluded`를 준수합니다.

### 2.2 커뮤니티 허용 목록 및 무의존성 라이선스 게이트

| 저장소 / 명세 | 라이선스 | 정책 | 비고 |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ 채택됨 | `.atif.jsonl`, 16 KiB 인라인 미리보기 + SHA-256 블롭 참조 |
| **`majiayu000/agent-sessions`** | MIT | ✅ 브리지 허용 | 잘린 JSONL 끝부분 처리 영감 |
| **`x0c/seshkit`** | MIT | ✅ 브리지 허용 | 선택적 외부 파서 |
| **`grapeot/ai_session_export`** | MIT | ✅ 브리지 허용 | 선택적 외부 파서 |
| **`sybil-solutions/skill-distill`** | MIT | ✅ 영감 | `SKILL.md` 추출 패턴 |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + 비-OSI 부속 조항 | ❌ **강제 차단** | `community-bridge` 및 `scripts/check-licenses.ts`에서 명시적으로 차단 |

**CI 라이선스 게이트**: 무의존성 [scripts/check-licenses.ts](../../scripts/check-licenses.ts)(`npm run license-check`)는 `package.json`, `node_modules/`, 소스 디렉터리를 OSI 허용형 목록(`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`)에 대해 스캔합니다.

---

## 3. 데이터 스키마, 무손실 스토리지 및 자가 치유

### 3.1 `v1.0.0` 스키마 (`packages/core/src/types.ts`)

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
    workspace_root_virtual: string;      // 예: /workspace/repo
    workspace_root_real?: string;        // 로컬 전용; Track 0 내보내기 전에 제거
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
  candidate_tools_ref?: string;          // SQLite tool_catalogs를 가리키는 디스크 중복 제거 참조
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

### 3.2 최소 사전 가정 정제 규칙

| 신호 | `v1.0.0` 동작 |
| :--- | :--- |
| 오류 후 수정 및 검증 통과 | 객관적 플래그 `had_tool_error: true`, `error_resolved_later: true`, `final_verifier_status: 'VERIFIED_PASS'` 기록; **기본 가중치 없음** |
| `USER_CANCELED` 제어 이벤트 | `control_event: { kind, raw_reason }` 및 `user_interrupted: true` 기록; **기본적으로 DPO 부정 샘플에서 제외** |
| 기계적 데드 루프 | `detectDeadLoops()`가 (1) 토큰 유사도 ≥ 0.95 및 동일 오류 지문으로 동일한 도구 호출 3회 이상 연속, 또는 (2) `A→B→A→B` `shadow_tree_after` 진동을 표시; `pruneDeadLoops` 기본값은 `true` |
| 커밋 전 사람의 후속 편집 | `agentDiff`, `humanPostEditDiff`, `finalDiff`, `overlap_ratio` 계산; 편집 없는 세션은 `UNCOMMITTED` 유지 |

### 3.3 스토리지 신뢰성, Brotli q6, 커밋 순서 및 자가 치유

- **기본 Brotli q6 (CLI 불필요)**: 궤적은 `trajectory.atif.jsonl.br`에 원자적으로 기록되고, >16 KiB 블롭은 `blobs/sha256/<ab>/<hash>.br`에 원자적으로 기록됩니다(SHA-256은 **비압축** 바이트 기준으로 계산). `readTextAuto()`와 `BlobStore.get()` / `has()`는 `.br`, `.gz`, 레거시 비압축 파일을 투명하게 읽습니다.
- **파일 난립 제거 및 중복 제거**: 동기화 이벤트는 SQLite `sync_events` 안에 저장되며(더 이상 `stream.atif-e.jsonl` 파일이 쌓이지 않음), 반복되는 `candidate_tools`는 SQLite `tool_catalogs`에 중복 제거되어 `getTrajectory()`에서 자동으로 복원됩니다.
- **SQLite WAL + 디스크 기록 전 커밋**: `journal_mode = WAL`, `busy_timeout = 5000`, 동기화 후 및 종료 시 자동 `PRAGMA wal_checkpoint(TRUNCATE)`. `saveTrajectory()`는 `normalizeStepIndices()`를 실행하고 SQLite 트랜잭션을 먼저 커밋한 뒤 `.jsonl.br`을 원자적으로 기록하고 레거시 `.jsonl` / `stream.atif-e.jsonl`을 제거합니다.
- **지연 커서 및 자가 치유**: `syncWorkspace()`는 영속화가 성공할 때까지 `setCursor()`를 `pendingCursors`에 버퍼링합니다. `hasInconsistentSessions()`는 `step_count != COUNT(steps)`일 때 커서를 자동으로 우회합니다.
- **자동 압축 및 GC**: MCP 시작 시 레거시 비압축 파일이나 WAL > 2 MiB가 감지되면 `compactStorage()`를 직렬 실행합니다(`wheelbarrow compact` / `wheelbarrow_compact`로도 호출 가능). `garbageCollectBlobs()`와 `garbageCollectShadowCas()`는 `readTextAuto()`로 `.br` 궤적을 읽으며, `garbageCollectBlobs()`는 활성 해시를 확인하기 전에 `.br`을 제거하고, `garbageCollectToolCatalogs()`는 참조되지 않는 카탈로그를 정리합니다.
- **UTF-8 안전 블롭 미리보기**: CJK 문자가 쪼개지지 않도록 16 KiB 경계에서 멀티바이트 연속 바이트를 되돌아가며 자릅니다.

---

## 4. 수집 엔지니어링 세부사항

### 4.1 Path C: 듀얼 백엔드 Shadow Snapshot (`packages/shadow-git`)
- `git`이 설치된 경우 격리된 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE`을 사용합니다(NUL 구분 stdin pathspec으로 Windows 32KB 제한 회피; `ls-tree -z` + 청크 단위 `cat-file --batch`로 유니코드/공백 경로 안전 처리). 그렇지 않으면 순수 Node `native-cas`로 폴백합니다. **사용자의 `.git/`은 절대 건드리지 않습니다**.
- `**` globstar `.gitignore` 규칙을 지원하며 `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, `.harvester-private` 및 바이너리(>5 MiB 건너뜀)를 강제 제외합니다.
- `correlateSnapshotsAndEvaluate()`는 가장 최근의 이전 기준점에 고정하고 `T_human_final`을 다음 `T_agent_end` 이전으로 제한합니다.
- `wheelbarrow daemon`은 활성 워크스페이스를 자동 탐색하고 `daemon.stop` 정상 종료를 준수하며, Windows에서는 `--data-dir` / `WHEELBARROW_DATA_DIR`를 보존하는 조용한 `.vbs` 런처를 사용하고, macOS plist XML 이스케이프, Linux systemd 유닛 따옴표 처리, 단일 인스턴스 PID 잠금을 강제합니다.

### 4.2 Path B: 루프백 리버스 프록시 및 OTLP 수집기 (`packages/proxy-otel`)
- 엄격하게 루프백(`127.0.0.1` / `localhost` / `::1`)에만 바인딩하며 SSRF(`//host`, `://` 경로, 불일치 origin)를 차단합니다.
- `--upstream` 기본 경로 접두사(예: `/openai/v1`)를 보존합니다.
- OpenAI Chat Completions, `/v1/responses`, Anthropic Messages + SSE, `gzip`/`deflate`/`br` 압축 해제(잘린 압축 캡처는 디코딩 건너뜀), 본문 크기 제한, 제한된 링 버퍼(프록시 200 / OTLP 500)를 처리합니다.

---

## 5. 선언적 `TargetProfile` 및 0-LLM Roundtrip

- **8개 정규 프리미티브 + `mcp.call`**: `fs.read`, `fs.write`, `fs.edit`, `fs.search_text`, `fs.glob`, `shell.exec`, `web.search`, `agent.delegate`, 그리고 `mcp.call`(`{{server}}`/`{server}` 및 `{{tool}}`/`{tool}`을 지원하는 `mcp_name_template`).
- **로딩 및 파싱**: `<dataDir>/profiles/` → 사용자 지정 디렉터리 → 번들 `profiles/`(`dsh.yaml`, `opencode.yaml`, `antigravity.yaml`) 순서로 탐색합니다. 따옴표 인식 `#` YAML 서브셋과 JSON을 지원합니다. `renderSystemPrompt()`는 `$&`/`$$`가 변형되지 않도록 함수 replacer를 사용합니다.
- **0-LLM Roundtrip**: 메모리에서 **번역된 `mappedArgs`**를 재실행하되, 오류 후 수정 궤적이 유지되도록 `is_error === true` 호출은 건너뜁니다. Roundtrip `FAILED`는 Track 1(`sft.jsonl`)만 제거하고 Track 2(`dpo.jsonl`)는 보존합니다.

---

## 6. 3계층 블랙리스트 프라이버시 및 호스트 설정 안전성

1. **워크스페이스 블랙리스트**: 커서를 전진시키지 않고 상위 디렉터리를 거슬러 올라가며 `ignored_workspaces` 또는 `.wheelbarrow-private`(기존 `.harvester-private`와 하위 호환)를 확인합니다.
2. **시간제한 전역 일시 중지**: `wheelbarrow pause --for 2h`는 만료 시 자동으로 재개됩니다.
3. **궤적별 프라이버시**: SQLite 및 `.jsonl.br`에 저장되는 `wheelbarrow mark <id> --private` / `wheelbarrow_mark`(재동기화 후에도 유지); `export --review`; 허용 목록 기반 DPO 병합.
4. **블롭 전 및 구조화된 내보내기 전 마스킹**: `SecretScrubber`(비밀키 + 엔트로피 + 달력 검증 중국 주민등록번호 + 0이 아닌 IIN/Luhn 카드번호 + Git SHA를 보호하는 영숫자 경계 + `redact-words.txt`)와 `PathVirtualizer`(JSON `\\` 처리)가 블롭 영속화 전에 실행됩니다. 내보내기는 `JSON.stringify` 전에 구조화된 콘텐츠 전용 재마스킹을 실행하고, 해결되지 않은 고위험 항목이 있으면 차단(`COMPLIANCE_BLOCKED`)합니다(정적 도구 스키마는 비밀키/주민등록번호/카드번호만 검사).
5. **Gate ② 라이선스 감지**: `--workspace` 없는 전체 동기화에서도 `detectRepoLicense()`가 `package.json`(`SEE LICENSE IN <file>` 포함), `Cargo.toml`, `pyproject.toml`, `LICENSE`/`COPYING`, SPDX `OR`/`AND`/`WITH` 표현식을 파싱합니다.
6. **안전한 호스트 설정 기록**: `.bak` 백업, DSH용 YAML 작은따옴표 이스케이프, Codex용 줄 단위 `upsertTomlSection()`, JSONC 덮어쓰기 거부, `--workspace` 제공 시 `.agents/skills/wheelbarrow/SKILL.md` 설치.

---

## 7. Harness A MCP 도구 및 4-트랙 내보내기

### 7.1 `wheelbarrow_*` MCP 도구 13개 (Stdio + Streamable HTTP)
`wheelbarrow-mcp --http`는 루프백에만 바인딩됩니다(`GET /healthz`, `POST /mcp`, `Origin` 검증, 5 MiB 제한). 내장 타이머는 OS 변경 없이 **5분 로컬 동기화 + 시작 시 무손실 자동 압축 + 22:00 일일 리포트**를 실행합니다(`WHEELBARROW_DISABLE_AUTO_SYNC=1`, `WHEELBARROW_DISABLE_AUTO_REPORT=1`, `WHEELBARROW_DISABLE_AUTO_COMPACT=1`로 비활성화 가능).

| 도구 | 용도 |
| :--- | :--- |
| `wheelbarrow_status` | 버전, 데이터 디렉터리, 백엔드, `storage` 통계, 일시 중지/데몬/스케줄/`mcpRuntime`, 어댑터 상태 |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — 동기화 및 스냅샷 상관관계 분석 |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — 세션 및 `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — 마스킹된 요약 및 페이지네이션 스텝 |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | 4-트랙 내보내기(`licensePolicy`, `allowFlagged`, `gzip`, `trimShellLogs`) |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — `<dataDir>/reports/YYYY-MM-DD.md` (Disk Storage 포함) |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` |
| `wheelbarrow_compact` | 무손실 Brotli q6 압축, 카탈로그 중복 제거, 스트림 정리, WAL 체크포인트 |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?` (`confirm: true`가 없으면 dry-run 미리보기) |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — `<dataDir>/profiles/`에 YAML 초안 생성 |

**`wheelbarrow connect` 대상**:
- `dsh`: `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml` 자동 감지(`--dsh-profile` 재정의)
- `opencode`: `~/.config/opencode/opencode.json`
- `codex`: `~/.codex/config.toml`
- `antigravity`: `~/.gemini/config/mcp_config.json` (전역 `SKILL.md` 포함)
- `claude-code`: `~/.claude.json`
- `cursor`: `~/.cursor/mcp.json`

### 7.2 4-트랙 내보내기 명세

| 트랙 | 파일 | 내용 및 기본값 |
| :---: | :--- | :--- |
| **Track 0** | `cleaned.atif.jsonl` (선택 `.gz`) | 마스킹됨, CoT 제거됨, `workspace_root_real` 제거됨, 사전 가중치 제로 |
| **Track 1** | `sft.jsonl` (선택 `.gz`) | OpenAI `messages` + `tools` (또는 `--sft-format sharegpt`), `loss_mask_roles: ["assistant"]` |
| **Track 2** | `dpo.jsonl` (선택 `.gz`) | 기본 `HUMAN_POST_EDIT` 전용 (`rejected = diff(T0, T_agent_end)`, `chosen = diff(T0, T_human_final)`), 중복 제거, 허용 목록 필터링 |
| **Track 3** | `skills/<workspace-slug>/SKILL.md` | 워크스페이스별 검증된 테스트/린트/타입체크/빌드 명령어 |

---

## 8. 저장소 구조 및 마일스톤

```text
wheelbarrowforall/
├── packages/
│   ├── core/                 # ATIF v2.0, SQLite WAL, Brotli q6, 자가 치유, 마스킹, Gate 2 & 4
│   ├── shadow-git/           # 듀얼 백엔드 Shadow Snapshot (git / native-cas), diff, env-probe, 워처
│   ├── proxy-otel/           # 127.0.0.1 HTTP 프록시 및 OTLP 수집기
│   ├── retarget/             # YAML/JSON 프로파일 로더, 컴파일러, 0-LLM Roundtrip, 4-트랙 내보내기
│   └── mcp-cli/              # 엔진, CLI, 데몬, 스케줄러, 리포터, Stdio/HTTP MCP (도구 13개)
├── adapters/
│   ├── antigravity/          # transcript_full.jsonl + 되감기 해소 + 서브에이전트 + 정적 카탈로그
│   ├── codex/                # rollout-*.jsonl + 다중 턴 분리 + 도구 후 순서 보존
│   ├── claude-code/          # message.id 병합 + MultiEdit + 서브에이전트 + 30일 경고
│   └── community-bridge/     # 직접 ATIF 가져오기 + MIT 허용 목록 (CASS 차단)
├── profiles/                 # dsh.yaml / opencode.yaml / antigravity.yaml + catalogs/*.json
├── scripts/                  # clean-dist.mjs / check-licenses.ts / smoke-dist.ts
├── tests/                    # 테스트 스위트 6개 (테스트 31개)
├── docs/
│   ├── zh-CN/ en/ fr/ ru/ ja/ ko/  # 6개 언어 문서 (MANIFESTO / NAMESTORY / 101 / design-v2 / explained)
│   └── archive/              # 과거 아카이브: design-v1-dsh-antigravity.md
├── LICENSE                   # 순수 표준 MIT License (© 2026 MUXIAO)
├── MANIFESTO.md              # 법적 구속력 없는 작성자 입장
├── NAMESTORY.md              # 1948년 화이하이 전역 손수레 이야기
├── README*.md                # 6개 언어 루트 README
├── wheelbarrow.cmd           # Windows PowerShell 런처
└── package.json              # wheelbarrowforall v1.0.0, 런타임 의존성 0, engines >= 22.5.0
```

| 마일스톤 | 범위 | 상태 |
| :--- | :--- | :---: |
| **M1 (Core + Path C)** | `core` + `shadow-git` + 프라이버시 블랙리스트 + Gate ②/④ + Brotli q6 무손실 스토리지 + 라이선스 게이트 | ✅ 배포됨 (`v1.0.0`) |
| **M2 (Path B + Tier 1 어댑터)** | `proxy-otel` + Antigravity/Codex/Claude Code + 되감기 해소 + 지연 커서 및 자가 치유 | ✅ 배포됨 (`v1.0.0`) |
| **M3 (Retarget + Export + MCP + i18n)** | `retarget` + 0-LLM Roundtrip + `--gzip`/`--trim-shell-logs` + 13개 도구 MCP + `setup`/`daemon`/`schedule`/`report`/`compact` + 6개 언어 문서 | ✅ 배포됨 (`v1.0.0`) |
| **M4 (선택적 고도화)** | 서브프로세스 커뮤니티 브리지, Tier 2 어댑터, holdout 테스트 기반 Local Eval Replay | 📋 로드맵 |

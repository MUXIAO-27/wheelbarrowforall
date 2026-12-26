# Third-Party Notices

This project has **zero runtime dependencies** (built purely on Node.js built-in modules). Development dependencies, referenced open standards, and optional external open-source compliance tools are listed below:

## Development Dependencies

| Package | License | Purpose |
| :--- | :--- | :--- |
| `typescript` | Apache-2.0 | Static typechecking (`tsc --noEmit`) and compiling `dist/*.js` |
| `@types/node` | MIT | Node.js TypeScript type definitions |

## Standards & Referenced Open-Source Projects

| Project / Specification | License | Relationship |
| :--- | :--- | :--- |
| [ATIF v2.0 (Harbor Framework)](https://github.com/harbor-framework) | Apache-2.0 | Trajectory interchange schema design (`stream.atif-e.jsonl`, `.atif.jsonl`, 16 KiB inline preview + SHA-256 blob refs) |
| [`majiayu000/agent-sessions`](https://github.com/majiayu000/agent-sessions) | MIT | Optional external bridge target & truncated JSONL tail handling inspiration |
| [`x0c/seshkit`](https://github.com/x0c/seshkit) | MIT | Optional external bridge target |
| [`grapeot/ai_session_export`](https://github.com/grapeot/ai_session_export) | MIT | Optional external bridge target |
| [`sybil-solutions/skill-distill`](https://github.com/sybil-solutions/skill-distill) | MIT | Conceptual inspiration for reusable `SKILL.md` extraction |

## Optional External Compliance Scanners (Not Bundled)

Wheelbarrow checks `PATH` non-blockingly for these optional OSI-permissive tools and recommends them for deep audits:

| Tool | License | Role |
| :--- | :--- | :--- |
| [`gitleaks`](https://github.com/gitleaks/gitleaks) | MIT | Deep secret scanning |
| [`ScanCode Toolkit`](https://github.com/aboutcode-org/scancode-toolkit) | Apache-2.0 | Comprehensive repository license & copyright scanning |
| [`licensee`](https://github.com/licensee/licensee) | MIT | License text matching |
| [`Microsoft Presidio`](https://github.com/microsoft/presidio) | MIT | Optional enterprise NER PII redaction (Python/Docker) |
| [`@redactpii/node`](https://github.com/wrannaman/redactpii-node) | MIT | Node.js PII redaction reference |

> Note: Projects carrying non-OSI restrictive riders (such as `coding_agent_session_search` / CASS) are **not** included, vendored, or bridged by this repository, and are blocked automatically by `scripts/check-licenses.ts`.

## Non-Affiliation Notice

`wheelbarrow` (`wheelbarrowforall`, 小推车) is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Google (Antigravity / Gemini), OpenAI (Codex CLI), Anthropic (Claude Code), DeepSeek (DeepSeek Harness / DSH), OpenCode, or Cursor.

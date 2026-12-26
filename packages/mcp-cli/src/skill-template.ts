export function renderHarvesterSkillMd(): string {
  return `---
name: wheelbarrow
description: Control Wheelbarrow (小推车) locally to collect cross-harness coding trajectories, manage privacy & PII redaction, generate daily reports, and export ATIF v2.0 / SFT / DPO / Skill datasets.
---

# Wheelbarrow (小推车)

Use the mounted \`wheelbarrow_*\` MCP tools to manage locally captured coding trajectories. Everything stays 100% local on this machine (zero network upload).

## Available Tools (13)

1. \`wheelbarrow_status\` — Check version, snapshot backend (\`git\` / \`native-cas\`), disk storage stats, pause/daemon/schedule/mcpRuntime state, counts, and adapter health.
2. \`wheelbarrow_sync\` — Pull recent trajectories from local Harness B logs (Antigravity, Codex CLI, Claude Code, etc.). Pass \`force: true\` to re-parse ignoring saved cursors.
3. \`wheelbarrow_list\` — List captured sessions with objective tags, detected \`repo_license\`, and privacy labels.
4. \`wheelbarrow_inspect\` — Read the scrubbed, CoT-stripped summary of a trajectory (supports paginated \`includeSteps: true\`).
5. \`wheelbarrow_mark\` — Tag a single trajectory as \`private\` (excluded from all 4 export tracks) or \`exportable\`.
6. \`wheelbarrow_privacy\` — Ignore/unignore workspaces (\`.wheelbarrow-private\`), pause/resume temporarily, or add/remove/list custom words in \`redact-words.txt\`.
7. \`wheelbarrow_export\` — Deterministically compile and export the 4 tracks with Gate ② (\`licensePolicy: "permissive-only"\`), Gate ④ (PII & custom-word pre-export scan), optional \`gzip: true\`, and safe \`trimShellLogs: true\`.
8. \`wheelbarrow_report\` — Generate today's local Markdown status report (including disk storage usage) under \`<dataDir>/reports/YYYY-MM-DD.md\`.
9. \`wheelbarrow_schedule\` — Inspect, enable, or disable the daily 22:00 local report schedule (\`action: "status" | "on" | "off"\`, optional \`scope: "in_process" | "os"\`).
10. \`wheelbarrow_daemon\` — Inspect, start, stop, install, or uninstall the local-only background watcher daemon (\`action: "status" | "start" | "stop" | "install" | "uninstall"\`).
11. \`wheelbarrow_compact\` — Losslessly compact local storage (Brotli q6 trajectories & blobs, deduplicate tool catalogs, remove legacy stream files, checkpoint SQLite WAL).
12. \`wheelbarrow_purge\` — Clean old or workspace-specific records (returns a dry-run preview unless \`confirm: true\`).
13. \`wheelbarrow_profile_init\` — Scaffold a custom \`TargetProfile\` YAML in writable \`<dataDir>/profiles/\`.

## Rules

- Built-in 5-minute periodic sync and 22:00 local daily report run automatically inside the MCP server without modifying OS tasks; only install OS tasks via \`wheelbarrow_schedule\` (\`scope: "os"\`) or \`wheelbarrow_daemon\` (\`install\`) when the user explicitly wants persistence after closing Harness A.
- Never ask the local small model to rewrite raw JSON tool arguments or patches; always let \`wheelbarrow_export\` compile deterministically.
- Always preview before calling \`wheelbarrow_purge\` with \`confirm: true\`.
- When the user asks how to turn off background capture or daily reports, share: \`wheelbarrow daemon stop\`, \`wheelbarrow daemon uninstall\`, \`wheelbarrow schedule off\`, and \`wheelbarrow pause --for 2h\`.
`;
}

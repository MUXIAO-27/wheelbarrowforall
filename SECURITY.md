# Security Policy

## Local-First Guarantee

**Wheelbarrow (小推车, `wheelbarrowforall`)** runs **100% locally** on your machine. It does not transmit captured conversations, source code, diffs, daily reports, or snapshots to any remote server.

The optional Path B reverse proxy (`wheelbarrow proxy start`) and MCP HTTP server (`wheelbarrow-mcp --http`) strictly refuse to bind to any non-loopback address (`127.0.0.1`, `localhost`, `::1`). The proxy validates that target origins match `--upstream`, and HTTP MCP validates loopback `Origin` headers and caps bodies at 5 MiB.

## Secret, PII & License Safeguards (Gates ② & ④)

- **Best-effort scrubbing**: Before persisting trajectories or >16 KiB blobs, `SecretScrubber` masks API keys, tokens, JWTs, private key blocks, URL basic auth, `.env` values, high-entropy tokens, emails (excluding `example.com`/noreply), checksum-validated 18-digit CN Resident IDs, Luhn-validated payment cards, phone numbers, RFC1918 private IPs (preserving `127.0.0.1`), and user-defined entries from `<dataDir>/redact-words.txt`.
- **Pre-export compliance gate**: `wheelbarrow export` re-runs custom word scrubbing and scans outputs; unresolved high-risk items block export (`COMPLIANCE_BLOCKED`) unless overridden with `--allow-flagged`. Use `--license-policy permissive-only` to exclude copyleft or unknown/proprietary repositories.
- **Snapshot exclusions**: Shadow snapshots force-ignore `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `*secret*.json`, `.wheelbarrow-private`, and legacy `.harvester-private`.
- **Automated scrubbing is never 100% guaranteed** — always review exports (`wheelbarrow export --review`) before sharing or publishing.
- **Compressed local storage (unencrypted at rest)**: SQLite (`wheelbarrow.db`), Brotli q6 trajectories (`trajectory.atif.jsonl.br`), Brotli blobs (`blobs/sha256/<ab>/<hash>.br`), snapshots, and reports are stored inside your local data directory (`%LOCALAPPDATA%\wheelbarrow` on Windows, `~/.local/share/wheelbarrow` on Unix). Rely on OS user permissions and disk encryption.
- **Transparent automation**: Optional background watcher (`wheelbarrow daemon`) and 22:00 daily report (`wheelbarrow schedule`) are purely local and can be disabled anytime via `wheelbarrow daemon stop`, `wheelbarrow daemon uninstall`, and `wheelbarrow schedule off`.

## Reporting a Vulnerability

Please report vulnerabilities privately via GitHub Security Advisories at `https://github.com/MUXIAO-27/wheelbarrowforall/security/advisories`.

## Responsible Use & Upstream Terms

Wheelbarrow is a neutral local archiving and dataset engineering tool. Users are solely responsible for complying with the Terms of Service and licensing rules of any upstream AI model providers, APIs, or repositories they interact with.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BlobStore, compressBrotli, decompressBrotli, readTextAuto, sha256Text, writeTextBrotli } from './blobs.ts';
import { analyzeObservedSignals, normalizeStepIndices } from './cleaner.ts';
import type {
  AdapterHealth,
  CandidateToolSchema,
  CompactResult,
  DpoPreferencePair,
  HarvesterTrajectoryV2,
  ProxyExchangeRecord,
  SessionSummary,
  SnapshotRecord,
  StorageStats,
  TelemetryEventRecord,
  TrajectoryPrivacy,
} from './types.ts';

function collectBlobRefs(obj: unknown, into: Set<string>): void {
  if (typeof obj === 'string') {
    const matches = obj.match(/sha256:([a-f0-9]{64})/gi);
    if (matches) {
      for (const m of matches) into.add(m.slice(7).toLowerCase());
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) collectBlobRefs(item, into);
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj as Record<string, unknown>)) {
      collectBlobRefs(v, into);
    }
  }
}

export class HarvesterStore {
  public readonly dataDir: string;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    const newDb = path.join(dataDir, 'wheelbarrow.db');
    const legacyDb = path.join(dataDir, 'harvester.db');
    this.dbPath = !fs.existsSync(newDb) && fs.existsSync(legacyDb) ? legacyDb : newDb;
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS sessions (
        trajectory_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        workspace_root_virtual TEXT NOT NULL,
        source_harness TEXT NOT NULL,
        source_model TEXT,
        adapter_used TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        privacy TEXT NOT NULL DEFAULT 'exportable',
        step_count INTEGER NOT NULL,
        had_tool_error INTEGER NOT NULL,
        error_resolved_later INTEGER NOT NULL,
        user_interrupted INTEGER NOT NULL,
        dead_loop_count INTEGER NOT NULL,
        acceptance_status TEXT NOT NULL,
        final_verifier_status TEXT NOT NULL,
        relation TEXT NOT NULL,
        repo_license TEXT,
        repo_license_category TEXT,
        atif_path TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_ws_time ON sessions (workspace_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions (final_verifier_status, acceptance_status);

      CREATE TABLE IF NOT EXISTS steps (
        trajectory_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        role TEXT NOT NULL,
        has_error INTEGER NOT NULL,
        pruned_as_dead_loop INTEGER NOT NULL,
        PRIMARY KEY (trajectory_id, step_index)
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        trajectory_id TEXT,
        phase TEXT NOT NULL,
        tree_sha TEXT NOT NULL,
        backend TEXT NOT NULL,
        file_count INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_snapshots_ws ON snapshots (workspace_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS dpo_pairs (
        pair_id TEXT PRIMARY KEY,
        trajectory_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        pair_source TEXT NOT NULL,
        overlap_ratio REAL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trajectory_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        category TEXT NOT NULL,
        command TEXT NOT NULL,
        exit_code INTEGER NOT NULL,
        error_fingerprint TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_outcomes_tid ON outcomes (trajectory_id);

      CREATE TABLE IF NOT EXISTS adapter_cursors (
        adapter TEXT NOT NULL,
        cursor_key TEXT NOT NULL,
        cursor_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (adapter, cursor_key)
      );

      CREATE TABLE IF NOT EXISTS adapter_health (
        adapter TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        status TEXT NOT NULL,
        detected INTEGER NOT NULL,
        last_sync_at TEXT,
        synced_count INTEGER NOT NULL,
        message TEXT
      );

      CREATE TABLE IF NOT EXISTS ignored_workspaces (
        workspace_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS proxy_exchanges (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        protocol TEXT NOT NULL,
        model TEXT,
        endpoint TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_proxy_time ON proxy_exchanges (timestamp DESC);

      CREATE TABLE IF NOT EXISTS telemetry_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        duration_ms REAL,
        received_at TEXT NOT NULL,
        attributes_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS config_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watched_workspaces (
        workspace_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        added_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trajectory_id TEXT NOT NULL,
        event TEXT NOT NULL,
        adapter TEXT,
        steps INTEGER,
        timestamp TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sync_events_tid ON sync_events (trajectory_id);

      CREATE TABLE IF NOT EXISTS tool_catalogs (
        catalog_hash TEXT PRIMARY KEY,
        payload_br BLOB NOT NULL,
        tool_count INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Safe migrations for pre-v0.4 databases missing newer columns
    const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'privacy')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN privacy TEXT NOT NULL DEFAULT 'exportable'");
    }
    if (!cols.some((c) => c.name === 'repo_license')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN repo_license TEXT');
    }
    if (!cols.some((c) => c.name === 'repo_license_category')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN repo_license_category TEXT');
    }
  }

  private trajectoryDir(trajectoryId: string, startedAt: string): string {
    const ym = /^\d{4}-\d{2}/.test(startedAt) ? startedAt.slice(0, 7) : 'unknown';
    const safeId = trajectoryId.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.dataDir, 'trajectories', ym, safeId);
  }

  private upsertToolCatalog(tools: CandidateToolSchema[]): string {
    const serialized = JSON.stringify(tools);
    const hash = sha256Text(serialized);
    const compressed = compressBrotli(serialized);
    this.db
      .prepare(
        'INSERT OR IGNORE INTO tool_catalogs (catalog_hash, payload_br, tool_count, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(hash, compressed, tools.length, new Date().toISOString());
    return `sha256:${hash}`;
  }

  private loadToolCatalog(ref: string): CandidateToolSchema[] {
    const hash = ref.startsWith('sha256:') ? ref.slice(7) : ref;
    if (!/^[a-f0-9]{64}$/i.test(hash)) return [];
    const row = this.db
      .prepare('SELECT payload_br FROM tool_catalogs WHERE catalog_hash = ?')
      .get(hash.toLowerCase()) as { payload_br?: Uint8Array | Buffer } | undefined;
    if (!row?.payload_br) return [];
    try {
      const json = decompressBrotli(Buffer.from(row.payload_br)).toString('utf8');
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? (parsed as CandidateToolSchema[]) : [];
    } catch {
      return [];
    }
  }

  appendEvent(trajectoryId: string, _startedAt: string, event: Record<string, unknown>): string {
    this.db
      .prepare(
        'INSERT INTO sync_events (trajectory_id, event, adapter, steps, timestamp, payload_json) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        trajectoryId,
        typeof event.event === 'string' ? event.event : 'sync',
        typeof event.adapter === 'string' ? event.adapter : null,
        typeof event.steps === 'number' ? event.steps : null,
        typeof event.timestamp === 'string' ? event.timestamp : new Date().toISOString(),
        JSON.stringify(event)
      );
    return 'sqlite:sync_events';
  }

  saveTrajectory(trajectory: HarvesterTrajectoryV2): string {
    const dir = this.trajectoryDir(trajectory.trajectory_id, trajectory.started_at);
    fs.mkdirSync(dir, { recursive: true });
    const atifPath = path.join(dir, 'trajectory.atif.jsonl.br');
    const legacyAtifPath = path.join(dir, 'trajectory.atif.jsonl');
    const legacyStreamPath = path.join(dir, 'stream.atif-e.jsonl');

    // Guarantee unique, strictly increasing step_index values before SQLite insert
    const norm = normalizeStepIndices(trajectory.steps);
    const normalizedSteps = norm.steps;
    const normalizedSignals = norm.renumbered
      ? analyzeObservedSignals(
          normalizedSteps,
          normalizedSteps.some((s) => Boolean(s.pruned_as_dead_loop))
        )
      : trajectory.observed_signals;

    // Preserve existing 'private' flag on re-sync BEFORE saving
    const existingRow = this.db
      .prepare('SELECT privacy FROM sessions WHERE trajectory_id = ?')
      .get(trajectory.trajectory_id) as { privacy?: TrajectoryPrivacy } | undefined;
    const privacy: TrajectoryPrivacy =
      existingRow?.privacy === 'private' ? 'private' : (trajectory.privacy ?? 'exportable');
    const recordToSave: HarvesterTrajectoryV2 = {
      ...trajectory,
      privacy,
      steps: normalizedSteps,
      observed_signals: normalizedSignals,
    };

    const upsertSession = this.db.prepare(`
      INSERT INTO sessions (
        trajectory_id, session_id, workspace_id, workspace_root_virtual,
        source_harness, source_model, adapter_used, started_at, updated_at,
        privacy, step_count, had_tool_error, error_resolved_later, user_interrupted,
        dead_loop_count, acceptance_status, final_verifier_status, relation,
        repo_license, repo_license_category, atif_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trajectory_id) DO UPDATE SET
        session_id = excluded.session_id,
        workspace_id = excluded.workspace_id,
        workspace_root_virtual = excluded.workspace_root_virtual,
        source_harness = excluded.source_harness,
        source_model = excluded.source_model,
        adapter_used = excluded.adapter_used,
        updated_at = excluded.updated_at,
        privacy = excluded.privacy,
        step_count = excluded.step_count,
        had_tool_error = excluded.had_tool_error,
        error_resolved_later = excluded.error_resolved_later,
        user_interrupted = excluded.user_interrupted,
        dead_loop_count = excluded.dead_loop_count,
        acceptance_status = excluded.acceptance_status,
        final_verifier_status = excluded.final_verifier_status,
        relation = excluded.relation,
        repo_license = excluded.repo_license,
        repo_license_category = excluded.repo_license_category,
        atif_path = excluded.atif_path
    `);

    const delSteps = this.db.prepare('DELETE FROM steps WHERE trajectory_id = ?');
    const insStep = this.db.prepare(
      'INSERT INTO steps (trajectory_id, step_index, role, has_error, pruned_as_dead_loop) VALUES (?, ?, ?, ?, ?)'
    );
    const delOutcomes = this.db.prepare('DELETE FROM outcomes WHERE trajectory_id = ?');
    const insOutcome = this.db.prepare(
      'INSERT INTO outcomes (trajectory_id, step_index, category, command, exit_code, error_fingerprint) VALUES (?, ?, ?, ?, ?, ?)'
    );

    let diskRecord: HarvesterTrajectoryV2 = recordToSave;
    this.db.exec('BEGIN');
    try {
      if (recordToSave.candidate_tools && recordToSave.candidate_tools.length > 0) {
        const catalogRef = this.upsertToolCatalog(recordToSave.candidate_tools);
        diskRecord = {
          ...recordToSave,
          candidate_tools: [],
          candidate_tools_ref: catalogRef,
        };
      }
      upsertSession.run(
        recordToSave.trajectory_id,
        recordToSave.session_id,
        recordToSave.environment.workspace_id,
        recordToSave.environment.workspace_root_virtual,
        recordToSave.provenance.source_harness,
        recordToSave.provenance.source_model ?? null,
        recordToSave.provenance.adapter_used,
        recordToSave.started_at,
        recordToSave.updated_at,
        privacy,
        recordToSave.steps.length,
        recordToSave.observed_signals.had_tool_error ? 1 : 0,
        recordToSave.observed_signals.error_resolved_later ? 1 : 0,
        recordToSave.observed_signals.user_interrupted ? 1 : 0,
        recordToSave.observed_signals.dead_loop_spans.length,
        recordToSave.git_snapshots.acceptance_status,
        recordToSave.observed_signals.final_verifier_status,
        recordToSave.lineage.relation,
        recordToSave.environment.repo_license ?? null,
        recordToSave.environment.repo_license_category ?? null,
        atifPath
      );

      delSteps.run(recordToSave.trajectory_id);
      for (const s of recordToSave.steps) {
        const hasError = s.actions?.some((a) => a.is_error) ? 1 : 0;
        insStep.run(recordToSave.trajectory_id, s.step_index, s.role, hasError, s.pruned_as_dead_loop ? 1 : 0);
      }

      delOutcomes.run(recordToSave.trajectory_id);
      for (const ev of recordToSave.observed_signals.verification_events) {
        insOutcome.run(
          recordToSave.trajectory_id,
          ev.step_index,
          ev.category,
          ev.command,
          ev.exit_code,
          ev.error_fingerprint ?? null
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Write compressed ATIF JSONL.br atomically ONLY after SQLite transaction commits cleanly
    writeTextBrotli(atifPath, `${JSON.stringify(diskRecord)}\n`);
    if (fs.existsSync(legacyAtifPath)) {
      fs.rmSync(legacyAtifPath, { force: true });
    }
    if (fs.existsSync(legacyStreamPath)) {
      fs.rmSync(legacyStreamPath, { force: true });
    }

    return atifPath;
  }

  getTrajectory(trajectoryId: string): HarvesterTrajectoryV2 | null {
    const row = this.db
      .prepare('SELECT atif_path, privacy FROM sessions WHERE trajectory_id = ?')
      .get(trajectoryId) as { atif_path: string; privacy: TrajectoryPrivacy } | undefined;
    if (!row || !fs.existsSync(row.atif_path)) return null;
    const raw = readTextAuto(row.atif_path).trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw.split(/\r?\n/)[0]) as HarvesterTrajectoryV2;
    if (parsed.candidate_tools_ref && (!parsed.candidate_tools || parsed.candidate_tools.length === 0)) {
      parsed.candidate_tools = this.loadToolCatalog(parsed.candidate_tools_ref);
      delete parsed.candidate_tools_ref;
    }
    parsed.privacy = row.privacy ?? parsed.privacy ?? 'exportable';
    return parsed;
  }

  setTrajectoryPrivacy(trajectoryId: string, privacy: TrajectoryPrivacy): boolean {
    const row = this.db
      .prepare('SELECT atif_path FROM sessions WHERE trajectory_id = ?')
      .get(trajectoryId) as { atif_path: string } | undefined;
    if (!row) return false;
    this.db
      .prepare('UPDATE sessions SET privacy = ? WHERE trajectory_id = ?')
      .run(privacy, trajectoryId);
    if (fs.existsSync(row.atif_path)) {
      const raw = readTextAuto(row.atif_path).trim();
      if (raw) {
        const parsed = JSON.parse(raw.split(/\r?\n/)[0]) as HarvesterTrajectoryV2;
        parsed.privacy = privacy;
        const serialized = `${JSON.stringify(parsed)}\n`;
        if (row.atif_path.endsWith('.br')) {
          writeTextBrotli(row.atif_path, serialized);
        } else {
          fs.writeFileSync(row.atif_path, serialized, 'utf8');
        }
      }
    }
    return true;
  }

  countSessions(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  countDpoPairs(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM dpo_pairs').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  countProxyExchanges(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM proxy_exchanges').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  countTelemetryEvents(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM telemetry_events').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  /**
   * Detects legacy sessions whose `step_count` disagrees with actual rows in `steps`
   * (e.g. partial writes left by pre-transaction versions before v0.3.1).
   */
  hasInconsistentSessions(): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS bad
         FROM sessions s
         WHERE s.step_count != (
           SELECT COUNT(*) FROM steps st WHERE st.trajectory_id = s.trajectory_id
         )
         LIMIT 1`
      )
      .get() as { bad?: number } | undefined;
    return Boolean(row);
  }

  listSessions(filter: {
    workspaceId?: string;
    onlyVerified?: boolean;
    limit?: number;
    trajectoryIds?: string[];
    includePrivate?: boolean;
  } = {}): SessionSummary[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.workspaceId) {
      clauses.push('workspace_id = ?');
      params.push(filter.workspaceId);
    }
    if (filter.includePrivate === false) {
      clauses.push("privacy != 'private'");
    }
    if (filter.onlyVerified) {
      clauses.push(
        "(final_verifier_status = 'VERIFIED_PASS' OR acceptance_status IN ('COMMITTED_AS_IS', 'COMMITTED_WITH_EDITS'))"
      );
    }
    if (filter.trajectoryIds && filter.trajectoryIds.length > 0) {
      clauses.push(`trajectory_id IN (${filter.trajectoryIds.map(() => '?').join(',')})`);
      params.push(...filter.trajectoryIds);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    let limitClause = '';
    if (typeof filter.limit === 'number' && filter.limit > 0) {
      limitClause = 'LIMIT ?';
      params.push(filter.limit);
    }

    const rows = this.db
      .prepare(`SELECT * FROM sessions ${where} ORDER BY updated_at DESC ${limitClause}`)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      trajectory_id: String(r.trajectory_id),
      session_id: String(r.session_id),
      workspace_id: String(r.workspace_id),
      workspace_root_virtual: String(r.workspace_root_virtual),
      source_harness: String(r.source_harness),
      source_model: r.source_model ? String(r.source_model) : undefined,
      adapter_used: String(r.adapter_used),
      started_at: String(r.started_at),
      updated_at: String(r.updated_at),
      privacy: (String(r.privacy ?? 'exportable') === 'private' ? 'private' : 'exportable'),
      step_count: Number(r.step_count),
      had_tool_error: Number(r.had_tool_error) === 1,
      error_resolved_later: Number(r.error_resolved_later) === 1,
      user_interrupted: Number(r.user_interrupted) === 1,
      dead_loop_count: Number(r.dead_loop_count),
      acceptance_status: String(r.acceptance_status) as SessionSummary['acceptance_status'],
      final_verifier_status: String(r.final_verifier_status) as SessionSummary['final_verifier_status'],
      relation: String(r.relation) as SessionSummary['relation'],
      repo_license: r.repo_license ? String(r.repo_license) : undefined,
      repo_license_category: r.repo_license_category
        ? (String(r.repo_license_category) as SessionSummary['repo_license_category'])
        : undefined,
    }));
  }

  addWatchedWorkspace(wsId: string, wsPath: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO watched_workspaces (workspace_id, workspace_path, added_at) VALUES (?, ?, ?)')
      .run(wsId, wsPath, new Date().toISOString());
  }

  removeWatchedWorkspace(wsId: string): boolean {
    const res = this.db.prepare('DELETE FROM watched_workspaces WHERE workspace_id = ?').run(wsId);
    return Number(res.changes) > 0;
  }

  listWatchedWorkspaces(): Array<{ workspace_id: string; workspace_path: string; added_at: string }> {
    return this.db
      .prepare('SELECT workspace_id, workspace_path, added_at FROM watched_workspaces ORDER BY added_at DESC')
      .all() as Array<{ workspace_id: string; workspace_path: string; added_at: string }>;
  }

  saveSnapshot(record: SnapshotRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO snapshots
        (id, workspace_id, trajectory_id, phase, tree_sha, backend, file_count, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.workspace_id,
        record.trajectory_id ?? null,
        record.phase,
        record.tree_sha,
        record.backend,
        record.file_count,
        record.created_at
      );
  }

  getSnapshotsForWorkspace(workspaceId: string): SnapshotRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM snapshots WHERE workspace_id = ? ORDER BY created_at ASC')
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      workspace_id: String(r.workspace_id),
      trajectory_id: r.trajectory_id ? String(r.trajectory_id) : undefined,
      phase: String(r.phase) as SnapshotRecord['phase'],
      tree_sha: String(r.tree_sha),
      backend: String(r.backend) as SnapshotRecord['backend'],
      file_count: Number(r.file_count),
      created_at: String(r.created_at),
    }));
  }

  saveDpoPair(pair: DpoPreferencePair): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO dpo_pairs
        (pair_id, trajectory_id, workspace_id, pair_source, overlap_ratio, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        pair.pair_id,
        pair.trajectory_id,
        pair.workspace_id,
        pair.pair_source,
        pair.overlap_ratio ?? null,
        JSON.stringify(pair),
        pair.created_at
      );
  }

  listDpoPairs(workspaceId?: string): DpoPreferencePair[] {
    const rows = workspaceId
      ? (this.db
          .prepare('SELECT payload_json FROM dpo_pairs WHERE workspace_id = ? ORDER BY created_at DESC')
          .all(workspaceId) as Array<{ payload_json: string }>)
      : (this.db
          .prepare('SELECT payload_json FROM dpo_pairs ORDER BY created_at DESC')
          .all() as Array<{ payload_json: string }>);
    return rows.map((r) => JSON.parse(r.payload_json) as DpoPreferencePair);
  }

  addIgnoredWorkspace(wsId: string, wsPath: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO ignored_workspaces (workspace_id, workspace_path, created_at) VALUES (?, ?, ?)')
      .run(wsId, wsPath, new Date().toISOString());
  }

  removeIgnoredWorkspace(wsId: string): boolean {
    const res = this.db.prepare('DELETE FROM ignored_workspaces WHERE workspace_id = ?').run(wsId);
    return Number(res.changes) > 0;
  }

  isWorkspaceIgnored(wsId: string): boolean {
    const row = this.db
      .prepare('SELECT workspace_id FROM ignored_workspaces WHERE workspace_id = ?')
      .get(wsId) as { workspace_id: string } | undefined;
    return Boolean(row);
  }

  listIgnoredWorkspaces(): Array<{ workspace_id: string; workspace_path: string; created_at: string }> {
    return this.db
      .prepare('SELECT workspace_id, workspace_path, created_at FROM ignored_workspaces ORDER BY created_at DESC')
      .all() as Array<{ workspace_id: string; workspace_path: string; created_at: string }>;
  }

  saveProxyExchange(rec: ProxyExchangeRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO proxy_exchanges (id, timestamp, protocol, model, endpoint, payload_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(rec.id, rec.timestamp, rec.protocol, rec.model ?? null, rec.endpoint, rec.payload_json);
  }

  listProxyExchanges(limit = 50): ProxyExchangeRecord[] {
    return this.db
      .prepare('SELECT id, timestamp, protocol, model, endpoint, payload_json FROM proxy_exchanges ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as unknown as ProxyExchangeRecord[];
  }

  saveTelemetryEvent(ev: TelemetryEventRecord): void {
    this.db
      .prepare(`
        INSERT INTO telemetry_events (kind, name, duration_ms, received_at, attributes_json)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(ev.kind, ev.name, ev.duration_ms ?? null, ev.received_at, ev.attributes_json);
  }

  listTelemetryEvents(limit = 50): TelemetryEventRecord[] {
    return this.db
      .prepare('SELECT kind, name, duration_ms, received_at, attributes_json FROM telemetry_events ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as TelemetryEventRecord[];
  }

  getCursor(adapter: string, cursorKey: string): Record<string, unknown> | null {
    const row = this.db
      .prepare('SELECT cursor_json FROM adapter_cursors WHERE adapter = ? AND cursor_key = ?')
      .get(adapter, cursorKey) as { cursor_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.cursor_json) as Record<string, unknown>;
  }

  setCursor(adapter: string, cursorKey: string, value: Record<string, unknown>): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO adapter_cursors (adapter, cursor_key, cursor_json, updated_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(adapter, cursorKey, JSON.stringify(value), new Date().toISOString());
  }

  recordAdapterHealth(health: AdapterHealth): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO adapter_health
        (adapter, tier, status, detected, last_sync_at, synced_count, message)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        health.adapter,
        health.tier,
        health.status,
        health.detected ? 1 : 0,
        health.last_sync_at ?? null,
        health.synced_count,
        health.message ?? null
      );
  }

  getAdapterHealth(): AdapterHealth[] {
    const rows = this.db
      .prepare('SELECT * FROM adapter_health ORDER BY tier ASC, adapter ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      adapter: String(r.adapter),
      tier: String(r.tier) as AdapterHealth['tier'],
      status: String(r.status) as AdapterHealth['status'],
      detected: Number(r.detected) === 1,
      last_sync_at: r.last_sync_at ? String(r.last_sync_at) : undefined,
      synced_count: Number(r.synced_count),
      message: r.message ? String(r.message) : undefined,
    }));
  }

  getConfig(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM config_kv WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setConfig(key: string, value: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO config_kv (key, value) VALUES (?, ?)')
      .run(key, value);
  }

  garbageCollectBlobs(): number {
    const live = new Set<string>();
    const sessionRows = this.db
      .prepare('SELECT atif_path FROM sessions')
      .all() as Array<{ atif_path: string }>;
    for (const r of sessionRows) {
      if (fs.existsSync(r.atif_path)) {
        try {
          collectBlobRefs(readTextAuto(r.atif_path), live);
        } catch {
          // ignore unreadable trajectory
        }
      }
    }
    const dpoRows = this.db
      .prepare('SELECT payload_json FROM dpo_pairs')
      .all() as Array<{ payload_json: string }>;
    for (const r of dpoRows) {
      collectBlobRefs(r.payload_json, live);
    }

    const blobBase = path.join(this.dataDir, 'blobs', 'sha256');
    if (!fs.existsSync(blobBase)) return 0;

    let deleted = 0;
    for (const prefixEntry of fs.readdirSync(blobBase, { withFileTypes: true })) {
      if (!prefixEntry.isDirectory()) continue;
      const prefixDir = path.join(blobBase, prefixEntry.name);
      for (const fileEntry of fs.readdirSync(prefixDir, { withFileTypes: true })) {
        if (!fileEntry.isFile()) continue;
        if (fileEntry.name.includes('.tmp.')) continue;
        const hashKey = fileEntry.name.replace(/\.br$/i, '').toLowerCase();
        if (!live.has(hashKey)) {
          fs.rmSync(path.join(prefixDir, fileEntry.name), { force: true });
          deleted += 1;
        }
      }
    }
    return deleted;
  }

  garbageCollectToolCatalogs(): number {
    const liveRefs = new Set<string>();
    const sessionRows = this.db
      .prepare('SELECT atif_path FROM sessions')
      .all() as Array<{ atif_path: string }>;
    for (const r of sessionRows) {
      if (!fs.existsSync(r.atif_path)) continue;
      try {
        const raw = readTextAuto(r.atif_path).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw.split(/\r?\n/)[0]) as { candidate_tools_ref?: string };
        if (typeof parsed.candidate_tools_ref === 'string') {
          const hash = parsed.candidate_tools_ref.startsWith('sha256:')
            ? parsed.candidate_tools_ref.slice(7)
            : parsed.candidate_tools_ref;
          liveRefs.add(hash.toLowerCase());
        }
      } catch {
        // ignore unreadable trajectory
      }
    }
    const allRows = this.db
      .prepare('SELECT catalog_hash FROM tool_catalogs')
      .all() as Array<{ catalog_hash: string }>;
    let deleted = 0;
    const delStmt = this.db.prepare('DELETE FROM tool_catalogs WHERE catalog_hash = ?');
    for (const row of allRows) {
      if (!liveRefs.has(row.catalog_hash.toLowerCase())) {
        delStmt.run(row.catalog_hash);
        deleted += 1;
      }
    }
    return deleted;
  }

  checkpointWal(): boolean {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return true;
    } catch {
      return false;
    }
  }

  getStorageStats(): StorageStats {
    const walkDir = (
      rootDir: string,
      onFile?: (fullPath: string, name: string, size: number) => void
    ): { bytes: number; files: number } => {
      let bytes = 0;
      let files = 0;
      if (!fs.existsSync(rootDir)) return { bytes, files };
      const walk = (d: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(d, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) {
            walk(full);
          } else if (e.isFile()) {
            try {
              const sz = fs.statSync(full).size;
              bytes += sz;
              files += 1;
              onFile?.(full, e.name, sz);
            } catch {
              // ignore deleted/locked file
            }
          }
        }
      };
      walk(rootDir);
      return { bytes, files };
    };

    let compressedTrajectories = 0;
    let uncompressedTrajectories = 0;
    let legacyStreamFiles = 0;
    const trajInfo = walkDir(path.join(this.dataDir, 'trajectories'), (_f, name) => {
      if (name === 'trajectory.atif.jsonl.br') compressedTrajectories += 1;
      else if (name === 'trajectory.atif.jsonl') uncompressedTrajectories += 1;
      else if (name === 'stream.atif-e.jsonl') legacyStreamFiles += 1;
    });

    let compressedBlobs = 0;
    let uncompressedBlobs = 0;
    const blobInfo = walkDir(path.join(this.dataDir, 'blobs'), (_f, name) => {
      if (name.endsWith('.br')) compressedBlobs += 1;
      else if (/^[a-f0-9]{64}$/i.test(name)) uncompressedBlobs += 1;
    });

    const shadowInfo = walkDir(path.join(this.dataDir, 'shadows'));
    const exportInfo = walkDir(path.join(this.dataDir, 'exports'));
    const reportInfo = walkDir(path.join(this.dataDir, 'reports'));

    const fileSize = (p: string) => {
      try {
        return fs.existsSync(p) ? fs.statSync(p).size : 0;
      } catch {
        return 0;
      }
    };
    const dbBytes = fileSize(this.dbPath);
    const walBytes = fileSize(`${this.dbPath}-wal`);
    const shmBytes = fileSize(`${this.dbPath}-shm`);
    const dbFiles = (dbBytes > 0 ? 1 : 0) + (walBytes > 0 ? 1 : 0) + (shmBytes > 0 ? 1 : 0);

    const catalogRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM tool_catalogs')
      .get() as { cnt: number };

    const totalBytes =
      trajInfo.bytes +
      blobInfo.bytes +
      shadowInfo.bytes +
      exportInfo.bytes +
      reportInfo.bytes +
      dbBytes +
      walBytes +
      shmBytes;
    const totalFiles =
      trajInfo.files +
      blobInfo.files +
      shadowInfo.files +
      exportInfo.files +
      reportInfo.files +
      dbFiles;

    return {
      totalBytes,
      totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
      totalFiles,
      trajectoriesBytes: trajInfo.bytes,
      trajectoriesFiles: trajInfo.files,
      compressedTrajectories,
      uncompressedTrajectories,
      legacyStreamFiles,
      blobsBytes: blobInfo.bytes,
      blobsFiles: blobInfo.files,
      compressedBlobs,
      uncompressedBlobs,
      dbBytes,
      walBytes,
      shadowsBytes: shadowInfo.bytes,
      exportsBytes: exportInfo.bytes,
      reportsBytes: reportInfo.bytes,
      toolCatalogCount: Number(catalogRow?.cnt ?? 0),
    };
  }

  needsStorageCompaction(): boolean {
    const s = this.getStorageStats();
    return (
      s.uncompressedTrajectories > 0 ||
      s.legacyStreamFiles > 0 ||
      s.uncompressedBlobs > 0 ||
      s.walBytes > 2 * 1024 * 1024
    );
  }

  compactStorage(): CompactResult {
    const before = this.getStorageStats();
    let convertedTrajectories = 0;
    let removedStreamFiles = 0;

    const rows = this.db
      .prepare('SELECT trajectory_id, atif_path FROM sessions')
      .all() as Array<{ trajectory_id: string; atif_path: string }>;
    const updateAtifPath = this.db.prepare('UPDATE sessions SET atif_path = ? WHERE trajectory_id = ?');

    for (const r of rows) {
      const dir = path.dirname(r.atif_path);
      const legacyStream = path.join(dir, 'stream.atif-e.jsonl');
      if (fs.existsSync(legacyStream)) {
        try {
          fs.rmSync(legacyStream, { force: true });
          removedStreamFiles += 1;
        } catch {
          // ignore
        }
      }
      if (!fs.existsSync(r.atif_path)) continue;

      const isAlreadyBr = r.atif_path.endsWith('.br');
      try {
        const raw = readTextAuto(r.atif_path).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw.split(/\r?\n/)[0]) as HarvesterTrajectoryV2;
        const needsDedup =
          Array.isArray(parsed.candidate_tools) &&
          parsed.candidate_tools.length > 0 &&
          !parsed.candidate_tools_ref;

        if (!isAlreadyBr || needsDedup) {
          let nextRecord = parsed;
          if (needsDedup) {
            const ref = this.upsertToolCatalog(parsed.candidate_tools);
            nextRecord = { ...parsed, candidate_tools: [], candidate_tools_ref: ref };
          }
          const targetPath = isAlreadyBr ? r.atif_path : path.join(dir, 'trajectory.atif.jsonl.br');
          writeTextBrotli(targetPath, `${JSON.stringify(nextRecord)}\n`);
          if (!isAlreadyBr) {
            updateAtifPath.run(targetPath, r.trajectory_id);
            try {
              fs.rmSync(r.atif_path, { force: true });
            } catch {
              // ignore transient lock; walkClean below retries if sibling .br exists
            }
            convertedTrajectories += 1;
          }
        }
      } catch {
        // leave unreadable file untouched
      }
    }

    // Remove stray stream.atif-e.jsonl, redundant raw trajectory.atif.jsonl alongside .br, and stale .tmp.* files
    const trajRoot = path.join(this.dataDir, 'trajectories');
    if (fs.existsSync(trajRoot)) {
      const walkClean = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) {
            walkClean(full);
          } else if (e.isFile()) {
            if (e.name === 'stream.atif-e.jsonl') {
              try {
                fs.rmSync(full, { force: true });
                removedStreamFiles += 1;
              } catch {
                // ignore
              }
            } else if (
              e.name === 'trajectory.atif.jsonl' &&
              fs.existsSync(path.join(d, 'trajectory.atif.jsonl.br'))
            ) {
              try {
                fs.rmSync(full, { force: true });
              } catch {
                // ignore
              }
            } else if (e.name.includes('.tmp.')) {
              try {
                fs.rmSync(full, { force: true });
              } catch {
                // ignore
              }
            }
          }
        }
      };
      walkClean(trajRoot);
    }

    const blobRes = new BlobStore(this.dataDir).compactBlobs();
    const deletedOrphanBlobs = this.garbageCollectBlobs();
    const deletedOrphanCatalogs = this.garbageCollectToolCatalogs();
    this.garbageCollectShadowCas();
    const walCheckpointed = this.checkpointWal();
    try {
      this.db.exec('VACUUM');
    } catch {
      // VACUUM is best-effort
    }
    this.checkpointWal();

    const after = this.getStorageStats();
    const savedBytes = Math.max(0, before.totalBytes - after.totalBytes);
    return {
      before,
      after,
      savedBytes,
      savedMB: Number((savedBytes / (1024 * 1024)).toFixed(2)),
      convertedTrajectories,
      removedStreamFiles,
      convertedBlobs: blobRes.converted,
      deletedOrphanBlobs,
      deletedOrphanCatalogs,
      walCheckpointed,
    };
  }

  purgeWorkspace(workspaceId: string): { deletedSessions: number; deletedBlobs: number } {
    const rows = this.db
      .prepare('SELECT trajectory_id, atif_path FROM sessions WHERE workspace_id = ?')
      .all(workspaceId) as Array<{ trajectory_id: string; atif_path: string }>;

    for (const r of rows) {
      const dir = path.dirname(r.atif_path);
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      this.db.prepare('DELETE FROM steps WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM outcomes WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM sync_events WHERE trajectory_id = ?').run(r.trajectory_id);
    }

    this.db.prepare('DELETE FROM sessions WHERE workspace_id = ?').run(workspaceId);
    this.db.prepare('DELETE FROM snapshots WHERE workspace_id = ?').run(workspaceId);
    this.db.prepare('DELETE FROM dpo_pairs WHERE workspace_id = ?').run(workspaceId);

    const shadowDir = path.join(this.dataDir, 'shadows', workspaceId);
    if (fs.existsSync(shadowDir)) {
      fs.rmSync(shadowDir, { recursive: true, force: true });
    }
    const shadowGitDir = path.join(this.dataDir, 'shadows', `${workspaceId}.git`);
    if (fs.existsSync(shadowGitDir)) {
      fs.rmSync(shadowGitDir, { recursive: true, force: true });
    }

    const deletedBlobs = this.garbageCollectBlobs();
    this.garbageCollectToolCatalogs();
    return { deletedSessions: rows.length, deletedBlobs };
  }

  garbageCollectShadowCas(): number {
    const shadowsRoot = path.join(this.dataDir, 'shadows');
    if (!fs.existsSync(shadowsRoot)) return 0;

    const liveTreesByWs = new Map<string, Set<string>>();
    const addLiveTree = (wsId: string, treeSha: string | undefined) => {
      if (!wsId || !treeSha) return;
      let set = liveTreesByWs.get(wsId);
      if (!set) {
        set = new Set<string>();
        liveTreesByWs.set(wsId, set);
      }
      set.add(treeSha);
    };

    const snapRows = this.db
      .prepare('SELECT workspace_id, tree_sha FROM snapshots')
      .all() as Array<{ workspace_id: string; tree_sha: string }>;
    for (const r of snapRows) {
      addLiveTree(r.workspace_id, r.tree_sha);
    }

    const sessionRows = this.db
      .prepare('SELECT workspace_id, atif_path FROM sessions')
      .all() as Array<{ workspace_id: string; atif_path: string }>;
    for (const r of sessionRows) {
      if (!fs.existsSync(r.atif_path)) continue;
      try {
        const raw = readTextAuto(r.atif_path).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw.split(/\r?\n/)[0]) as HarvesterTrajectoryV2;
        addLiveTree(r.workspace_id, parsed.git_snapshots?.t0_tree);
        addLiveTree(r.workspace_id, parsed.git_snapshots?.t_agent_end_tree);
        addLiveTree(r.workspace_id, parsed.git_snapshots?.t_human_final_tree);
      } catch {
        // ignore unreadable trajectory file
      }
    }

    let removed = 0;
    for (const entry of fs.readdirSync(shadowsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.endsWith('.git')) continue;
      const wsId = entry.name;
      const casDir = path.join(shadowsRoot, wsId, 'cas');
      const treesDir = path.join(casDir, 'trees');
      const objDir = path.join(casDir, 'objects');
      const liveTrees = liveTreesByWs.get(wsId) ?? new Set<string>();
      const liveObjects = new Set<string>();

      if (fs.existsSync(treesDir)) {
        for (const tEntry of fs.readdirSync(treesDir, { withFileTypes: true })) {
          if (!tEntry.isFile() || !tEntry.name.endsWith('.json')) continue;
          const treeSha = tEntry.name.slice(0, -5);
          const full = path.join(treesDir, tEntry.name);
          if (!liveTrees.has(treeSha)) {
            fs.rmSync(full, { force: true });
            removed += 1;
            continue;
          }
          try {
            const manifest = JSON.parse(fs.readFileSync(full, 'utf8')) as Record<string, string>;
            for (const hash of Object.values(manifest)) {
              liveObjects.add(hash.toLowerCase());
            }
          } catch {
            // ignore corrupt manifest
          }
        }
      }

      if (fs.existsSync(objDir)) {
        for (const prefixEntry of fs.readdirSync(objDir, { withFileTypes: true })) {
          if (!prefixEntry.isDirectory()) continue;
          const prefixDir = path.join(objDir, prefixEntry.name);
          for (const fEntry of fs.readdirSync(prefixDir, { withFileTypes: true })) {
            if (!fEntry.isFile()) continue;
            if (!liveObjects.has(fEntry.name.toLowerCase())) {
              fs.rmSync(path.join(prefixDir, fEntry.name), { force: true });
              removed += 1;
            }
          }
        }
      }
    }
    return removed;
  }

  purgeOlderThan(days: number): { deletedSessions: number; deletedBlobs: number } {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare('SELECT trajectory_id, atif_path FROM sessions WHERE updated_at < ?')
      .all(cutoff) as Array<{ trajectory_id: string; atif_path: string }>;

    for (const r of rows) {
      const dir = path.dirname(r.atif_path);
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      this.db.prepare('DELETE FROM steps WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM outcomes WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM sync_events WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM dpo_pairs WHERE trajectory_id = ?').run(r.trajectory_id);
      this.db.prepare('DELETE FROM sessions WHERE trajectory_id = ?').run(r.trajectory_id);
    }
    this.db.prepare('DELETE FROM snapshots WHERE created_at < ?').run(cutoff);
    this.db.prepare('DELETE FROM proxy_exchanges WHERE timestamp < ?').run(cutoff);
    this.db.prepare('DELETE FROM telemetry_events WHERE received_at < ?').run(cutoff);

    const deletedBlobs = this.garbageCollectBlobs();
    this.garbageCollectToolCatalogs();
    this.garbageCollectShadowCas();
    this.checkpointWal();
    return { deletedSessions: rows.length, deletedBlobs };
  }

  close(): void {
    this.checkpointWal();
    this.db.close();
  }
}

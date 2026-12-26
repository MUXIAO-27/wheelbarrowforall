export type PrimitiveOp =
  | 'fs.read'
  | 'fs.write'
  | 'fs.edit'
  | 'fs.search_text'
  | 'fs.glob'
  | 'shell.exec'
  | 'web.search'
  | 'agent.delegate'
  | 'mcp.call';

export type CapturePath = 'A' | 'B' | 'C' | 'DIRECT';
export type PathBMode = 'http_proxy' | 'otel' | 'registry_enrichment' | 'none';
export type AcceptanceStatus =
  | 'COMMITTED_AS_IS'
  | 'COMMITTED_WITH_EDITS'
  | 'REVERTED'
  | 'ABANDONED'
  | 'UNCOMMITTED';

export type VerifierStatus = 'VERIFIED_PASS' | 'VERIFIED_FAIL' | 'UNVERIFIED';
export type TrajectoryPrivacy = 'exportable' | 'private';
export type RepoLicenseCategory =
  | 'permissive'
  | 'weak-copyleft'
  | 'copyleft'
  | 'proprietary_or_unknown';
export type LicensePolicy = 'any' | 'permissive-only';

export interface ComplianceFlag {
  kind: string;
  count: number;
  sample: string;
}

export interface ExportComplianceSummary {
  license_policy: LicensePolicy;
  license_breakdown: Record<string, number>;
  pii_redactions: number;
  custom_word_redactions: number;
  flagged_findings: ComplianceFlag[];
  blocked: boolean;
  optional_external_scanners: string[];
}
export type ControlEventKind =
  | 'PERMISSION_DENIED'
  | 'USER_CANCELED'
  | 'MAX_INVOCATIONS'
  | 'HOOK_TERMINATE'
  | 'OTHER';

export interface WorkspaceRuleRef {
  path: string;
  sha256: string;
  content_preview: string;
  blob_ref?: string;
}

export interface CandidateToolSchema {
  name: string;
  description: string;
  parameters_schema: Record<string, unknown>;
  origin: 'proxy_exact' | 'registry_static' | 'mcp_config' | 'inferred';
}

export interface VerificationEvent {
  step_index: number;
  category: 'test' | 'lint' | 'typecheck' | 'build';
  command: string;
  exit_code: number;
  error_fingerprint?: string;
}

export interface DeadLoopSpan {
  start_step: number;
  end_step: number;
  reason: string;
  pruned: boolean;
}

export interface ObservedSignals {
  final_verifier_status: VerifierStatus;
  had_tool_error: boolean;
  error_resolved_later: boolean;
  user_interrupted: boolean;
  dead_loop_spans: DeadLoopSpan[];
  verification_events: VerificationEvent[];
}

export interface GitSnapshots {
  t0_tree?: string;
  t_agent_end_tree?: string;
  t_human_final_tree?: string;
  agent_diff_blob?: string;
  human_post_edit_diff_blob?: string;
  final_diff_blob?: string;
  overlap_ratio?: number;
  acceptance_status: AcceptanceStatus;
}

export interface HarvesterActionV2 {
  action_id: string;
  tool_name: string;
  primitive_op?: PrimitiveOp;
  arguments: Record<string, unknown>;
  duration_ms?: number;
  observation_preview: string;
  observation_blob_ref?: string;
  /** Transient full observation kept in memory so HarvesterEngine can scrub BEFORE writing blobs. */
  raw_observation?: string;
  exit_code?: number;
  is_error: boolean;
  error_fingerprint?: string;
  shadow_tree_after?: string;
}

export interface HarvesterStepV2 {
  step_index: number;
  timestamp: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  actions?: HarvesterActionV2[];
  compaction?: {
    is_boundary: boolean;
    dropped_step_range?: [number, number];
    summary_sha256?: string;
  };
  control_event?: {
    kind: ControlEventKind;
    raw_reason?: string;
  };
  pruned_as_dead_loop?: boolean;
}

export interface HarvesterTrajectoryV2 {
  schema_version: 'atif-v2.0+harvester-2.1';
  trajectory_id: string;
  session_id: string;
  started_at: string;
  updated_at: string;
  privacy: TrajectoryPrivacy;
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
    capture_paths: CapturePath[];
    path_b_mode: PathBMode;
    strip_cot: true;
  };
  environment: {
    workspace_id: string;
    workspace_root_virtual: string;
    workspace_root_real?: string;
    os: string;
    arch: string;
    shell: string;
    git_branch?: string;
    git_head_sha?: string;
    git_dirty_at_start: boolean;
    runtime_versions: Record<string, string>;
    lockfile_hashes: Record<string, string>;
    repo_license?: string;
    repo_license_category?: RepoLicenseCategory;
  };
  workspace_rules: WorkspaceRuleRef[];
  candidate_tools: CandidateToolSchema[];
  candidate_tools_ref?: string;
  git_snapshots: GitSnapshots;
  observed_signals: ObservedSignals;
  steps: HarvesterStepV2[];
  artifacts?: Array<{ path: string; sha256: string; preview: string }>;
  warnings?: string[];
}

export interface DpoPreferencePair {
  pair_id: string;
  trajectory_id: string;
  workspace_id: string;
  pair_source: 'HUMAN_POST_EDIT' | 'LOOP_VS_CLEAN' | 'USER_INTERRUPTED';
  prompt: Array<Record<string, unknown>>;
  chosen: Array<Record<string, unknown>>;
  rejected: Array<Record<string, unknown>>;
  overlap_ratio?: number;
  evidence_diff_blob?: string;
  created_at: string;
}

export interface SnapshotRecord {
  id: string;
  workspace_id: string;
  trajectory_id?: string;
  phase: 'T0' | 'T_step' | 'T_agent_end' | 'T_human_final';
  tree_sha: string;
  backend: 'git' | 'native-cas';
  file_count: number;
  created_at: string;
}

export interface ProxyExchangeRecord {
  id: string;
  timestamp: string;
  protocol: 'openai' | 'anthropic' | 'openai-responses';
  model?: string;
  endpoint: string;
  payload_json: string;
}

export interface TelemetryEventRecord {
  kind: 'trace' | 'log';
  name: string;
  duration_ms?: number;
  received_at: string;
  attributes_json: string;
}

export interface AdapterHealth {
  adapter: string;
  tier: 'tier1' | 'tier2' | 'bridge';
  status: 'ok' | 'degraded' | 'error' | 'unavailable';
  detected: boolean;
  last_sync_at?: string;
  synced_count: number;
  message?: string;
}

export interface AdapterSyncOptions {
  workspacePath?: string;
  sinceMs?: number;
  dataDir: string;
  isWorkspaceExcluded?: (wsPath: string) => boolean;
  getCursor: (key: string) => Record<string, unknown> | null;
  setCursor: (key: string, value: Record<string, unknown>) => void;
}

export interface AdapterSyncResult {
  trajectories: HarvesterTrajectoryV2[];
  warnings: string[];
  stats: {
    scannedFiles: number;
    emittedTrajectories: number;
    skippedFiles: number;
  };
}

export interface SourceAdapter {
  readonly name: string;
  readonly tier: 'tier1' | 'tier2' | 'bridge';
  detect(): boolean;
  sync(options: AdapterSyncOptions): Promise<AdapterSyncResult>;
}

export interface TargetProfileMapping {
  tool: string;
  strategy?: 'unique_str_replace' | 'direct' | 'unified_diff';
  fallback?: 'shell.exec';
  args?: Record<string, string>;
}

export interface TargetProfile {
  profile_id: string;
  display_name: string;
  target_shell: 'bash' | 'powershell' | 'pwsh' | 'zsh';
  system_prompt_template: string;
  tool_catalog_path?: string;
  tool_catalog: CandidateToolSchema[];
  mcp_name_template: string;
  ignore_tools: string[];
  mappings: Partial<Record<PrimitiveOp, TargetProfileMapping>>;
}

export interface ExportOptions {
  workspaceId?: string;
  trajectoryIds?: string[];
  profileId: string;
  outputDir: string;
  sftFormat?: 'openai' | 'sharegpt';
  onlyVerified?: boolean;
  pruneDeadLoops?: boolean;
  dpoMinOverlap?: number;
  dpoIncludeLoops?: boolean;
  dpoIncludeInterrupts?: boolean;
  formats?: Array<'atif' | 'sft' | 'dpo' | 'skill'>;
  licensePolicy?: LicensePolicy;
  allowFlagged?: boolean;
  customRedactWords?: string[];
  gzip?: boolean;
  trimShellLogs?: boolean;
}

export interface ExportReport {
  batch_id: string;
  output_dir: string;
  profile_id: string;
  sft_format: 'openai' | 'sharegpt';
  files: {
    cleaned_atif?: string;
    sft?: string;
    dpo?: string;
    skills: string[];
    manifest: string;
  };
  counts: {
    input_trajectories: number;
    track0_cleaned_atif: number;
    track1_sft: number;
    track2_dpo: number;
    track3_skills: number;
    skipped_private: number;
    skipped_license_policy: number;
    skipped_unverified: number;
    skipped_roundtrip_mismatch: number;
    pruned_dead_loop_steps: number;
  };
  compliance: ExportComplianceSummary;
  skipped: Array<{ trajectory_id: string; reason: string }>;
}

export interface SessionSummary {
  trajectory_id: string;
  session_id: string;
  workspace_id: string;
  workspace_root_virtual: string;
  source_harness: string;
  source_model?: string;
  adapter_used: string;
  started_at: string;
  updated_at: string;
  privacy: TrajectoryPrivacy;
  step_count: number;
  had_tool_error: boolean;
  error_resolved_later: boolean;
  user_interrupted: boolean;
  dead_loop_count: number;
  acceptance_status: AcceptanceStatus;
  final_verifier_status: VerifierStatus;
  relation: 'root' | 'subagent' | 'retry' | 'fork';
  repo_license?: string;
  repo_license_category?: RepoLicenseCategory;
}

export interface StorageStats {
  totalBytes: number;
  totalMB: number;
  totalFiles: number;
  trajectoriesBytes: number;
  trajectoriesFiles: number;
  compressedTrajectories: number;
  uncompressedTrajectories: number;
  legacyStreamFiles: number;
  blobsBytes: number;
  blobsFiles: number;
  compressedBlobs: number;
  uncompressedBlobs: number;
  dbBytes: number;
  walBytes: number;
  shadowsBytes: number;
  exportsBytes: number;
  reportsBytes: number;
  toolCatalogCount: number;
}

export interface CompactResult {
  before: StorageStats;
  after: StorageStats;
  savedBytes: number;
  savedMB: number;
  convertedTrajectories: number;
  removedStreamFiles: number;
  convertedBlobs: number;
  deletedOrphanBlobs: number;
  deletedOrphanCatalogs: number;
  walCheckpointed: boolean;
}

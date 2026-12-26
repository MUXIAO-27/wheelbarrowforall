import type {
  HarvesterActionV2,
  HarvesterTrajectoryV2,
  PrimitiveOp,
  TargetProfile,
  TargetProfileMapping,
} from '../../core/src/index.ts';
import { verifyRoundtrip } from './roundtrip.ts';
import type { RoundtripEditOp, RoundtripResult } from './roundtrip.ts';

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

export interface CompiledTrajectory {
  id: string;
  meta: {
    source_harness: string;
    target_profile: string;
    target_shell: string;
    acceptance_status: string;
    final_verifier_status: string;
    had_tool_error: boolean;
    error_resolved_later: boolean;
    user_interrupted: boolean;
    pruned_dead_loop_steps: number;
    loss_mask_roles: ['assistant'];
    roundtrip_status: 'PASSED' | 'FAILED' | 'SKIPPED_NO_SNAPSHOT';
    roundtrip_failure_reason?: string;
  };
  tools: Array<{
    type: 'function';
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  }>;
  messages: OpenAiMessage[];
  roundtrip?: RoundtripResult;
}

interface CanonicalArgs {
  path?: string;
  start_line?: number;
  end_line?: number;
  line_count?: number;
  content?: string;
  old_str?: string;
  new_str?: string;
  pattern?: string;
  command?: string;
  fallback_command?: string;
  query?: string;
  prompt?: string;
}

function parseUnifiedPatchHunks(patchText: string): Array<{
  path: string;
  old_str: string;
  new_str: string;
}> {
  const hunks: Array<{ path: string; old_str: string; new_str: string }> = [];
  let currentFile = '';
  let oldLines: string[] = [];
  let newLines: string[] = [];
  let inHunk = false;

  const flush = () => {
    if (currentFile && (oldLines.length > 0 || newLines.length > 0)) {
      hunks.push({
        path: currentFile,
        old_str: oldLines.join('\n'),
        new_str: newLines.join('\n'),
      });
    }
    oldLines = [];
    newLines = [];
    inHunk = false;
  };

  for (const line of patchText.replace(/\r\n/g, '\n').split('\n')) {
    const fileUpdate = /^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+)$/.exec(line);
    if (fileUpdate) {
      flush();
      currentFile = fileUpdate[1].trim();
      continue;
    }
    if (line.startsWith('+++ b/')) {
      flush();
      currentFile = line.slice(6).trim();
      continue;
    }
    if (line.startsWith('@@')) {
      if (inHunk) flush();
      inHunk = true;
      continue;
    }
    if (inHunk) {
      if (line.startsWith('*** End Patch')) {
        flush();
      } else if (line.startsWith('-')) {
        oldLines.push(line.slice(1));
      } else if (line.startsWith('+')) {
        newLines.push(line.slice(1));
      } else if (line.startsWith(' ')) {
        oldLines.push(line.slice(1));
        newLines.push(line.slice(1));
      }
    }
  }
  flush();
  return hunks;
}

function extractCanonicalArgs(action: HarvesterActionV2): CanonicalArgs[] {
  const args = action.arguments ?? {};
  const op = action.primitive_op;

  if (op === 'fs.read') {
    const startLine = typeof args.StartLine === 'number' ? args.StartLine : (typeof args.start_line === 'number' ? args.start_line : undefined);
    const endLine = typeof args.EndLine === 'number' ? args.EndLine : (typeof args.end_line === 'number' ? args.end_line : undefined);
    return [
      {
        path: String(args.Path ?? args.file_path ?? args.path ?? ''),
        start_line: startLine,
        end_line: endLine,
        line_count:
          startLine !== undefined && endLine !== undefined && endLine >= startLine
            ? endLine - startLine + 1
            : undefined,
      },
    ];
  }

  if (op === 'fs.write') {
    return [
      {
        path: String(args.Path ?? args.file_path ?? args.path ?? ''),
        content: String(args.Content ?? args.content ?? ''),
      },
    ];
  }

  if (op === 'fs.edit') {
    const filePath = String(args.Path ?? args.file_path ?? args.path ?? '');
    const editList = Array.isArray(args.Edits)
      ? (args.Edits as Array<Record<string, unknown>>)
      : Array.isArray(args.edits)
        ? (args.edits as Array<Record<string, unknown>>)
        : null;
    if (editList) {
      return editList.map((e) => ({
        path: filePath,
        old_str: String(e.Target ?? e.old_string ?? e.old_str ?? e.oldString ?? ''),
        new_str: String(e.Replacement ?? e.new_string ?? e.new_str ?? e.newString ?? ''),
      }));
    }
    const patchStr =
      typeof args.patch === 'string'
        ? args.patch
        : typeof args.input === 'string' && args.input.includes('@@')
          ? args.input
          : typeof args.raw === 'string' && args.raw.includes('@@')
            ? args.raw
            : undefined;
    if (patchStr) {
      const hunks = parseUnifiedPatchHunks(patchStr);
      if (hunks.length > 0) {
        return hunks.map((h) => ({
          path: h.path || filePath,
          old_str: h.old_str,
          new_str: h.new_str,
        }));
      }
    }
    return [
      {
        path: filePath,
        old_str: String(args.Target ?? args.old_string ?? args.old_str ?? args.oldString ?? ''),
        new_str: String(args.Replacement ?? args.new_string ?? args.new_str ?? args.newString ?? ''),
      },
    ];
  }

  if (op === 'fs.search_text' || op === 'fs.glob') {
    const pattern = String(args.pattern ?? args.Pattern ?? args.query ?? '');
    const p = args.path ?? args.Path;
    return [
      {
        pattern,
        path: p ? String(p) : undefined,
        fallback_command:
          op === 'fs.search_text'
            ? `rg ${JSON.stringify(pattern)}${p ? ` ${JSON.stringify(String(p))}` : ''}`
            : `find ${p ? JSON.stringify(String(p)) : '.'} -name ${JSON.stringify(pattern)}`,
      },
    ];
  }

  if (op === 'shell.exec') {
    const cmd = args.CommandLine ?? args.command ?? args.cmd;
    return [
      {
        command: Array.isArray(cmd) ? cmd.map(String).join(' ') : String(cmd ?? ''),
      },
    ];
  }

  if (op === 'web.search') {
    return [{ query: String(args.query ?? args.Query ?? '') }];
  }

  if (op === 'agent.delegate') {
    return [{ prompt: String(args.Prompt ?? args.prompt ?? '') }];
  }

  return [args as CanonicalArgs];
}

function applyTemplateArgs(
  argMap: Record<string, string> | undefined,
  canonical: CanonicalArgs
): Record<string, unknown> {
  if (!argMap) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(canonical)) {
      if (v !== undefined) clean[k] = v;
    }
    return clean;
  }
  const out: Record<string, unknown> = {};
  for (const [targetKey, expr] of Object.entries(argMap)) {
    if (expr.startsWith('$.')) {
      const field = expr.slice(2) as keyof CanonicalArgs;
      const val = canonical[field];
      if (val !== undefined) out[targetKey] = val;
    } else {
      out[targetKey] = expr;
    }
  }
  return out;
}

/**
 * Extracts Roundtrip replay ops directly from the *translated* `mappedArgs`
 * so Roundtrip actually catches broken/misconfigured TargetProfile templates!
 */
function buildRoundtripOpFromMapped(
  op: PrimitiveOp | undefined,
  mapping: TargetProfileMapping | undefined,
  mappedArgs: Record<string, unknown>,
  stepIndex: number
): RoundtripEditOp | null {
  if (op !== 'fs.write' && op !== 'fs.edit') return null;

  const findMappedKey = (canonicalExpr: string, fallbacks: string[]): unknown => {
    if (mapping?.args) {
      for (const [targetKey, expr] of Object.entries(mapping.args)) {
        if (expr === canonicalExpr && targetKey in mappedArgs) {
          return mappedArgs[targetKey];
        }
      }
    }
    for (const fb of fallbacks) {
      if (fb in mappedArgs) return mappedArgs[fb];
    }
    return undefined;
  };

  const p = findMappedKey('$.path', ['path', 'filePath', 'Path', 'file_path']);
  if (typeof p !== 'string' || !p) return null;

  if (op === 'fs.write') {
    const content = findMappedKey('$.content', ['content', 'Content']);
    return {
      op: 'write',
      path: p,
      content: typeof content === 'string' ? content : '',
      step_index: stepIndex,
    };
  }

  const oldStr = findMappedKey('$.old_str', ['old_str', 'oldString', 'old_string', 'Target']);
  const newStr = findMappedKey('$.new_str', ['new_str', 'newString', 'new_string', 'Replacement']);
  return {
    op: 'edit',
    path: p,
    old_str: typeof oldStr === 'string' ? oldStr : '',
    new_str: typeof newStr === 'string' ? newStr : '',
    step_index: stepIndex,
  };
}

function renderSystemPrompt(trajectory: HarvesterTrajectoryV2, profile: TargetProfile): string {
  const rulesText =
    trajectory.workspace_rules.length > 0
      ? trajectory.workspace_rules.map((r) => `## ${r.path}\n${r.content_preview}`).join('\n\n')
      : '(none)';
  return profile.system_prompt_template
    .replace('{{os}}', () => trajectory.environment.os)
    .replace('{{shell}}', () => profile.target_shell)
    .replace('{{workspace_rules}}', () => rulesText);
}

function renderMcpName(template: string, server: string, tool: string): string {
  return template
    .replace(/\{\{server\}\}|\{server\}/g, server)
    .replace(/\{\{tool\}\}|\{tool\}/g, tool);
}

function isNoisySystemMessage(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  // Internal harness orchestration wrappers that pollute SFT turn alternation
  if (trimmed.startsWith('<SYSTEM_MESSAGE>') || trimmed.startsWith('Plan mode is off')) return true;
  return false;
}

/**
 * Normalizes consecutive user/assistant text messages so Jinja chat templates
 * expecting strict role alternation never fail.
 */
function normalizeTurnAlternation(messages: OpenAiMessage[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [];
  for (const msg of messages) {
    const prev = out[out.length - 1];
    if (msg.role === 'user' && prev && prev.role === 'user') {
      prev.content = prev.content ? `${prev.content}\n\n${msg.content}` : msg.content;
      continue;
    }
    if (
      msg.role === 'assistant' &&
      !msg.tool_calls &&
      prev &&
      prev.role === 'assistant' &&
      !prev.tool_calls
    ) {
      prev.content = prev.content ? `${prev.content}\n\n${msg.content}` : msg.content;
      continue;
    }
    out.push(msg);
  }
  return out;
}

/**
 * Compiles a cleaned ATIF v2.0 trajectory into a target Harness A profile using
 * declarative mapping rules + RetDist full tool catalog + 0-LLM Roundtrip check.
 */
export function compileTrajectoryForProfile(
  trajectory: HarvesterTrajectoryV2,
  profile: TargetProfile,
  options: {
    pruneDeadLoops?: boolean;
    t0Files?: Map<string, string>;
    expectedEndFiles?: Map<string, string>;
  } = {}
): CompiledTrajectory {
  const pruneDeadLoops = options.pruneDeadLoops ?? true;
  const ignoreSet = new Set(profile.ignore_tools);
  const rawMessages: OpenAiMessage[] = [
    {
      role: 'system',
      content: renderSystemPrompt(trajectory, profile),
    },
  ];

  const roundtripOps: RoundtripEditOp[] = [];
  let prunedCount = 0;
  let callCounter = 1;

  for (const step of trajectory.steps) {
    if (pruneDeadLoops && step.pruned_as_dead_loop) {
      prunedCount += 1;
      continue;
    }
    if (step.control_event && !step.content && (!step.actions || step.actions.length === 0)) {
      continue;
    }

    if (step.role === 'user') {
      rawMessages.push({ role: 'user', content: step.content });
      continue;
    }

    if (step.role === 'system') {
      if (!isNoisySystemMessage(step.content)) {
        rawMessages.push({ role: 'user', content: `[system context]\n${step.content}` });
      }
      continue;
    }

    const actions = (step.actions ?? []).filter((a) => !ignoreSet.has(a.tool_name));
    if (actions.length === 0) {
      if (step.content) {
        rawMessages.push({ role: 'assistant', content: step.content });
      }
      continue;
    }

    const toolCalls: OpenAiToolCall[] = [];
    const toolResponses: OpenAiMessage[] = [];

    for (const action of actions) {
      const op: PrimitiveOp | undefined = action.primitive_op;
      const expanded = extractCanonicalArgs(action);

      for (const canonical of expanded) {
        const callId = `tc_${callCounter++}`;
        let targetToolName = action.tool_name;
        let mappedArgs: Record<string, unknown> = action.arguments;
        const mapping = op ? profile.mappings[op] : undefined;

        if (op === 'mcp.call') {
          const server = String(action.arguments.ServerName ?? action.arguments.server ?? 'default');
          const tool = String(action.arguments.ToolName ?? action.arguments.tool ?? action.tool_name);
          targetToolName = renderMcpName(profile.mcp_name_template, server, tool);
          mappedArgs = (action.arguments.Arguments as Record<string, unknown>) ?? action.arguments;
        } else if (mapping) {
          targetToolName = mapping.tool;
          mappedArgs = applyTemplateArgs(mapping.args, canonical);
          if (mapping.fallback === 'shell.exec' && Object.keys(mappedArgs).length === 0 && canonical.fallback_command) {
            const shellMap = profile.mappings['shell.exec'];
            targetToolName = shellMap?.tool ?? 'bash';
            mappedArgs = { command: canonical.fallback_command };
          }
        }

        if (!action.is_error) {
          const rtOp = buildRoundtripOpFromMapped(op, mapping, mappedArgs, step.step_index);
          if (rtOp) roundtripOps.push(rtOp);
        }

        toolCalls.push({
          id: callId,
          type: 'function',
          function: {
            name: targetToolName,
            arguments: JSON.stringify(mappedArgs),
          },
        });
        toolResponses.push({
          role: 'tool',
          tool_call_id: callId,
          content: action.observation_preview,
        });
      }
    }

    rawMessages.push({
      role: 'assistant',
      content: step.content ?? '',
      tool_calls: toolCalls,
    });
    rawMessages.push(...toolResponses);
  }

  const messages = normalizeTurnAlternation(rawMessages);

  let roundtrip: RoundtripResult | undefined;
  let roundtripStatus: CompiledTrajectory['meta']['roundtrip_status'] = 'SKIPPED_NO_SNAPSHOT';
  if (options.t0Files && options.expectedEndFiles && roundtripOps.length > 0) {
    roundtrip = verifyRoundtrip({
      t0Files: options.t0Files,
      ops: roundtripOps,
      expectedEndFiles: options.expectedEndFiles,
      virtualRoot: trajectory.environment.workspace_root_virtual,
    });
    roundtripStatus = roundtrip.passed ? 'PASSED' : 'FAILED';
  }

  const tools = profile.tool_catalog.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters_schema,
    },
  }));

  return {
    id: trajectory.trajectory_id,
    meta: {
      source_harness: trajectory.provenance.source_harness,
      target_profile: profile.profile_id,
      target_shell: profile.target_shell,
      acceptance_status: trajectory.git_snapshots.acceptance_status,
      final_verifier_status: trajectory.observed_signals.final_verifier_status,
      had_tool_error: trajectory.observed_signals.had_tool_error,
      error_resolved_later: trajectory.observed_signals.error_resolved_later,
      user_interrupted: trajectory.observed_signals.user_interrupted,
      pruned_dead_loop_steps: prunedCount,
      loss_mask_roles: ['assistant'],
      roundtrip_status: roundtripStatus,
      roundtrip_failure_reason: roundtrip?.failureReason,
    },
    tools,
    messages,
    roundtrip,
  };
}

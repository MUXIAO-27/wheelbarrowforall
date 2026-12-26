import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/index.ts';
import type { CandidateToolSchema, PrimitiveOp, TargetProfile, TargetProfileMapping } from '../../core/src/index.ts';

export const DEFAULT_PROFILES_DIR = path.join(resolvePackageRoot(import.meta.url), 'profiles');

function unquote(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return inner;
  }
  return trimmed;
}

function parseInlineObject(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return {};
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return {};
  const out: Record<string, string> = {};
  for (const pair of inner.split(',')) {
    const idx = pair.indexOf(':');
    if (idx === -1) continue;
    const k = unquote(pair.slice(0, idx).trim());
    const v = unquote(pair.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

/**
 * Quote-aware inline comment stripper so `#` inside `"..."` or `'...'` is preserved.
 */
function stripYamlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

/**
 * Minimal zero-dependency YAML subset parser tailored for declarative TargetProfile files.
 * Supports top-level scalars, `ignore_tools` lists, and dynamic-indentation `mappings.<op>.args` maps.
 */
export function parseSimpleYaml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const lines = text.split(/\r?\n/);

  let currentSection: string | null = null;
  let currentMappingKey: string | null = null;
  let inMappingArgs = false;
  let mappingKeyIndent: number | null = null;
  let mappingPropIndent: number | null = null;
  let mappingArgIndent: number | null = null;

  for (const rawLine of lines) {
    const commentFree = stripYamlComment(rawLine);
    if (!commentFree.trim()) continue;

    const indent = commentFree.length - commentFree.trimStart().length;
    const trimmed = commentFree.trim();

    if (indent === 0) {
      inMappingArgs = false;
      currentMappingKey = null;
      mappingKeyIndent = null;
      mappingPropIndent = null;
      mappingArgIndent = null;
      const idx = trimmed.indexOf(':');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim();
      if (!val) {
        currentSection = key;
        if (key === 'ignore_tools') root[key] = [];
        else root[key] = {};
      } else {
        currentSection = null;
        root[key] = unquote(val);
      }
      continue;
    }

    if (currentSection === 'ignore_tools' && trimmed.startsWith('-')) {
      const list = root.ignore_tools as string[];
      list.push(unquote(trimmed.slice(1).trim()));
      continue;
    }

    if (currentSection === 'mappings') {
      const mappings = root.mappings as Record<string, Record<string, unknown>>;
      if (mappingKeyIndent === null) mappingKeyIndent = indent;

      if (indent === mappingKeyIndent && trimmed.endsWith(':')) {
        currentMappingKey = trimmed.slice(0, -1).trim();
        mappings[currentMappingKey] = {};
        inMappingArgs = false;
        mappingPropIndent = null;
        mappingArgIndent = null;
        continue;
      }

      if (currentMappingKey && indent > mappingKeyIndent) {
        if (mappingPropIndent === null) mappingPropIndent = indent;

        if (indent === mappingPropIndent) {
          const idx = trimmed.indexOf(':');
          if (idx === -1) continue;
          const key = trimmed.slice(0, idx).trim();
          const val = trimmed.slice(idx + 1).trim();
          if (key === 'args') {
            if (val) {
              mappings[currentMappingKey].args = parseInlineObject(val);
              inMappingArgs = false;
              mappingArgIndent = null;
            } else {
              mappings[currentMappingKey].args = {};
              inMappingArgs = true;
              mappingArgIndent = null;
            }
          } else {
            mappings[currentMappingKey][key] = unquote(val);
            inMappingArgs = false;
            mappingArgIndent = null;
          }
          continue;
        }

        if (inMappingArgs && indent > mappingPropIndent) {
          if (mappingArgIndent === null) mappingArgIndent = indent;
          if (indent >= mappingArgIndent) {
            const idx = trimmed.indexOf(':');
            if (idx === -1) continue;
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim();
            const argsObj = mappings[currentMappingKey].args as Record<string, string>;
            argsObj[key] = unquote(val);
          }
        }
      }
    }
  }

  return root;
}

export function loadToolCatalog(catalogPath: string): CandidateToolSchema[] {
  if (!fs.existsSync(catalogPath)) return [];
  const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as Array<{
    name: string;
    description?: string;
    parameters_schema?: Record<string, unknown>;
    parameters?: Record<string, unknown>;
  }>;
  return raw.map((item) => ({
    name: item.name,
    description: item.description ?? '',
    parameters_schema: item.parameters_schema ?? item.parameters ?? { type: 'object', properties: {} },
    origin: 'registry_static' as const,
  }));
}

export function loadTargetProfile(
  profileIdOrPath: string,
  profilesDir = DEFAULT_PROFILES_DIR,
  userProfilesDir?: string
): TargetProfile {
  const searchDirs = [
    ...(userProfilesDir ? [userProfilesDir] : []),
    profilesDir,
    DEFAULT_PROFILES_DIR,
  ];

  let filePath = profileIdOrPath;
  if (!fs.existsSync(filePath)) {
    let found: string | undefined;
    for (const dir of searchDirs) {
      const yamlCandidate = path.join(dir, `${profileIdOrPath}.yaml`);
      const jsonCandidate = path.join(dir, `${profileIdOrPath}.json`);
      if (fs.existsSync(yamlCandidate)) {
        found = yamlCandidate;
        break;
      }
      if (fs.existsSync(jsonCandidate)) {
        found = jsonCandidate;
        break;
      }
    }
    if (!found) {
      throw new Error(`TargetProfile not found: "${profileIdOrPath}" (searched in ${searchDirs.join(', ')})`);
    }
    filePath = found;
  }

  const rawText = fs.readFileSync(filePath, 'utf8');
  const parsed = filePath.endsWith('.json')
    ? (JSON.parse(rawText) as Record<string, unknown>)
    : parseSimpleYaml(rawText);

  const catalogRel = typeof parsed.tool_catalog_path === 'string' ? parsed.tool_catalog_path : undefined;
  const catalogFull = catalogRel ? path.resolve(path.dirname(filePath), catalogRel) : undefined;
  const toolCatalog = catalogFull ? loadToolCatalog(catalogFull) : [];

  return {
    profile_id: String(parsed.profile_id ?? path.basename(filePath, path.extname(filePath))),
    display_name: String(parsed.display_name ?? parsed.profile_id ?? 'Custom Profile'),
    target_shell: String(parsed.target_shell ?? 'bash') as TargetProfile['target_shell'],
    system_prompt_template: String(
      parsed.system_prompt_template ??
        'You are a coding agent. OS={{os}}, shell={{shell}}.\nWorkspace rules:\n{{workspace_rules}}'
    ),
    tool_catalog_path: catalogFull,
    tool_catalog: toolCatalog,
    mcp_name_template: String(parsed.mcp_name_template ?? 'mcp__{server}__{tool}'),
    ignore_tools: Array.isArray(parsed.ignore_tools) ? parsed.ignore_tools.map(String) : [],
    mappings: (parsed.mappings ?? {}) as Partial<Record<PrimitiveOp, TargetProfileMapping>>,
  };
}

export function scaffoldProfileYaml(
  profileId: string,
  tools: CandidateToolSchema[] = [],
  targetShell: TargetProfile['target_shell'] = 'bash'
): string {
  const findTool = (candidates: string[], fallback: string) =>
    tools.find((t) => candidates.includes(t.name.toLowerCase()))?.name ?? fallback;

  const readTool = findTool(['read', 'read_file', 'view_file'], 'read');
  const writeTool = findTool(['write', 'write_file', 'create_file'], 'write');
  const editTool = findTool(['edit', 'edit_file', 'str_replace', 'apply_patch'], 'edit');
  const shellTool = findTool(['bash', 'shell', 'run_command', 'exec'], 'bash');
  const grepTool = findTool(['grep', 'search', 'search_text'], 'grep');
  const globTool = findTool(['glob', 'find_files'], 'glob');
  const webTool = findTool(['web_search', 'search_web', 'webfetch'], 'web_search');
  const subTool = findTool(['subagent', 'task', 'invoke_subagent'], 'subagent');

  return `# Auto-generated TargetProfile draft for ${profileId}
profile_id: ${profileId}
display_name: "${profileId}"
target_shell: ${targetShell}
system_prompt_template: "You are a coding agent. OS={{os}}, shell={{shell}}.\\nWorkspace rules:\\n{{workspace_rules}}"
mcp_name_template: "mcp__{server}__{tool}"
ignore_tools:
  - update_focus
  - update_steps

mappings:
  fs.read:
    tool: ${readTool}
    args:
      path: "$.path"
      start_line: "$.start_line"
      end_line: "$.end_line"
  fs.write:
    tool: ${writeTool}
    args:
      path: "$.path"
      content: "$.content"
  fs.edit:
    tool: ${editTool}
    strategy: unique_str_replace
    args:
      path: "$.path"
      old_str: "$.old_str"
      new_str: "$.new_str"
  fs.search_text:
    tool: ${grepTool}
    fallback: shell.exec
    args:
      pattern: "$.pattern"
      path: "$.path"
  fs.glob:
    tool: ${globTool}
    fallback: shell.exec
    args:
      pattern: "$.pattern"
      path: "$.path"
  shell.exec:
    tool: ${shellTool}
    args:
      command: "$.command"
  web.search:
    tool: ${webTool}
    fallback: shell.exec
    args:
      query: "$.query"
  agent.delegate:
    tool: ${subTool}
    args:
      prompt: "$.prompt"
`;
}

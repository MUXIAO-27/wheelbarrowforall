import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePackageRoot } from '../../../packages/core/src/index.ts';
import type { CandidateToolSchema } from '../../../packages/core/src/index.ts';

function getDefaultCatalogPath(): string {
  const pkgRoot = resolvePackageRoot(import.meta.url);
  return path.join(pkgRoot, 'profiles', 'catalogs', 'antigravity-tools.json');
}

/**
 * Path B graceful degradation for Antigravity (`registry_enrichment` mode):
 * Loads the versioned static Antigravity tool schema catalog and discovers
 * configured MCP server names from `~/.gemini/config/mcp_config.json` and plugins
 * without any TLS interception or auth bypass.
 */
export function buildAntigravityCandidateTools(options: {
  catalogPath?: string;
  geminiConfigDir?: string;
} = {}): CandidateToolSchema[] {
  const catalogPath = options.catalogPath ?? getDefaultCatalogPath();
  const tools: CandidateToolSchema[] = [];

  if (fs.existsSync(catalogPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as Array<{
        name: string;
        description?: string;
        parameters_schema?: Record<string, unknown>;
      }>;
      for (const item of parsed) {
        tools.push({
          name: item.name,
          description: item.description ?? '',
          parameters_schema: item.parameters_schema ?? {},
          origin: 'registry_static',
        });
      }
    } catch {
      // ignore malformed catalog
    }
  }

  const configDir = options.geminiConfigDir ?? path.join(os.homedir(), '.gemini', 'config');
  const mcpFiles: string[] = [path.join(configDir, 'mcp_config.json')];
  const pluginsDir = path.join(configDir, 'plugins');
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          mcpFiles.push(path.join(pluginsDir, entry.name, 'mcp_config.json'));
        }
      }
    } catch {
      // ignore unreadable plugin dirs
    }
  }

  const seenMcp = new Set<string>();
  for (const file of mcpFiles) {
    if (!fs.existsSync(file)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      for (const serverName of Object.keys(cfg.mcpServers ?? {})) {
        if (seenMcp.has(serverName)) continue;
        seenMcp.add(serverName);
        tools.push({
          name: `mcp_server:${serverName}`,
          description: `Configured MCP server discovered from ${path.basename(path.dirname(file))}/mcp_config.json`,
          parameters_schema: { type: 'object', properties: {} },
          origin: 'mcp_config',
        });
      }
    } catch {
      // ignore malformed mcp_config.json
    }
  }

  return tools;
}

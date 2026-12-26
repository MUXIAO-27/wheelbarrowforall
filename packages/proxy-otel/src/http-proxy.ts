import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import type { CandidateToolSchema } from '../../core/src/index.ts';

export interface ProxyCapturedExchange {
  id: string;
  timestamp: string;
  endpoint: string;
  protocol: 'openai' | 'anthropic' | 'openai-responses';
  model?: string;
  system_prompt?: string;
  tools: CandidateToolSchema[];
  messages: Array<Record<string, unknown>>;
  assistant_content: string;
  tool_calls: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  latency_ms: number;
  status_code: number;
  is_streaming: boolean;
  truncated_capture?: boolean;
}

export interface LocalProxyOptions {
  host?: string;
  port?: number;
  upstreamUrl: string;
  maxRequestBytes?: number;
  maxCaptureBytes?: number;
  maxRetainedExchanges?: number;
  onExchange?: (exchange: ProxyCapturedExchange) => void;
}

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024; // 20 MiB

function safeJsonParse(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { raw: text };
  }
}

function decompressBody(buf: Buffer, encodingHeader: string | string[] | undefined): Buffer {
  const enc = (Array.isArray(encodingHeader) ? encodingHeader[0] : encodingHeader ?? '')
    .toLowerCase()
    .trim();
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch {
    // Fall back to raw buffer if upstream sent malformed encoding
  }
  return buf;
}

function normalizeTools(rawTools: unknown): CandidateToolSchema[] {
  if (!Array.isArray(rawTools)) return [];
  const out: CandidateToolSchema[] = [];
  for (const t of rawTools) {
    if (!t || typeof t !== 'object') continue;
    const obj = t as Record<string, unknown>;
    if (obj.type === 'function' && obj.function && typeof obj.function === 'object') {
      const fn = obj.function as Record<string, unknown>;
      out.push({
        name: String(fn.name ?? 'unknown'),
        description: String(fn.description ?? ''),
        parameters_schema: (fn.parameters as Record<string, unknown>) ?? {},
        origin: 'proxy_exact',
      });
    } else if (typeof obj.name === 'string') {
      out.push({
        name: obj.name,
        description: String(obj.description ?? ''),
        parameters_schema:
          (obj.input_schema as Record<string, unknown>) ??
          (obj.parameters as Record<string, unknown>) ??
          {},
        origin: 'proxy_exact',
      });
    }
  }
  return out;
}

function stripReasoningFromMessages(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return messages.map((m) => {
    const copy = { ...m };
    delete copy.reasoning_content;
    delete copy.thinking;
    if (Array.isArray(copy.content)) {
      copy.content = (copy.content as Array<Record<string, unknown>>).filter(
        (block) => block?.type !== 'thinking'
      );
    }
    return copy;
  });
}

function parseOpenAiSse(rawSse: string): {
  content: string;
  toolCalls: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  usage?: ProxyCapturedExchange['usage'];
  model?: string;
} {
  let content = '';
  let model: string | undefined;
  let usage: ProxyCapturedExchange['usage'];
  const callBuffers = new Map<number, { id?: string; name: string; args: string }>();

  for (const line of rawSse.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const chunk = JSON.parse(data) as Record<string, unknown>;
      if (typeof chunk.model === 'string') model = chunk.model;
      if (chunk.usage && typeof chunk.usage === 'object') {
        usage = chunk.usage as ProxyCapturedExchange['usage'];
      }
      const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
      const delta = choices?.[0]?.delta as Record<string, unknown> | undefined;
      if (!delta) continue;
      if (typeof delta.content === 'string') {
        content += delta.content;
      }
      const tcDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(tcDeltas)) {
        for (const tc of tcDeltas) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          const cur = callBuffers.get(idx) ?? { name: '', args: '' };
          if (typeof tc.id === 'string') cur.id = tc.id;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (fn) {
            if (typeof fn.name === 'string') cur.name += fn.name;
            if (typeof fn.arguments === 'string') cur.args += fn.arguments;
          }
          callBuffers.set(idx, cur);
        }
      }
    } catch {
      // ignore non-JSON SSE keepalives
    }
  }

  const toolCalls = [...callBuffers.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({
      id: v.id,
      name: v.name,
      arguments: safeJsonParse(v.args),
    }));

  return { content, toolCalls, usage, model };
}

function parseResponsesSse(rawSse: string): {
  content: string;
  toolCalls: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  usage?: ProxyCapturedExchange['usage'];
  model?: string;
} {
  let content = '';
  let model: string | undefined;
  let usage: ProxyCapturedExchange['usage'];
  const callBuffers = new Map<string, { id?: string; name: string; args: string }>();

  for (const line of rawSse.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const ev = JSON.parse(data) as Record<string, unknown>;
      const type = String(ev.type ?? '');
      if (type === 'response.output_text.delta' && typeof ev.delta === 'string') {
        content += ev.delta;
      } else if (type === 'response.output_item.added' && ev.item && typeof ev.item === 'object') {
        const item = ev.item as Record<string, unknown>;
        if (item.type === 'function_call') {
          const itemId = String(item.id ?? item.call_id ?? 'fc_0');
          callBuffers.set(itemId, {
            id: typeof item.call_id === 'string' ? item.call_id : itemId,
            name: String(item.name ?? ''),
            args: typeof item.arguments === 'string' ? item.arguments : '',
          });
        }
      } else if (type === 'response.function_call_arguments.delta') {
        const itemId = String(ev.item_id ?? 'fc_0');
        const cur = callBuffers.get(itemId) ?? { id: itemId, name: '', args: '' };
        if (typeof ev.delta === 'string') cur.args += ev.delta;
        callBuffers.set(itemId, cur);
      } else if (type === 'response.completed' && ev.response && typeof ev.response === 'object') {
        const resp = ev.response as Record<string, unknown>;
        if (typeof resp.model === 'string') model = resp.model;
        if (resp.usage && typeof resp.usage === 'object') {
          const u = resp.usage as Record<string, unknown>;
          usage = {
            prompt_tokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            completion_tokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
            total_tokens: typeof u.total_tokens === 'number' ? u.total_tokens : undefined,
          };
        }
      }
    } catch {
      // ignore keepalives
    }
  }

  return {
    content,
    toolCalls: [...callBuffers.values()].map((v) => ({
      id: v.id,
      name: v.name,
      arguments: safeJsonParse(v.args),
    })),
    usage,
    model,
  };
}

function parseAnthropicSse(rawSse: string): {
  content: string;
  toolCalls: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  usage?: ProxyCapturedExchange['usage'];
  model?: string;
} {
  let content = '';
  let model: string | undefined;
  let usage: ProxyCapturedExchange['usage'] = {};
  const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();

  for (const line of rawSse.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const ev = JSON.parse(data) as Record<string, unknown>;
      const type = String(ev.type ?? '');
      if (type === 'message_start' && ev.message && typeof ev.message === 'object') {
        const msg = ev.message as Record<string, unknown>;
        if (typeof msg.model === 'string') model = msg.model;
        if (msg.usage && typeof msg.usage === 'object') {
          const u = msg.usage as Record<string, unknown>;
          if (typeof u.input_tokens === 'number') usage.prompt_tokens = u.input_tokens;
        }
      } else if (type === 'content_block_start') {
        const idx = typeof ev.index === 'number' ? ev.index : 0;
        const cb = (ev.content_block as Record<string, unknown>) ?? {};
        blocks.set(idx, {
          type: String(cb.type ?? 'text'),
          id: typeof cb.id === 'string' ? cb.id : undefined,
          name: typeof cb.name === 'string' ? cb.name : undefined,
          json: '',
        });
      } else if (type === 'content_block_delta') {
        const idx = typeof ev.index === 'number' ? ev.index : 0;
        const delta = (ev.delta as Record<string, unknown>) ?? {};
        const block = blocks.get(idx);
        if (!block || block.type === 'thinking') continue; // strictly skip CoT
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          content += delta.text;
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          block.json += delta.partial_json;
        }
      } else if (type === 'message_delta' && ev.usage && typeof ev.usage === 'object') {
        const u = ev.usage as Record<string, unknown>;
        if (typeof u.output_tokens === 'number') usage.completion_tokens = u.output_tokens;
        if (usage.prompt_tokens !== undefined && usage.completion_tokens !== undefined) {
          usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
        }
      }
    } catch {
      // ignore malformed SSE event
    }
  }

  const toolCalls = [...blocks.entries()]
    .filter(([, b]) => b.type === 'tool_use')
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({
      id: b.id,
      name: b.name ?? '',
      arguments: safeJsonParse(b.json || '{}'),
    }));

  return {
    content,
    toolCalls,
    usage: Object.keys(usage).length > 0 ? usage : undefined,
    model,
  };
}

/**
 * Loopback-only transparent HTTP reverse proxy for OpenAI Chat/Responses & Anthropic Messages APIs.
 * - Strictly guards against SSRF (validates target origin === upstream origin; rejects `//host`).
 * - Enforces request/capture byte caps.
 * - Automatically decompresses gzip/deflate/brotli upstream bodies before parsing.
 * - Captures exact system prompt, full tool schemas (including distractors), usage, and latency.
 */
export class LocalProxyServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly upstreamUrl: URL;
  private readonly maxRequestBytes: number;
  private readonly maxCaptureBytes: number;
  private readonly maxRetainedExchanges: number;
  private readonly onExchange?: (exchange: ProxyCapturedExchange) => void;
  private server: http.Server | null;
  public readonly exchanges: ProxyCapturedExchange[];

  constructor(options: LocalProxyOptions) {
    this.host = options.host ?? '127.0.0.1';
    if (this.host !== '127.0.0.1' && this.host !== 'localhost' && this.host !== '::1') {
      throw new Error(`LocalProxyServer must bind to loopback only, got: ${this.host}`);
    }
    this.requestedPort = options.port ?? 18432;
    this.upstreamUrl = new URL(options.upstreamUrl);
    this.maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_BYTES;
    this.maxCaptureBytes = options.maxCaptureBytes ?? DEFAULT_MAX_BYTES;
    this.maxRetainedExchanges = options.maxRetainedExchanges ?? 200;
    this.onExchange = options.onExchange;
    this.server = null;
    this.exchanges = [];
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.on('error', reject);
      srv.listen(this.requestedPort, this.host, () => {
        this.server = srv;
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        resolve({ host: this.host, port, url: `http://${this.host}:${port}` });
      });
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const startMs = Date.now();
    const reqUrl = req.url ?? '/';

    // SSRF guard: reject protocol-relative URLs (//evil.com) or explicit schemes
    if (!reqUrl.startsWith('/') || reqUrl.startsWith('//') || reqUrl.includes('://')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_proxy_path', message: 'Only origin-relative paths are allowed.' }));
      return;
    }

    // Preserve upstream base pathname prefix (e.g. https://proxy.example.com/openai/v1 + /chat/completions)
    const basePath = this.upstreamUrl.pathname.replace(/\/+$/, '');
    const joinedPath =
      basePath && !reqUrl.startsWith(`${basePath}/`) && reqUrl !== basePath && !reqUrl.startsWith(`${basePath}?`)
        ? `${basePath}${reqUrl}`
        : reqUrl;
    const targetUrl = new URL(joinedPath, this.upstreamUrl.origin);
    if (targetUrl.origin !== this.upstreamUrl.origin) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'origin_mismatch', message: 'Target origin must match upstream.' }));
      return;
    }

    // Read request body with size cap
    const chunks: Buffer[] = [];
    let reqBytes = 0;
    for await (const c of req) {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      reqBytes += buf.byteLength;
      if (reqBytes > this.maxRequestBytes) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'request_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    }

    const bodyBuf = Buffer.concat(chunks);
    const reqJson = bodyBuf.length > 0 ? safeJsonParse(bodyBuf.toString('utf8')) : {};
    const protocol: ProxyCapturedExchange['protocol'] = reqUrl.includes('/messages')
      ? 'anthropic'
      : reqUrl.includes('/responses')
        ? 'openai-responses'
        : 'openai';
    const isStreaming = Boolean(reqJson.stream);

    const client = targetUrl.protocol === 'https:' ? https : http;
    const fwdHeaders: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: targetUrl.host,
    };
    delete fwdHeaders['content-length'];
    if (bodyBuf.length > 0) {
      fwdHeaders['content-length'] = String(bodyBuf.byteLength);
    }

    const upstreamReq = client.request(
      targetUrl,
      { method: req.method ?? 'POST', headers: fwdHeaders },
      (upstreamRes) => {
        const resChunks: Buffer[] = [];
        let capturedBytes = 0;
        let truncatedCapture = false;

        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.on('data', (chunk: Buffer) => {
          res.write(chunk);
          if (!truncatedCapture) {
            if (capturedBytes + chunk.byteLength <= this.maxCaptureBytes) {
              resChunks.push(chunk);
              capturedBytes += chunk.byteLength;
            } else {
              truncatedCapture = true;
            }
          }
        });

        upstreamRes.on('end', () => {
          res.end();
          const contentEncoding = upstreamRes.headers['content-encoding'];
          const hasEncoding =
            typeof contentEncoding === 'string' &&
            contentEncoding.trim().length > 0 &&
            contentEncoding.toLowerCase() !== 'identity';
          // Never decode a truncated compressed stream as UTF-8 binary garbage
          const rawRes =
            truncatedCapture && hasEncoding
              ? ''
              : (truncatedCapture
                  ? Buffer.concat(resChunks)
                  : decompressBody(Buffer.concat(resChunks), contentEncoding)
                ).toString('utf8');
          const latencyMs = Date.now() - startMs;
          const isSse =
            isStreaming ||
            String(upstreamRes.headers['content-type'] ?? '').includes('text/event-stream');

          const rawMessages = Array.isArray(reqJson.messages)
            ? (reqJson.messages as Array<Record<string, unknown>>)
            : Array.isArray(reqJson.input)
              ? (reqJson.input as Array<Record<string, unknown>>)
              : typeof reqJson.input === 'string'
                ? [{ role: 'user', content: reqJson.input }]
                : [];
          const sysMsg =
            typeof reqJson.system === 'string'
              ? reqJson.system
              : typeof reqJson.instructions === 'string'
                ? reqJson.instructions
                : rawMessages.find((m) => m.role === 'system')?.content;

          let assistantContent = '';
          let toolCalls: ProxyCapturedExchange['tool_calls'] = [];
          let usage: ProxyCapturedExchange['usage'];
          let model = typeof reqJson.model === 'string' ? reqJson.model : undefined;

          if (isSse && protocol === 'openai') {
            const parsed = parseOpenAiSse(rawRes);
            assistantContent = parsed.content;
            toolCalls = parsed.toolCalls;
            usage = parsed.usage;
            if (parsed.model) model = parsed.model;
          } else if (isSse && protocol === 'openai-responses') {
            const parsed = parseResponsesSse(rawRes);
            assistantContent = parsed.content;
            toolCalls = parsed.toolCalls;
            usage = parsed.usage;
            if (parsed.model) model = parsed.model;
          } else if (isSse && protocol === 'anthropic') {
            const parsed = parseAnthropicSse(rawRes);
            assistantContent = parsed.content;
            toolCalls = parsed.toolCalls;
            usage = parsed.usage;
            if (parsed.model) model = parsed.model;
          } else {
            const resJson = safeJsonParse(rawRes);
            if (typeof resJson.model === 'string') model = resJson.model;
            if (resJson.usage && typeof resJson.usage === 'object') {
              const u = resJson.usage as Record<string, unknown>;
              usage = {
                prompt_tokens: typeof u.prompt_tokens === 'number' ? u.prompt_tokens : (typeof u.input_tokens === 'number' ? u.input_tokens : undefined),
                completion_tokens: typeof u.completion_tokens === 'number' ? u.completion_tokens : (typeof u.output_tokens === 'number' ? u.output_tokens : undefined),
                total_tokens: typeof u.total_tokens === 'number' ? u.total_tokens : undefined,
              };
            }
            if (protocol === 'openai') {
              const choices = resJson.choices as Array<Record<string, unknown>> | undefined;
              const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
              if (msg) {
                assistantContent = typeof msg.content === 'string' ? msg.content : '';
                const tcs = msg.tool_calls as Array<Record<string, unknown>> | undefined;
                if (Array.isArray(tcs)) {
                  toolCalls = tcs.map((tc) => {
                    const fn = (tc.function as Record<string, unknown>) ?? {};
                    return {
                      id: typeof tc.id === 'string' ? tc.id : undefined,
                      name: String(fn.name ?? ''),
                      arguments:
                        typeof fn.arguments === 'string'
                          ? safeJsonParse(fn.arguments)
                          : ((fn.arguments as Record<string, unknown>) ?? {}),
                    };
                  });
                }
              }
            } else if (protocol === 'openai-responses') {
              const outputs = resJson.output as Array<Record<string, unknown>> | undefined;
              if (Array.isArray(outputs)) {
                for (const item of outputs) {
                  if (item.type === 'message' && Array.isArray(item.content)) {
                    for (const part of item.content as Array<Record<string, unknown>>) {
                      if (part.type === 'output_text' && typeof part.text === 'string') {
                        assistantContent += part.text;
                      }
                    }
                  } else if (item.type === 'function_call') {
                    toolCalls.push({
                      id: typeof item.call_id === 'string' ? item.call_id : undefined,
                      name: String(item.name ?? ''),
                      arguments:
                        typeof item.arguments === 'string'
                          ? safeJsonParse(item.arguments)
                          : ((item.arguments as Record<string, unknown>) ?? {}),
                    });
                  }
                }
              }
            } else {
              const blocks = resJson.content as Array<Record<string, unknown>> | undefined;
              if (Array.isArray(blocks)) {
                for (const b of blocks) {
                  if (b.type === 'text' && typeof b.text === 'string') {
                    assistantContent += b.text;
                  } else if (b.type === 'tool_use') {
                    toolCalls.push({
                      id: typeof b.id === 'string' ? b.id : undefined,
                      name: String(b.name ?? ''),
                      arguments: (b.input as Record<string, unknown>) ?? {},
                    });
                  }
                }
              }
            }
          }

          const exchange: ProxyCapturedExchange = {
            id: `px_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            timestamp: new Date().toISOString(),
            endpoint: reqUrl,
            protocol,
            model,
            system_prompt: typeof sysMsg === 'string' ? sysMsg : undefined,
            tools: normalizeTools(reqJson.tools),
            messages: stripReasoningFromMessages(rawMessages),
            assistant_content: assistantContent,
            tool_calls: toolCalls,
            usage,
            latency_ms: latencyMs,
            status_code: upstreamRes.statusCode ?? 502,
            is_streaming: isSse,
            truncated_capture: truncatedCapture || undefined,
          };

          if (this.maxRetainedExchanges > 0) {
            this.exchanges.push(exchange);
            if (this.exchanges.length > this.maxRetainedExchanges) {
              this.exchanges.splice(0, this.exchanges.length - this.maxRetainedExchanges);
            }
          }
          this.onExchange?.(exchange);
        });
      }
    );

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'upstream_proxy_error', message: err.message }));
    });

    if (bodyBuf.length > 0) {
      upstreamReq.write(bodyBuf);
    }
    upstreamReq.end();
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
    this.server = null;
  }
}

import http from 'node:http';

export interface OtlpCapturedEvent {
  kind: 'trace' | 'log';
  received_at: string;
  name: string;
  duration_ms?: number;
  attributes: Record<string, unknown>;
}

export interface OtlpCollectorOptions {
  host?: string;
  port?: number;
  maxBodyBytes?: number;
  maxRetainedEvents?: number;
  onEvent?: (event: OtlpCapturedEvent) => void;
}

const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MiB

function flattenOtlpAttributes(attrs: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(attrs)) return out;
  for (const item of attrs) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { key?: string; value?: Record<string, unknown> };
    if (!rec.key || !rec.value) continue;
    if ('stringValue' in rec.value) out[rec.key] = rec.value.stringValue;
    else if ('intValue' in rec.value) out[rec.key] = Number(rec.value.intValue);
    else if ('doubleValue' in rec.value) out[rec.key] = Number(rec.value.doubleValue);
    else if ('boolValue' in rec.value) out[rec.key] = Boolean(rec.value.boolValue);
    else out[rec.key] = rec.value;
  }
  return out;
}

/**
 * Loopback-only OTLP/HTTP JSON collector with request size cap.
 */
export class OtlpHttpCollector {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly maxBodyBytes: number;
  private readonly maxRetainedEvents: number;
  private readonly onEvent?: (event: OtlpCapturedEvent) => void;
  private server: http.Server | null;
  public readonly events: OtlpCapturedEvent[];

  constructor(options: OtlpCollectorOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    if (this.host !== '127.0.0.1' && this.host !== 'localhost' && this.host !== '::1') {
      throw new Error(`OtlpHttpCollector must bind to loopback only, got: ${this.host}`);
    }
    this.requestedPort = options.port ?? 4318;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.maxRetainedEvents = options.maxRetainedEvents ?? 500;
    this.onEvent = options.onEvent;
    this.server = null;
    this.events = [];
  }

  private retainEvent(ev: OtlpCapturedEvent): void {
    if (this.maxRetainedEvents > 0) {
      this.events.push(ev);
      if (this.events.length > this.maxRetainedEvents) {
        this.events.splice(0, this.events.length - this.maxRetainedEvents);
      }
    }
    this.onEvent?.(ev);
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
    const reqUrl = req.url ?? '/';
    if (req.method !== 'POST' || (!reqUrl.includes('/v1/traces') && !reqUrl.includes('/v1/logs'))) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const c of req) {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      totalBytes += buf.byteLength;
      if (totalBytes > this.maxBodyBytes) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'payload_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    }

    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      const now = new Date().toISOString();

      if (reqUrl.includes('/v1/traces')) {
        const resourceSpans = (payload.resourceSpans as Array<Record<string, unknown>>) ?? [];
        for (const rs of resourceSpans) {
          const scopeSpans = (rs.scopeSpans as Array<Record<string, unknown>>) ?? [];
          for (const ss of scopeSpans) {
            const spans = (ss.spans as Array<Record<string, unknown>>) ?? [];
            for (const sp of spans) {
              const startNs = sp.startTimeUnixNano ? Number(sp.startTimeUnixNano) : undefined;
              const endNs = sp.endTimeUnixNano ? Number(sp.endTimeUnixNano) : undefined;
              const durationMs =
                startNs !== undefined && endNs !== undefined && endNs >= startNs
                  ? (endNs - startNs) / 1_000_000
                  : undefined;
              const ev: OtlpCapturedEvent = {
                kind: 'trace',
                received_at: now,
                name: String(sp.name ?? 'span'),
                duration_ms: durationMs,
                attributes: flattenOtlpAttributes(sp.attributes),
              };
              this.retainEvent(ev);
            }
          }
        }
      } else {
        const resourceLogs = (payload.resourceLogs as Array<Record<string, unknown>>) ?? [];
        for (const rl of resourceLogs) {
          const scopeLogs = (rl.scopeLogs as Array<Record<string, unknown>>) ?? [];
          for (const sl of scopeLogs) {
            const records = (sl.logRecords as Array<Record<string, unknown>>) ?? [];
            for (const rec of records) {
              const attrs = flattenOtlpAttributes(rec.attributes);
              const body = rec.body as Record<string, unknown> | undefined;
              const name =
                typeof attrs['event.name'] === 'string'
                  ? attrs['event.name']
                  : typeof body?.stringValue === 'string'
                    ? body.stringValue
                    : 'log_record';
              const ev: OtlpCapturedEvent = {
                kind: 'log',
                received_at: now,
                name,
                duration_ms:
                  typeof attrs['duration_ms'] === 'number' ? attrs['duration_ms'] : undefined,
                attributes: attrs,
              };
              this.retainEvent(ev);
            }
          }
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ partialSuccess: {} }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_otlp_json', message: (err as Error).message }));
    }
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
    });
    this.server = null;
  }
}

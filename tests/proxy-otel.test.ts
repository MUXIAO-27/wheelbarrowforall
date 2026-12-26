import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { LocalProxyServer, OtlpHttpCollector } from '../packages/proxy-otel/src/index.ts';
import { HarvesterEngine } from '../packages/mcp-cli/src/harvester-engine.ts';

test('LocalProxyServer blocks SSRF, enforces size limits, decompresses gzip, and handles /v1/responses + Anthropic SSE', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-proxy-'));
  const engine = new HarvesterEngine({ dataDir, adapters: [] });

  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { stream?: boolean };
      const reqUrl = req.url ?? '/';

      if (reqUrl.includes('/v1/responses')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'gpt-resp',
            output: [
              { type: 'message', content: [{ type: 'output_text', text: 'Checking repo' }] },
              { type: 'function_call', call_id: 'fc_1', name: 'shell', arguments: '{"command":"pwd"}' },
            ],
            usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 },
          })
        );
        return;
      }

      if (reqUrl.includes('/v1/messages') && parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'message_start', message: { model: 'claude-s', usage: { input_tokens: 10 } } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'NO_COT' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello!' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'Read' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' } })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 5 } })}\n\n`);
        res.end();
        return;
      }

      // Gzip-compressed OpenAI Chat response
      const payload = JSON.stringify({
        model: 'mock-gpt',
        choices: [{ message: { role: 'assistant', content: 'gz ok', reasoning_content: 'MUST_DROP' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      res.end(zlib.gzipSync(payload));
    });
  });

  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upAddr = upstream.address() as { port: number };

  const proxy = new LocalProxyServer({
    port: 0,
    upstreamUrl: `http://127.0.0.1:${upAddr.port}`,
    maxRequestBytes: 2048,
    onExchange: (ex) => engine.ingestProxyExchange(ex),
  });
  const pInfo = await proxy.start();

  try {
    // 1. SSRF attempt with //evil.com MUST be rejected with HTTP 400
    const ssrfStatus = await new Promise<number>((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: pInfo.port, path: '//evil.com/steal', method: 'GET' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      r.on('error', reject);
      r.end();
    });
    assert.equal(ssrfStatus, 400);

    // 2. Oversized request body MUST return 413
    const tooBig = await fetch(`${pInfo.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(4096) }),
    });
    assert.equal(tooBig.status, 413);

    // 3. Gzip response decoded cleanly
    const rGz = await fetch(`${pInfo.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rGz.status, 200);
    await rGz.arrayBuffer();

    // 4. OpenAI /v1/responses captured
    const rResp = await fetch(`${pInfo.url}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-resp', input: 'where am i?' }),
    });
    assert.equal(rResp.status, 200);
    await rResp.text();

    // 5. Anthropic SSE streaming captured with thinking stripped
    const rAnth = await fetch(`${pInfo.url}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-s', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rAnth.status, 200);
    await rAnth.text();

    assert.equal(proxy.exchanges.length, 3);
    assert.equal(proxy.exchanges[0].assistant_content, 'gz ok');
    assert.equal(proxy.exchanges[1].protocol, 'openai-responses');
    assert.equal(proxy.exchanges[1].tool_calls[0].name, 'shell');
    assert.equal(proxy.exchanges[2].protocol, 'anthropic');
    assert.equal(proxy.exchanges[2].assistant_content, 'Hello!');
    assert.equal(proxy.exchanges[2].tool_calls[0].name, 'Read');
    assert.ok(!JSON.stringify(proxy.exchanges[2]).includes('NO_COT'));

    // Verify persistence into SQLite!
    assert.equal(engine.store.listProxyExchanges().length, 3);
    assert.equal(engine.store.countSessions(), 3);
  } finally {
    await proxy.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('OtlpHttpCollector persists events and enforces payload size limit', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-otlp-'));
  const engine = new HarvesterEngine({ dataDir, adapters: [] });
  const otlp = new OtlpHttpCollector({
    port: 0,
    maxBodyBytes: 1024,
    onEvent: (ev) => engine.ingestOtlpEvent(ev),
  });
  const info = await otlp.start();
  try {
    const r1 = await fetch(`${info.url}/v1/traces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    name: 'codex.turn',
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '1250000000',
                    attributes: [{ key: 'codex.turn.e2e_duration_ms', value: { intValue: '250' } }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    assert.equal(r1.status, 200);
    assert.equal(engine.store.listTelemetryEvents().length, 1);

    const tooLarge = await fetch(`${info.url}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'x'.repeat(2048),
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await otlp.stop();
    engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Regression: proxy preserves upstream base path, caps in-memory ring buffer, and skips truncated gzip decode', async () => {
  const seenPaths: string[] = [];
  const upstream = http.createServer((req, res) => {
    seenPaths.push(req.url ?? '');
    req.resume();
    req.on('end', () => {
      if ((req.url ?? '').includes('big-gz')) {
        const big = zlib.gzipSync(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'x'.repeat(4096) } }] }));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
        res.end(big);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'm', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = (upstream.address() as { port: number }).port;

  const proxy = new LocalProxyServer({
    port: 0,
    upstreamUrl: `http://127.0.0.1:${upPort}/openai/v1`,
    maxCaptureBytes: 32,
    maxRetainedExchanges: 2,
  });
  const pInfo = await proxy.start();
  try {
    for (const p of ['/chat/completions?n=1', '/chat/completions?n=2', '/chat/completions?n=3']) {
      const r = await fetch(`${pInfo.url}${p}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      });
      await r.text();
    }
    assert.deepEqual(seenPaths, [
      '/openai/v1/chat/completions?n=1',
      '/openai/v1/chat/completions?n=2',
      '/openai/v1/chat/completions?n=3',
    ]);
    assert.equal(proxy.exchanges.length, 2, 'Ring buffer must cap retained exchanges');

    const rBig = await fetch(`${pInfo.url}/big-gz`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'gz' }] }),
    });
    await rBig.arrayBuffer();
    const last = proxy.exchanges[proxy.exchanges.length - 1];
    assert.equal(last.truncated_capture, true);
    assert.equal(last.assistant_content, '', 'Truncated gzip must not decode binary garbage');
  } finally {
    await proxy.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { Client, ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/client';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const options = {
  platform: 'node', external: ['@langchain/*', '@modelcontextprotocol/*', 'zod', 'p-retry'],
  tempDir: resolve('.runtime/tmp')
};
const { createMcpClientAdapter } = await importTypeScriptModule('src/main/plugins/mcp/mcp-client-adapter.ts', options);
const { isRetryableMcpReadFailure } = await importTypeScriptModule('src/main/plugins/mcp/mcp-request-retry.ts', options);
const { McpTransportMessageTooLargeError } = await importTypeScriptModule('src/main/plugins/mcp/mcp-bounded-fetch.ts', options);
const server = {
  id: 'fixture', name: 'Fixture', enabled: true, transport: 'http', riskLevel: 'medium',
  url: 'https://mcp.invalid/mcp', allowedTools: ['query'], status: 'ready', tools: 1
};
const remoteTool = {
  name: 'query', inputSchema: { type: 'object', properties: { value: { type: 'number' } } },
  annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false }
};
const immediate = () => new Promise(resolve => setImmediate(resolve));

function clock(t, random = 0.5) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => random);
}

function fixture(t, intercept = () => undefined, config = server) {
  const calls = [];
  const clients = [];
  const closed = new Set();
  const originalConnect = Client.prototype.connect;
  const originalClose = Client.prototype.close;
  t.mock.method(Client.prototype, 'connect', function (...args) {
    clients.push(this);
    return originalConnect.apply(this, args);
  });
  t.mock.method(Client.prototype, 'close', async function (...args) {
    await originalClose.apply(this, args);
    closed.add(this);
  });
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const message = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const call = { url: String(url), method: init.method ?? 'GET', message, signal: init.signal };
    calls.push(call);
    const intercepted = await intercept(call, { calls, clients, closed });
    if (intercepted !== undefined) return intercepted;
    if (call.method === 'GET') return new Response(null, { status: 405 });
    if (message.method === 'server/discover') {
      return Response.json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'legacy fixture' } });
    }
    if (message.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }
    } });
    if (message.method === 'tools/list') {
      return Response.json({ jsonrpc: '2.0', id: message.id, result: { tools: [remoteTool] } });
    }
    if (message.method === 'tools/call') {
      return Response.json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
    return new Response(null, { status: 202 });
  });
  const adapter = createMcpClientAdapter();
  t.after(() => adapter.close());
  return {
    adapter, calls, clients, closed,
    load: signal => adapter.loadTools('run', [config], signal ?? new AbortController().signal),
    count: method => calls.filter(call => call.message?.method === method).length
  };
}

test('MCP connection and discovery share four jittered attempts and close failed clients before retry', async t => {
  clock(t);
  let discovery = 0;
  let reads = 0;
  const f = fixture(t, (call, { clients, closed }) => {
    if (call.message?.method === 'server/discover') {
      discovery++;
      for (const previous of clients.slice(0, -1)) assert.equal(closed.has(previous), true);
      if (discovery === 1) return new Response(null, { status: 503 });
    }
    if (call.message?.method === 'tools/list') {
      reads++;
      if (reads === 1) throw new TypeError('fetch failed');
      if (reads === 2) throw new DOMException('request timed out', 'TimeoutError');
    }
  });
  const result = f.load();
  await immediate();
  for (const [delay, attempts] of [[1_500, 2], [3_000, 3], [6_000, 4]]) {
    t.mock.timers.tick(delay - 1);
    await immediate();
    assert.equal(discovery, attempts - 1);
    t.mock.timers.tick(1);
    await immediate();
    assert.equal(discovery, attempts);
  }
  assert.equal((await result).length, 1);
  assert.equal(f.clients.length, 4);
  assert.equal(f.closed.size, 3);
  assert.equal(f.count('tools/list'), 3);
});

test('MCP retry budget is exhausted after four sends, including 408/425/429 and 5xx', async t => {
  for (const status of [408, 425, 429, 500, 503, 599]) {
    await t.test(String(status), async t => {
      clock(t);
      const f = fixture(t, () => new Response(null, { status }));
      const rejected = assert.rejects(f.load(), error => error.status === status);
      await immediate();
      for (const delay of [1_500, 3_000, 6_000]) {
        t.mock.timers.tick(delay);
        await immediate();
      }
      await rejected;
      assert.equal(f.calls.length, 4, 'SDK probe must not retry a transient status internally');
      assert.equal(f.closed.size, 4);
    });
  }
});

test('MCP keeps Retry-After seconds and dates through SDK errors without leaking response bodies', async t => {
  for (const hint of ['5', new Date(Date.now() + 5_000).toUTCString()]) {
    await t.test(hint === '5' ? 'seconds' : 'date', async t => {
      clock(t);
      const now = Date.now();
      const header = hint === '5' ? hint : new Date(Math.ceil(now / 1_000) * 1_000 + 5_000).toUTCString();
      t.mock.method(Date, 'now', () => now);
      let cancelled = 0;
      const f = fixture(t, call => {
        if (call.message?.method === 'tools/list' && f.count('tools/list') === 1) {
          return new Response(new ReadableStream({ cancel() { cancelled++; } }), {
            status: 429, headers: { 'Retry-After': header }
          });
        }
      });
      const result = f.load();
      await immediate();
      const total = hint === '5' ? 5_000 : Date.parse(header) - now;
      t.mock.timers.tick(total - 1_500);
      await immediate();
      t.mock.timers.tick(1_499);
      await immediate();
      assert.equal(f.clients.length, 1);
      t.mock.timers.tick(1);
      await immediate();
      assert.equal((await result).length, 1);
      assert.equal(f.clients.length, 2);
      assert.equal(cancelled, 1, 'discarded transient responses release their body');
    });
  }
});

test('MCP cancellation preserves the reason before a request, during backoff, and during discovery', async t => {
  await t.test('pre-aborted', async t => {
    const f = fixture(t);
    const run = new AbortController();
    const reason = new Error('caller cancelled');
    run.abort(reason);
    await assert.rejects(f.load(run.signal), error => error === reason);
    assert.equal(f.calls.length, 0);
  });
  for (const active of [false, true]) {
    await t.test(active ? 'active read' : 'Retry-After wait', async t => {
      clock(t);
      const run = new AbortController();
      const reason = new Error('caller cancelled');
      const f = fixture(t, call => {
        if (!active) return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
        if (call.message?.method === 'tools/list') return new Promise((resolve, reject) => {
          call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true });
        });
      });
      const rejected = assert.rejects(f.load(run.signal), error => error === reason);
      await immediate();
      run.abort(reason);
      await rejected;
      t.mock.timers.tick(120_000);
      await immediate();
      assert.equal(f.clients.length, 1);
      assert.equal(f.closed.size, 1);
    });
  }
});

test('MCP initialization timeout gets a fresh deadline and client for the next attempt', async t => {
  clock(t);
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  const f = fixture(t, call => {
    if (call.message?.method === 'server/discover' && f.clients.length === 1) {
      return new Promise((resolve, reject) => {
        call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true });
      });
    }
  });
  const result = f.load();
  await immediate();
  deadlines[0].abort(new DOMException('deadline', 'TimeoutError'));
  await immediate();
  t.mock.timers.tick(1_500);
  await immediate();
  assert.equal((await result).length, 1);
  assert.equal(f.clients.length, 2);
  assert.equal(deadlines[1].signal.aborted, false);
});

test('MCP auth, validation, protocol and inbound size errors are terminal', async t => {
  for (const status of [400, 401, 403, 422]) {
    await t.test(String(status), async t => {
      const f = fixture(t, call => call.message?.method === 'tools/list' ? new Response(null, { status }) : undefined);
      await assert.rejects(f.load());
      assert.equal(f.clients.length, 1);
      assert.equal(f.count('tools/list'), 1);
    });
  }
  await t.test('size overrides a retryable status', async t => {
    const f = fixture(t, () => new Response('x', { status: 503, headers: { 'Content-Length': String(2 ** 21) } }));
    await assert.rejects(f.load(), /MCP inbound message exceeded/u);
    assert.equal(f.calls.length, 1);
  });
  await t.test('schema', async t => {
    const f = fixture(t, call => call.message?.method === 'tools/list' ?
      Response.json({ jsonrpc: '2.0', id: call.message.id, result: { tools: 'invalid' } }) : undefined);
    await assert.rejects(f.load());
    assert.equal(f.clients.length, 1);
  });
  for (const error of [new ProtocolError(-32602, 'network timeout'),
    new SdkError(SdkErrorCode.InvalidResult, 'network timeout'), new SyntaxError('timeout'),
    new McpTransportMessageTooLargeError(1), new DOMException('timeout', 'AbortError')]) {
    assert.equal(isRetryableMcpReadFailure(error), false);
  }
  for (const code of [SdkErrorCode.RequestTimeout, SdkErrorCode.ConnectionClosed, SdkErrorCode.NotConnected]) {
    assert.equal(isRetryableMcpReadFailure(new SdkError(code, 'fixture')), true);
  }
});

test('MCP unsafe tools/call never retries even when remote hints claim read-only and idempotent', async t => {
  for (const failure of ['503', '429', 'network', 'timeout', 'remote-error']) {
    await t.test(failure, async t => {
      const f = fixture(t, call => {
        if (call.message?.method !== 'tools/call') return;
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure === 'timeout') throw new DOMException('timed out', 'TimeoutError');
        if (failure === 'remote-error') return Response.json({ jsonrpc: '2.0', id: call.message.id,
          result: { isError: true, content: [{ type: 'text', text: 'remote operation failed' }] } });
        return new Response(null, { status: Number(failure), headers: { 'Retry-After': '60' } });
      });
      const [tool] = await f.load();
      await assert.rejects(tool.invoke({ value: 1 }));
      assert.equal(f.count('tools/call'), 1);
      assert.equal(f.clients.length, 1);
    });
  }
});

test('MCP stdio initialization does not retry arbitrary process startup', async t => {
  let connections = 0;
  t.mock.method(Client.prototype, 'connect', async () => {
    connections++;
    throw new SdkError(SdkErrorCode.RequestTimeout, 'fixture timeout');
  });
  const adapter = createMcpClientAdapter();
  t.after(() => adapter.close());
  await assert.rejects(adapter.loadTools('stdio', [{ ...server, transport: 'stdio', command: 'fixture-no-spawn' }],
    new AbortController().signal));
  assert.equal(connections, 1);
});

test('MCP stdio retries tools/list on its existing client without replaying process startup', async t => {
  clock(t);
  let connections = 0;
  let reads = 0;
  t.mock.method(Client.prototype, 'connect', async () => { connections++; });
  t.mock.method(Client.prototype, 'listTools', async () => {
    if (++reads < 4) throw new SdkError(SdkErrorCode.RequestTimeout, 'fixture timeout');
    return { tools: [remoteTool] };
  });
  const adapter = createMcpClientAdapter();
  t.after(() => adapter.close());
  const loading = adapter.loadTools('stdio-read', [{ ...server, transport: 'stdio', command: 'fixture-no-spawn' }],
    new AbortController().signal);
  await immediate();
  for (const delay of [1_500, 3_000, 6_000]) {
    t.mock.timers.tick(delay);
    await immediate();
  }
  assert.equal((await loading).length, 1);
  assert.equal(connections, 1);
  assert.equal(reads, 4);
});

test('MCP legacy SSE and HTTP fallback keep one four-attempt budget and Retry-After', async t => {
  for (const fallback of [false, true]) {
    await t.test(fallback ? 'HTTP to SSE fallback' : 'configured SSE', async t => {
      clock(t);
      let cancelled = 0;
      const f = fixture(t, call => {
        if (call.method !== 'GET') return new Response(null, { status: 404 });
        return new Response(new ReadableStream({ cancel() { cancelled++; } }), {
          status: 503, headers: { 'Retry-After': '10' }
        });
      }, { ...server, transport: fallback ? 'http' : 'sse' });
      const rejected = assert.rejects(f.load(), error => fallback ? error.cause.status === 503 : error.status === 503);
      await immediate();
      for (let attempt = 1; attempt <= 3; attempt++) {
        t.mock.timers.tick(10_000 - [1_500, 3_000, 6_000][attempt - 1]);
        await immediate();
        t.mock.timers.tick([1_500, 3_000, 6_000][attempt - 1] - 1);
        await immediate();
        assert.equal(f.calls.filter(call => call.method === 'GET').length, attempt);
        t.mock.timers.tick(1);
        await immediate();
      }
      await rejected;
      assert.equal(f.calls.filter(call => call.method === 'GET').length, 4);
      assert.equal(cancelled, 4);
      assert.equal(f.clients.length, fallback ? 8 : 4);
      assert.equal(f.closed.size, f.clients.length);
      t.mock.timers.tick(120_000);
      await immediate();
      assert.equal(f.calls.filter(call => call.method === 'GET').length, 4, 'EventSource must not reconnect outside the budget');
    });
  }
});

test('MCP full discovery bodies can retry a disconnect while complete malformed JSON stays terminal', async t => {
  for (const malformed of [false, true]) {
    await t.test(malformed ? 'malformed JSON' : 'partial body disconnect', async t => {
      clock(t);
      const f = fixture(t, call => {
        if (call.message?.method !== 'tools/list' || f.count('tools/list') > 1) return;
        if (malformed) return new Response('{', { headers: { 'Content-Type': 'application/json' } });
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(Buffer.from('{"jsonrpc":"2.0"'));
          controller.error(new TypeError('terminated'));
        } }), { headers: { 'Content-Type': 'application/json' } });
      });
      const loading = f.load();
      const outcome = malformed ? assert.rejects(loading) : loading;
      await immediate();
      if (!malformed) {
        t.mock.timers.tick(1_500);
        await immediate();
        assert.equal((await outcome).length, 1);
        assert.equal(f.clients.length, 2);
      } else {
        await outcome;
        assert.equal(f.clients.length, 1);
      }
    });
  }
});

test('MCP legacy SSE discovery retires a disconnected stream before retry without hidden reconnects', async t => {
  clock(t);
  const streams = [];
  let reads = 0;
  const f = fixture(t, call => {
    if (call.method === 'GET') {
      return new Response(new ReadableStream({ start(controller) {
        streams.push(controller);
        controller.enqueue(Buffer.from('event: endpoint\ndata: /messages\n\n'));
        call.signal.addEventListener('abort', () => controller.error(call.signal.reason), { once: true });
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    let result;
    if (call.message?.method === 'initialize') result = {
      protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }
    };
    if (call.message?.method === 'tools/list') {
      if (++reads === 1) {
        streams.at(-1).error(new TypeError('terminated'));
        return new Response(null, { status: 202 });
      }
      result = { tools: [remoteTool] };
    }
    if (result !== undefined) streams.at(-1).enqueue(Buffer.from(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: call.message.id, result
    })}\n\n`));
    return new Response(null, { status: 202 });
  }, { ...server, transport: 'sse' });
  const loading = f.load();
  await immediate();
  assert.equal(reads, 1);
  assert.equal(f.closed.size, 1);
  t.mock.timers.tick(1_499);
  await immediate();
  assert.equal(streams.length, 1);
  t.mock.timers.tick(1);
  await immediate();
  assert.equal((await loading).length, 1);
  assert.equal(reads, 2);
  assert.equal(streams.length, 2);
  assert.equal(f.clients.length, 2);
});

test('MCP cancellation stops legacy SSE start even when no endpoint event arrives', async t => {
  const run = new AbortController();
  const reason = new Error('cancel pending SSE endpoint');
  let streamAborted = 0;
  const f = fixture(t, call => {
    assert.equal(call.method, 'GET');
    return new Response(new ReadableStream({ start(controller) {
      call.signal.addEventListener('abort', () => {
        streamAborted++;
        controller.error(call.signal.reason);
      }, { once: true });
    } }), {
      headers: { 'Content-Type': 'text/event-stream' }
    });
  }, { ...server, transport: 'sse' });
  const rejected = assert.rejects(f.load(run.signal), error => error === reason);
  await immediate();
  run.abort(reason);
  await rejected;
  assert.equal(f.clients.length, 1);
  assert.equal(f.closed.size, 1);
  assert.ok(f.calls[0].signal.aborted);
  assert.equal(streamAborted, 1);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {createMcpClientAdapter} = await importTypeScriptModule('src/main/plugins/mcp/mcp-client-adapter.ts', {
  platform: 'node', external: ['@langchain/*', '@modelcontextprotocol/*', 'zod'], tempDir: resolve('.runtime/tmp')
});

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForReceiptEvent(path, event) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf8').trim();
      if (content) {
        const record = content.split('\n').map(JSON.parse).find(item => item.event === event);
        if (record) return record;
      }
    }
    await delay(10);
  }
  throw new Error(`mcp_fixture_event_timeout:${event}`);
}

async function waitForProcessExit(pid) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code === 'ESRCH') return;
      throw error;
    }
    await delay(10);
  }
  throw new Error(`mcp_fixture_process_still_alive:${pid}`);
}

function fixtureServer(receiptPath, initializeDelayMs = 0) {
  return {
    id: 'receipt',
    name: 'Local fixture',
    enabled: true,
    transport: 'stdio',
    preset: false,
    riskLevel: 'medium',
    command: `"${process.execPath}" "${resolve('tests/fixtures/mcp/receipt-server.mjs')}" "${receiptPath}" "${initializeDelayMs}"`,
    allowedTools: ['query'],
    status: 'ready',
    tools: 1
  };
}


test('connected MCP tools outlive initialization timeout but still obey run cancellation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-mcp-lifetime-'));
  const adapter = createMcpClientAdapter();
  const run = new AbortController();
  const initialization = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => ms === 15_000 ? initialization.signal : timeout(ms));
  try {
    const receiptPath = join(dir, 'receipts.jsonl');
    const tools = await adapter.loadTools('run', [{id: 'receipt', name: 'Local fixture', enabled: true,
      transport: 'stdio', preset: false, riskLevel: 'medium',
      command: `"${process.execPath}" "${resolve('tests/fixtures/mcp/receipt-server.mjs')}" "${receiptPath}"`,
      allowedTools: ['query'], status: 'ready', tools: 1}], run.signal);
    const query = tools.find(tool => tool.name === 'receipt_query');
    assert.ok(query);
    await query.invoke({requestId: 'before'});
    initialization.abort(new DOMException('Initialization deadline', 'TimeoutError'));
    await query.invoke({requestId: 'after'});
    run.abort(new Error('run_cancelled'));
    await assert.rejects(query.invoke({requestId: 'cancelled'}), /run_cancelled/);
    const receipts = readFileSync(receiptPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(receipts.filter(r => r.event === 'query').map(r => r.requestId), ['before', 'after']);
  } finally {
    await adapter.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('explicit Exa MCP selection retains search and unrelated tools without a builtin alias', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-mcp-explicit-search-'));
  const adapter = createMcpClientAdapter();
  const run = new AbortController();
  try {
    const receiptPath = join(dir, 'receipts.jsonl');
    const fixture = fixtureServer(receiptPath);
    const server = {
      ...fixture, id: 'exa-hosted', name: 'Explicit Exa fixture', preset: true,
      command: `${fixture.command} search`,
      allowedTools: ['web_search_exa', 'query', 'web_search_advanced_exa'], tools: 3
    };
    const tools = await adapter.loadTools('explicit-search', [server], run.signal);
    assert.deepEqual(tools.map(tool => tool.name), [
      'exa-hosted_query', 'exa-hosted_web_search_advanced_exa', 'exa-hosted_web_search_exa'
    ]);
    assert.equal(tools.some(tool => tool.name === 'web_search' || tool.name.endsWith('_write')), false);
    for (const tool of tools) {
      assert.match(tool.description, /enabled external MCP tool/);
      assert.equal(tool.metadata.mcpContract.runtimeToolName, tool.name);
      assert.equal(tool.metadata.mcpContract.remoteToolName, tool.name.slice('exa-hosted_'.length));
      await tool.invoke({requestId: tool.name});
    }
    const receipts = readFileSync(receiptPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(receipts.filter(receipt => receipt.requestId).map(receipt => receipt.event),
      ['query', 'web_search_advanced_exa', 'web_search_exa']);
    assert.deepEqual(await adapter.loadTools('unselected-search', [{...server, allowedTools: []}], run.signal), []);
  } finally {
    await adapter.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('release aborts and drains an MCP connection that has not registered its client yet', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-mcp-release-race-'));
  const receiptPath = join(dir, 'receipts.jsonl');
  const adapter = createMcpClientAdapter();
  let pid;
  try {
    const loading = adapter.loadTools('release-race', [fixtureServer(receiptPath, 1_500)], new AbortController().signal);
    const initializing = await waitForReceiptEvent(receiptPath, 'initialize');
    pid = initializing.pid;

    await adapter.release('release-race');
    await assert.rejects(loading, /mcp_initialization_aborted|mcp_session_released/);
    await waitForProcessExit(pid);
  } finally {
    await adapter.close().catch(() => undefined);
    if (pid !== undefined) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
      await waitForProcessExit(pid).catch(() => undefined);
    }
    rmSync(dir, {recursive: true, force: true});
  }
});

test('adapter close is terminal and waits for in-flight MCP initialization to stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-mcp-close-race-'));
  const receiptPath = join(dir, 'receipts.jsonl');
  const adapter = createMcpClientAdapter();
  let pid;
  try {
    const loading = adapter.loadTools('close-race', [fixtureServer(receiptPath, 1_500)], new AbortController().signal);
    const initializing = await waitForReceiptEvent(receiptPath, 'initialize');
    pid = initializing.pid;

    const closing = adapter.close();
    await closing;
    await assert.rejects(loading, /mcp_initialization_aborted|mcp_session_released/);
    await waitForProcessExit(pid);
    await assert.rejects(
      adapter.loadTools('after-close', [], new AbortController().signal),
      /mcp_adapter_closed/
    );
    assert.equal(adapter.close(), closing, 'concurrent close callers share the same shutdown promise');
  } finally {
    await adapter.close().catch(() => undefined);
    if (pid !== undefined) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
      await waitForProcessExit(pid).catch(() => undefined);
    }
    rmSync(dir, {recursive: true, force: true});
  }
});

test('adapter close joins a release that was already in progress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-mcp-release-close-race-'));
  const receiptPath = join(dir, 'receipts.jsonl');
  const adapter = createMcpClientAdapter();
  let pid;
  try {
    const loading = adapter.loadTools('release-close-race', [fixtureServer(receiptPath, 1_500)], new AbortController().signal);
    const initializing = await waitForReceiptEvent(receiptPath, 'initialize');
    pid = initializing.pid;

    const releasing = adapter.release('release-close-race');
    const closing = adapter.close();
    await closing;
    await releasing;
    await assert.rejects(loading, /mcp_initialization_aborted|mcp_session_released/);
    await waitForProcessExit(pid);
  } finally {
    await adapter.close().catch(() => undefined);
    if (pid !== undefined) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
      await waitForProcessExit(pid).catch(() => undefined);
    }
    rmSync(dir, {recursive: true, force: true});
  }
});


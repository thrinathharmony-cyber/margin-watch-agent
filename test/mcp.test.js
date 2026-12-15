// Needs `npm install` (the MCP SDK).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('MCP server lists the seven tools and keeps the same guardrails', async () => {
  const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-mcp-'));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/mcp.js'], cwd: ROOT, env: { ...process.env, STATE_DIR } }));
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 7);
    for (const t of tools) assert.ok(t.annotations.title && typeof t.annotations.readOnlyHint === 'boolean', t.name);

    const item = await client.callTool({ name: 'get_item', arguments: { vendor: 'Northwind Traders', item_code: '10412' } });
    assert.equal(JSON.parse(item.content[0].text).shelf_price, 0.69);

    const low = await client.callTool({ name: 'propose_price', arguments: { vendor: 'Northwind Traders', item_code: '10412', new_shelf_price: 0.1, reason: 'test' } });
    assert.equal(low.isError, true);
    assert.match(low.content[0].text, /refused/);
  } finally {
    await client.close();
  }
});

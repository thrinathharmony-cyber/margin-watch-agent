#!/usr/bin/env node
// The same tools over MCP (stdio), so Claude Desktop, Claude Code or any MCP client can drive them.
// Shelf prices still only change in `npm run review`: no tool here can change one.
//   node src/mcp.js          invoices come from the saved reads in data/extracted
//   node src/mcp.js --live   invoices are read by Claude (needs ant auth login or ANTHROPIC_API_KEY)
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openStore } from './store.js';
import { createTools } from './tools.js';
import { meter } from './agent.js';

const HINTS = {
  list_inbox: { title: 'List new invoices', readOnlyHint: true, destructiveHint: false },
  read_invoice: { title: 'Read an invoice', readOnlyHint: false, destructiveHint: false }, // marks the file as read
  record_costs: { title: 'Record costs from an invoice', readOnlyHint: false, destructiveHint: true }, // overwrites case costs
  get_item: { title: 'Look up an item', readOnlyHint: true, destructiveHint: false },
  find_other_vendors: { title: 'Find the item at other vendors', readOnlyHint: true, destructiveHint: false },
  propose_price: { title: 'Propose a shelf price', readOnlyHint: false, destructiveHint: false },
  flag_for_review: { title: 'Flag for a person', readOnlyHint: false, destructiveHint: false },
};

const store = openStore(process.env.STATE_DIR);
let client = null;
if (process.argv.includes('--live')) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  client = meter(new Anthropic(), store);
}
const tools = createTools({ store, client });
const server = new Server({ name: 'margin-watch', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: tools.definitions.map(({ name, description, input_schema }) => ({ name, description, inputSchema: input_schema, annotations: HINTS[name] })),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const out = await tools.call(params.name, params.arguments, 'mcp');
  return { content: [{ type: 'text', text: JSON.stringify(out.error ?? out.result) }], ...(out.error && { isError: true }) };
});

await server.connect(new StdioServerTransport());

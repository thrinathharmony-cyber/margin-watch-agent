#!/usr/bin/env node
// node src/run.js           scripted run, no API key needed
// node src/run.js --live    Claude reads the invoices and makes the calls
import { openStore } from './store.js';
import { createTools } from './tools.js';
import { runScripted } from './scripted.js';
import { runAgent, meter } from './agent.js';
import { writeReport } from './report.js';

const store = openStore();
const live = process.argv.includes('--live');
let tools;
if (live) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk'); // only needed here, so the demo runs without npm install
  const client = meter(new Anthropic(), store);
  tools = createTools({ store, client });
  console.log(await runAgent(client, tools));
} else {
  tools = createTools({ store });
  await runScripted(tools);
}

writeReport(store);
const q = store.queue();
console.log(`${q.filter((p) => p.type === 'price' && p.status === 'waiting').length} price proposals waiting for approval, ${q.filter((p) => p.type === 'flag' && p.status === 'open').length} flags open`);
console.log('see out/report.html, then `npm run review`');

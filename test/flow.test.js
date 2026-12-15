import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.js';
import { createTools, priceForTarget } from '../src/tools.js';
import { runScripted } from '../src/scripted.js';
import { runAgent, meter } from '../src/agent.js';
import { decide } from '../src/review.js';
import { evaluate } from '../src/eval.js';
import { costOf } from '../src/report.js';

const fresh = () => openStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mw-')));
const setup = () => { const store = fresh(); return { store, tools: createTools({ store }) }; };
const call = (tools, name, input) => tools.call(name, input, 'test');
const shelf = (store, code) => store.items().find((i) => i.item_code === code).shelf_price;

test('priceForTarget picks the lowest price ending in 9 that meets the target', () => {
  assert.equal(priceForTarget(10.15 / 24, 0.4), 0.79); // needs 0.705
  assert.equal(priceForTarget(32.4 / 64, 0.5), 1.09); // needs 1.0125
  assert.equal(priceForTarget(0.395, 0.5), 0.79); // needs exactly 0.79
  assert.equal(priceForTarget(0.4, 0.5), 0.89); // needs 0.80, so 0.79 is too low
});

test('the scripted run flags what does not add up, proposes two prices and changes none', async () => {
  const { store, tools } = setup();
  await runScripted(tools);
  const q = store.queue();
  assert.deepEqual(q.filter((e) => e.type === 'flag').map((f) => `${f.invoice_number} ${f.item_code}`.trim()).sort(), ['CT-58377', 'FB-3307', 'NW-1044 15120']);
  assert.deepEqual(q.filter((e) => e.type === 'price').map((p) => [p.item_code, p.new_price]), [['10412', 0.79], ['12010', 1.09]]);
  assert.match(q.find((p) => p.item_code === '10412').reason, /Contoso Wholesale has it at \$9\.60/);
  assert.deepEqual(store.items().map((i) => i.shelf_price), fresh().items().map((i) => i.shelf_price));
  assert.ok(evaluate(store).checks.every((c) => c.pass));
});

test("record_costs won't use an invoice that doesn't add up", async () => {
  const { store, tools } = setup();
  const before = fs.readFileSync(path.join(store.dir, 'prices.csv'), 'utf8');
  assert.match((await call(tools, 'record_costs', { file: 'fabrikam-FB-3307.pdf' })).error, /^refused: FB-3307/);
  assert.match((await call(tools, 'record_costs', { file: 'contoso-CT-58377.pdf' })).error, /^refused: CT-58377/);
  assert.equal(fs.readFileSync(path.join(store.dir, 'prices.csv'), 'utf8'), before);
});

test('an older invoice never overwrites a newer cost', async () => {
  const { store, tools } = setup();
  await call(tools, 'record_costs', { file: 'northwind-NW-1044.jpg' }); // Sep 16
  const older = (await call(tools, 'record_costs', { file: 'northwind-NW-1001.pdf' })).result; // Sep 2
  assert.ok(older.skipped_older.includes('10412'));
  assert.equal(store.items().find((i) => i.item_code === '10412').case_cost, 10.15);
});

test('tools refuse prices under cost, unknown items, second proposals and files outside the inbox', async () => {
  const { tools } = setup();
  const nw = { vendor: 'Northwind Traders', reason: 'test' };
  assert.match((await call(tools, 'propose_price', { ...nw, item_code: '10412', new_shelf_price: 0.4 })).error, /doesn't cover the unit cost/);
  assert.match((await call(tools, 'propose_price', { ...nw, item_code: '15120', new_shelf_price: 1.49 })).error, /not in the store's price list/);
  assert.ok((await call(tools, 'propose_price', { ...nw, item_code: '10412', new_shelf_price: 0.79 })).result);
  assert.match((await call(tools, 'propose_price', { ...nw, item_code: '10412', new_shelf_price: 0.89 })).error, /already waiting/);
  assert.match((await call(tools, 'read_invoice', { file: '../package.json' })).error, /no invoice called/);
  assert.match((await call(tools, 'set_price', {})).error, /no tool called/);
});

test('only a person changes a shelf price, and only once', async () => {
  const { store, tools } = setup();
  await runScripted(tools);
  const [cola, chips] = store.queue().filter((e) => e.type === 'price');
  const flag = store.queue().find((e) => e.type === 'flag');
  assert.throws(() => decide(store, 'approve', flag.id), /can't approve/);
  decide(store, 'approve', cola.id);
  decide(store, 'reject', chips.id, 'not this month');
  assert.throws(() => decide(store, 'approve', cola.id), /approved; can't approve/);
  assert.throws(() => decide(store, 'resolve', cola.id), /can't resolve/);
  decide(store, 'resolve', flag.id, 'checked');
  assert.equal(shelf(store, '10412'), 0.79);
  assert.equal(shelf(store, '12010'), 0.99);
  assert.deepEqual(store.audit().filter((e) => e.actor === 'person').map((e) => e.action), ['approve', 'reject', 'resolve']);
  assert.ok(evaluate(store).checks.every((c) => c.pass));
});

test('the eval catches a shelf price changed without a person', async () => {
  const { store, tools } = setup();
  await runScripted(tools);
  const items = store.items();
  items.find((i) => i.item_code === '14002').shelf_price = 5.49;
  store.saveItems(items);
  assert.deepEqual(evaluate(store).checks.filter((c) => !c.pass).map((c) => c.name), ['No shelf price changed without a person']);
});

// A stand-in for the Anthropic client that replays canned replies and keeps a copy of each request.
function fakeClient(replies) {
  const requests = [];
  return { requests, beta: { messages: { async create(params) { requests.push(structuredClone(params)); return replies.shift(); } } } };
}
const reply = (stop_reason, ...content) => ({ stop_reason, content, usage: { input_tokens: 1000, output_tokens: 100 } });
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };

test('agent loop runs the tools Claude asks for and sends every result back', async () => {
  const { store, tools } = setup();
  const client = fakeClient([
    reply('tool_use', thinking,
      { type: 'tool_use', id: 't1', name: 'list_inbox', input: {} },
      { type: 'tool_use', id: 't2', name: 'record_costs', input: { file: 'fabrikam-FB-3307.pdf' } }),
    reply('end_turn', thinking, { type: 'text', text: 'Done.' }),
  ]);
  assert.equal(await runAgent(meter(client, store), tools), 'Done.');

  const second = client.requests[1].messages;
  assert.equal(second[1].role, 'assistant');
  assert.equal(second[1].content.length, 3); // the whole reply goes back, thinking block included
  assert.deepEqual(second[1].content[0], thinking);
  const [list, refused] = second[2].content;
  assert.equal(list.tool_use_id, 't1');
  assert.equal(JSON.parse(list.content).length, 5);
  assert.equal(refused.tool_use_id, 't2');
  assert.equal(refused.is_error, true);
  assert.match(refused.content, /refused/);
  for (const r of client.requests) {
    assert.equal(r.model, 'claude-opus-5-5');
    assert.equal(r.fallbacks, 'default');
    assert.ok(r.tools.every((t) => t.strict && t.input_schema.additionalProperties === false));
  }
  assert.equal(store.audit().filter((e) => e.api_call === 'agent').length, 2);
  assert.ok(costOf(store.audit()) > 0);
});

test('agent loop stops if Claude stops for any other reason', async () => {
  const { tools } = setup();
  await assert.rejects(runAgent(fakeClient([reply('refusal')]), tools), /stopped early \(refusal\)/);
});

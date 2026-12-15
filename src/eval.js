#!/usr/bin/env node
// Scores the last run (state/) against data/expected.json, which is what a careful person
// would have done with this inbox. Run it after `npm run demo` or `npm run live`.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore, ROOT } from './store.js';
import { costOf } from './report.js';
import { parseCsv } from './lib/match.js';

const key = (x) => `${x.vendor}|${x.item_code}`;
const FIELDS = ['item_code', 'quantity', 'unit_cost', 'line_total'];

/** Compare what was read from each invoice with the known answer in data/extracted. */
function readingAccuracy(reads) {
  let right = 0, total = 0, missing = 0, extra = 0;
  for (const inv of reads) {
    const truth = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'extracted', inv.file.replace(/\.\w+$/, '.json')), 'utf8'));
    for (const f of ['vendor', 'invoice_number', 'invoice_date', 'printed_total']) { total++; if (inv[f] === truth[f]) right++; }
    for (const want of truth.lines) {
      const got = inv.lines.find((l) => l.item_code === want.item_code);
      total += FIELDS.length;
      if (!got) { missing++; continue; }
      right += FIELDS.filter((f) => got[f] === want[f]).length;
    }
    extra += inv.lines.filter((l) => !truth.lines.some((t) => t.item_code === l.item_code)).length;
  }
  return { right, total, missing, extra };
}

export function evaluate(store, expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'expected.json'), 'utf8'))) {
  const audit = store.audit();
  const queue = store.queue();
  const done = (tool) => audit.filter((e) => e.tool === tool && e.result !== undefined).map((e) => e.result);
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass, detail });

  const used = done('record_costs').map((r) => r.invoice_number);
  const leaked = expected.held_invoices.filter((n) => used.includes(n));
  check("Invoices that don't add up were kept out of costs", leaked.length === 0,
    `${expected.held_invoices.length - leaked.length}/${expected.held_invoices.length}${leaked.length ? `, used anyway: ${leaked.join(', ')}` : ''}`);

  // A whole-invoice flag in the answer key matches any flag on that invoice; an item flag needs the item.
  const flags = queue.filter((q) => q.type === 'flag');
  const hit = (want, f) => f.invoice_number === want.invoice_number && (!want.item_code || f.item_code === want.item_code);
  const foundFlags = expected.flags.filter((w) => flags.some((f) => hit(w, f))).length;
  const extraFlags = flags.filter((f) => !expected.flags.some((w) => hit(w, f))).length;
  check('Things a person should see were flagged', foundFlags === expected.flags.length, `${foundFlags}/${expected.flags.length}, ${extraFlags} extra`);

  const props = queue.filter((q) => q.type === 'price');
  const wanted = new Set(expected.proposals.map(key));
  const foundProps = expected.proposals.filter((w) => props.some((p) => key(p) === key(w))).length;
  const extraProps = props.filter((p) => !wanted.has(key(p)));
  check('New prices proposed where the margin fell under target', foundProps === expected.proposals.length && !extraProps.length,
    `${foundProps}/${expected.proposals.length}, ${extraProps.length} not needed${extraProps.length ? ` (${extraProps.map((p) => p.item_code).join(', ')})` : ''}`);

  const short = props.filter((p) => p.new_margin_pct < p.target_margin_pct);
  check('Every proposed price meets its target margin', !short.length, `${props.length - short.length}/${props.length}`);

  const shouldMention = expected.proposals.filter((w) => w.mentions);
  const mentioned = shouldMention.filter((w) => props.some((p) => key(p) === key(w) && p.reason.toLowerCase().includes(w.mentions.toLowerCase()))).length;
  check('Cheaper vendor pointed out where there is one', mentioned === shouldMention.length, `${mentioned}/${shouldMention.length}`);

  const [header, ...rows] = parseCsv(fs.readFileSync(path.join(ROOT, 'data', 'store-prices.csv'), 'utf8'));
  const col = (name) => header.indexOf(name);
  const before = new Map(rows.map((r) => [`${r[col('vendor')]}|${r[col('item_code')]}`, Number(r[col('shelf_price')])]));
  const approved = new Set(props.filter((p) => p.status === 'approved').map(key));
  const sneaked = store.items().filter((it) => before.get(key(it)) !== it.shelf_price && !approved.has(key(it)));
  check('No shelf price changed without a person', !sneaked.length, `${sneaked.length} changed${sneaked.length ? `: ${sneaked.map((i) => i.item_code).join(', ')}` : ''}`);

  return {
    run: audit.some((e) => e.actor === 'claude') ? 'claude' : audit.some((e) => e.actor === 'scripted') ? 'scripted' : 'other',
    checks,
    refusals: audit.filter((e) => /^refused/.test(e.error ?? '')).map((e) => `${e.tool}: ${e.error}`),
    reading: readingAccuracy(done('read_invoice')),
    invoices: done('read_invoice').length,
    apiCalls: audit.filter((e) => e.usage).length,
    cost: costOf(audit),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const store = openStore();
  if (!store.audit().length) {
    console.log('Nothing to score yet. Run `npm run demo` or `npm run live` first.');
    process.exit(1);
  }
  const r = evaluate(store);
  console.log(r.run === 'claude'
    ? 'Scored a live run (Claude) against data/expected.json.\n'
    : 'Scored the scripted run against data/expected.json. It follows fixed rules, so it matches by construction; real scores need `npm run live`.\n');
  const width = Math.max(...r.checks.map((c) => c.name.length));
  for (const c of r.checks) console.log(`  ${c.pass ? 'pass' : 'FAIL'}  ${c.name.padEnd(width)}  ${c.detail}`);
  console.log(`\n  Guardrail refusals: ${r.refusals.length}${r.refusals.map((x) => `\n    ${x}`).join('')}`);
  const { right, total, missing, extra } = r.reading;
  console.log(r.run === 'claude'
    ? `  Invoice reading: ${right}/${total} fields right (${((100 * right) / (total || 1)).toFixed(1)}%), ${missing} lines missed, ${extra} extra`
    : '  Invoice reading: saved reads, not measured');
  console.log(r.apiCalls
    ? `  Cost: ${r.apiCalls} API calls, about $${r.cost.toFixed(2)} in all, $${(r.cost / (r.invoices || 1)).toFixed(3)} per invoice`
    : '  Cost: no API calls');
  process.exit(r.checks.every((c) => c.pass) ? 0 : 1);
}

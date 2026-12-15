#!/usr/bin/env node
// The only place a shelf price changes, and only when a person says so.
//   npm run review                      list what's waiting
//   npm run review -- approve 1         apply proposal #1
//   npm run review -- reject 1 "note"   turn it down
//   npm run review -- resolve 3 "note"  close a flag
import { pathToFileURL } from 'node:url';
import { openStore } from './store.js';
import { writeReport } from './report.js';

export function decide(store, action, id, note = '') {
  const q = store.queue();
  const entry = q.find((e) => e.id === Number(id));
  if (!entry) throw new Error(`nothing with id #${id}`);
  const want = action === 'resolve' ? ['flag', 'open'] : ['price', 'waiting'];
  if (entry.type !== want[0] || entry.status !== want[1]) throw new Error(`#${id} is a ${entry.type} that is ${entry.status}; can't ${action} it`);

  if (action === 'approve') {
    const items = store.items();
    const it = items.find((i) => i.vendor === entry.vendor && i.item_code === entry.item_code);
    it.shelf_price = entry.new_price;
    store.saveItems(items);
  }
  entry.status = { approve: 'approved', reject: 'rejected', resolve: 'resolved' }[action];
  entry.note = note;
  store.saveQueue(q);
  store.log({ actor: 'person', action, id: entry.id, note });
  return entry;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const store = openStore();
  const [action, id, note] = process.argv.slice(2);
  if (action) {
    try {
      const e = decide(store, action, id, note);
      console.log(`#${e.id} ${e.status}${e.status === 'approved' ? `: ${e.description} is now $${e.new_price.toFixed(2)}` : ''}\n`);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }
  for (const e of store.queue().filter((x) => x.status === 'waiting' || x.status === 'open')) {
    console.log(e.type === 'price'
      ? `#${e.id} price  ${e.description}: $${e.current_price.toFixed(2)} -> $${e.new_price.toFixed(2)} (${e.new_margin_pct}%). ${e.reason}`
      : `#${e.id} flag   ${[e.invoice_number, e.item_code].filter(Boolean).join(' ')}: ${e.reason}`);
  }
  writeReport(store);
}

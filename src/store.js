// The store's working state. data/ is the starting point and never changes.
// state/ is the working copy: current costs and shelf prices, the approval queue, and the audit log.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './lib/match.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NUMBERS = new Set(['units', 'case_cost', 'shelf_price', 'target_margin']);
const COLUMNS = ['vendor', 'item_code', 'description', 'units', 'case_cost', 'cost_as_of', 'shelf_price', 'target_margin'];

export function openStore(dir = path.join(ROOT, 'state')) {
  const file = (name) => path.join(dir, name);
  if (!fs.existsSync(file('prices.csv'))) {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data', 'store-prices.csv'), file('prices.csv'));
  }
  const readJson = (name, fallback) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), 'utf8')) : fallback);
  const writeJson = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value, null, 2) + '\n');

  return {
    dir,
    items() {
      const [header, ...rows] = parseCsv(fs.readFileSync(file('prices.csv'), 'utf8'));
      return rows.map((r) => Object.fromEntries(header.map((k, i) => [k, NUMBERS.has(k) ? Number(r[i]) : r[i]])));
    },
    saveItems(items) {
      const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
      fs.writeFileSync(file('prices.csv'), [COLUMNS, ...items.map((it) => COLUMNS.map((c) => it[c]))].map((r) => r.map(cell).join(',')).join('\n') + '\n');
    },
    queue: () => readJson('queue.json', []),
    saveQueue: (q) => writeJson('queue.json', q),
    processed: () => readJson('processed.json', []),
    saveProcessed: (p) => writeJson('processed.json', p),
    log(entry) {
      fs.appendFileSync(file('audit.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');
    },
    audit() {
      return fs.existsSync(file('audit.jsonl'))
        ? fs.readFileSync(file('audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [];
    },
  };
}

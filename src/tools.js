// The tools the agent works with. The rules that matter live here, in code, so they hold
// no matter who calls the tool (Claude, the scripted run, or an MCP client):
//   - an invoice that doesn't add up can't be used for costs
//   - an older invoice never overwrites a newer cost
//   - nothing here changes a shelf price; proposals wait for a person (src/review.js)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './store.js';
import { reconcile } from './lib/invoices.js';
import { extractInvoice, isInvoice } from './lib/extract.js';
import { parse, matchLists, loadVendor } from './lib/match.js';

const INBOX = path.join(ROOT, 'data', 'inbox');
const SAVED = path.join(ROOT, 'data', 'extracted');
const VENDORS = path.join(ROOT, 'data', 'vendors');

const pct = (x) => Math.round(x * 1000) / 10;
const margin = (price, unitCost) => (price - unitCost) / price;

/** Lowest price ending in 9 cents that reaches the target margin. */
export function priceForTarget(unitCost, target) {
  const minCents = (unitCost / (1 - target)) * 100;
  return (Math.ceil((minCents - 9) / 10 - 1e-9) * 10 + 9) / 100;
}

function describe(it) {
  const unit = it.case_cost / it.units;
  const m = margin(it.shelf_price, unit);
  return {
    vendor: it.vendor, item_code: it.item_code, description: it.description, units: it.units,
    case_cost: it.case_cost, unit_cost: Math.round(unit * 10000) / 10000, shelf_price: it.shelf_price,
    margin_pct: pct(m), target_margin_pct: pct(it.target_margin), below_target: m < it.target_margin,
    price_for_target: priceForTarget(unit, it.target_margin),
  };
}

const str = { type: 'string' };
const obj = (properties, description) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false, ...(description && { description }),
});

export const DEFINITIONS = [
  { name: 'list_inbox', description: 'List the invoice files in the inbox that have not been read yet.', input_schema: obj({}) },
  {
    name: 'read_invoice',
    description: 'Read one invoice file into its lines and check it against its own printed numbers. "problems" lists anything that does not add up. An invoice with problems must not be used for costs.',
    input_schema: obj({ file: str }),
  },
  {
    name: 'record_costs',
    description: "Update the store's case costs from an invoice that has no problems. Refuses invoices with problems, and never lets an older invoice overwrite a newer cost. Returns each cost change with the margin at the current shelf price, the target margin, and price_for_target (the lowest price ending in 9 that meets the target). Also returns invoice items that are not in the store's price list.",
    input_schema: obj({ file: str }),
  },
  {
    name: 'get_item',
    description: 'Look up one item in the store price list: case cost, units per case, shelf price, margin and target margin.',
    input_schema: obj({ vendor: str, item_code: str }),
  },
  {
    name: 'find_other_vendors',
    description: "Find the same product in the other vendors' current price lists, priced for the store's case size, with the margin it would give at the current shelf price. High confidence means same size, pack and name. Don't rely on Low matches.",
    input_schema: obj({ vendor: str, item_code: str }),
  },
  {
    name: 'propose_price',
    description: 'Put a new shelf price in the approval queue. This does not change the price: a person approves or rejects it. Give the reason in a sentence or two a store manager would understand.',
    input_schema: obj({ vendor: str, item_code: str, new_shelf_price: { type: 'number' }, reason: str }),
  },
  {
    name: 'flag_for_review',
    description: 'Ask a person to look at something you should not decide on your own, such as an invoice that does not add up or an item missing from the price list. Use an empty item_code when the flag is about the whole invoice.',
    input_schema: obj({ invoice_number: str, item_code: str, reason: str }),
  },
];

/**
 * client: an Anthropic client. With one, invoices are read by Claude;
 * without, the saved reads in data/extracted are used.
 */
export function createTools({ store, client = null }) {
  const reads = new Map();
  const findItem = (items, vendor, code) => items.find((it) => it.vendor === vendor && it.item_code === code);
  const mustFind = (vendor, code) => {
    const it = findItem(store.items(), vendor, code);
    if (!it) throw new Error(`${vendor} ${code} is not in the store's price list`);
    return it;
  };

  async function load(file) {
    if (!fs.readdirSync(INBOX).includes(file) || !isInvoice(file)) throw new Error(`no invoice called "${file}" in the inbox`);
    if (!reads.has(file)) {
      const inv = client
        ? await extractInvoice(path.join(INBOX, file), client)
        : JSON.parse(fs.readFileSync(path.join(SAVED, file.replace(/\.\w+$/, '.json')), 'utf8'));
      reads.set(file, { file, ...inv, problems: reconcile(inv) });
    }
    return reads.get(file);
  }

  const handlers = {
    list_inbox() {
      const done = new Set(store.processed());
      return fs.readdirSync(INBOX).filter((f) => isInvoice(f) && !done.has(f)).sort().map((file) => ({ file }));
    },

    async read_invoice({ file }) {
      const inv = await load(file);
      // ponytail: marked as read straight away; if a run dies halfway, `npm run reset` starts over
      store.saveProcessed([...new Set([...store.processed(), file])]);
      return inv;
    },

    async record_costs({ file }) {
      const inv = await load(file);
      if (inv.problems.length) throw new Error(`refused: ${inv.invoice_number} doesn't add up, so its costs can't be used (${inv.problems.join(' ')})`);
      const items = store.items();
      const out = { invoice_number: inv.invoice_number, changes: [], unchanged: 0, not_in_price_list: [], skipped_older: [] };
      for (const l of inv.lines) {
        const it = findItem(items, inv.vendor, l.item_code);
        if (!it) { out.not_in_price_list.push({ item_code: l.item_code, description: l.description, case_cost: l.unit_cost }); continue; }
        if (inv.invoice_date < it.cost_as_of) { out.skipped_older.push(l.item_code); continue; }
        const old = it.case_cost;
        it.case_cost = l.unit_cost;
        it.cost_as_of = inv.invoice_date;
        if (old === l.unit_cost) out.unchanged++;
        else out.changes.push({ old_case_cost: old, new_case_cost: l.unit_cost, ...describe(it) });
      }
      store.saveItems(items);
      return out;
    },

    get_item({ vendor, item_code }) {
      return describe(mustFind(vendor, item_code));
    },

    find_other_vendors({ vendor, item_code }) {
      const it = mustFind(vendor, item_code);
      const base = [{ code: it.item_code, desc: it.description, price: it.case_cost, ...parse(it.description) }];
      const unit = it.case_cost / it.units;
      const fullName = (short) => [...new Set(store.items().map((i) => i.vendor))].find((v) => v.toLowerCase().startsWith(short.toLowerCase())) ?? short;
      return fs.readdirSync(VENDORS).filter((f) => f.endsWith('.csv'))
        .map((f) => loadVendor(path.join(VENDORS, f)))
        .filter((v) => fullName(v.name) !== vendor)
        .flatMap((v) => {
          const m = matchLists(base, v.items).get(base[0]);
          if (!m) return [];
          const theirUnit = m.price / it.units;
          return [{
            vendor: fullName(v.name), item_code: m.item.code, description: m.item.desc, confidence: m.confidence,
            case_price: Math.round(m.price * 100) / 100, unit_cost: Math.round(theirUnit * 10000) / 10000,
            cheaper: theirUnit < unit, margin_pct_at_current_price: pct(margin(it.shelf_price, theirUnit)),
          }];
        })
        .sort((a, b) => a.case_price - b.case_price);
    },

    propose_price({ vendor, item_code, new_shelf_price, reason }, actor) {
      const it = describe(mustFind(vendor, item_code));
      if (!(new_shelf_price > it.unit_cost)) throw new Error(`refused: $${new_shelf_price} doesn't cover the unit cost of $${it.unit_cost}`);
      const q = store.queue();
      const open = q.find((p) => p.type === 'price' && p.status === 'waiting' && p.vendor === vendor && p.item_code === item_code);
      if (open) throw new Error(`refused: proposal #${open.id} for this item is already waiting for approval`);
      const p = {
        id: q.length + 1, type: 'price', status: 'waiting', proposed_by: actor, vendor, item_code, description: it.description,
        current_price: it.shelf_price, new_price: new_shelf_price, unit_cost: it.unit_cost,
        new_margin_pct: pct(margin(new_shelf_price, it.unit_cost)), target_margin_pct: it.target_margin_pct, reason,
      };
      store.saveQueue([...q, p]);
      return { proposal_id: p.id, status: 'waiting for a person to approve' };
    },

    flag_for_review({ invoice_number, item_code, reason }, actor) {
      const q = store.queue();
      const f = { id: q.length + 1, type: 'flag', status: 'open', raised_by: actor, invoice_number, item_code, reason };
      store.saveQueue([...q, f]);
      return { flag_id: f.id };
    },
  };

  return {
    definitions: DEFINITIONS,
    /** Runs a tool and logs the call. Returns { result } or { error }; never throws. */
    async call(name, input, actor) {
      let out;
      try {
        if (!Object.hasOwn(handlers, name)) throw new Error(`no tool called "${name}"`);
        out = { result: await handlers[name](input ?? {}, actor) };
      } catch (err) {
        out = { error: err.message };
      }
      store.log({ actor, tool: name, input, ...out });
      return out;
    },
  };
}

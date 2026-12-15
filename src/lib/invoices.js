// Copied unchanged from github.com/thrinathharmony-cyber/invoice-to-pricelist
// Checks each extracted invoice against its own printed numbers, then merges the ones
// that add up into a price list.
import fs from 'node:fs';
import path from 'node:path';

const cents = (n) => Math.round(n * 100);
const money = (c) => (c / 100).toFixed(2);

export function loadExtracted(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
}

// Returns what's wrong with an invoice, or [] if every number agrees.
// A 1-cent difference is allowed for rounding.
export function reconcile(inv) {
  const problems = [];
  let sum = 0;
  for (const l of inv.lines) {
    const expected = cents(l.quantity * l.unit_cost);
    if (Math.abs(expected - cents(l.line_total)) > 1) {
      problems.push(`${l.item_code} ${l.description}: ${l.quantity} x ${l.unit_cost.toFixed(2)} = ${money(expected)}, but the line says ${l.line_total.toFixed(2)}`);
    }
    sum += cents(l.line_total);
  }
  for (const c of inv.charges) sum += cents(c.amount);
  const off = cents(inv.printed_total) - sum;
  if (Math.abs(off) > 1) {
    problems.push(`Lines and charges add up to ${money(sum)}, but the printed total is ${inv.printed_total.toFixed(2)} (${money(Math.abs(off))} ${off > 0 ? 'missing' : 'extra'}). Look for a missing page or a misread line.`);
  }
  return problems;
}

// One row per vendor + item code, with the cost from the most recent invoice.
// previous_cost is set when that latest invoice changed the cost.
export function buildPriceList(invoices) {
  const items = new Map();
  const byDate = [...invoices].sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || a.invoice_number.localeCompare(b.invoice_number));
  for (const inv of byDate) {
    for (const l of inv.lines) {
      const key = `${inv.vendor}|${l.item_code}`;
      const prev = items.get(key);
      items.set(key, {
        vendor: inv.vendor, item_code: l.item_code, description: l.description, unit_cost: l.unit_cost,
        previous_cost: prev && prev.unit_cost !== l.unit_cost ? prev.unit_cost : null,
        invoice: inv.invoice_number, date: inv.invoice_date,
      });
    }
  }
  return [...items.values()].sort((a, b) => a.vendor.localeCompare(b.vendor) || a.description.localeCompare(b.description));
}

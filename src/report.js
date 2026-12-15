// One self-contained HTML page: what's waiting for a person, and every step that was logged.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './store.js';

export function writeReport(store) {
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'out', 'report.html'), renderReport(store));
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const usd = (n) => `$${Number(n).toFixed(2)}`;
const tokensIn = (u) => u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

// claude-opus-5-5, $ per million tokens: input, cache write (5 min), cache read, output
const RATES = { input_tokens: 4, cache_creation_input_tokens: 5, cache_read_input_tokens: 0.2, output_tokens: 20 };
export const costOf = (entries) => entries.filter((e) => e.usage)
  .reduce((sum, e) => sum + Object.entries(RATES).reduce((s, [k, rate]) => s + ((e.usage[k] ?? 0) * rate) / 1e6, 0), 0);

function summary(e) {
  if (e.api_call) return `API call (${e.api_call}): ${e.stop_reason}, ${tokensIn(e.usage).toLocaleString()} in / ${e.usage.output_tokens.toLocaleString()} out tokens`;
  if (e.action) return `${e.action} #${e.id}${e.note ? `: ${e.note}` : ''}`;
  if (e.error) return `${e.tool}: ${e.error}`;
  const r = e.result, i = e.input ?? {};
  switch (e.tool) {
    case 'list_inbox': return `list_inbox: ${r.length} new`;
    case 'read_invoice': return `read_invoice ${r.invoice_number}: ${r.lines.length} lines, ${r.problems.length ? `${r.problems.length} problem(s)` : 'adds up'}`;
    case 'record_costs': return `record_costs ${r.invoice_number}: ${r.changes.length} changed, ${r.unchanged} unchanged, ${r.not_in_price_list.length} not in price list`;
    case 'find_other_vendors': return `find_other_vendors ${i.item_code}: ${r.map((o) => `${o.vendor} ${usd(o.case_price)}`).join(', ') || 'none'}`;
    case 'propose_price': return `propose_price ${i.item_code} at ${usd(i.new_shelf_price)}: #${r.proposal_id}`;
    case 'flag_for_review': return `flag_for_review ${[i.invoice_number, i.item_code].filter(Boolean).join(' ')}: #${r.flag_id}`;
    default: return `${e.tool} ${JSON.stringify(i)}`;
  }
}

export function renderReport(store) {
  const q = store.queue();
  const proposals = q.filter((p) => p.type === 'price');
  const flags = q.filter((p) => p.type === 'flag');
  const audit = store.audit();
  const calls = audit.filter((e) => e.usage).length;
  const runNote = calls ? ` This run made ${calls} API calls costing about $${costOf(audit).toFixed(2)}.` : ' This was the scripted run: no API calls.';

  const proposalRows = proposals.map((p) => `<tr><td>#${p.id}</td><td>${esc(p.description)}<div class="muted">${esc(p.vendor)} ${esc(p.item_code)}</div></td>
    <td class="num">${usd(p.current_price)} &rarr; <b>${usd(p.new_price)}</b><div class="muted">${p.new_margin_pct}% margin, target ${p.target_margin_pct}%</div></td>
    <td>${esc(p.reason)}</td><td><span class="st ${esc(p.status)}">${esc(p.status)}</span></td></tr>`).join('');
  const flagRows = flags.map((f) => `<tr><td>#${f.id}</td><td>${esc(f.invoice_number)} ${esc(f.item_code)}</td><td>${esc(f.reason)}</td><td><span class="st ${esc(f.status)}">${esc(f.status)}</span></td></tr>`).join('');
  const auditRows = audit.map((e) => `<tr class="${e.error ? 'err' : ''}"><td class="muted">${esc(e.time.slice(11, 19))}</td><td><span class="who ${esc(e.actor)}">${esc(e.actor)}</span></td><td>${esc(summary(e))}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>margin-watch-agent</title>
<style>
  body { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2933; background: #f6f5f1; margin: 0; padding: 32px; }
  main { max-width: 1100px; margin: 0 auto; } h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 26px 0 10px; }
  .sub { color: #52606d; margin: 0 0 18px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e4e2dc; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid #eeece6; vertical-align: top; }
  th { background: #fbfaf7; font-weight: 600; } td.num { white-space: nowrap; }
  .muted { color: #7b8794; font-size: 12px; }
  .st { font-size: 12px; padding: 1px 8px; border-radius: 10px; background: #e5e7eb; }
  .st.waiting, .st.open { background: #fef3c7; color: #92400e; } .st.approved, .st.resolved { background: #d1fae5; color: #065f46; } .st.rejected { background: #fee2e2; color: #991b1b; }
  .who { font-size: 12px; padding: 1px 8px; border-radius: 10px; background: #e0f2fe; color: #075985; } .who.person { background: #ede9fe; color: #5b21b6; }
  tr.err td { background: #fff7ed; }
</style></head><body><main>
<h1>Shelf prices: waiting for a person</h1>
<p class="sub">Nothing below has changed a price yet. A person approves or rejects each proposal with <code>npm run review</code>.${runNote}</p>
<h2>Price proposals</h2>
${proposals.length ? `<table><thead><tr><th></th><th>Item</th><th>Price</th><th>Why</th><th>Status</th></tr></thead><tbody>${proposalRows}</tbody></table>` : '<p class="muted">None.</p>'}
<h2>Flagged for a person</h2>
${flags.length ? `<table><thead><tr><th></th><th>About</th><th>Why</th><th>Status</th></tr></thead><tbody>${flagRows}</tbody></table>` : '<p class="muted">None.</p>'}
<h2>Every step, in order</h2>
<table><thead><tr><th>Time</th><th>Who</th><th>What</th></tr></thead><tbody>${auditRows}</tbody></table>
</main></body></html>
`;
}

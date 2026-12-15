// A fixed set of rules that works through the inbox with the same tools Claude gets.
// It runs the demo without an API key, and it's the baseline the eval compares Claude against.
export async function runScripted(tools) {
  const call = async (name, input) => {
    const out = await tools.call(name, input, 'scripted');
    if (out.error) throw new Error(`${name}: ${out.error}`);
    return out.result;
  };
  const money = (n) => `$${n.toFixed(2)}`;

  for (const { file } of await call('list_inbox', {})) {
    const inv = await call('read_invoice', { file });
    if (inv.problems.length) {
      await call('flag_for_review', { invoice_number: inv.invoice_number, item_code: '', reason: `Doesn't add up, so none of its costs were used. ${inv.problems.join(' ')}` });
      continue;
    }
    const { changes, not_in_price_list } = await call('record_costs', { file });
    for (const n of not_in_price_list) {
      await call('flag_for_review', { invoice_number: inv.invoice_number, item_code: n.item_code, reason: `New item, not in the price list: ${n.description} at ${money(n.case_cost)} a case. It needs a shelf price.` });
    }
    for (const c of changes.filter((c) => c.below_target)) {
      const offers = await call('find_other_vendors', { vendor: c.vendor, item_code: c.item_code });
      const better = offers.find((o) => o.cheaper && o.confidence === 'High' && o.margin_pct_at_current_price >= c.target_margin_pct);
      let reason = `Case cost went from ${money(c.old_case_cost)} to ${money(c.new_case_cost)}, so the margin at ${money(c.shelf_price)} is ${c.margin_pct}%, under the ${c.target_margin_pct}% target.`;
      if (better) reason += ` Or switch: ${better.vendor} has it at ${money(better.case_price)} a case, which keeps ${better.margin_pct_at_current_price}% at today's price.`;
      await call('propose_price', { vendor: c.vendor, item_code: c.item_code, new_shelf_price: c.price_for_target, reason });
    }
  }
}

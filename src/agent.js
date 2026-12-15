// Claude works through the inbox with the tools in tools.js. This is a plain tool-use loop:
// Claude asks for a tool, we run it (and log it), and send the result back until it's done.
const MODEL = 'claude-opus-5-5';
const MAX_TURNS = 40;

export const SYSTEM = `You look after shelf prices for a convenience store. Each run, you go through the new supplier invoices in the inbox.

Read each invoice. If it has problems, flag it for a person and don't use its costs. If it adds up, record its costs. For each cost change that leaves an item under its target margin, check the other vendors, then propose a new shelf price; price_for_target is the lowest price ending in 9 that meets the target. If another vendor sells the same case for less and would keep the margin at today's price, say so in the reason. Flag invoice items that aren't in the price list. A cost that went down, or one that still leaves the item at or above target, needs no proposal.

You can't change prices yourself: a person approves every proposal. When you're done, give a short summary of what you proposed and flagged.`;

/** Wraps an Anthropic client so every API call (agent turns and invoice reads) lands in the audit log with its token usage. */
export function meter(client, store) {
  return {
    beta: {
      messages: {
        async create(params) {
          const res = await client.beta.messages.create(params);
          store.log({ actor: 'claude', api_call: params.tools ? 'agent' : 'read invoice', stop_reason: res.stop_reason, usage: res.usage });
          return res;
        },
      },
    },
  };
}

export async function runAgent(client, tools) {
  const messages = [{ role: 'user', content: 'Process the inbox.' }];
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // if the request is declined, the API retries it on a fallback model
      output_config: { effort: 'high' },
      cache_control: { type: 'ephemeral' }, // each turn resends tools, system and history; cache them
      system: SYSTEM,
      tools: tools.definitions.map((t) => ({ ...t, strict: true })),
      messages,
    });
    messages.push({ role: 'assistant', content: res.content }); // keep the whole reply, thinking blocks included

    if (res.stop_reason === 'end_turn') return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (res.stop_reason !== 'tool_use') throw new Error(`Claude stopped early (${res.stop_reason})`);

    const results = [];
    for (const block of res.content.filter((b) => b.type === 'tool_use')) {
      const out = await tools.call(block.name, block.input, 'claude');
      results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out.error ?? out.result), ...(out.error && { is_error: true }) });
    }
    messages.push({ role: 'user', content: results }); // every result for this turn goes back in one message
  }
  throw new Error(`Claude didn't finish within ${MAX_TURNS} turns`);
}

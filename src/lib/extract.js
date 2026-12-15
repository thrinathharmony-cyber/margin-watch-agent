// Copied unchanged from github.com/thrinathharmony-cyber/invoice-to-pricelist
// Sends one invoice (a PDF or a photo) to Claude and gets its lines back as JSON.
import fs from 'node:fs';
import path from 'node:path';

const MEDIA = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export const isInvoice = (file) => path.extname(file).toLowerCase() in MEDIA;

const money = { type: 'number' };
const line = {
  type: 'object',
  properties: { item_code: { type: 'string' }, description: { type: 'string' }, quantity: money, unit_cost: money, line_total: money },
  required: ['item_code', 'description', 'quantity', 'unit_cost', 'line_total'],
  additionalProperties: false,
};
const charge = {
  type: 'object',
  properties: { label: { type: 'string' }, amount: money },
  required: ['label', 'amount'],
  additionalProperties: false,
};
export const SCHEMA = {
  type: 'object',
  properties: {
    vendor: { type: 'string' },
    invoice_number: { type: 'string' },
    invoice_date: { type: 'string' },
    lines: { type: 'array', items: line },
    charges: { type: 'array', items: charge },
    printed_total: money,
  },
  required: ['vendor', 'invoice_number', 'invoice_date', 'lines', 'charges', 'printed_total'],
  additionalProperties: false,
};

// "Don't fix the math" matters: if the model quietly corrects a vendor's mistake,
// the reconciliation step has nothing left to catch.
const PROMPT = `This is a supplier invoice. Copy every product line exactly as printed: item code, description, quantity, unit cost and line amount. Don't fix the math, even when a line looks wrong.
Put delivery fees, deposits, taxes and discounts in "charges", with discounts as negative amounts.
printed_total is the invoice total or amount due, as printed. Write invoice_date as YYYY-MM-DD.`;

export async function extractInvoice(file, client) {
  const media_type = MEDIA[path.extname(file).toLowerCase()];
  if (!media_type) throw new Error(`${file} is not a PDF or an image`);
  const source = { type: 'base64', media_type, data: fs.readFileSync(file).toString('base64') };
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // if the request is declined, the API retries it on a fallback model
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{
      role: 'user',
      content: [{ type: media_type === 'application/pdf' ? 'document' : 'image', source }, { type: 'text', text: PROMPT }],
    }],
  });
  if (res.stop_reason !== 'end_turn') throw new Error(`${path.basename(file)}: Claude stopped early (${res.stop_reason})`);
  return JSON.parse(res.content.find((b) => b.type === 'text').text);
}

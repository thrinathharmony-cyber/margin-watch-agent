// Copied unchanged from github.com/thrinathharmony-cyber/vendor-price-match
// Match the same product across distributors' price lists.
// Names never agree ("DT COKE 20OZ 24PK" vs "Diet Coke 20 fl oz Bottle (24 ct)"),
// so we compare size, pack count and name words instead of raw strings.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const TO_OZ = { oz: 1, floz: 1, ml: 1 / 29.5735, l: 33.814, ltr: 33.814, liter: 33.814, litre: 33.814, g: 1 / 28.3495, kg: 35.274, lb: 16 };

// ponytail: hand-made word lists sized for the sample data; move them to a JSON file once a real catalogue needs hundreds
const PHRASES = [[/['’]/g, ''], [/m\s*&\s*ms?\b/g, 'mms'], [/sugar[\s-]*free|\bsf\b/g, 'sugarfree']];
const SYNONYMS = {
  coke: 'coca cola', dt: 'diet', frt: 'fruit', pnch: 'punch', pb: 'peanut butter', choc: 'chocolate',
  orig: 'original', mtn: 'mountain', lmn: 'lemon', grn: 'green', sprg: 'spring', wtr: 'water', mlk: 'milk',
  chs: 'cheese', crnchy: 'crunchy', vly: 'valley', hny: 'honey', sz: 'size', frap: 'frappuccino',
  '5hr': 'hour', kitkat: 'kit kat', vitaminwtr: 'vitaminwater', az: 'arizona',
};
// packaging words that say nothing about which product it is
const STOP = new Set('bottle btl can plastic pet each ea case cs drink bar candy chip potato snack smoked stick wafer cookie soda the and of with'.split(' '));

const SIZE_RE = /(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|oz|ml|ltr|liter|litre|l|kg|lb|g)\b/;
const PACK_RES = [/(\d+)\s*(?:pk|pack)\b/, /\bx\s*(\d+)\b/, /\((\d+)\s*(?:ct|count)?\)/, /(\d+)\s*(?:ct|count)\b/];

const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** Pull size (in oz), pack count and the meaningful name words out of a description. */
export function parse(description) {
  let s = ` ${description.toLowerCase()} `;
  for (const [re, to] of PHRASES) s = s.replace(re, to);

  let size = null;
  s = s.replace(SIZE_RE, (_, n, unit) => { size = Number(n) * TO_OZ[unit.replace(/[\s.]/g, '')]; return ' '; });

  let pack = 1;
  for (const re of PACK_RES) {
    const m = s.match(re);
    if (m) { pack = Number(m[1]); s = s.replace(re, ' '); break; }
  }

  const words = s.split(/[^a-z0-9]+/)
    .flatMap((w) => (SYNONYMS[w] ?? w).split(' '))
    .map(stem)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !STOP.has(w));
  return { size, pack, words: new Set(words) };
}

/** Dice overlap of the two name-word sets: 1 = same words, 0 = nothing shared. */
export function similarity(a, b) {
  let shared = 0;
  for (const w of a.words) if (b.words.has(w)) shared++;
  return (2 * shared) / (a.words.size + b.words.size || 1);
}

// a 20 oz bottle and a 591 ml bottle are the same size; a 1.86 oz bar and a 3.29 oz bar are not
const sameSize = (a, b) => a.size == null || b.size == null || Math.abs(a.size - b.size) / Math.max(a.size, b.size) <= 0.03;

function confidence({ a, b, score }) {
  if (a.pack !== b.pack) return score >= 0.6 ? 'Medium' : 'Low'; // different case size: compared per unit, worth a glance
  if (score >= 0.65 && a.size != null && b.size != null) return 'High';
  return score >= 0.5 ? 'Medium' : 'Low';
}

/**
 * Pair each base item with at most one item from the other list.
 * Best-scoring pairs claim their items first, so "Sprite Zero" can't steal "Sprite Lemon-Lime".
 */
export function matchLists(base, other, minScore = 0.4) {
  // ponytail: scores every pair, fine for a few thousand items a list; bucket by size first for 10k+
  const pairs = [];
  for (const a of base) for (const b of other) {
    if (!sameSize(a, b)) continue;
    const score = similarity(a, b);
    if (score >= minScore) pairs.push({ a, b, score });
  }
  pairs.sort((x, y) => y.score - x.score);

  const usedB = new Set();
  const out = new Map();
  for (const p of pairs) {
    if (out.has(p.a) || usedB.has(p.b)) continue;
    usedB.add(p.b);
    // price this vendor would charge for the base item's pack size
    out.set(p.a, { item: p.b, score: p.score, confidence: confidence(p), price: (p.b.price / p.b.pack) * p.a.pack });
  }
  return out;
}

/** For every base item: all offers from other vendors and the cheapest one we trust (High or Medium). */
export function compare(base, others) {
  const matched = others.map((o) => ({ vendor: o.name, matches: matchLists(base.items, o.items) }));
  return base.items.map((item) => {
    const offers = matched.flatMap(({ vendor, matches }) => {
      const m = matches.get(item);
      return m ? [{ vendor, ...m }] : [];
    });
    const best = offers.filter((o) => o.confidence !== 'Low').sort((x, y) => x.price - y.price)[0] ?? null;
    const gap = best && best.price < item.price ? (item.price - best.price) / item.price : 0;
    return { item, offers, best, gap };
  });
}

/** Minimal CSV reader: handles quoted fields with commas and "" escapes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some(Boolean));
}

/** Load a price list CSV with columns item_code, description, case_price. The file name is the vendor name. */
export function loadVendor(path) {
  const [header, ...rows] = parseCsv(readFileSync(path, 'utf8'));
  const col = (name) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`${path}: missing column "${name}"`);
    return i;
  };
  const [code, desc, price] = ['item_code', 'description', 'case_price'].map(col);
  const name = basename(path).replace(/\.csv$/i, '').replace(/^./, (c) => c.toUpperCase());
  const items = rows.map((r) => {
    const p = Number(r[price].replace(/[$,]/g, ''));
    if (!Number.isFinite(p)) throw new Error(`${path}: bad price "${r[price]}" for ${r[code]}`);
    return { code: r[code], desc: r[desc], price: p, ...parse(r[desc]) };
  });
  return { name, items };
}

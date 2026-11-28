const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export function toAscii(name) {
  try {
    return new URL(`http://${name}`).hostname;
  } catch {
    return null;
  }
}

export function validLabel(label) {
  return LABEL.test(label) && (label.slice(2, 4) !== '--' || label.startsWith('xn--'));
}

export function normalizeWord(raw) {
  const plain = raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
  if (plain) return plain;
  const ascii = toAscii(raw.trim().toLowerCase());
  return ascii && !ascii.includes('.') && validLabel(ascii) ? ascii : '';
}

export function normalizeDomain(raw) {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  const ascii = toAscii(cleaned);
  if (!ascii || !ascii.includes('.')) return null;
  return ascii.split('.').every(validLabel) && ascii.length <= 253 ? ascii : null;
}

const HEADER = /^(domains?|words?|names?|keywords?)$/i;

export function firstColumn(text) {
  const cells = text
    .split(/\r?\n/)
    .map((line) => line.split(/[,;\t]/)[0].trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  if (cells.length && HEADER.test(cells[0])) cells.shift();
  return cells.join('\n');
}

export function parseList(text) {
  const seen = new Set();
  const out = [];
  for (const token of text.split(/[\s,;|]+/)) {
    if (!token) continue;
    const item = token.includes('.') ? normalizeDomain(token) : normalizeWord(token);
    if (item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function hacksFor(word, tlds, minLabel = 2) {
  const out = [];
  for (const tld of tlds) {
    if (word.length - tld.length < minLabel || !word.endsWith(tld)) continue;
    const label = word.slice(0, -tld.length);
    if (validLabel(label)) out.push({ domain: `${label}.${tld}`, label, tld });
  }
  return out.sort((a, b) => b.tld.length - a.tld.length);
}

export function buildQueries(items, { tlds, hacks, hackTlds }) {
  const seen = new Set();
  const out = [];
  const add = (domain, word, tld, hack) => {
    if (seen.has(domain) || domain.length > 253) return;
    seen.add(domain);
    out.push({ domain, word, tld, hack });
  };
  for (const item of items) {
    if (item.includes('.')) {
      const [label, ...rest] = item.split('.');
      add(item, label, rest.join('.'), false);
      continue;
    }
    if (hacks) for (const h of hacksFor(item, hackTlds)) add(h.domain, item, h.tld, true);
    if (validLabel(item)) for (const tld of tlds) add(`${item}.${tld}`, item, tld, false);
  }
  return out;
}

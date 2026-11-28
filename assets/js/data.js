const POPULAR = [
  'com', 'net', 'org', 'io', 'ai', 'co', 'app', 'dev', 'me', 'xyz', 'gg', 'so', 'sh', 'to', 'tv', 'cc',
  'info', 'biz', 'us', 'uk', 'co.uk', 'de', 'fr', 'eu', 'ca', 'nl', 'es', 'it', 'ch', 'be', 'online',
  'site', 'store', 'shop', 'tech', 'studio', 'design', 'club', 'live', 'pro', 'art', 'fun', 'page',
  'link', 'one', 'world', 'space', 'digital', 'agency', 'cloud', 'website', 'blog', 'life', 'top',
];

const QUICK = ['com', 'net', 'org', 'io', 'ai', 'co', 'app', 'dev', 'me', 'xyz', 'gg', 'so', 'sh', 'to', 'tv', 'cc', 'fr', 'de', 'eu', 'uk', 'online', 'site', 'store', 'tech', 'studio', 'club', 'live', 'pro', 'fun', 'world'];


function kindOf(name) {
  if (name.includes('.')) return 'second';
  if (name.startsWith('xn--')) return 'idn';
  return name.length === 2 ? 'country' : 'generic';
}

function best(prices, field) {
  let out = null;
  for (const p of prices) {
    const v = p[field];
    if (v !== null && (!out || v < out.price)) out = { price: v, registrar: p.registrar };
  }
  return out;
}

export async function loadData(url = 'data/tlds.json') {
  const raw = await (await fetch(url)).json();
  const registrars = raw.registrars;
  const rank = new Map(POPULAR.map((t, i) => [t, i]));
  const rdapFor = new Map();
  for (const [server, tlds] of Object.entries(raw.rdap)) for (const t of tlds) rdapFor.set(t, server);

  const tlds = new Map();
  for (const [name, entry] of Object.entries(raw.tlds)) {
    const prices = (entry.p || [])
      .map((row, i) => (row ? { registrar: registrars[i], register: row[0], renew: row[1], transfer: row[2] } : null))
      .filter(Boolean);
    for (const p of prices) {
      p.three = p.register !== null && p.renew !== null ? p.register + 2 * p.renew : null;
    }
    tlds.set(name, {
      name,
      unicode: entry.u || name,
      kind: kindOf(name),
      prices,
      register: best(prices, 'register'),
      renew: best(prices, 'renew'),
      transfer: best(prices, 'transfer'),
      three: best(prices, 'three'),
      rdap: rdapFor.has(name.split('.').pop()),
      rank: rank.has(name) ? rank.get(name) : Infinity,
    });
  }

  const priced = [...tlds.values()].filter((t) => t.prices.length);
  const top = [...tlds.values()].filter((t) => t.kind !== 'second');
  const cost = (t) => t.register?.price ?? Infinity;
  const ordered = [...priced].sort((a, b) => (a.rank - b.rank || 0) || (cost(a) - cost(b) || 0) || (a.name < b.name ? -1 : 1));
  const byPrice = [...priced].sort((a, b) => (cost(a) - cost(b) || 0) || (a.name < b.name ? -1 : 1));
  const checkable = new Set(raw.check || []);

  return {
    updated: raw.updated,
    rates: raw.rates,
    registrars,
    rdapFor,
    checkable,
    tlds,
    priced,
    get(name) {
      return tlds.get(name) || null;
    },
    suffixOf(domain) {
      const parts = domain.split('.');
      for (let i = 1; i < parts.length; i++) {
        const s = parts.slice(i).join('.');
        if (tlds.has(s)) return s;
      }
      return parts.slice(1).join('.');
    },
    popular() {
      return QUICK.filter((t) => tlds.has(t));
    },
    custom(list) {
      return [...new Set(list)].filter((t) => tlds.has(t));
    },
    filter({ length = 'any', kind = 'all', maxUsd = Infinity, count = 0, order = 'popular', exact = false }) {
      const list = (order === 'cheap' ? byPrice : ordered).filter((t) => {
        const n = t.name.length;
        if (t.kind === 'second') return false;
        if ((length === '2' || length === '3') && n !== Number(length)) return false;
        if (length === '4' && (n < 4 || t.kind === 'idn')) return false;
        if (kind !== 'all' && t.kind !== kind) return false;
        if (maxUsd !== Infinity && !(t.register && t.register.price <= maxUsd)) return false;
        return !exact || checkable.has(t.name);
      });
      return (count ? list.slice(0, count) : list).map((t) => t.name);
    },
    hackable: top
      .filter((t) => t.prices.length)
      .map((t) => t.name)
      .sort((a, b) => b.length - a.length),
  };
}

export function sortTlds(list, key, dir) {
  const val = {
    popular: (t) => t.rank,
    name: (t) => t.name,
    register: (t) => t.register?.price ?? Infinity,
    renew: (t) => t.renew?.price ?? Infinity,
    transfer: (t) => t.transfer?.price ?? Infinity,
    three: (t) => t.three?.price ?? Infinity,
    count: (t) => -t.prices.length,
  }[key];
  const sign = dir === 'desc' ? -1 : 1;
  return [...list].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x === y) return a.name < b.name ? -1 : 1;
    if (x === Infinity) return 1;
    if (y === Infinity) return -1;
    return (x < y ? -1 : 1) * sign;
  });
}

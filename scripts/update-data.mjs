#!/usr/bin/env node
// Rebuilds data/tlds.json from public registrar price lists and IANA data.
// Usage: node scripts/update-data.mjs   (Node 18+, no dependencies)

import { readFile, writeFile } from 'node:fs/promises';
import { domainToASCII, domainToUnicode } from 'node:url';

const OUT = new URL('../data/tlds.json', import.meta.url);
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR', 'BRL', 'PLN', 'SEK'];
const UA = 'Mozilla/5.0 (compatible; tld-data/1.0; +https://github.com/xCeg/TLD)';

const REGISTRARS = [
  {
    id: 'porkbun',
    name: 'Porkbun',
    site: 'https://porkbun.com',
    search: 'https://porkbun.com/checkout/search?q={domain}',
    load: porkbun,
  },
  {
    id: 'dynadot',
    name: 'Dynadot',
    site: 'https://www.dynadot.com',
    search: 'https://www.dynadot.com/domain/search?domain={domain}',
    load: dynadot,
  },
  {
    id: 'vercel',
    name: 'Vercel',
    site: 'https://vercel.com/domains',
    search: 'https://vercel.com/domains/search?q={domain}',
    load: vercel,
  },
  {
    id: 'ovh',
    name: 'OVHcloud',
    site: 'https://www.ovhcloud.com',
    search: "https://www.ovh.com/fr/order/webcloud/?#/webCloud/domain/select?selection=~(domains~(~'{domain}))",
    load: ovh,
  },
];

async function get(url, options = {}) {
  const res = await fetch(url, { ...options, headers: { 'user-agent': UA, ...options.headers } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

const money = (value) => {
  const n = typeof value === 'number' ? value : parseFloat(String(value).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
};

const key = (name) => domainToASCII(String(name).trim().toLowerCase().replace(/^\./, '')) || null;

async function porkbun() {
  const res = await get('https://api.porkbun.com/api/json/v3/pricing/get', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const { pricing } = await res.json();
  const out = {};
  for (const [tld, p] of Object.entries(pricing)) {
    out[tld] = [money(p.registration), money(p.renewal), money(p.transfer)];
  }
  return { currency: 'USD', prices: out };
}

async function dynadot() {
  const html = await (await get('https://www.dynadot.com/domain/prices')).text();
  const match = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('dynadot: price payload not found');
  const payload = JSON.parse(match[1]);
  const at = (i) => (typeof i === 'number' ? payload[i] : i);
  const out = {};
  for (const row of payload) {
    if (!row || typeof row !== 'object' || !('reg_price' in row)) continue;
    const price = (field) => {
      const raw = String(at(row[field]) ?? '');
      return raw.startsWith('$') ? money(raw) : null;
    };
    out[at(row.name)] = [price('reg_price'), price('renew_price'), price('tr_price')];
  }
  return { currency: 'USD', prices: out };
}

const VERCEL = 'https://api.vercel.com/v1/registrar';

async function vercelTlds() {
  return (await get(`${VERCEL}/tlds/supported`)).json();
}

async function vercel() {
  const tlds = await vercelTlds();
  const out = {};
  let next = 0;
  const worker = async () => {
    while (next < tlds.length) {
      const tld = tlds[next++];
      for (let attempt = 0; attempt < 3 && !out[tld]; attempt++) {
        try {
          const p = await (await get(`${VERCEL}/tlds/${tld}/price`)).json();
          const years = p.years || 1;
          const per = (v) => (money(v) === null ? null : money(v) / years);
          out[tld] = [per(p.purchasePrice), per(p.renewalPrice), per(p.transferPrice)];
        } catch (e) {
          if (/HTTP 4(0[0-4])/.test(e.message)) break;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { currency: 'USD', prices: out };
}

async function ovh() {
  const res = await get('https://eu.api.ovh.com/1.0/order/catalog/public/domain?ovhSubsidiary=FR');
  const { plans } = await res.json();
  const pick = (plan, mode, phase) => {
    const p = plan.pricings.find((x) => x.mode === mode && x.phase === phase && x.interval === 12);
    return p ? money(p.price / 1e8) : null;
  };
  const out = {};
  for (const plan of plans) {
    const row = [pick(plan, 'create-default', 0), pick(plan, 'create-default', 1), pick(plan, 'transfer-default', 0)];
    if (row.some((v) => v !== null && v >= 999999)) continue;
    out[plan.planCode] = row;
  }
  return { currency: 'EUR', prices: out };
}

async function rates() {
  const res = await get('https://api.frankfurter.dev/v1/latest?base=USD');
  const data = await res.json();
  const out = { USD: 1 };
  for (const c of CURRENCIES) if (data.rates[c]) out[c] = data.rates[c];
  return out;
}

async function ianaTlds() {
  const text = await (await get('https://data.iana.org/TLD/tlds-alpha-by-domain.txt')).text();
  return new Set(
    text
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l && !l.startsWith('#')),
  );
}

async function rdapServers() {
  const { services } = await (await get('https://data.iana.org/rdap/dns.json')).json();
  const out = {};
  for (const [tlds, urls] of services) {
    const url = urls.find((u) => u.startsWith('https://'));
    if (!url) continue;
    for (const tld of tlds) out[tld] = url.endsWith('/') ? url : `${url}/`;
  }
  return out;
}

async function previous() {
  try {
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch {
    return null;
  }
}

function previousColumn(old, id) {
  if (!old) return null;
  const index = old.registrars.findIndex((r) => r.id === id);
  if (index < 0) return null;
  const out = {};
  for (const [tld, entry] of Object.entries(old.tlds)) {
    if (entry.p?.[index]) out[tld] = entry.p[index];
  }
  return out;
}

const round = (n) => (n === null ? null : Math.round(n * 100) / 100);

async function main() {
  const old = await previous();
  const [fx, root, rdap, checkable] = await Promise.all([
    rates().catch((e) => (old ? (console.warn(`rates: ${e.message}, keeping previous`), old.rates) : Promise.reject(e))),
    ianaTlds(),
    rdapServers(),
    vercelTlds().catch((e) => (console.warn(`registrar check: ${e.message}, keeping previous`), old?.check ?? [])),
  ]);

  const columns = await Promise.all(
    REGISTRARS.map(async (r) => {
      try {
        const { currency, prices } = await r.load();
        const toUsd = 1 / fx[currency];
        const out = {};
        for (const [name, row] of Object.entries(prices)) {
          const tld = key(name);
          if (!tld || !root.has(tld.split('.').pop()) || row.every((v) => v === null)) continue;
          out[tld] = row.map((v) => round(v === null ? null : v * toUsd));
        }
        console.log(`${r.name}: ${Object.keys(out).length} TLDs`);
        return out;
      } catch (e) {
        const kept = previousColumn(old, r.id);
        console.warn(`${r.name}: ${e.message}${kept ? ', keeping previous prices' : ''}`);
        return kept ?? {};
      }
    }),
  );

  const names = new Set(columns.flatMap((c) => Object.keys(c)));
  for (const tld of root) if (/^[a-z]{2}$/.test(tld)) names.add(tld);

  const tlds = {};
  for (const tld of [...names].sort()) {
    const entry = {};
    const p = columns.map((c) => c[tld] ?? null);
    if (p.some(Boolean)) entry.p = p;
    const unicode = domainToUnicode(tld);
    if (unicode !== tld) entry.u = unicode;
    tlds[tld] = entry;
  }

  const servers = {};
  for (const tld of names) {
    const top = tld.split('.').pop();
    if (rdap[top]) (servers[rdap[top]] ??= new Set()).add(top);
  }

  const data = {
    updated: new Date().toISOString().slice(0, 10),
    rates: fx,
    registrars: REGISTRARS.map(({ id, name, site, search }) => ({ id, name, site, search })),
    check: [...new Set(checkable.map(key).filter((t) => t && names.has(t)))].sort(),
    rdap: Object.fromEntries(Object.entries(servers).sort().map(([url, set]) => [url, [...set].sort()])),
  };

  const head = JSON.stringify(data).slice(0, -1);
  const body = Object.entries(tlds)
    .map(([tld, entry]) => `${JSON.stringify(tld)}:${JSON.stringify(entry)}`)
    .join(',\n');
  await writeFile(OUT, `${head},"tlds":{\n${body}\n}}\n`);
  console.log(`Wrote ${Object.keys(tlds).length} TLDs`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

const RESOLVERS = [
  (name) => [`https://cloudflare-dns.com/dns-query?name=${name}&type=NS`, { headers: { accept: 'application/dns-json' } }],
  (name) => [`https://dns.google/resolve?name=${name}&type=NS`, {}],
];

const SEARCH_URL = 'https://api.vercel.com/v1/registrar/domains/search';
const SEARCH_BATCH = 25;
const SEARCH_CONCURRENCY = 8;
const DNS_CONCURRENCY = 48;
const RDAP_CONCURRENCY = 16;
const RDAP_PER_HOST = 6;
const RDAP_BUDGET = 80;
const CACHE_MS = 30 * 60 * 1000;
const STORE_KEY = 'tld.results';
const STORE_MAX = 6000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function timeout(signal, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop, { once: true });
  controller.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  });
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function request(url, init, signal, ms) {
  const t = timeout(signal, ms);
  try {
    const res = await fetch(url, { ...init, signal: t.signal, referrerPolicy: 'no-referrer' });
    const body = await res.json().catch(() => null);
    return { status: res.status, body: res.ok || res.status === 400 ? body : null };
  } finally {
    t.done();
  }
}

function readDns(j) {
  if (j.Status === 0 && (j.Answer || []).some((a) => a.type === 2 || a.type === 5)) return 'taken';
  if (j.Status === 3) {
    const zone = (j.Authority || []).find((a) => a.type === 6)?.name;
    return zone === '' || zone === '.' ? 'invalid' : 'free';
  }
  if (j.Status === 2) return 'servfail';
  return j.Status === 0 ? 'nodata' : 'error';
}

class Pool {
  constructor(size) {
    this.size = size;
    this.active = 0;
    this.waiting = [];
  }
  async run(task) {
    while (this.active >= this.size) await new Promise((r) => this.waiting.push(r));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

class Batcher {
  constructor(send) {
    this.send = send;
    this.pending = [];
    this.timer = null;
    this.pool = new Pool(SEARCH_CONCURRENCY);
  }
  get(domain) {
    return new Promise((resolve, reject) => {
      this.pending.push({ domain, resolve, reject });
      if (this.pending.length >= SEARCH_BATCH) this.flush();
      else this.timer ??= setTimeout(() => this.flush(), 0);
    });
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    while (this.pending.length) {
      const chunk = this.pending.splice(0, SEARCH_BATCH);
      this.pool
        .run(() => this.send(chunk.map((c) => c.domain)))
        .then((found) => chunk.forEach((c) => c.resolve(found.get(c.domain) ?? null)))
        .catch((e) => chunk.forEach((c) => c.reject(e)));
    }
  }
}

export class Checker {
  constructor(rdapFor, checkable) {
    this.rdapFor = rdapFor;
    this.checkable = checkable;
    this.cache = this.restore();
    this.saveTimer = null;
    this.dnsPool = new Pool(DNS_CONCURRENCY);
    this.rdapPool = new Pool(RDAP_CONCURRENCY);
    this.hosts = new Map();
    this.turn = 0;
    this.searchErrors = 0;
  }

  canSearch(domain) {
    return this.checkable.has(domain.slice(domain.indexOf('.') + 1));
  }

  async search(domains, signal) {
    const found = new Map();
    let list = domains;
    for (let attempt = 0; attempt < 3 && list.length; attempt++) {
      if (signal?.aborted) throw new Error('aborted');
      const body = new URLSearchParams();
      for (const d of list.length === 1 ? [list[0], list[0]] : list) body.append('domains', d);
      const { status, body: json } = await request(SEARCH_URL, { method: 'POST', body }, signal, 20000);
      if (status === 429) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (status === 400 && json?.issues) {
        const bad = new Set(json.issues.map((i) => i.path?.[1]).filter((i) => Number.isInteger(i)));
        if (!bad.size) break;
        for (const i of bad) found.set(list[i], { rejected: true });
        list = list.filter((_, i) => !bad.has(i));
        continue;
      }
      if (!json?.results) break;
      this.read(json.results, found);
      return found;
    }
    if (found.size) return found;
    this.searchErrors++;
    throw new Error('search failed');
  }

  read(results, found) {
    for (const r of results) {
      const years = r.years || 1;
      found.set(r.domain.toLowerCase(), {
        available: r.available,
        premium: !!r.premium,
        price: r.available ? r.price / years : null,
        renewal: r.available ? r.renewalPrice : null,
      });
    }
  }

  restore() {
    try {
      const now = Date.now();
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      return new Map(saved.filter((e) => now - e[3] < CACHE_MS).map(([d, status, offer, at]) => [d, { status, offer, at }]));
    } catch {
      return new Map();
    }
  }

  remember(domain, status, offer) {
    if (status === 'unknown') return;
    this.cache.delete(domain);
    this.cache.set(domain, { status, offer, at: Date.now() });
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = null;
      try {
        const entries = [...this.cache].slice(-STORE_MAX).map(([d, v]) => [d, v.status, v.offer, v.at]);
        localStorage.setItem(STORE_KEY, JSON.stringify(entries));
      } catch {}
    }, 1500);
  }

  async details(domain) {
    const base = this.rdapFor.get(domain.split('.').pop());
    if (!base) return null;
    try {
      const { body } = await request(`${base}domain/${domain}`, { headers: { accept: 'application/rdap+json, application/json' } }, null, 10000);
      if (!body || body.errorCode) return null;
      const event = (name) => body.events?.find((e) => e.eventAction === name)?.eventDate ?? null;
      const registrar = body.entities?.find((e) => e.roles?.includes('registrar'));
      const name = registrar?.vcardArray?.[1]?.find((f) => f[0] === 'fn')?.[3] ?? null;
      return { registrar: name, created: event('registration'), expires: event('expiration'), status: body.status ?? [] };
    } catch {
      return null;
    }
  }

  host(url) {
    const name = new URL(url).host;
    if (!this.hosts.has(name)) {
      this.hosts.set(name, { pool: new Pool(RDAP_PER_HOST), until: 0, strikes: 0, used: 0, dead: false });
    }
    return this.hosts.get(name);
  }

  async dns(domain, signal) {
    let last = 'error';
    for (let attempt = 0; attempt < 2; attempt++) {
      const [url, init] = RESOLVERS[(this.turn++ + attempt) % RESOLVERS.length](domain);
      try {
        const { body } = await request(url, init, signal, 5000);
        if (body) {
          last = readDns(body);
          if (last !== 'servfail' && last !== 'error') return last;
        }
      } catch (e) {
        if (signal?.aborted) throw e;
      }
    }
    return last;
  }

  async rdap(domain, signal, force = false) {
    const base = this.rdapFor.get(domain.split('.').pop());
    if (!base) return null;
    const host = this.host(base);
    if (host.dead || (!force && host.used >= RDAP_BUDGET)) return null;
    host.used++;
    return this.rdapPool.run(() =>
      host.pool.run(async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (signal?.aborted || host.dead) return null;
          const wait = host.until - Date.now();
          if (wait > 0) await sleep(wait);
          try {
            const { status } = await request(
              `${base}domain/${domain}`,
              { headers: { accept: 'application/rdap+json, application/json' } },
              signal,
              8000,
            );
            if (status === 200) return 'registered';
            if (status === 404) return 'unregistered';
            if (status === 429) {
              host.until = Date.now() + 2500 * (attempt + 1);
              if (++host.strikes >= 3) host.dead = true;
              continue;
            }
            return null;
          } catch {
            if (signal?.aborted) return null;
            if (++host.strikes >= 3) host.dead = true;
            return null;
          }
        }
        return null;
      }),
    );
  }

  async check(domain, signal, report, { verify = true, force = false, batcher } = {}) {
    const cached = this.cache.get(domain);
    if (!force && cached && Date.now() - cached.at < CACHE_MS) {
      report(cached.status, cached.offer, true);
      return;
    }
    const done = (status, offer = null) => {
      this.remember(domain, status, offer);
      report(status, offer, true);
    };

    const searching = verify && this.canSearch(domain);
    const offer = searching
      ? (batcher ?? new Batcher((list) => this.search(list, signal))).get(domain).catch(() => undefined)
      : null;

    let dns;
    try {
      dns = await this.dnsPool.run(() => this.dns(domain, signal));
    } catch {
      return;
    }
    if (signal?.aborted) return;
    if (dns === 'taken' || dns === 'invalid') return done(dns);

    if (searching) {
      const found = await offer;
      if (signal?.aborted) return;
      if (found?.rejected) return done('reserved');
      if (found?.available) {
        const registry = await this.rdap(domain, signal);
        if (signal?.aborted) return;
        if (registry === 'registered') return done('taken');
        return done(found.premium ? 'premium' : 'available', found);
      }
      if (found) {
        const registry = await this.rdap(domain, signal, true);
        return done(registry === 'unregistered' || (!registry && dns !== 'servfail') ? 'reserved' : 'taken');
      }
    }

    const guess = { free: 'unverified', servfail: 'taken' }[dns] ?? 'unknown';
    if (!verify || !this.rdapFor.has(domain.split('.').pop())) return done(guess);
    const registry = await this.rdap(domain, signal, force);
    if (signal?.aborted) return;
    done(registry === 'registered' ? 'taken' : guess);
  }

  async run(domains, report, signal, options = {}) {
    for (const host of this.hosts.values()) Object.assign(host, { used: 0, strikes: 0, dead: false });
    const batcher = new Batcher((list) => this.search(list, signal));
    await Promise.all(domains.map((d) => this.check(d, signal, (...a) => report(d, ...a), { ...options, batcher })));
  }
}

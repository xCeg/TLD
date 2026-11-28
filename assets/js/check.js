const RESOLVERS = [
  (name) => [`https://cloudflare-dns.com/dns-query?name=${name}&type=NS`, { headers: { accept: 'application/dns-json' } }],
  (name) => [`https://dns.google/resolve?name=${name}&type=NS`, {}],
];

const DNS_CONCURRENCY = 48;
const RDAP_CONCURRENCY = 16;
const RDAP_PER_HOST = 3;
const RDAP_BUDGET = 80;
const CACHE_MS = 10 * 60 * 1000;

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

async function getJson(url, init, signal, ms) {
  const t = timeout(signal, ms);
  try {
    const res = await fetch(url, { ...init, signal: t.signal, referrerPolicy: 'no-referrer' });
    const body = res.ok ? await res.json() : null;
    return { status: res.status, body };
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

export class Checker {
  constructor(rdapFor) {
    this.rdapFor = rdapFor;
    this.cache = new Map();
    this.dnsPool = new Pool(DNS_CONCURRENCY);
    this.rdapPool = new Pool(RDAP_CONCURRENCY);
    this.hosts = new Map();
    this.turn = 0;
  }

  host(url) {
    const name = new URL(url).host;
    if (!this.hosts.has(name)) {
      this.hosts.set(name, { pool: new Pool(RDAP_PER_HOST), until: 0, strikes: 0, used: 0, dead: false });
    }
    return this.hosts.get(name);
  }

  rdapUrl(domain) {
    return this.rdapFor.get(domain.split('.').pop()) ?? null;
  }

  async dns(domain, signal) {
    let last = 'error';
    for (let attempt = 0; attempt < 2; attempt++) {
      const [url, init] = RESOLVERS[(this.turn++ + attempt) % RESOLVERS.length](domain);
      try {
        const { body } = await getJson(url, init, signal, 5000);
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
    const base = this.rdapUrl(domain);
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
            const { status } = await getJson(
              `${base}domain/${domain}`,
              { headers: { accept: 'application/rdap+json, application/json' } },
              signal,
              8000,
            );
            if (status === 200) return 'taken';
            if (status === 404) return 'available';
            if (status === 429) {
              host.until = Date.now() + 2500 * (attempt + 1);
              if (++host.strikes >= 3) host.dead = true;
              continue;
            }
            return null;
          } catch (e) {
            if (signal?.aborted) return null;
            if (++host.strikes >= 3) host.dead = true;
            return null;
          }
        }
        return null;
      }),
    );
  }

  async check(domain, signal, report, { verify = true, force = false } = {}) {
    const cached = this.cache.get(domain);
    if (!force && cached && Date.now() - cached.at < CACHE_MS && cached.final) {
      report(cached.status, cached.via, true);
      return;
    }
    const dns = await this.dnsPool.run(() => this.dns(domain, signal));
    if (signal?.aborted) return;
    const guess = { taken: 'taken', free: 'likely', invalid: 'invalid', servfail: 'taken' }[dns] ?? 'unknown';
    const canVerify = verify && dns !== 'taken' && dns !== 'invalid' && this.rdapUrl(domain);
    report(guess, 'dns', !canVerify);
    let status = guess;
    let via = 'dns';
    if (canVerify) {
      const confirmed = await this.rdap(domain, signal, force);
      if (signal?.aborted) return;
      if (confirmed) {
        status = confirmed;
        via = 'rdap';
      }
      report(status, via, true);
    }
    this.cache.set(domain, { status, via, at: Date.now(), final: via === 'rdap' || status === 'taken' });
  }

  async run(domains, report, signal, options) {
    for (const host of this.hosts.values()) Object.assign(host, { used: 0, strikes: 0, dead: false });
    await Promise.all(domains.map((d) => this.check(d, signal, (...a) => report(d, ...a), options)));
  }
}

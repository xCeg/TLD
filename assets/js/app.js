import { loadData, sortTlds } from './data.js';
import { Checker } from './check.js';
import { parseList, buildQueries, normalizeDomain, normalizeWord } from './domains.js';
import { t, setLang, lang } from './i18n.js';

const MAX_DOMAINS = 25000;
const PAGE = 150;
const EXAMPLES = ['richest', 'clubbing', 'lovinrip'];
const POPULAR_CARDS = ['com', 'net', 'org', 'io', 'ai', 'co', 'app', 'dev', 'xyz', 'me', 'gg', 'so'];

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`tld.${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`tld.${key}`, JSON.stringify(value));
    } catch {}
  },
};

const REGION_CURRENCY = { GB: 'GBP', CA: 'CAD', AU: 'AUD', CH: 'CHF', JP: 'JPY', IN: 'INR', BR: 'BRL', PL: 'PLN', SE: 'SEK' };
const EURO = new Set('AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' '));

function guessCurrency() {
  for (const tag of navigator.languages || [navigator.language]) {
    try {
      const { region } = new Intl.Locale(tag).maximize();
      if (REGION_CURRENCY[region]) return REGION_CURRENCY[region];
      if (EURO.has(region)) return 'EUR';
      if (region) return 'USD';
    } catch {}
  }
  return 'USD';
}

const FILTER_DEFAULTS = { length: 'any', kind: 'all', max: 0, count: 50, order: 'popular', exact: false };
const PRICE_STEPS = [5, 10, 20, 50];
const COUNTS = [30, 50, 100, 250, 0];
const savedSet = store.get('set', 'popular');

const state = {
  data: null,
  checker: null,
  currency: store.get('currency', guessCurrency()),
  options: {
    set: savedSet === 'cheap' || savedSet === 'all' ? 'filters' : savedSet,
    filter: {
      ...FILTER_DEFAULTS,
      ...(savedSet === 'cheap' ? { max: 5, count: 0 } : savedSet === 'all' ? { count: 0 } : {}),
      ...store.get('filter', {}),
    },
    custom: store.get('custom', 'com io ai dev'),
    hacks: store.get('hacks', true),
    verify: store.get('verify', true),
  },
  bulk: store.get('bulk', ''),
  run: null,
  results: null,
  pricesSort: { key: 'popular', dir: 'asc' },
  pricesKind: 'all',
  pricesQuery: '',
};

let moneyFormat;
function refreshMoney() {
  if (!(state.currency in state.data.rates)) state.currency = 'USD';
  moneyFormat = new Intl.NumberFormat(lang() === 'fr' ? 'fr-FR' : 'en-US', {
    style: 'currency',
    currency: state.currency,
    maximumFractionDigits: state.currency === 'JPY' ? 0 : 2,
  });
}

function money(usd) {
  return usd === null || usd === undefined ? '—' : moneyFormat.format(usd * state.data.rates[state.currency]);
}

function nicePrice(step) {
  const rate = state.data.rates[state.currency];
  const local = step * 10 ** Math.round(Math.log10(rate));
  return { usd: local / rate, label: moneyFormat.format(local).replace(/[.,]00(?!\d)/, '') };
}

function selectedTlds() {
  const { data, options } = state;
  if (options.set === 'custom') return data.custom(customTlds());
  if (options.set !== 'filters') return data.popular();
  const f = options.filter;
  return data.filter({ ...f, maxUsd: f.max ? nicePrice(f.max).usd : Infinity });
}

const SHORT = { 'col.register': 'short.register', 'col.renew': 'short.renew', 'col.transfer': 'short.transfer' };
const head = (key) =>
  SHORT[key] ? `<span class="long">${esc(t(key))}</span><span class="short">${esc(t(SHORT[key]))}</span>` : esc(t(key));

const buyUrl = (registrar, domain) => registrar.search.replace('{domain}', domain);
const ianaUrl = (tld) => `https://www.iana.org/domains/root/db/${tld.split('.').pop()}.html`;

function customTlds() {
  return state.options.custom
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((s) => s.replace(/^\.+/, ''))
    .filter(Boolean);
}

function queriesFor(items) {
  const { data, options } = state;
  return buildQueries(items, {
    tlds: selectedTlds(),
    hacks: options.hacks,
    hackTlds: data.hackable,
  });
}

function stopRun() {
  state.run?.abort();
  state.run = null;
}

function runChecks(results, queries) {
  stopRun();
  const controller = new AbortController();
  state.run = controller;
  const list = queries.slice(0, MAX_DOMAINS);
  results.start(list, queries.length > MAX_DOMAINS);
  state.checker
    .run(list.map((q) => q.domain), (domain, ...rest) => results.update(domain, ...rest), controller.signal, {
      verify: state.options.verify,
    })
    .finally(() => {
      if (state.run === controller) state.run = null;
      results.finish();
    });
}

/* Options */

function optionsHtml() {
  const { options } = state;
  const sets = [
    ['popular', t('set.popular')],
    ['filters', t('set.filters')],
    ['custom', t('set.custom')],
  ];
  return `
    <div class="opts">
      <div class="opt-group" role="radiogroup" aria-label="${esc(t('set.label'))}">
        <span class="opt-label">${esc(t('set.label'))}</span>
        ${sets
          .map(
            ([key, label]) =>
              `<button type="button" class="chip${options.set === key ? ' on' : ''}" data-set="${key}" role="radio" aria-checked="${options.set === key}">${esc(label)}</button>`,
          )
          .join('')}
        <input class="custom${options.set === 'custom' ? '' : ' hidden'}" data-custom value="${esc(options.custom)}"
          placeholder="${esc(t('custom.placeholder'))}" spellcheck="false" autocomplete="off" aria-label="${esc(t('set.custom'))}">
        <span class="opt-count" data-count></span>
      </div>
      <div class="opt-group">
        ${toggleHtml('hacks', t('hacks.label'), t('hacks.hint'))}
        ${toggleHtml('verify', t('verify.label'), t('verify.hint'))}
      </div>
      <div class="filters${options.set === 'filters' ? '' : ' hidden'}" data-filters>${filtersHtml()}</div>
    </div>`;
}

function filtersHtml() {
  const f = state.options.filter;
  const row = (key, label, choices) => `
    <div class="f-row">
      <span class="f-label">${esc(label)}</span>
      <div class="f-choices" role="radiogroup" aria-label="${esc(label)}">${choices
        .map(
          ([value, text]) =>
            `<button type="button" class="chip sm${String(f[key]) === String(value) ? ' on' : ''}" data-f="${key}" data-v="${value}" role="radio" aria-checked="${String(f[key]) === String(value)}">${esc(text)}</button>`,
        )
        .join('')}</div>
    </div>`;
  return `
    ${row('length', t('f.length'), [
      ['any', t('f.any')],
      ['2', t('f.letters', { n: 2 })],
      ['3', t('f.letters', { n: 3 })],
      ['4', t('f.long')],
    ])}
    ${row('kind', t('f.kind'), [
      ['all', t('f.kind.all')],
      ['generic', t('f.kind.generic')],
      ['country', t('f.kind.country')],
    ])}
    ${row('max', t('f.max'), [[0, t('f.any')], ...PRICE_STEPS.map((p) => [p, nicePrice(p).label])])}
    ${row('count', t('f.count'), COUNTS.map((c) => [c, c ? String(c) : t('f.all')]))}
    ${row('order', t('f.order'), [
      ['popular', t('f.order.popular')],
      ['cheap', t('f.order.cheap')],
    ])}
    <label class="check f-exact"><input type="checkbox" data-fexact${f.exact ? ' checked' : ''}> ${esc(t('f.exact'))}</label>
    <div class="f-preview" data-preview></div>`;
}

function refreshSelection(root) {
  const list = selectedTlds();
  $('[data-count]', root).textContent = t('set.count', { n: list.length.toLocaleString() });
  const preview = $('[data-preview]', root);
  if (state.options.set !== 'filters') return;
  const shown = list.slice(0, 60);
  preview.innerHTML = list.length
    ? shown.map((x) => `<span>.${esc(state.data.get(x).unicode)}</span>`).join('') +
      (list.length > shown.length ? `<span class="more">+${(list.length - shown.length).toLocaleString()}</span>` : '')
    : `<span class="more">${esc(t('f.none'))}</span>`;
}

function toggleHtml(name, label, hint) {
  return `
    <label class="switch" title="${esc(hint)}">
      <input type="checkbox" data-opt="${name}"${state.options[name] ? ' checked' : ''}>
      <span class="track" aria-hidden="true"></span>
      <span>${esc(label)}</span>
    </label>`;
}

function bindOptions(root, onChange) {
  let timer;
  const changed = () => {
    refreshSelection(root);
    onChange();
  };
  root.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-set], [data-f]');
    if (!chip) return;
    if (chip.dataset.f) {
      const key = chip.dataset.f;
      const value = ['max', 'count'].includes(key) ? Number(chip.dataset.v) : chip.dataset.v;
      state.options.filter = { ...state.options.filter, [key]: value };
      store.set('filter', state.options.filter);
      for (const c of chip.parentElement.children) {
        c.classList.toggle('on', c === chip);
        c.setAttribute('aria-checked', c === chip);
      }
      return changed();
    }
    state.options.set = chip.dataset.set;
    store.set('set', state.options.set);
    for (const c of root.querySelectorAll('[data-set]')) {
      const on = c === chip;
      c.classList.toggle('on', on);
      c.setAttribute('aria-checked', on);
    }
    const custom = $('[data-custom]', root);
    custom.classList.toggle('hidden', state.options.set !== 'custom');
    $('[data-filters]', root).classList.toggle('hidden', state.options.set !== 'filters');
    if (state.options.set === 'custom') custom.focus();
    changed();
  });
  root.addEventListener('input', (e) => {
    if (e.target.matches('[data-custom]')) {
      state.options.custom = e.target.value;
      store.set('custom', state.options.custom);
      refreshSelection(root);
      clearTimeout(timer);
      timer = setTimeout(onChange, 500);
    } else if (e.target.matches('[data-fexact]')) {
      state.options.filter = { ...state.options.filter, exact: e.target.checked };
      store.set('filter', state.options.filter);
      changed();
    } else if (e.target.matches('[data-opt]')) {
      state.options[e.target.dataset.opt] = e.target.checked;
      store.set(e.target.dataset.opt, e.target.checked);
      onChange();
    }
  });
  refreshSelection(root);
}

/* Results */

const FREE = new Set(['available', 'premium', 'likely', 'unverified']);

function offerOf(row) {
  if (row.status === 'premium' && row.offer) {
    const vercel = state.data.registrars.find((r) => r.id === 'vercel');
    return {
      register: { price: row.offer.price, registrar: vercel },
      renew: row.offer.renewal === null ? null : { price: row.offer.renewal, registrar: vercel },
    };
  }
  return { register: row.info?.register ?? null, renew: row.info?.renew ?? null };
}

class Results {
  constructor(root, filter = 'all') {
    this.rows = [];
    this.byDomain = new Map();
    this.filter = filter;
    this.sort = 'default';
    this.priced = false;
    this.limit = PAGE;
    this.open = new Set();
    this.done = 0;
    this.running = false;
    this.capped = false;
    this.pressing = false;
    this.mount(root);
  }

  mount(root) {
    this.root = root;
    root.innerHTML = `
      <div class="results">
        <div class="res-bar">
          <div class="res-progress">
            <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span></span></div>
            <p class="res-text" aria-live="polite"></p>
          </div>
          <div class="res-tools">
            <div class="seg" role="group">
              ${['all', 'free', 'premium', 'taken']
                .map((f) => `<button type="button" data-filter="${f}" class="${this.filter === f ? 'on' : ''}">${esc(t(`filter.${f}`))}</button>`)
                .join('')}
            </div>
            <label class="check"><input type="checkbox" data-priced${this.priced ? ' checked' : ''}> ${esc(t('res.priced'))}</label>
            <label class="select sm"><select data-sort aria-label="Sort">
              ${['default', 'price', 'name', 'length']
                .map((s) => `<option value="${s}"${this.sort === s ? ' selected' : ''}>${esc(t(`sort.${s}`))}</option>`)
                .join('')}
            </select></label>
            <button type="button" class="btn ghost sm" data-copy>${esc(t('res.copy'))}</button>
            <button type="button" class="btn ghost sm" data-export>${esc(t('res.export'))}</button>
            <button type="button" class="btn ghost sm danger hidden" data-stop>${esc(t('res.stop'))}</button>
          </div>
        </div>
        <p class="notice hidden" data-capped>${esc(t('res.limit', { n: MAX_DOMAINS.toLocaleString() }))}</p>
        <div class="table-wrap">
          <table class="grid results-grid">
            <thead><tr>
              <th>${esc(t('col.domain'))}</th>
              <th>${esc(t('col.status'))}</th>
              <th class="num">${esc(t('col.register'))}</th>
              <th class="num hide-sm">${esc(t('col.renew'))}</th>
              <th class="hide-sm">${esc(t('col.registrar'))}</th>
              <th></th>
            </tr></thead>
            <tbody></tbody>
          </table>
        </div>
        <p class="empty hidden">${esc(t('res.empty'))}</p>
        <button type="button" class="btn ghost more hidden" data-more></button>
      </div>`;

    root.addEventListener('click', (e) => this.click(e));
    root.addEventListener('pointerdown', () => (this.pressing = true));
    root.addEventListener('pointerup', () => setTimeout(() => (this.pressing = false)));
    root.addEventListener('pointerleave', () => (this.pressing = false));
    root.addEventListener('change', (e) => {
      if (e.target.matches('[data-sort]')) this.sort = e.target.value;
      if (e.target.matches('[data-priced]')) this.priced = e.target.checked;
      this.limit = PAGE;
      this.render();
    });
    this.render();
    return this;
  }

  start(queries, capped) {
    this.rows = queries.map((q, i) => {
      const tld = q.hack ? q.tld : state.data.suffixOf(q.domain);
      return { ...q, tld, order: i, status: 'checking', offer: null, final: false, info: state.data.get(tld) };
    });
    this.byDomain = new Map(this.rows.map((r) => [r.domain, r]));
    this.done = 0;
    this.limit = PAGE;
    this.open.clear();
    this.running = true;
    this.capped = capped;
    this.root.hidden = false;
    this.render();
  }

  update(domain, status, offer, final) {
    const row = this.byDomain.get(domain);
    if (!row) return;
    if (row.status === 'checking' && status !== 'checking') this.done++;
    Object.assign(row, { status, offer, final });
    this.schedule();
  }

  finish() {
    this.running = false;
    this.schedule();
  }

  schedule() {
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
    }
  }

  matches(row) {
    if (this.priced && !row.info?.register) return false;
    if (this.filter === 'free') return row.status === 'available' || row.status === 'likely';
    if (this.filter === 'premium') return row.status === 'premium';
    if (this.filter === 'taken') return row.status === 'taken';
    return true;
  }

  visible() {
    const rows = this.rows.filter((r) => this.matches(r));
    const price = (r) => offerOf(r).register?.price ?? Infinity;
    const sorters = {
      default: (a, b) => b.hack - a.hack || a.order - b.order,
      price: (a, b) => price(a) - price(b) || a.order - b.order,
      name: (a, b) => (a.domain < b.domain ? -1 : 1),
      length: (a, b) => a.domain.length - b.domain.length || (a.domain < b.domain ? -1 : 1),
    };
    return rows.sort(sorters[this.sort]);
  }

  render() {
    const root = this.root;
    root.hidden = !this.rows.length;
    if (!this.rows.length) return;
    if (this.pressing) return this.schedule();
    const total = this.rows.length;
    const free = this.rows.filter((r) => r.status === 'available' || r.status === 'likely').length;
    const premium = this.rows.filter((r) => r.status === 'premium').length;
    const unverified = this.rows.filter((r) => r.status === 'unverified').length;
    const confirming = this.running && this.rows.some((r) => !r.final && r.status !== 'checking');
    const pct = total ? Math.round((this.done / total) * 100) : 0;

    const bar = $('.bar', root);
    bar.setAttribute('aria-valuenow', pct);
    bar.classList.toggle('busy', this.running);
    $('.bar span', root).style.width = `${pct}%`;
    $('.res-text', root).innerHTML = [
      esc(t('res.progress', { done: this.done.toLocaleString(), total: total.toLocaleString() })),
      `<strong>${esc(t('res.found', { n: free.toLocaleString() }))}</strong>`,
      premium ? `<span class="gold">${esc(t('res.premium', { n: premium.toLocaleString() }))}</span>` : '',
      unverified ? `<span class="amber">${esc(t('res.unverified', { n: unverified.toLocaleString() }))}</span>` : '',
      confirming ? `<span class="muted">${esc(t('res.verifying'))}</span>` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    $('[data-stop]', root).classList.toggle('hidden', !this.running);
    $('[data-capped]', root).classList.toggle('hidden', !this.capped);

    const rows = this.visible();
    const shown = rows.slice(0, this.limit);
    $('tbody', root).innerHTML = shown.map((r) => this.rowHtml(r)).join('');
    $('.empty', root).classList.toggle('hidden', shown.length > 0);
    const more = $('[data-more]', root);
    const left = rows.length - shown.length;
    more.classList.toggle('hidden', left <= 0);
    more.textContent = t('res.more', { n: Math.min(left, PAGE).toLocaleString() });
  }

  rowHtml(r) {
    const info = r.info;
    const label = r.domain.slice(0, r.domain.length - r.tld.length - 1);
    const ext = info?.unicode ?? r.tld;
    const { register: reg, renew } = offerOf(r);
    const free = FREE.has(r.status);
    const taken = r.status === 'taken';
    const canVerify = r.status === 'unverified' && r.final && state.checker.canConfirm(r.domain);

    let action;
    if (taken) action = `<a class="btn ghost sm" href="https://${esc(r.domain)}" target="_blank" rel="noopener noreferrer">${esc(t('action.visit'))}</a>`;
    else if (['invalid', 'checking', 'reserved'].includes(r.status)) action = '';
    else if (reg) action = `<a class="btn ${r.status === 'unverified' ? 'ghost' : 'primary'} sm" href="${esc(buyUrl(reg.registrar, r.domain))}" target="_blank" rel="noopener">${esc(t('action.buy'))}</a>`;
    else action = `<a class="btn ghost sm" href="${esc(ianaUrl(r.tld))}" target="_blank" rel="noopener">${esc(t('action.registry'))}</a>`;

    const open = this.open.has(r.domain) && info?.prices.length;
    const tip = r.status === 'checking' ? '' : ` title="${esc(t(`tip.${r.status}`))}"`;
    return `
      <tr class="row s-${r.status}${open ? ' open' : ''}${info?.prices.length ? ' expandable' : ''}" data-domain="${esc(r.domain)}">
        <td class="c-domain"><span class="lbl">${esc(label)}</span><span class="ext${r.hack ? ' hack' : ''}">.${esc(ext)}</span></td>
        <td class="c-status"><span class="pill s-${r.status}"${tip}>${esc(t(`status.${r.status}`))}</span>${
          canVerify ? `<button type="button" class="link" data-verify="${esc(r.domain)}">${esc(t('action.verify'))}</button>` : ''
        }</td>
        <td class="num c-price${free ? '' : ' dim'}">${reg ? money(reg.price) : '—'}</td>
        <td class="num hide-sm${free ? '' : ' dim'}">${renew ? money(renew.price) : '—'}</td>
        <td class="hide-sm c-reg">${reg ? esc(reg.registrar.name) : ''}</td>
        <td class="c-act">${action}</td>
      </tr>${open ? this.detailHtml(r) : ''}`;
  }

  detailHtml(r) {
    const cheapest = r.info.register?.registrar.id;
    const items = r.info.prices
      .map(
        (p) => `
        <a class="offer${p.registrar.id === cheapest ? ' best' : ''}" href="${esc(buyUrl(p.registrar, r.domain))}" target="_blank" rel="noopener">
          <span class="offer-name">${esc(p.registrar.name)}</span>
          <span class="offer-prices">
            <span><small>${esc(t('short.register'))}</small>${money(p.register)}</span>
            <span><small>${esc(t('short.renew'))}</small>${money(p.renew)}</span>
            <span><small>${esc(t('short.transfer'))}</small>${money(p.transfer)}</span>
          </span>
        </a>`,
      )
      .join('');
    return `<tr class="detail"><td colspan="6"><div class="offers">${items}</div></td></tr>`;
  }

  click(e) {
    const el = e.target;
    const filter = el.closest('[data-filter]');
    if (filter) {
      this.filter = filter.dataset.filter;
      for (const b of this.root.querySelectorAll('[data-filter]')) b.classList.toggle('on', b === filter);
      this.limit = PAGE;
      return this.render();
    }
    if (el.closest('[data-more]')) {
      this.limit += PAGE;
      return this.render();
    }
    if (el.closest('[data-stop]')) return stopRun();
    if (el.closest('[data-copy]')) return this.copy(el.closest('[data-copy]'));
    if (el.closest('[data-export]')) return this.export();
    const verify = el.closest('[data-verify]');
    if (verify) {
      const domain = verify.dataset.verify;
      verify.disabled = true;
      this.update(domain, 'checking', null, false);
      this.done--;
      state.checker.check(domain, null, (...a) => this.update(domain, ...a), { verify: true, force: true });
      return;
    }
    if (el.closest('a, button, input, select')) return;
    const row = el.closest('tr.expandable');
    if (row) {
      const d = row.dataset.domain;
      this.open.has(d) ? this.open.delete(d) : this.open.add(d);
      this.render();
    }
  }

  async copy(button) {
    const text = this.visible()
      .filter((r) => r.status === 'available' || r.status === 'likely')
      .map((r) => r.domain)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = t('res.copied');
      setTimeout(() => (button.textContent = t('res.copy')), 1500);
    } catch {}
  }

  export() {
    const rate = state.data.rates[state.currency];
    const cell = (v) => (v === null || v === undefined ? '' : (v * rate).toFixed(2));
    const lines = [['domain', 'status', 'register', 'renew', 'currency', 'registrar'].join(',')];
    for (const r of this.visible()) {
      const { register: reg, renew } = offerOf(r);
      lines.push([r.domain, r.status, cell(reg?.price), cell(renew?.price), state.currency, reg?.registrar.name ?? ''].join(','));
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/csv' }));
    link.download = `domains-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

function resultsIn(el, keep, filter) {
  if (keep && state.results) return state.results.mount(el);
  state.results = new Results(el, filter);
  return state.results;
}

/* Views */

function revealOnPhone(el) {
  if (window.innerWidth > 760) return;
  requestAnimationFrame(() => {
    const top = el.getBoundingClientRect().top + window.scrollY - 70;
    if (top > window.scrollY + window.innerHeight * 0.5) window.scrollTo({ top, behavior: 'smooth' });
  });
}

function searchView(_, params, keep) {
  const view = $('#view');
  const q = params.get('q') ?? '';
  view.innerHTML = `
    <section class="hero">
      <h1>${esc(t('hero.title'))}</h1>
      <p class="lead">${esc(t('hero.sub', { n: state.data.priced.length.toLocaleString() }))}</p>
      <form class="search" role="search">
        <input name="q" value="${esc(q)}" placeholder="${esc(t('search.placeholder'))}" aria-label="${esc(t('search.placeholder'))}"
          autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
        <button class="btn primary" type="submit">${esc(t('search.button'))}</button>
      </form>
      ${optionsHtml()}
      <p class="examples"><span>${esc(t('examples.try'))}</span>${EXAMPLES.map((w) => `<button type="button" class="link" data-example="${w}">${w}</button>`).join('')}</p>
    </section>
    <section id="results" hidden></section>
    <section class="popular">
      <div class="section-head">
        <h2>${esc(t('home.popular'))}</h2>
        <a href="#/prices">${esc(t('home.all'))} →</a>
      </div>
      <div class="cards">${POPULAR_CARDS.map((name) => state.data.get(name))
        .filter((x) => x?.register)
        .map(
          (x) => `
          <a class="tld-card" href="#/tld/${esc(x.name)}">
            <span class="tld-card-name">.${esc(x.unicode)}</span>
            <span class="tld-card-price">${money(x.register.price)}</span>
            <span class="tld-card-meta"><span>${esc(x.register.registrar.name)}</span><span>${esc(t('home.renews', { price: money(x.renew?.price) }))}</span></span>
          </a>`,
        )
        .join('')}</div>
    </section>`;

  const form = $('.search', view);
  const input = $('input', form);
  const results = resultsIn($('#results', view), keep);

  const go = () => {
    const raw = input.value.trim();
    if (!raw) return;
    const domain = raw.includes('.') ? normalizeDomain(raw) : null;
    const word = normalizeWord(domain ? domain.split('.')[0] : raw);
    const items = [domain, word].filter(Boolean);
    if (!items.length) return;
    history.replaceState(null, '', `#/?q=${encodeURIComponent(raw)}`);
    runChecks(results, queriesFor(items));
    revealOnPhone(results.root);
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    go();
  });
  bindOptions($('.opts', view), () => input.value.trim() && go());
  view.addEventListener('click', (e) => {
    const ex = e.target.closest('[data-example]');
    if (!ex) return;
    input.value = ex.dataset.example;
    if (!state.options.hacks) {
      state.options.hacks = true;
      store.set('hacks', true);
      $('[data-opt="hacks"]', view).checked = true;
    }
    go();
  });

  if (!keep && q) go();
  if (!q) input.focus();
}

function bulkView(_, __, keep) {
  const view = $('#view');
  view.innerHTML = `
    <section class="page-head">
      <h1>${esc(t('bulk.title'))}</h1>
      <p class="lead">${esc(t('bulk.sub'))}</p>
    </section>
    <section class="card bulk">
      <div class="drop">
        <textarea spellcheck="false" autocapitalize="off" placeholder="${esc(EXAMPLES.join('\n'))}" aria-label="${esc(t('bulk.title'))}">${esc(state.bulk)}</textarea>
        <div class="drop-hint">${esc(t('bulk.drop'))}</div>
      </div>
      <div class="bulk-row">
        <label class="btn ghost file">
          <input type="file" accept=".txt,.csv,.tsv,.list,text/plain,text/csv" hidden>
          ${esc(t('bulk.import'))}
        </label>
        <span class="count muted"></span>
        <span class="grow"></span>
        <button type="button" class="btn ghost" data-clear>${esc(t('bulk.clear'))}</button>
        <button type="button" class="btn primary" data-run>${esc(t('bulk.run'))}</button>
      </div>
      ${optionsHtml()}
    </section>
    <section id="results" hidden></section>`;

  const area = $('textarea', view);
  const drop = $('.drop', view);
  const count = $('.count', view);
  const results = resultsIn($('#results', view), keep, 'free');

  const recount = () => {
    const items = parseList(area.value);
    const n = items.length ? queriesFor(items).length : 0;
    count.textContent = items.length ? t('bulk.count', { words: items.length.toLocaleString(), domains: n.toLocaleString() }) : '';
  };
  let timer;
  area.addEventListener('input', () => {
    state.bulk = area.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      store.set('bulk', state.bulk.length < 500000 ? state.bulk : '');
      recount();
    }, 250);
  });

  const load = async (file) => {
    if (!file) return;
    const text = await file.text();
    area.value = area.value.trim() ? `${area.value.trim()}\n${text}` : text;
    area.dispatchEvent(new Event('input'));
  };
  $('input[type=file]', view).addEventListener('change', (e) => load(e.target.files[0]));
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    load(e.dataTransfer.files[0]);
  });

  $('[data-clear]', view).addEventListener('click', () => {
    area.value = '';
    area.dispatchEvent(new Event('input'));
    area.focus();
  });
  $('[data-run]', view).addEventListener('click', () => {
    const items = parseList(area.value);
    if (!items.length) return;
    runChecks(results, queriesFor(items));
    revealOnPhone(results.root);
  });
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('[data-run]', view).click();
  });
  bindOptions($('.opts', view), recount);
  recount();
}

function priceCell(best) {
  if (!best) return '<td class="num dim">—</td>';
  return `<td class="num">${money(best.price)}<small>${esc(best.registrar.name)}</small></td>`;
}

function pricesView() {
  const view = $('#view');
  const { data } = state;
  const kinds = ['all', 'generic', 'country', 'second', 'idn'];
  const cols = [
    ['name', 'col.tld', ''],
    ['register', 'col.register', 'num'],
    ['renew', 'col.renew', 'num'],
    ['transfer', 'col.transfer', 'num hide-sm'],
    ['three', 'col.three', 'num hide-sm'],
    ['count', 'col.registrars', 'num hide-sm'],
  ];
  view.innerHTML = `
    <section class="page-head">
      <h1>${esc(t('prices.title'))}</h1>
      <p class="lead">${esc(t('prices.sub', { n: data.priced.length.toLocaleString(), r: data.registrars.length }))}</p>
    </section>
    <div class="toolbar">
      <input type="search" class="filter" value="${esc(state.pricesQuery)}" placeholder="${esc(t('prices.filter'))}" aria-label="${esc(t('prices.filter'))}" spellcheck="false">
      <div class="seg" role="group">
        ${kinds.map((k) => `<button type="button" data-kind="${k}" class="${state.pricesKind === k ? 'on' : ''}">${esc(t(`kind.${k}`))}</button>`).join('')}
      </div>
    </div>
    <div class="table-wrap">
      <table class="grid prices">
        <thead><tr>${cols
          .map(([key, label, cls]) => `<th class="${cls} sortable" data-sort="${key}" tabindex="0">${head(label)}<i></i></th>`)
          .join('')}</tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p class="empty hidden">${esc(t('res.empty'))}</p>`;

  const body = $('tbody', view);
  const render = () => {
    const q = state.pricesQuery.trim().toLowerCase().replace(/^\.+/, '');
    const { key, dir } = state.pricesSort;
    const list = sortTlds(
      data.priced.filter(
        (x) => (state.pricesKind === 'all' || x.kind === state.pricesKind) && (!q || x.name.includes(q) || x.unicode.includes(q)),
      ),
      key,
      dir,
    );
    body.innerHTML = list
      .map(
        (x) => `
        <tr data-tld="${esc(x.name)}">
          <td><a class="tld-link" href="#/tld/${esc(x.name)}">.${esc(x.unicode)}</a></td>
          ${priceCell(x.register)}${priceCell(x.renew)}
          ${priceCell(x.transfer).replace('<td class="num', '<td class="num hide-sm')}
          ${priceCell(x.three).replace('<td class="num', '<td class="num hide-sm')}
          <td class="num hide-sm">${x.prices.length}</td>
        </tr>`,
      )
      .join('');
    $('.empty', view).classList.toggle('hidden', list.length > 0);
    for (const th of view.querySelectorAll('th[data-sort]')) {
      th.classList.toggle('on', th.dataset.sort === key);
      th.dataset.dir = th.dataset.sort === key ? dir : '';
    }
  };

  $('.filter', view).addEventListener('input', (e) => {
    state.pricesQuery = e.target.value;
    render();
  });
  view.addEventListener('click', (e) => {
    const kind = e.target.closest('[data-kind]');
    if (kind) {
      state.pricesKind = kind.dataset.kind;
      for (const b of view.querySelectorAll('[data-kind]')) b.classList.toggle('on', b === kind);
      return render();
    }
    const th = e.target.closest('th[data-sort]');
    if (th) return sortBy(th.dataset.sort);
    const row = e.target.closest('tr[data-tld]');
    if (row && !e.target.closest('a')) location.hash = `#/tld/${row.dataset.tld}`;
  });
  view.addEventListener('keydown', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      sortBy(th.dataset.sort);
    }
  });
  const sortBy = (key) => {
    const s = state.pricesSort;
    state.pricesSort = { key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' };
    render();
  };
  render();
}

function tldView(name, _, keep) {
  const view = $('#view');
  const info = state.data.get(decodeURIComponent(name || '').toLowerCase());
  if (!info) {
    view.innerHTML = `
      <a class="back" href="#/prices">← ${esc(t('tld.back'))}</a>
      <section class="page-head"><h1>${esc(t('tld.unknown'))}</h1></section>`;
    return;
  }
  const cheapest = info.register?.registrar.id;
  const offers = [...info.prices].sort((a, b) => (a.register ?? Infinity) - (b.register ?? Infinity));
  view.innerHTML = `
    <a class="back" href="#/prices">← ${esc(t('tld.back'))}</a>
    <section class="tld-head">
      <h1><span class="dot">.</span>${esc(info.unicode)}</h1>
      <div class="tags">
        <span class="tag">${esc(t(`tld.kind.${info.kind}`))}</span>
        <span class="tag${info.rdap ? ' ok' : ''}">${esc(t(info.rdap ? 'tld.rdap.yes' : 'tld.rdap.no'))}</span>
        <a class="tag link-tag" href="${esc(ianaUrl(info.name))}" target="_blank" rel="noopener">${esc(t('tld.iana'))} ↗</a>
      </div>
    </section>
    <form class="search inline" role="search">
      <div class="field">
        <input name="q" placeholder="${esc(t('tld.placeholder'))}" aria-label="${esc(t('tld.placeholder'))}" autocomplete="off" autocapitalize="off" spellcheck="false">
        <span class="suffix">.${esc(info.unicode)}</span>
      </div>
      <button class="btn primary" type="submit">${esc(t('tld.check'))}</button>
    </form>
    <section id="results" hidden></section>
    ${
      offers.length
        ? `<div class="table-wrap"><table class="grid offers-table">
            <thead><tr>
              <th>${esc(t('col.registrar'))}</th>
              <th class="num">${head('col.register')}</th>
              <th class="num">${head('col.renew')}</th>
              <th class="num hide-sm">${head('col.transfer')}</th>
              <th class="num hide-sm">${esc(t('col.three'))}</th>
            </tr></thead>
            <tbody>${offers
              .map(
                (p) => `
              <tr class="${p.registrar.id === cheapest ? 'best' : ''}">
                <td><a href="${esc(p.registrar.site)}" target="_blank" rel="noopener">${esc(p.registrar.name)}</a>${
                  p.registrar.id === cheapest ? ` <span class="badge">${esc(t('tld.cheapest'))}</span>` : ''
                }</td>
                <td class="num">${money(p.register)}</td>
                <td class="num">${money(p.renew)}</td>
                <td class="num hide-sm">${money(p.transfer)}</td>
                <td class="num hide-sm">${money(p.three)}</td>
              </tr>`,
              )
              .join('')}</tbody>
          </table></div>`
        : `<p class="notice">${esc(t('tld.noprice'))}</p>`
    }`;

  const form = $('.search', view);
  const results = resultsIn($('#results', view), keep);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('input', form).value.trim().toLowerCase().replace(new RegExp(`\\.${info.name.replace(/\./g, '\\.')}$`), '');
    const label = normalizeWord(raw.split('.')[0]);
    if (label) runChecks(results, [{ domain: `${label}.${info.name}`, word: label, tld: info.name, hack: false }]);
  });
}

/* Shell */

const ROUTES = { '': searchView, search: searchView, bulk: bulkView, prices: pricesView, tld: tldView };

function route(keep = false) {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, arg] = path.split('/');
  if (!keep) {
    stopRun();
    state.results = null;
  }
  const view = ROUTES[name] ? name : '';
  (ROUTES[view])(arg, new URLSearchParams(query || ''), keep);
  const section = view === 'tld' ? 'prices' : view || 'search';
  for (const a of document.querySelectorAll('[data-route]')) {
    a.toggleAttribute('aria-current', a.dataset.route === section);
  }
  if (!keep) window.scrollTo(0, 0);
}

function shell() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  $('#lang').textContent = lang() === 'fr' ? 'EN' : 'FR';
  const select = $('#currency');
  select.innerHTML = Object.keys(state.data.rates)
    .map((c) => `<option value="${c}"${c === state.currency ? ' selected' : ''}>${c}</option>`)
    .join('');
  const names = state.data.registrars.map((r) => r.name);
  const list = new Intl.ListFormat(lang(), { type: 'conjunction' }).format(names);
  const date = new Date(`${state.data.updated}T00:00:00Z`).toLocaleDateString(lang(), { dateStyle: 'long', timeZone: 'UTC' });
  $('#foot-prices').textContent = t('footer.prices', { list, date });
  $('#foot-how').textContent = t('footer.how');
  $('#foot-source').textContent = t('footer.source');
}

async function main() {
  setLang(store.get('lang', (navigator.language || 'en').slice(0, 2)));
  try {
    state.data = await loadData();
  } catch {
    $('#view').innerHTML = `<p class="notice">${esc(t('error.data'))}</p>`;
    return;
  }
  state.checker = new Checker(state.data.rdapFor, state.data.checkable);
  refreshMoney();
  shell();

  $('#currency').addEventListener('change', (e) => {
    state.currency = e.target.value;
    store.set('currency', state.currency);
    refreshMoney();
    route(true);
  });
  $('#lang').addEventListener('click', () => {
    setLang(lang() === 'fr' ? 'en' : 'fr');
    store.set('lang', lang());
    refreshMoney();
    shell();
    route(true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.target.closest('input, textarea, select')) return;
    const input = $('#view input[name=q], #view textarea, #view .filter');
    if (input) {
      e.preventDefault();
      input.focus();
    }
  });
  window.addEventListener('hashchange', () => route());
  route();
}

main();

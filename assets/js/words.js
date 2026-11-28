export const TIERS = [
  { id: 'popular', min: 45 },
  { id: 'common', min: 35 },
  { id: 'rare', min: 20 },
  { id: 'niche', min: 0 },
];

export const tierOf = (score) => TIERS.find((t) => score >= t.min).id;

export function splitsOf(word, tlds, longest, minLabel = 2) {
  const out = [];
  for (let n = 2; n <= Math.min(longest, word.length - minLabel); n++) {
    const tld = word.slice(-n);
    if (tlds.has(tld)) out.push({ domain: `${word.slice(0, -n)}.${tld}`, tld });
  }
  return out;
}

export function createDict(extensions) {
  const tlds = new Set(extensions.filter((t) => !t.startsWith('xn--')));
  return {
    words: [],
    scores: [],
    tlds,
    longest: Math.max(...[...tlds].map((t) => t.length)),
    perTld: new Map(),
    productive: [],
    loaded: new Set(),
    total: 0,
  };
}

export async function addWords(dict, url) {
  if (dict.loaded.has(url)) return;
  const text = await (await fetch(url)).text();
  for (const line of text.split('\n')) {
    const [score, ...group] = line.split(' ');
    if (score === '#') {
      dict.total = Number(group[0]);
      continue;
    }
    for (const word of group) {
      dict.words.push(word);
      dict.scores.push(Number(score));
      for (const s of splitsOf(word, dict.tlds, dict.longest)) dict.perTld.set(s.tld, (dict.perTld.get(s.tld) || 0) + 1);
    }
  }
  dict.loaded.add(url);
  dict.productive = [...dict.perTld.entries()].sort((a, b) => b[1] - a[1]).map(([tld, count]) => ({ tld, count }));
}

export function pick(dict, { tlds, min, max, tiers, count }) {
  const allowed = tlds.length ? new Set(tlds) : dict.tlds;
  const wanted = new Set(tiers);
  const out = [];
  let words = 0;
  let domains = 0;
  for (let i = 0; i < dict.words.length; i++) {
    const word = dict.words[i];
    if (word.length < min || word.length > max || !wanted.has(tierOf(dict.scores[i]))) continue;
    const splits = splitsOf(word, allowed, dict.longest);
    if (!splits.length) continue;
    words++;
    domains += splits.length;
    for (const s of splits) {
      if (out.length < count) out.push({ domain: s.domain, word, tld: s.tld, hack: true, score: dict.scores[i] });
    }
  }
  return { queries: out, words, domains };
}

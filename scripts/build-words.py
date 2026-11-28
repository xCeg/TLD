#!/usr/bin/env python3
"""Builds data/words.txt and data/words-niche.txt: English words that can be split on a sold
extension, with a popularity score.

Each line is a score (Zipf frequency x 10, 0 when unknown) followed by its words. Words scoring
under 20 go to words-niche.txt, which the site only loads when niche words are asked for.

Sources: wordfreq (frequencies from Wikipedia, subtitles, news, Reddit, Twitter...), the English
Wiktionary extract from kaikki.org (recent and slang words) and dwyl/english-words (rare words).

Usage: pip install wordfreq && python3 scripts/build-words.py [--wiktionary words.txt]
The Wiktionary extract is about 3.5 GB; it is streamed, never stored. Pass --wiktionary with a
file of one word per line to reuse a previous extraction.
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

from wordfreq import top_n_list, zipf_frequency

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'data' / 'words.txt'
NICHE = ROOT / 'data' / 'words-niche.txt'
NICHE_BELOW = 20
DWYL = 'https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt'
WIKTIONARY = 'https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl'
WORD = re.compile(r'^[a-z]{3,16}$')
MIN_FREQUENT = 3.0


def fetch(url):
    request = urllib.request.Request(url, headers={'user-agent': 'tld-words/1.0'})
    return urllib.request.urlopen(request, timeout=120)


def dwyl():
    with fetch(DWYL) as res:
        return {w.strip() for w in res.read().decode().split() if WORD.match(w.strip())}


def wiktionary():
    head = re.compile(rb'"word": "([a-z]{3,24})", "lang": "English", "lang_code": "en"')
    forms = re.compile(rb'"forms": \[(.*?)\}\]')
    form = re.compile(rb'\{"form": "([a-z]{3,24})"(?:, "tags": \[([^\]]*)\])?')
    skip = (b'obsolete', b'archaic', b'misspelling', b'nonstandard', b'dialectal', b'pronunciation-spelling')
    out = set()
    with fetch(WIKTIONARY) as res:
        for line in res:
            m = head.search(line)
            if not m:
                continue
            out.add(m.group(1).decode())
            f = forms.search(line)
            if f:
                for g in form.finditer(f.group(1) + b'}'):
                    if not any(s in (g.group(2) or b'') for s in skip):
                        out.add(g.group(1).decode())
    return out


def extensions():
    data = json.loads((ROOT / 'data' / 'tlds.json').read_text())
    return {t for t, e in data['tlds'].items() if e.get('p') and '.' not in t and not t.startswith('xn--')}


def splittable(word, tlds, longest):
    return any(word[-n:] in tlds for n in range(2, min(longest, len(word) - 2) + 1))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--wiktionary', type=Path)
    args = parser.parse_args()
    tlds = extensions()
    longest = max(map(len, tlds))
    print('dictionary words...', file=sys.stderr)
    known = dwyl()
    print(f'  dwyl: {len(known)}', file=sys.stderr)
    print('wiktionary...', file=sys.stderr)
    wikt = set(args.wiktionary.read_text().split()) if args.wiktionary else wiktionary()
    wikt = {w for w in wikt if WORD.match(w)}
    print(f'  wiktionary: {len(wikt)}', file=sys.stderr)
    known |= wikt
    frequent = {w for w in top_n_list('en', 10**7, wordlist='large') if WORD.match(w)}

    scores = {}
    for word in known | frequent:
        if not splittable(word, tlds, longest):
            continue
        score = round(zipf_frequency(word, 'en', wordlist='large') * 10)
        if word not in known and score < MIN_FREQUENT * 10:
            continue
        scores[word] = score

    groups = {}
    for word, score in scores.items():
        groups.setdefault(score, []).append(word)
    lines = {score: f'{score} {" ".join(sorted(groups[score]))}\n' for score in sorted(groups, reverse=True)}
    OUT.write_text(f'# {len(scores)}\n' + ''.join(line for score, line in lines.items() if score >= NICHE_BELOW))
    NICHE.write_text(''.join(line for score, line in lines.items() if score < NICHE_BELOW))
    print(f'Wrote {len(scores)} words', file=sys.stderr)


if __name__ == '__main__':
    main()

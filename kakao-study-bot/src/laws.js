// 법령 데이터(data/laws/*.json) 로딩, 조문 조회, 오늘의 조문 선택.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const LAW_META = [
  { key: 'patent', name: '특허법', aliases: ['특허', '특허법'], minArticles: 200 },
  { key: 'utility', name: '실용신안법', aliases: ['실용', '실용신안', '실용신안법', '실신'], minArticles: 30 },
  { key: 'design', name: '디자인보호법', aliases: ['디자인', '디자인보호법', '디보법', '디자인법'], minArticles: 180 },
  { key: 'trademark', name: '상표법', aliases: ['상표', '상표법'], minArticles: 200 },
  { key: 'civil', name: '민법', aliases: ['민법'], minArticles: 1000 },
  { key: 'civpro', name: '민사소송법', aliases: ['민소', '민소법', '민사소송법'], minArticles: 450 },
];

const ALIAS = new Map();
for (const m of LAW_META) for (const a of m.aliases) ALIAS.set(a, m.key);

export function resolveLawKey(token) {
  if (!token) return null;
  return ALIAS.get(token.replace(/\s+/g, '')) || null;
}

/** "29", "29조", "제29조의2", "29의2", "29-2" → "29" | "29-2" */
export function parseArticleId(s) {
  const m = String(s).replace(/\s+/g, '').match(/^제?(\d+)(?:조)?(?:(?:의|-)(\d+))?조?$/);
  if (!m) return null;
  return m[2] ? `${+m[1]}-${+m[2]}` : `${+m[1]}`;
}

export function articleLabel(id) {
  const [n, s] = id.split('-');
  return s ? `제${n}조의${s}` : `제${n}조`;
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/** 조문 텍스트에서 제N항(및 그 아래 호)만 추출. 없으면 null */
export function extractParagraph(text, n) {
  const mark = CIRCLED[n - 1];
  if (!mark) return null;
  const lines = text.split('\n');
  const out = [];
  let on = false;
  for (const l of lines) {
    if (CIRCLED.includes(l[0])) on = l[0] === mark;
    if (on) out.push(l);
  }
  return out.length ? out.join('\n') : null;
}

export class LawBook {
  constructor(dir) {
    this.laws = new Map();
    for (const meta of LAW_META) {
      const p = join(dir, `${meta.key}.json`);
      if (!existsSync(p)) continue;
      const data = JSON.parse(readFileSync(p, 'utf8'));
      const byId = new Map();
      for (const a of data.articles) byId.set(a.id, a);
      const live = data.articles.filter((a) => !a.deleted && a.text);
      this.laws.set(meta.key, { ...meta, effectiveDate: data.effectiveDate, promulgation: data.promulgation, byId, live });
    }
  }

  has(key) { return this.laws.has(key); }
  get(key) { return this.laws.get(key); }
  keys() { return [...this.laws.keys()]; }

  article(key, id) {
    const a = this.laws.get(key)?.byId.get(id);
    return a || null;
  }

  header(key, a) {
    const law = this.laws.get(key);
    return `${law.name} ${a.label}${a.title ? `(${a.title})` : ''}`;
  }

  /** 가중치 {key: w} 로 법령 선택 후 조건을 만족하는 조문 랜덤 선택 */
  randomArticle(weights, rand, filter = () => true, tries = 50) {
    const entries = Object.entries(weights).filter(([k, w]) => w > 0 && this.laws.has(k));
    if (!entries.length) return null;
    const total = entries.reduce((s, [, w]) => s + w, 0);
    for (let t = 0; t < tries; t++) {
      let r = rand() * total;
      let key = entries[entries.length - 1][0];
      for (const [k, w] of entries) {
        if ((r -= w) < 0) { key = k; break; }
      }
      const pool = this.laws.get(key).live;
      const a = pool[Math.floor(rand() * pool.length)];
      if (a && filter(a)) return { key, article: a };
    }
    return null;
  }

  /** 날짜 키로 결정되는 오늘의 조문(재시작해도 같은 조문) */
  dailyArticle(dayKey, weights) {
    const keys = Object.keys(weights).filter((k) => weights[k] > 0 && this.laws.has(k));
    const pool = [];
    for (const k of keys) {
      for (const a of this.laws.get(k).live) {
        if (a.title && a.text.length >= 40 && a.text.length <= 600) pool.push({ key: k, article: a });
      }
    }
    if (!pool.length) return null;
    return pool[fnv1a(dayKey) % pool.length];
  }
}

export function fnv1a(s) {
  let h = 0x811c9dc5;
  for (const ch of s) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

#!/usr/bin/env node
// 국가법령정보센터(law.go.kr)에서 현행 법령 본문을 받아 data/laws/<key>.json 으로 저장한다.
// 법령은 저작권법 제7조 제1호에 따라 저작권 보호 대상이 아니므로 그대로 저장·재배포할 수 있다.
//
// 사용: npm run fetch-laws            (전체)
//       npm run fetch-laws -- patent   (특정 key만)
//
// 주의: law.go.kr 웹 화면이 내부적으로 쓰는 엔드포인트를 사용한다. 화면 구조가 바뀌면 파서가
// 깨질 수 있으므로, 실행 후 출력되는 조문 수·시행일을 반드시 확인한다(검증 실패 시 파일을 덮어쓰지 않음).

import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LAW_META } from '../src/laws.js';

export const LAWS = LAW_META;

const BASE = 'https://www.law.go.kr';
const UA = 'Mozilla/5.0 (compatible; kakao-study-bot law fetcher)';

async function fetchText(url, init = {}, tries = 6) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { 'User-Agent': UA, ...(init.headers || {}) },
        signal: AbortSignal.timeout(40_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i));
    }
  }
  throw lastErr;
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', middot: '·' };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const stripTags = (s) => decodeEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** lsInfoR.do 본문 HTML → 조문 배열 (부칙 제외) */
export function parseLawBody(html) {
  const cut = html.indexOf('id="arDivArea"'); // 부칙 영역 시작
  const body = cut > 0 ? html.slice(0, cut) : html;
  const anchorRe = /<a name="J(\d+):(\d+)" id="J\d+:\d+"><\/a>/g;
  const anchors = [];
  let m;
  while ((m = anchorRe.exec(body))) anchors.push({ no: +m[1], sub: +m[2], start: m.index, end: anchorRe.lastIndex });
  const articles = [];
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const chunk = body.slice(a.end, i + 1 < anchors.length ? anchors[i + 1].start : body.length);
    const labelM = chunk.match(/<label[^>]*>([\s\S]*?)<\/label>/);
    if (!labelM) continue;
    const label = stripTags(labelM[1]); // 예: "제29조(특허요건)" 또는 "제31조"
    const lm = label.match(/^제(\d+)조(?:의(\d+))?\s*(?:\((.*)\))?$/);
    if (!lm) continue;
    const notes = [];
    const lines = [];
    const pRe = /<p class="pty[^"]*"[^>]*>([\s\S]*?)<\/p>/g;
    let pm;
    while ((pm = pRe.exec(chunk))) {
      let inner = pm[1];
      inner = inner.replace(/<span class="sfon">([\s\S]*?)<\/span>/g, (_, n) => {
        notes.push(stripTags(n));
        return '';
      });
      inner = inner.replace(/<label[^>]*>[\s\S]*?<\/label>/, '');
      const text = stripTags(inner);
      if (text) lines.push(text);
    }
    const text = lines.join('\n').trim();
    const deleted = /^삭제$/.test(text) || (lines.length === 1 && /^삭제\b/.test(text) && text.length < 30);
    articles.push({
      id: a.sub ? `${a.no}-${a.sub}` : `${a.no}`,
      no: a.no,
      sub: a.sub,
      label: a.sub ? `제${a.no}조의${a.sub}` : `제${a.no}조`,
      title: lm[3] ?? null,
      text,
      deleted,
      notes,
    });
  }
  return articles;
}

async function fetchLaw(law) {
  const metaHtml = await fetchText(`${BASE}/${encodeURI('법령')}/${encodeURIComponent(law.name)}`);
  const get = (re) => (metaHtml.match(re) || [])[1] || '';
  const lsiSeq = get(/id="lsiSeq" value="(\d+)"/);
  const efYd = get(/name="efYd" value="(\d*)"/);
  const chrClsCd = get(/name="chrClsCd" value="(\d+)"/) || '010202';
  const ancNo = get(/id="ancNo" value="(\d*)"/);
  const ancYd = get(/id="ancYd" value="(\d*)"/);
  if (!lsiSeq) throw new Error(`${law.name}: lsiSeq를 찾지 못함 (화면 구조 변경 가능성)`);
  const params = new URLSearchParams({ lsiSeq, efYd, chrClsCd, ancYnChk: '0' });
  const html = await fetchText(`${BASE}/LSW/lsInfoR.do`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const articles = parseLawBody(html);
  const live = articles.filter((a) => !a.deleted);
  if (live.length < law.minArticles) {
    throw new Error(`${law.name}: 조문 ${live.length}개만 파싱됨(기대 ≥${law.minArticles}). 저장하지 않음.`);
  }
  return {
    key: law.key,
    name: law.name,
    source: `${BASE}/${'법령'}/${law.name}`,
    lsiSeq,
    effectiveDate: efYd ? `${efYd.slice(0, 4)}-${efYd.slice(4, 6)}-${efYd.slice(6, 8)}` : null,
    promulgation: ancNo ? { no: ancNo, date: ancYd ? `${ancYd.slice(0, 4)}-${ancYd.slice(4, 6)}-${ancYd.slice(6, 8)}` : null } : null,
    fetchedAt: new Date().toISOString(),
    articleCount: live.length,
    articles,
  };
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = join(root, 'data', 'laws');
  mkdirSync(outDir, { recursive: true });
  const only = process.argv.slice(2);
  const targets = only.length ? LAWS.filter((l) => only.includes(l.key)) : LAWS;
  let failed = 0;
  for (const law of targets) {
    try {
      const data = await fetchLaw(law);
      const out = join(outDir, `${law.key}.json`);
      const prev = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
      writeFileSync(out, JSON.stringify(data, null, 1));
      const changed = prev && prev.effectiveDate !== data.effectiveDate ? ` (변경: ${prev.effectiveDate} → ${data.effectiveDate})` : '';
      console.log(`✓ ${law.name}: 조문 ${data.articleCount}개, 시행 ${data.effectiveDate}, 법률 제${data.promulgation?.no}호${changed}`);
    } catch (e) {
      failed++;
      console.error(`✗ ${law.name}: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

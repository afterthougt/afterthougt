// 조문 퀴즈 생성·채점 (순수 함수).
// 1) 빈칸(blank): 조문 속 기간·수량(예: 3년, 30일, 1년 6개월, 100분의 50)을 가린다.
//    산업재산권법 1차의 단골인 '기간 암기'를 그대로 겨냥하고, 조문 참조(제29조제1항)는 가리지 않는다.
// 2) 조번호(number): 조문 제목+본문 일부를 보여주고 조 번호를 맞힌다(2차 답안 조문 인용 대비).

import { articleLabel } from './laws.js';

// '제'나 숫자 바로 뒤의 숫자는 제외(조·항 번호, 소수 방지)
export const NUM_TERM = /(?<![제\d.,])\d+(?:년\s?\d+개월|분의\s?\d+|천만원|백만원|만원|억원|개월|년|일|시간|명|회|배|퍼센트)/g;

const BLANK = '[ ❓ ]';

export function normalizeAnswer(s) {
  return String(s)
    .normalize('NFKC')
    .replace(/[\s"'“”‘’.]/g, '')
    .replace(/^제/, '')
    .toLowerCase();
}

/** 빈칸 후보가 있는 줄 목록 */
function candidateLines(text) {
  return text
    .split('\n')
    .map((line, i) => ({ line, i, terms: [...line.matchAll(NUM_TERM)].map((m) => m[0]) }))
    .filter((x) => x.terms.length > 0);
}

export function hasBlankCandidate(article) {
  return candidateLines(article.text).length > 0;
}

function windowAround(text, idx, width = 170) {
  if (text.length <= width * 2) return text;
  const s = Math.max(0, idx - width);
  const e = Math.min(text.length, idx + width);
  return (s > 0 ? '…' : '') + text.slice(s, e) + (e < text.length ? '…' : '');
}

/** @returns {{question:string, answer:string, context:string}|null} */
export function makeBlankQuiz(article, rand) {
  const cands = candidateLines(article.text);
  if (!cands.length) return null;
  const c = cands[Math.floor(rand() * cands.length)];
  const term = c.terms[Math.floor(rand() * c.terms.length)];
  // 같은 표현이 그 줄에 여러 번 나오면 모두 가린다(정답 노출 방지)
  const masked = c.line.split(term).join(BLANK);
  let shown = windowAround(masked, masked.indexOf(BLANK));
  // '1. …' 같은 호(號)만 있으면 문맥이 없으므로 바로 위의 항(또는 본문 첫 줄)을 앞에 붙인다
  if (/^\d+\.\s/.test(c.line)) {
    const lines = article.text.split('\n');
    let p = c.i - 1;
    while (p > 0 && /^\d+\.\s/.test(lines[p])) p--;
    if (p >= 0 && !/^\d+\.\s/.test(lines[p])) {
      const parent = lines[p].split(term).join(BLANK);
      shown = (parent.length > 160 ? parent.slice(0, 160) + '…' : parent) + '\n' + shown;
    }
  }
  return { question: shown, answer: term.replace(/\s+/g, ' '), context: c.line };
}

export function makeNumberQuiz(article) {
  if (!article.title || article.text.length < 40) return null;
  const body = article.text.length > 230 ? article.text.slice(0, 230) + '…' : article.text;
  return { question: body, answer: article.id, context: article.text };
}

/** 빈칸 정답 판정: 공백 무시, 숫자만 써도 단위가 하나뿐이면 인정 (예: 정답 '30일'에 '30') */
export function checkBlank(answer, input) {
  const a = normalizeAnswer(answer);
  const b = normalizeAnswer(input);
  if (!b) return false;
  if (a === b) return true;
  const aNums = a.match(/\d+/g) || [];
  if (aNums.length === 1 && /^\d+$/.test(b)) return b === aNums[0];
  return false;
}

/** 조번호 정답 판정: "59", "제59조", "59조", "132조의17", "132의17", "132-17" */
export function checkNumber(answerId, input) {
  const m = normalizeAnswer(input).match(/^(\d+)조?(?:(?:의|-)(\d+))?조?$/);
  if (!m) return false;
  const id = m[2] ? `${+m[1]}-${+m[2]}` : `${+m[1]}`;
  return id === answerId;
}

export function hintFor(kind, answer) {
  if (kind === 'blank') return answer.replace(/\d/g, '○');
  // number: 첫 자리만 공개
  const label = articleLabel(answer);
  let first = true;
  return label.replace(/\d/g, (d) => (first ? ((first = false), d) : '○'));
}

export function displayAnswer(kind, answer) {
  return kind === 'number' ? articleLabel(answer) : answer;
}

// 카카오톡 봇 웹훅 수신 서버. 문서: developers.kakao.com/docs/ko/bot/webhook
// 규칙: 1초 안에 2xx(본문 없음)로 응답하고, 답장(콜백 API)은 그 뒤에 비동기로 보낸다.
// 인증: 웹훅 등록 시 지정한 커스텀 헤더(최대 3개)의 값을 비교한다(문서에 서명 방식은 없음).

import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { parseJsonSafe, OP } from './protocol.js';

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createWebhookServer({ path = '/kakao/webhook', headerName = 'x-bot-secret', headerValue = '', onDispatch, log = () => {}, maxBody = 256 * 1024 }) {
  return createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    if (req.method === 'GET' && url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    if (req.method !== 'POST' || url !== path) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (headerValue && !safeEqual(req.headers[headerName.toLowerCase()] || '', headerValue)) {
      log('warn', 'webhook rejected: bad custom header');
      res.writeHead(401);
      res.end();
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBody && !aborted) {
        aborted = true;
        res.writeHead(413);
        res.end();
        req.destroy();
      } else if (!aborted) chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      let f;
      try {
        f = parseJsonSafe(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      // 먼저 수신 확인(204) → 처리
      res.writeHead(204);
      res.end();
      if (f?.op === OP.DISPATCH && f.t) {
        setImmediate(() => {
          Promise.resolve()
            .then(() => onDispatch(f.t, f.d))
            .catch((e) => log('error', 'dispatch handler error', { err: e.message }));
        });
      }
    });
  });
}

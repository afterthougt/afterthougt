// 실제 HTTP로: 웹훅 수신(204·헤더 인증·중복 제거) → 봇 처리 → 가짜 카카오 API(콜백/먼저 보내기)까지
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { makeBot, kst } from './helpers.js';
import { App } from '../src/app.js';
import { KakaoApi } from '../src/kakao/api.js';
import { createWebhookServer } from '../src/kakao/webhook.js';
import { Scheduler } from '../src/scheduler.js';

function mockKakao() {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = body ? JSON.parse(body) : null;
      calls.push({ path: req.url, headers: req.headers, body: json });
      if (req.url === '/v1/bot/send_message' && json.botGroupKey === 'bgk_gone') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: -880, msg: '봇이 초대되지 않은 채팅방' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ totalCount: 1, sendCount: 1, errorCount: 0 }));
    });
  });
  return { server, calls };
}

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const waitFor = async (pred, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
};

test('웹훅 → 콜백 답장 → 스케줄 발송 전체 흐름', async (t) => {
  const kakao = mockKakao();
  const kport = await listen(kakao.server);
  const { bot, store, clock } = makeBot({ at: '2026-12-21 06:59' });
  const api = new KakaoApi({ token: 'BOT_TOKEN_X', base: `http://127.0.0.1:${kport}` });
  const app = new App({ store, bot, api, now: () => clock.t });
  const hook = createWebhookServer({ path: '/kakao/webhook', headerName: 'x-bot-secret', headerValue: 's3cret', onDispatch: (tt, d) => app.onDispatch(tt, d) });
  const hport = await listen(hook);
  t.after(() => { kakao.server.close(); hook.close(); });

  const post = (body, secret = 's3cret') => fetch(`http://127.0.0.1:${hport}/kakao/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'x-bot-secret': secret } : {}) },
    body,
  });
  const iso = new Date(clock.t).toISOString();

  // 1) 봇 초대(ENTRANCE) → 인사 콜백 + 초대자=관리자
  let r = await post(JSON.stringify({ op: 0, t: 'ENTRANCE', d: { botGroupKey: 'bgk_room', inviter: { botUserKey: 'buk_owner' }, params: {}, timestamp: iso, callbackToken: 'cb_enter' } }));
  assert.equal(r.status, 204);
  assert.ok(await waitFor(() => kakao.calls.length === 1));
  assert.equal(kakao.calls[0].headers['x-bot-callback-token'], 'cb_enter');

  // 2) 출석 메시지 (id는 Long) → 1초 안에 204, 콜백에 멘션 포함
  const msg = `{"op":0,"t":"MESSAGE_CREATE","d":{"id":558185822630215770,"content":"ㅊㅊ","isChannelChatroom":false,"botGroupKey":"bgk_room","botUserKey":"buk_a","timestamp":"${iso}","callbackToken":"cb_1"}}`;
  const t0 = Date.now();
  r = await post(msg);
  assert.equal(r.status, 204);
  assert.ok(Date.now() - t0 < 1000, '1초 안에 수신 확인');
  assert.ok(await waitFor(() => kakao.calls.length === 2));
  const cb = kakao.calls[1];
  assert.equal(cb.path, '/v1/bot/callback');
  assert.equal(cb.headers.authorization, 'KakaoAK BOT_TOKEN_X');
  assert.equal(cb.headers['x-bot-callback-token'], 'cb_1');
  assert.equal(cb.body.skillResponse.version, '2.0');
  assert.match(cb.body.skillResponse.template.outputs[0].simpleText.text, /오늘 1등 출석/);
  assert.deepEqual(cb.body.skillResponse.extra.mentions.u1, { type: 'botUserKey', id: 'buk_a' });

  // 3) 같은 이벤트 재전송 → 처리 안 함
  r = await post(msg);
  assert.equal(r.status, 204);
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(kakao.calls.length, 2);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM attendance').n, 1);

  // 4) 헤더 틀림 → 401, 깨진 JSON → 400
  assert.equal((await post(msg.replace('cb_1', 'cb_2').replace('5770', '5771'), 'wrong')).status, 401);
  assert.equal((await post('{nope')).status, 400);
  assert.equal(kakao.calls.length, 2);

  // 5) 07:00 아침 브리핑: 자동 메시지 켜진 방에만 1회, 봇 없는 방(-880)은 비활성화
  store.touchRoom('bgk_gone', clock.t);
  store.setRoomBroadcast('bgk_gone', true, clock.t);
  store.touchRoom('bgk_quiet', clock.t); // broadcast 꺼짐
  clock.t = kst('2026-12-21 07:00');
  const sched = new Scheduler({ app, bot, store, cfg: bot.cfg, now: () => clock.t, weather: async () => '☀️ 서울 맑음 -6°C' });
  await sched.tick();
  const sends = kakao.calls.filter((c) => c.path === '/v1/bot/send_message');
  assert.deepEqual(sends.map((s) => s.body.botGroupKey).sort(), ['bgk_gone', 'bgk_room']);
  const morning = sends.find((s) => s.body.botGroupKey === 'bgk_room').body.skillResponse;
  assert.match(morning.template.outputs[0].simpleText.text, /아침 브리핑[\s\S]*서울 맑음/);
  assert.equal(store.getRoom('bgk_gone').active, 0);
  await sched.tick();
  assert.equal(kakao.calls.filter((c) => c.path === '/v1/bot/send_message').length, 2, '같은 날 두 번 보내지 않음');

  // 6) 늦게 켜진 경우: 예정 시각 + 60분이 지나면 건너뜀
  clock.t = kst('2026-12-21 23:30') + 61 * 60000;
  await sched.tick();
  assert.equal(kakao.calls.filter((c) => c.path === '/v1/bot/send_message').length, 2);
});

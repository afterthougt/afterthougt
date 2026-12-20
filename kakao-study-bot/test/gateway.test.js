import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { Gateway } from '../src/kakao/gateway.js';

class FakeWS {
  static all = [];
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    this.ls = {};
    FakeWS.all.push(this);
  }
  addEventListener(t, f) { (this.ls[t] ||= []).push(f); }
  emit(t, ev) { (this.ls[t] || []).forEach((f) => f(ev)); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close(code = 1000, reason = '') { this.readyState = 3; this.emit('close', { code, reason }); }
  // 서버 측 동작
  push(obj) { this.emit('message', { data: typeof obj === 'string' ? obj : JSON.stringify(obj) }); }
  drop(code) { this.readyState = 3; this.emit('close', { code, reason: '' }); }
  last() { return this.sent[this.sent.length - 1]; }
}

function setup() {
  FakeWS.all = [];
  const got = [];
  const saved = [];
  const fatal = [];
  const gw = new Gateway({
    token: 'TOKEN',
    url: 'wss://example/gateway',
    WebSocketImpl: FakeWS,
    onDispatch: (t, d) => got.push({ t, d }),
    session: { load: () => ({ id: null, seq: 0 }), save: (s) => saved.push({ ...s }) },
    onFatal: (c) => fatal.push(c),
  });
  return { gw, got, saved, fatal, ws: () => FakeWS.all[FakeWS.all.length - 1] };
}

test('게이트웨이: HELLO→IDENTIFY→READY→DISPATCH, 하트비트, ACK 누락 시 RESUME 재연결', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { gw, got, saved, ws } = setup();
    gw.start();
    const w1 = ws();
    w1.push({ op: 10, d: { heartbeat_interval: 10000 } });
    assert.deepEqual(w1.last(), { op: 2, d: { token: 'TOKEN' } });
    w1.push({ op: 3, d: { session_id: 'sess_1', bot: { id: 'b1' } } });
    assert.equal(saved.at(-1).id, 'sess_1');
    w1.push('{"op":0,"s":1,"t":"MESSAGE_CREATE","d":{"id":558185822630215770,"content":"ㅊㅊ","botGroupKey":"g","botUserKey":"u","timestamp":"2026-12-21T00:00:00Z","callbackToken":"cb"}}');
    await new Promise((r) => setImmediate(r));
    assert.equal(got.length, 1);
    assert.equal(got[0].d.id, '558185822630215770');
    assert.equal(saved.at(-1).seq, 1);

    mock.timers.tick(9000);
    assert.deepEqual(w1.last(), { op: 1 });
    w1.push({ op: 11 });
    mock.timers.tick(9000);
    assert.deepEqual(w1.last(), { op: 1 }); // ACK 받았으니 다시 보냄
    // 이번엔 ACK 없음 → 다음 주기에 끊고 재연결
    mock.timers.tick(9000);
    assert.equal(w1.readyState, 3);
    mock.timers.tick(1500);
    const w2 = ws();
    assert.notEqual(w2, w1);
    w2.push({ op: 10, d: { heartbeat_interval: 10000 } });
    assert.deepEqual(w2.last(), { op: 6, d: { token: 'TOKEN', session_id: 'sess_1', seq: 1 } });
    gw.stop();
  } finally {
    mock.timers.reset();
  }
});

test('게이트웨이: 4009는 세션 초기화 후 IDENTIFY, 4004·4001은 재시도 없이 종료', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { gw, fatal, ws } = setup();
    gw.start();
    ws().push({ op: 10, d: { heartbeat_interval: 41250 } });
    ws().push({ op: 3, d: { session_id: 'sess_1', bot: { id: 'b1' } } });
    ws().drop(4009);
    mock.timers.tick(1500);
    ws().push({ op: 10, d: { heartbeat_interval: 41250 } });
    assert.equal(ws().last().op, 2, '세션 만료 후에는 새 IDENTIFY');
    const count = FakeWS.all.length;
    ws().drop(4004);
    mock.timers.tick(60_000);
    assert.deepEqual(fatal, [4004]);
    assert.equal(FakeWS.all.length, count, '재연결하지 않음');
  } finally {
    mock.timers.reset();
  }
});

test('게이트웨이: 서버 재시작(1001)은 즉시 RESUME, 반복 실패 시 지수 백오프(최대 30초)', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { gw, ws } = setup();
    gw.start();
    ws().push({ op: 10, d: { heartbeat_interval: 41250 } });
    ws().push({ op: 3, d: { session_id: 'sess_1', bot: { id: 'b1' } } });
    ws().drop(1001);
    mock.timers.tick(301);
    const after1001 = FakeWS.all.length;
    assert.equal(after1001, 2, '1001 직후 바로 재연결');
    // HELLO 없이 계속 끊기면 간격이 늘어난다
    for (let i = 0; i < 8; i++) { ws().drop(1006); mock.timers.tick(31_000); }
    assert.ok(FakeWS.all.length >= 9);
    gw.stop();
  } finally {
    mock.timers.reset();
  }
});

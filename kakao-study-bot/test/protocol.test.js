import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonSafe, toBotEvent } from '../src/kakao/protocol.js';

test('Long 메시지 id를 정밀도 손실 없이 문자열로', () => {
  const raw = '{"op":0,"t":"MESSAGE_CREATE","d":{"id":558185822630215770,"content":"\\"id\\": 12345678901234567890","isChannelChatroom":false,"botGroupKey":"bgk_x","botUserKey":"buk_x","timestamp":"2026-06-09T12:34:56.789Z","callbackToken":"cb"}}';
  const f = parseJsonSafe(raw);
  assert.equal(f.d.id, '558185822630215770');
  assert.equal(f.d.content, '"id": 12345678901234567890');
  assert.equal(f.op, 0);
  const e = toBotEvent(f.t, f.d);
  assert.equal(e.id, 'm:558185822630215770');
  assert.equal(e.type, 'message');
  assert.equal(e.ts, Date.parse('2026-06-09T12:34:56.789Z'));
  assert.equal(e.callbackToken, 'cb');
});

test('ENTRANCE/CHAT_JOIN/LEAVE 정규화', () => {
  assert.equal(toBotEvent('ENTRANCE', { botGroupKey: 'g', inviter: { botUserKey: 'u' }, params: {}, timestamp: 't' }).user, 'u');
  assert.equal(toBotEvent('CHAT_JOIN', { botGroupKey: 'g', user: { botUserKey: 'u2' }, timestamp: 't' }).type, 'join');
  assert.equal(toBotEvent('LEAVE', { botGroupKey: 'g', timestamp: 't' }).callbackToken, null);
  assert.equal(toBotEvent('UNKNOWN', {}), null);
});

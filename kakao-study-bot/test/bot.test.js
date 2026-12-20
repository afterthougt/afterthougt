import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, parseDurationMin } from '../src/bot.js';
import { makeBot } from './helpers.js';

test('명령 파싱: 별칭·멘션 접두어·일상 대화 무시', () => {
  assert.equal(parseCommand('ㅊㅊ').cmd, 'attend');
  assert.equal(parseCommand('  출석  ').cmd, 'attend');
  assert.equal(parseCommand('@변리봇 ㅊㅊ', '변리봇').cmd, 'attend');
  assert.equal(parseCommand('@아무개 출석').cmd, 'attend');
  assert.equal(parseCommand('/퀴즈 특허').cmd, 'quiz');
  assert.equal(parseCommand('공부 시작').cmd, 'studyStart');
  assert.equal(parseCommand('정답 1년 6개월').args.join(' '), '1년 6개월');
  // 일상 대화는 명령이 아님
  assert.equal(parseCommand('오늘 날씨 춥네'), null);
  assert.equal(parseCommand('출석 했어요 ㅋㅋ'), null);
  assert.equal(parseCommand('랭킹 보는 법 알려줘'), null);
  assert.equal(parseCommand('퀴즈 너무 어렵다'), null);
  assert.equal(parseCommand('조문 외우기 힘들다'), null);
  assert.equal(parseCommand('시작이 반'), null);
  assert.equal(parseCommand('안녕'), null);
});

test('기간 파싱', () => {
  assert.equal(parseDurationMin('1시간30분'), 90);
  assert.equal(parseDurationMin('2시간'), 120);
  assert.equal(parseDurationMin('45분'), 45);
  assert.equal(parseDurationMin('90'), 90);
  assert.equal(parseDurationMin('많이'), null);
});

test('출석: 선착순 등수, 중복 방지, 포인트 원장 = 안내 점수', () => {
  const { say, text, store } = makeBot({ at: '2026-12-21 06:58' });
  const a = text(say('buk_a', 'ㅊㅊ'));
  assert.match(a, /오늘 1등 출석/);
  const pts = +a.match(/\+(\d+)점/)[1];
  assert.equal(store.sumPoints('bgk_r1', 'buk_a'), pts);
  assert.match(text(say('buk_b', '출석')), /오늘 2등/);
  assert.match(text(say('buk_c', '출첵')), /오늘 3등/);
  assert.match(text(say('buk_d', 'ㅊㅊ')), /4번째 출석/);
  assert.match(text(say('buk_a', 'ㅊㅊ')), /이미 1등으로 출석/);
  assert.equal(store.sumPoints('bgk_r1', 'buk_a'), pts, '중복 출석은 점수 없음');
  // 방이 다르면 별도 등수
  assert.match(text(say('buk_d', 'ㅊㅊ', 'bgk_r2')), /오늘 1등/);
});

test('출석: 새벽 4시 전은 전날 출석, 연속·끊김·7일 보너스', () => {
  const { say, text, set } = makeBot();
  for (let d = 14; d <= 20; d++) {
    set(`2026-12-${d} 09:00`);
    say('buk_a', 'ㅊㅊ');
  }
  set('2026-12-21 03:30'); // 아직 20일
  assert.match(text(say('buk_a', 'ㅊㅊ')), /이미/);
  set('2026-12-21 04:01');
  const t = text(say('buk_a', 'ㅊㅊ'));
  assert.match(t, /8일 연속/);
  set('2026-12-23 09:00'); // 22일 결석
  assert.match(text(say('buk_a', 'ㅊㅊ')), /1일 연속 \(최고 8일\)/);
});

test('출석: 7일 연속 보너스가 원장에 기록', () => {
  const { say, set, store } = makeBot();
  for (let d = 15; d <= 21; d++) {
    set(`2026-12-${d} 09:00`);
    say('buk_a', 'ㅊㅊ');
  }
  const r = store.get("SELECT delta, ref FROM points WHERE reason = 'streak'");
  assert.deepEqual({ delta: r.delta, ref: r.ref }, { delta: 5, ref: '7' });
});

test('공부: 시작/종료, 중복 시작, 1분 미만, 취소, "끝"은 기록 없으면 침묵', () => {
  const { say, text, adv } = makeBot({ at: '2026-12-21 09:00' });
  assert.equal(say('buk_a', '끝'), null);
  assert.match(text(say('buk_a', '종료')), /진행 중인 공부 기록이 없어요/);
  assert.match(text(say('buk_a', '시작 민법')), /공부 시작 \(09:00\) · 민법/);
  adv(10);
  assert.match(text(say('buk_a', '시작')), /이미 공부 중/);
  adv(50);
  assert.match(text(say('buk_a', '끝')), /1시간 00분 공부 완료 \(09:00~10:00\) · 민법[\s\S]*\+1점/);
  say('buk_a', '시작');
  assert.match(text(say('buk_a', '종료')), /1분 미만/);
  say('buk_a', '시작');
  assert.match(text(say('buk_a', '취소')), /취소/);
  assert.match(text(say('buk_a', '오늘')), /공부: 오늘 1시간 00분/);
});

test('공부: 공부일 경계(04시)를 넘는 세션은 두 날짜로 나뉘어 집계', () => {
  const { bot, say, set } = makeBot({ at: '2026-12-21 02:00' }); // 20일 공부일
  say('buk_a', '시작');
  set('2026-12-21 06:00');
  say('buk_a', '종료');
  const r20 = bot.studyMinutes('bgk_r1', 'buk_a', ...rangeOf(bot, '2026-12-20'), bot.now());
  const r21 = bot.studyMinutes('bgk_r1', 'buk_a', ...rangeOf(bot, '2026-12-21'), bot.now());
  assert.equal(r20, 120);
  assert.equal(r21, 120);
});
function rangeOf(bot, day) {
  const [y, m, d] = day.split('-').map(Number);
  const s = Date.UTC(y, m - 1, d, bot.H) - 9 * 3600e3;
  return [s, s + 86400e3];
}

test('공부: 12시간 상한, 하루 포인트 상한 10점, 중복 지급 없음', () => {
  const { say, text, set, store } = makeBot({ at: '2026-12-21 05:00' });
  say('buk_a', '시작');
  set('2026-12-21 20:00'); // 15시간
  const t = text(say('buk_a', '종료'));
  assert.match(t, /12시간 00분 공부 완료/);
  assert.match(t, /상한까지만/);
  assert.equal(store.sumPointsReason('bgk_r1', 'buk_a', '2026-12-21', 'study'), 10);
  set('2026-12-21 23:00');
  say('buk_a', '기록 2시간');
  assert.equal(store.sumPointsReason('bgk_r1', 'buk_a', '2026-12-21', 'study'), 10);
});

test('공부: 수동 기록은 기존 기록과 겹치면 거절', () => {
  const { say, text, set } = makeBot({ at: '2026-12-21 09:00' });
  say('buk_a', '시작');
  set('2026-12-21 10:00');
  say('buk_a', '종료');
  set('2026-12-21 10:30');
  assert.match(text(say('buk_a', '기록 1시간')), /겹쳐 저장할 수 없어요/);
  assert.match(text(say('buk_a', '기록 20분')), /20분 기록 \(10:10~10:30\)/);
  assert.match(text(say('buk_a', '기록')), /사용법/);
});

test('공부: 끄는 걸 잊은 세션은 정비 작업이 상한 시점으로 마감', () => {
  const { bot, say, set, store } = makeBot({ at: '2026-12-21 08:00' });
  say('buk_a', '시작');
  set('2026-12-22 04:05');
  assert.equal(bot.closeStale(bot.now()), 1);
  const s = store.get('SELECT * FROM study_sessions');
  assert.equal(s.capped, 1);
  assert.equal(s.end_ts - s.start_ts, 12 * 3600e3);
});

test('랭킹: 진행 중 세션 포함, 닉네임 우선, 멘션 15명 제한', () => {
  const { say, text, adv, bot } = makeBot({ at: '2026-12-21 09:00' });
  for (let i = 0; i < 20; i++) say(`buk_u${i}`, '시작');
  say('buk_u0', '닉네임 일등');
  adv(30 + 0);
  for (let i = 19; i >= 0; i--) { adv(1); say(`buk_u${i}`, '종료'); } // u0이 가장 길게
  const resp = say('buk_x', '랭킹');
  const t = text(resp);
  assert.match(t, /일등/);
  assert.ok(Object.keys(resp.extra?.mentions || {}).length <= 15);
  assert.equal((t.match(/\n(🥇|🥈|🥉|\d+\.) /g) || []).length, 10);
  assert.match(text(say('buk_x', '랭킹 포인트')), /포인트 랭킹/);
  assert.ok(bot);
});

test('닉네임: 중복·형식 검사', () => {
  const { say, text } = makeBot();
  assert.match(text(say('buk_a', '닉네임 거북킹')), /거북킹/);
  assert.match(text(say('buk_b', '닉네임 거북킹')), /이미 다른 분/);
  assert.match(text(say('buk_b', '닉네임 @나')), /사용법/);
});

test('퀴즈: 출제→오답 기회 제한→정답 1회만 지급→정답 공개', () => {
  const { say, text, store } = makeBot({ at: '2026-12-21 12:00' });
  const q = text(say('buk_a', '퀴즈 특허'));
  assert.match(q, /빈칸 퀴즈 #1 · 특허법/);
  const row = store.get('SELECT * FROM quizzes WHERE id = 1');
  assert.match(text(say('buk_b', '정답 999년')), /땡! \(남은 기회 2번\)/);
  say('buk_b', '정답 998년');
  say('buk_b', '정답 997년');
  assert.match(text(say('buk_b', `정답 ${row.answer}`)), /기회를 다 썼어요/);
  const ok = text(say('buk_c', `정답 ${row.answer}`));
  assert.match(ok, /🎉 정답!.*\+3점/);
  assert.equal(store.sumPoints('bgk_r1', 'buk_c'), 3);
  assert.match(text(say('buk_d', `정답 ${row.answer}`)), /진행 중인 퀴즈가 없어요/);
  assert.equal(store.sumPoints('bgk_r1', 'buk_d'), 0);
});

test('퀴즈: 힌트 쓰면 2점, 숫자만 답해도 인정', () => {
  const { say, text, store } = makeBot({ at: '2026-12-21 12:00' });
  say('buk_a', '퀴즈 상표');
  const row = store.get('SELECT * FROM quizzes WHERE id = 1');
  assert.match(text(say('buk_a', '힌트')), /힌트: .*○/);
  const nums = row.answer.match(/\d+/g);
  const input = nums.length === 1 ? nums[0] : row.answer;
  assert.match(text(say('buk_b', `정답 ${input}`)), /\+2점/);
  assert.equal(store.sumPoints('bgk_r1', 'buk_b'), 2);
});

test('퀴즈: 조번호 퀴즈와 만료 후 공개', () => {
  const { bot, say, text, store, adv } = makeBot({ at: '2026-12-21 12:00' });
  assert.match(text(say('buk_a', '퀴즈 번호 민법')), /조번호 퀴즈 #1 · 민법/);
  const row = store.get('SELECT * FROM quizzes WHERE id = 1');
  adv(31);
  const exp = bot.expireQuizzes(bot.now(), ['bgk_r1']);
  assert.equal(exp.length, 1);
  assert.match(exp[0].response.template.outputs[0].simpleText.text, new RegExp(`정답: 제${row.answer.split('-')[0]}조`));
  // 이미 닫혔으므로 다시 만료 처리되지 않음
  assert.equal(bot.expireQuizzes(bot.now(), ['bgk_r1']).length, 0);
});

test('퀴즈: 만료됐지만 자동 메시지 꺼진 방은 다음 요청 때 공개', () => {
  const { say, text, adv } = makeBot({ at: '2026-12-21 12:00' });
  say('buk_a', '퀴즈');
  adv(40);
  const t = text(say('buk_a', '퀴즈'));
  assert.match(t, /지난 퀴즈 #1는 시간 종료/);
  assert.match(t, /퀴즈 #2/);
});

test('조문 조회: 조·조의N·항, 삭제 조문, 잘못된 입력', () => {
  const { say, text } = makeBot();
  assert.match(text(say('buk_a', '조문 특허 59')), /특허법 제59조\(특허출원심사의 청구\)[\s\S]*3년 이내/);
  assert.match(text(say('buk_a', '조문 특허법 132조의17')), /제132조의17\(특허거절결정 등에 대한 심판\)/);
  const p2 = text(say('buk_a', '조문 특허 59 2'));
  assert.match(p2, /제2항/);
  assert.ok(!p2.includes('④'));
  assert.match(text(say('buk_a', '조문 특허 31')), /삭제된 조문/);
  assert.match(text(say('buk_a', '조문 특허 9999')), /없어요/);
  assert.match(text(say('buk_a', '조문')), /📜 /);
});

test('관리: 첫 초대자가 관리자, 비관리자 차단, 디데이 설정', () => {
  const { bot, say, text, store } = makeBot({ at: '2026-12-21 09:00' });
  bot.handle({ type: 'entrance', room: 'bgk_r1', user: 'buk_owner', ts: bot.now() });
  assert.deepEqual(store.getMeta('owners'), ['buk_owner']);
  assert.equal(store.getRoom('bgk_r1').broadcast, 1);
  // 다른 사람이 다른 방에 초대 → 자동 메시지 꺼짐
  bot.handle({ type: 'entrance', room: 'bgk_r2', user: 'buk_x', ts: bot.now() });
  assert.equal(store.getRoom('bgk_r2').broadcast, 0);
  assert.match(text(say('buk_x', '관리 상태')), /관리자만/);
  assert.match(text(say('buk_owner', '관리 디데이 1차 2027-02-27')), /2027-02-27 \(토\) D-68/);
  assert.match(text(say('buk_owner', '관리 디데이 1차 2027-02-30')), /날짜 형식/);
  assert.match(text(say('buk_a', 'ㅊㅊ')), /1차 D-68/);
  assert.match(text(say('buk_owner', '관리 상태')), /활성 방: 2개/);
});

test('허용 방 목록(ALLOWED_ROOMS) 밖에서는 무응답', () => {
  const { say } = makeBot({ env: { ALLOWED_ROOMS: 'bgk_ok' } });
  assert.equal(say('buk_a', 'ㅊㅊ', 'bgk_other'), null);
  assert.ok(say('buk_a', 'ㅊㅊ', 'bgk_ok'));
});

test('브리핑: 어제 기록·오늘의 조문, 기록 없으면 밤 랭킹 생략', () => {
  const { bot, say, set } = makeBot({ at: '2026-12-21 22:00' });
  assert.equal(bot.composeNight('bgk_r1', bot.now()), null);
  say('buk_a', 'ㅊㅊ');
  say('buk_a', '기록 2시간');
  const night = bot.composeNight('bgk_r1', bot.now());
  assert.match(night.template.outputs[0].simpleText.text, /2시간 00분/);
  set('2026-12-22 07:00');
  const m = bot.composeMorning('bgk_r1', bot.now(), { weatherLine: '☀️ 서울 맑음 -6°C' });
  const all = m.template.outputs.map((o) => o.simpleText.text).join('\n');
  assert.match(all, /어제 출석 1명 · 함께 공부 2시간 00분/);
  assert.match(all, /서울 맑음/);
  assert.match(all, /오늘의 조문/);
  assert.ok(m.template.outputs.every((o) => o.simpleText.text.length <= 1000));
});

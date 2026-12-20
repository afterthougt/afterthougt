import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, dayRange, addDays, weekStartKey, daysUntil, fmtDuration, kstTodayAt, isValidDateStr } from '../src/time.js';
import { kst } from './helpers.js';

test('공부일 경계: 새벽 4시 전은 전날', () => {
  assert.equal(dayKey(kst('2026-12-21 03:59'), 4), '2026-12-20');
  assert.equal(dayKey(kst('2026-12-21 04:00'), 4), '2026-12-21');
  assert.equal(dayKey(kst('2026-12-21 00:30'), 0), '2026-12-21');
});

test('dayRange는 [04:00, 다음날 04:00)', () => {
  const [a, b] = dayRange('2026-12-21', 4);
  assert.equal(a, kst('2026-12-21 04:00'));
  assert.equal(b, kst('2026-12-22 04:00'));
});

test('날짜 연산·주 시작(월요일)', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(weekStartKey('2026-12-21'), '2026-12-21'); // 월
  assert.equal(weekStartKey('2026-12-27'), '2026-12-21'); // 일
});

test('D-day는 KST 달력 기준', () => {
  assert.equal(daysUntil('2027-02-27', kst('2026-12-21 23:59')), 68);
  assert.equal(daysUntil('2027-02-27', kst('2026-12-22 00:01')), 67);
  assert.equal(daysUntil('2026-12-21', kst('2026-12-21 10:00')), 0);
});

test('기타 포맷', () => {
  assert.equal(fmtDuration(125), '2시간 05분');
  assert.equal(fmtDuration(42), '42분');
  assert.equal(kstTodayAt(kst('2026-12-21 06:00'), '07:00'), kst('2026-12-21 07:00'));
  assert.ok(isValidDateStr('2027-02-28'));
  assert.ok(!isValidDateStr('2027-02-30'));
});

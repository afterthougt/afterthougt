// 시간 유틸. 한국은 서머타임이 없으므로 KST = UTC+9 고정 오프셋으로 계산한다.
// "공부일(day key)"은 dayStartHour(기본 4시)를 경계로 한다: 새벽 3시 59분까지는 전날로 친다.

export const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 86_400_000;
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

export function kstParts(ms) {
  const d = new Date(ms + KST_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    hh: d.getUTCHours(),
    mm: d.getUTCMinutes(),
    dow: d.getUTCDay(),
  };
}

/** KST 달력 날짜 (YYYY-MM-DD) */
export function kstDate(ms) {
  const p = kstParts(ms);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** 공부일 키: dayStartHour 이전 시각은 전날로 귀속 */
export function dayKey(ms, dayStartHour = 4) {
  return kstDate(ms - dayStartHour * 3600_000);
}

/** 공부일 키 → [시작ms, 끝ms) */
export function dayRange(key, dayStartHour = 4) {
  const [y, m, d] = key.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d, dayStartHour) - KST_OFFSET_MS;
  return [start, start + DAY_MS];
}

export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 월요일 시작 주의 첫 날 키 */
export function weekStartKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=일
  return addDays(key, -((dow + 6) % 7));
}

export function monthPrefix(key) {
  return key.slice(0, 7);
}

/** 키 → "12월 20일 (일)" */
export function fmtDayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}월 ${d}일 (${DOW[dow]})`;
}

/** ms → KST "HH:MM" */
export function fmtHM(ms) {
  const p = kstParts(ms);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

/** 분 → "3시간 05분" / "42분" */
export function fmtDuration(min) {
  min = Math.max(0, Math.floor(min));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}분`;
  return `${h}시간 ${pad(m)}분`;
}

/** 시험일(YYYY-MM-DD)까지 KST 달력 기준 남은 일수. 당일 0, 지났으면 음수 */
export function daysUntil(dateStr, nowMs) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const [ty, tm, td] = kstDate(nowMs).split('-').map(Number);
  const today = Date.UTC(ty, tm - 1, td);
  return Math.round((target - today) / DAY_MS);
}

export function fmtDday(n) {
  if (n > 0) return `D-${n}`;
  if (n === 0) return 'D-DAY';
  return `D+${-n}`;
}

/** KST 오늘 HH:MM 의 epoch ms */
export function kstTodayAt(nowMs, hhmm) {
  const [hh, mm] = hhmm.split(':').map(Number);
  const [y, m, d] = kstDate(nowMs).split('-').map(Number);
  return Date.UTC(y, m - 1, d, hh, mm) - KST_OFFSET_MS;
}

export function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

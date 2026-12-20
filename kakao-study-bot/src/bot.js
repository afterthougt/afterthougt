// 봇 핵심 로직: 이벤트 → (DB 갱신) → SkillResponse. 전송(카카오 API)은 모르는 순수 계층.
// 시간(now)과 난수(rand)를 주입받으므로 테스트·시뮬레이터에서 결정적으로 재현할 수 있다.

import { Reply } from './reply.js';
import {
  dayKey, dayRange, addDays, weekStartKey, monthPrefix, kstDate, fmtDayLabel, fmtHM, fmtDuration,
  daysUntil, fmtDday, isValidDateStr,
} from './time.js';
import { resolveLawKey, parseArticleId, extractParagraph, LAW_META } from './laws.js';
import {
  makeBlankQuiz, makeNumberQuiz, hasBlankCandidate, checkBlank, checkNumber, hintFor, displayAnswer,
} from './quiz.js';
import { CHEERS, HELP, GREETING } from './messages.js';

const MIN = 60_000;

// 명령어 별칭 → 핸들러 이름. (2어절 별칭은 공백 제거 후 비교)
const COMMANDS = {
  attend: ['출석', 'ㅊㅊ', 'ㅊㅊㅊ', '출첵', '출석체크'],
  studyStart: ['시작', '공부시작'],
  studyStop: ['종료', '끝', '공부끝', '공부종료'],
  studyCancel: ['취소', '공부취소'],
  studyManual: ['기록', '공부기록'],
  me: ['오늘', '내정보', '내기록', '마이'],
  ranking: ['랭킹', '순위'],
  quiz: ['퀴즈', '문제'],
  answer: ['정답', '답'],
  hint: ['힌트'],
  giveup: ['포기', '정답공개'],
  article: ['조문'],
  dday: ['디데이', 'dday', 'd-day', '시험일'],
  nickname: ['닉네임'],
  help: ['도움말', '명령어', 'help', '사용법', '?'],
  whoami: ['내키'],
  admin: ['관리'],
};
const ALIAS = new Map();
for (const [cmd, list] of Object.entries(COMMANDS)) for (const a of list) ALIAS.set(a.toLowerCase(), cmd);

const MEDAL = ['🥇', '🥈', '🥉'];

export function parseCommand(text, botName = '') {
  let s = String(text || '').replace(/\u00a0/g, ' ').trim();
  if (botName && s.startsWith('@' + botName)) s = s.slice(botName.length + 1).trim();
  s = s.replace(/^[/!]/, '').replace(/\s+/g, ' ');
  if (!s) return null;
  const tokens = s.split(' ');
  // "@누구 출석"처럼 이름 모를 멘션 접두어: 나머지가 명령어일 때만 떼어낸다
  if (tokens[0].startsWith('@') && tokens.length > 1) {
    const rest = parseCommand(tokens.slice(1).join(' '));
    if (rest) return rest;
  }
  let hit = null;
  if (tokens.length >= 2) {
    const alias = (tokens[0] + tokens[1]).toLowerCase();
    const two = ALIAS.get(alias);
    if (two) hit = { cmd: two, alias, args: tokens.slice(2) };
  }
  if (!hit) {
    const alias = tokens[0].toLowerCase();
    const one = ALIAS.get(alias);
    if (one) hit = { cmd: one, alias, args: tokens.slice(1) };
  }
  if (!hit) return null;
  // 일상 대화 오인 방지: "오늘 날씨 춥다"가 '오늘' 명령으로 잡히지 않도록 명령별 인자 규칙 적용
  const rule = ARG_RULES[hit.cmd];
  if (rule && !rule(hit.args)) return null;
  return hit;
}

const RANK_ARGS = new Set(['오늘', '어제', '주간', '이번주', '주', '지난주', '포인트', '점수', '출석', '연속']);
const QUIZ_ARGS = (a) => ['번호', '조번호', '조문번호'].includes(a) || !!resolveLawKey(a);
const ARG_RULES = {
  attend: (a) => a.length === 0,
  studyStop: (a) => a.length === 0,
  studyCancel: (a) => a.length === 0,
  me: (a) => a.length === 0,
  hint: (a) => a.length === 0,
  giveup: (a) => a.length === 0,
  help: (a) => a.length === 0,
  whoami: (a) => a.length === 0,
  dday: (a) => a.length === 0,
  ranking: (a) => a.length === 0 || (a.length === 1 && RANK_ARGS.has(a[0])),
  quiz: (a) => a.length <= 2 && a.every(QUIZ_ARGS),
  studyStart: (a) => a.length <= 3,
  answer: (a) => a.length <= 3,
  studyManual: (a) => a.length <= 2,
  article: (a) => a.length === 0 || (a.length <= 4 && /^\D+/.test(a[0]) && !!resolveLawKey(a[0].replace(/제?\d.*$/, ''))),
  nickname: (a) => a.length <= 3,
};

/** "1시간30분", "1시간 30분", "90분", "90", "2시간" → 분 */
export function parseDurationMin(s) {
  const t = s.replace(/\s+/g, '');
  if (/^\d+$/.test(t)) return +t;
  const m = t.match(/^(?:(\d+)시간)?(?:(\d+)분)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return (+(m[1] || 0)) * 60 + (+(m[2] || 0));
}

export class Bot {
  constructor({ store, cfg, laws, now = Date.now, rand = Math.random, log = () => {} }) {
    this.store = store;
    this.cfg = cfg;
    this.laws = laws;
    this.now = now;
    this.rand = rand;
    this.log = log;
    this.startedAt = now();
    this.lastCmd = new Map(); // `${room}:${user}:${cmd}` → ts (쿨다운)
    this.wrong = new Map(); // `${quizId}:${user}` → 오답 횟수
  }

  // ───────────────────────── 공통 ─────────────────────────
  get H() { return this.cfg.dayStartHour; }
  randInt(lo, hi) { return lo + Math.floor(this.rand() * (hi - lo + 1)); }
  pick(arr) { return arr[Math.floor(this.rand() * arr.length)]; }

  owners() {
    return new Set([...this.cfg.env.ownerKeys, ...this.store.getMeta('owners', [])]);
  }
  isOwner(user) { return this.owners().has(user); }

  roomAllowed(room) {
    const allow = this.cfg.env.allowedRooms;
    return !allow.length || allow.includes(room);
  }

  anon(user) { return '익명' + String(user).slice(-4); }

  /** 랭킹 등 제3자 표기: 닉네임 → (설정 시) 멘션 → 익명 */
  nameOf(reply, room, user) {
    const m = this.store.getMember(room, user);
    if (m?.nickname) return m.nickname;
    if (this.cfg.rankingMentions) return reply.mention(user, this.anon(user));
    return this.anon(user);
  }

  /** 말 건 사람 호칭: 멘션(채널채팅이면 닉네임/익명) */
  you(reply, room, user) {
    const m = this.store.getMember(room, user);
    return reply.mention(user, m?.nickname || this.anon(user));
  }

  exams() {
    const override = this.store.getMeta('exams', {});
    return this.cfg.exams.map((e) => ({ ...e, ...(override[e.id] || {}) }));
  }

  ddayCompact(now) {
    const parts = [];
    for (const e of this.exams()) {
      if (!e.date) continue;
      const n = daysUntil(e.date, now);
      if (n >= 0) parts.push(`${e.id} ${fmtDday(n)}`);
    }
    return parts.length ? '📅 ' + parts.join(' · ') : null;
  }

  // ─────────────────────── 이벤트 진입점 ───────────────────────
  /**
   * @param {{type:'message'|'entrance'|'join'|'leave'|'ad', room:string, user?:string, text?:string, ts:number, isChannel?:boolean}} evt
   * @returns {object|null} SkillResponse (콜백으로 보낼 답장) 또는 null(무응답)
   */
  handle(evt) {
    const { room } = evt;
    if (!room || !this.roomAllowed(room)) return null;
    const now = this.now();
    switch (evt.type) {
      case 'entrance': return this.onEntrance(evt, now);
      case 'join': return this.onJoin(evt, now);
      case 'leave': this.store.deactivateRoom(room, now); return null;
      case 'message': return this.onMessage(evt, now);
      default: return null;
    }
  }

  onEntrance(evt, now) {
    const { room, user } = evt;
    this.store.touchRoom(room, now);
    if (user) {
      this.store.touchMember(room, user, now);
      this.store.setRoomInvitedBy(room, user, now);
      // 최초 실행: 관리자가 지정되지 않았으면 봇을 처음 초대한 사람을 관리자로 등록
      if (this.owners().size === 0) this.store.setMeta('owners', [user]);
      if (this.isOwner(user)) this.store.setRoomBroadcast(room, true, now);
    }
    return new Reply({ allowMentions: !evt.isChannel }).text(GREETING).build();
  }

  onJoin(evt, now) {
    const { room, user } = evt;
    this.store.touchRoom(room, now);
    if (user) this.store.touchMember(room, user, now);
    if (!this.cfg.welcomeOnJoin || !user) return null;
    const r = new Reply({ allowMentions: !evt.isChannel });
    return r.text(`👋 ${this.you(r, room, user)}님 환영해요!\n출석은 'ㅊㅊ', 공부 기록은 '시작' → '종료'.\n전체 기능은 '도움말'을 입력해 보세요.`).build();
  }

  onMessage(evt, now) {
    const parsed = parseCommand(evt.text, this.cfg.botName);
    const { room, user } = evt;
    this.store.touchRoom(room, now);
    if (user) this.store.touchMember(room, user, now);
    if (!parsed || !user) return null;
    // 쿨다운: 같은 사람이 같은 명령을 연타하면 무시 (정답 입력은 제외)
    if (parsed.cmd !== 'answer') {
      const k = `${room}:${user}:${parsed.cmd}`;
      const last = this.lastCmd.get(k) || 0;
      if (now - last < this.cfg.cooldownMs) return null;
      this.lastCmd.set(k, now);
      if (this.lastCmd.size > 5000) this.lastCmd.clear();
    }
    // 출석 시각은 카카오가 준 메시지 시각을 쓰되, 서버 시계와 10분 넘게 어긋나면 서버 시각 사용
    const ts = Number.isFinite(evt.ts) && Math.abs(evt.ts - now) < 10 * MIN ? evt.ts : now;
    const ctx = { room, user, ts, now, args: parsed.args, alias: parsed.alias, isChannel: !!evt.isChannel };
    const reply = new Reply({ allowMentions: !evt.isChannel });
    const fn = this[`cmd_${parsed.cmd}`];
    if (!fn) return null;
    fn.call(this, ctx, reply);
    return reply.build();
  }

  // ───────────────────────── 출석 ─────────────────────────
  attend(room, user, ts) {
    const A = this.cfg.attendance;
    const day = dayKey(ts, this.H);
    return this.store.tx(() => {
      const ex = this.store.get('SELECT rank, ts FROM attendance WHERE room = ? AND day = ? AND user = ?', room, day, user);
      if (ex) return { already: true, rank: ex.rank, ts: ex.ts, day };
      const rank = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND day = ?', room, day).n + 1;
      this.store.run('INSERT INTO attendance(room, day, user, rank, ts) VALUES (?, ?, ?, ?, ?)', room, day, user, rank, ts);
      const mem = this.store.getMember(room, user);
      const streak = mem.last_att_day === addDays(day, -1) ? mem.streak + 1 : 1;
      const best = Math.max(mem.best_streak, streak);
      this.store.run('UPDATE members SET streak = ?, best_streak = ?, last_att_day = ? WHERE room = ? AND user = ?', streak, best, day, room, user);
      const base = A.rankPoints[rank - 1] ?? A.defaultPoints;
      const bonus = this.randInt(0, A.randomBonusMax);
      const milestone = A.streakBonus[streak] ?? (streak % 7 === 0 ? A.weeklyStreakBonus : 0);
      this.store.addPoints(room, user, day, ts, base, 'att_rank', String(rank));
      this.store.addPoints(room, user, day, ts, bonus, 'att_bonus');
      this.store.addPoints(room, user, day, ts, milestone, 'streak', String(streak));
      const monthCount = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND user = ? AND day LIKE ?', room, user, monthPrefix(day) + '-%').n;
      return { already: false, rank, ts, day, streak, best, base, bonus, milestone, monthCount, total: base + bonus + milestone };
    });
  }

  cmd_attend({ room, user, ts, now }, r) {
    const res = this.attend(room, user, ts);
    const who = this.you(r, room, user);
    if (res.already) {
      r.text(`${who}님은 오늘 이미 ${res.rank}등으로 출석했어요 (${fmtHM(res.ts)}) 🙂`);
      return;
    }
    const head = res.rank <= 3 ? `${MEDAL[res.rank - 1]} 오늘 ${res.rank}등 출석!` : `✅ ${res.rank}번째 출석`;
    const lines = [
      `${head} (${fmtHM(res.ts)})`,
      `${who}님 +${res.total}점 (등수 ${res.base} + 보너스 ${res.bonus}${res.milestone ? ` + 연속 ${res.milestone}` : ''})`,
      `🔥 ${res.streak}일 연속${res.best > res.streak ? ` (최고 ${res.best}일)` : ''} · 이번 달 ${res.monthCount}회`,
    ];
    if (res.milestone && this.cfg.attendance.streakBonus[res.streak]) lines.push(`🎉 ${res.streak}일 연속 출석 달성!`);
    const dd = this.ddayCompact(now);
    if (dd) lines.push(dd);
    lines.push('', `💬 ${this.pick(CHEERS)}`);
    r.text(lines.join('\n'));
  }

  effectiveStreak(mem, today) {
    if (!mem?.last_att_day) return 0;
    return mem.last_att_day === today || mem.last_att_day === addDays(today, -1) ? mem.streak : 0;
  }

  // ─────────────────────── 공부 시간 ───────────────────────
  get maxMs() { return this.cfg.study.maxSessionMin * MIN; }

  /** [from, to) 구간에 겹치는 공부 시간(분). 진행 중 세션은 now까지, 최대 maxSession까지만 */
  studyMinutes(room, user, from, to, now) {
    const r = this.store.get(
      `SELECT COALESCE(SUM(MAX(0, MIN(COALESCE(end_ts, MIN(?, start_ts + ?)), ?) - MAX(start_ts, ?))), 0) AS ms
       FROM study_sessions WHERE room = ? AND user = ? AND start_ts < ?`,
      now, this.maxMs, to, from, room, user, to,
    );
    return Math.floor(r.ms / MIN);
  }

  studyRanking(room, from, to, now, limit = 10) {
    return this.store.all(
      `SELECT user, SUM(MAX(0, MIN(COALESCE(end_ts, MIN(?, start_ts + ?)), ?) - MAX(start_ts, ?))) AS ms
       FROM study_sessions WHERE room = ? AND start_ts < ?
       GROUP BY user HAVING ms >= 60000 ORDER BY ms DESC LIMIT ?`,
      now, this.maxMs, to, from, room, to, limit,
    ).map((x) => ({ user: x.user, min: Math.floor(x.ms / MIN) }));
  }

  activeSession(room, user) {
    return this.store.get('SELECT * FROM study_sessions WHERE room = ? AND user = ? AND end_ts IS NULL', room, user);
  }

  /** 하루 공부 포인트 = min(상한, floor(그날 총 공부시간/60) × 시간당 점수). 이미 준 만큼 빼고 차액만 지급 */
  awardStudyPoints(room, user, day, now) {
    const S = this.cfg.study;
    const [from, to] = dayRange(day, this.H);
    const min = this.studyMinutes(room, user, from, to, Math.min(now, to));
    const target = Math.min(S.dailyPointCap, Math.floor(min / 60) * S.pointsPerHour);
    const given = this.store.sumPointsReason(room, user, day, 'study');
    const delta = target - given;
    if (delta > 0) this.store.addPoints(room, user, day, now, delta, 'study');
    return Math.max(0, delta);
  }

  /** 상한을 넘긴(=끄는 걸 잊은) 세션을 상한 시점으로 마감 */
  closeStale(now, room = null, user = null) {
    const rows = room
      ? this.store.all('SELECT * FROM study_sessions WHERE end_ts IS NULL AND room = ? AND user = ? AND start_ts + ? <= ?', room, user, this.maxMs, now)
      : this.store.all('SELECT * FROM study_sessions WHERE end_ts IS NULL AND start_ts + ? <= ?', this.maxMs, now);
    for (const s of rows) {
      this.store.tx(() => {
        const end = s.start_ts + this.maxMs;
        this.store.run('UPDATE study_sessions SET end_ts = ?, capped = 1 WHERE id = ? AND end_ts IS NULL', end, s.id);
        for (const d of new Set([dayKey(s.start_ts, this.H), dayKey(end, this.H)])) this.awardStudyPoints(s.room, s.user, d, end);
      });
    }
    return rows.length;
  }

  cmd_studyStart({ room, user, now, args }, r) {
    this.closeStale(now, room, user);
    const who = this.you(r, room, user);
    const act = this.activeSession(room, user);
    if (act) {
      r.text(`${who}님은 이미 공부 중이에요 ⏱ ${fmtHM(act.start_ts)}부터 ${fmtDuration((now - act.start_ts) / MIN)}째\n끝나면 '종료', 잘못 켰으면 '취소'.`);
      return;
    }
    const memo = args.join(' ').slice(0, 20) || null;
    this.store.run('INSERT INTO study_sessions(room, user, start_ts, memo) VALUES (?, ?, ?, ?)', room, user, now, memo);
    const today = dayKey(now, this.H);
    const [from, to] = dayRange(today, this.H);
    const todayMin = this.studyMinutes(room, user, from, to, now);
    r.text(`📚 ${who}님 공부 시작 (${fmtHM(now)})${memo ? ` · ${memo}` : ''}\n오늘 누적 ${fmtDuration(todayMin)} · 끝나면 '종료'`);
  }

  cmd_studyStop({ room, user, now, alias }, r) {
    const act = this.activeSession(room, user);
    if (!act && alias === '끝') return; // 일상어 '끝'은 진행 중 기록이 있을 때만 반응
    const who = this.you(r, room, user);
    if (!act) {
      r.text(`${who}님, 진행 중인 공부 기록이 없어요.\n'시작'으로 타이머를 켜거나, 끝난 공부는 '기록 1시간30분'처럼 남겨주세요.`);
      return;
    }
    let end = now;
    let capped = 0;
    if (end - act.start_ts > this.maxMs) { end = act.start_ts + this.maxMs; capped = 1; }
    const durMin = Math.floor((end - act.start_ts) / MIN);
    if (durMin < 1) {
      this.store.run('DELETE FROM study_sessions WHERE id = ?', act.id);
      r.text(`${who}님, 1분 미만은 기록하지 않았어요.`);
      return;
    }
    let pts = 0;
    this.store.tx(() => {
      this.store.run('UPDATE study_sessions SET end_ts = ?, capped = ? WHERE id = ?', end, capped, act.id);
      for (const d of new Set([dayKey(act.start_ts, this.H), dayKey(end, this.H)])) pts += this.awardStudyPoints(room, user, d, end);
    });
    const today = dayKey(now, this.H);
    const [from, to] = dayRange(today, this.H);
    const todayMin = this.studyMinutes(room, user, from, to, now);
    const weekFrom = dayRange(weekStartKey(today), this.H)[0];
    const weekMin = this.studyMinutes(room, user, weekFrom, to, now);
    const lines = [
      `✅ ${who}님 ${fmtDuration(durMin)} 공부 완료 (${fmtHM(act.start_ts)}~${fmtHM(end)})${act.memo ? ` · ${act.memo}` : ''}`,
      `오늘 ${fmtDuration(todayMin)} · 이번 주 ${fmtDuration(weekMin)}${pts ? ` · +${pts}점` : ''}`,
    ];
    if (capped) lines.push(`⚠️ ${this.cfg.study.maxSessionMin / 60}시간을 넘겨 상한까지만 기록했어요.`);
    r.text(lines.join('\n'));
  }

  cmd_studyCancel({ room, user }, r) {
    const act = this.activeSession(room, user);
    const who = this.you(r, room, user);
    if (!act) { r.text(`${who}님, 취소할 진행 중 기록이 없어요.`); return; }
    this.store.run('DELETE FROM study_sessions WHERE id = ?', act.id);
    r.text(`🗑 ${who}님의 ${fmtHM(act.start_ts)} 시작 기록을 취소했어요 (저장 안 됨).`);
  }

  cmd_studyManual({ room, user, now, args }, r) {
    const who = this.you(r, room, user);
    const min = parseDurationMin(args.join(''));
    const max = this.cfg.study.maxSessionMin;
    if (!min || min < 1 || min > max) {
      r.text(`사용법: 기록 1시간30분 / 기록 90분 (방금 끝난 공부를 1분~${max / 60}시간 범위로 남겨요)`);
      return;
    }
    if (this.activeSession(room, user)) {
      r.text(`${who}님, 타이머가 켜져 있어요. '종료' 후 따로 기록해 주세요.`);
      return;
    }
    const start = now - min * MIN;
    const overlap = this.store.get('SELECT 1 FROM study_sessions WHERE room = ? AND user = ? AND start_ts < ? AND COALESCE(end_ts, ?) > ?', room, user, now, now, start);
    if (overlap) {
      r.text(`${who}님, ${fmtHM(start)}~${fmtHM(now)} 사이에 이미 기록된 공부가 있어서 겹쳐 저장할 수 없어요.`);
      return;
    }
    let pts = 0;
    this.store.tx(() => {
      this.store.run('INSERT INTO study_sessions(room, user, start_ts, end_ts, manual) VALUES (?, ?, ?, ?, 1)', room, user, start, now);
      for (const d of new Set([dayKey(start, this.H), dayKey(now, this.H)])) pts += this.awardStudyPoints(room, user, d, now);
    });
    const today = dayKey(now, this.H);
    const [from, to] = dayRange(today, this.H);
    r.text(`✍️ ${who}님 ${fmtDuration(min)} 기록 (${fmtHM(start)}~${fmtHM(now)})\n오늘 누적 ${fmtDuration(this.studyMinutes(room, user, from, to, now))}${pts ? ` · +${pts}점` : ''}`);
  }

  // ─────────────────────── 내 기록 / 랭킹 ───────────────────────
  cmd_me({ room, user, now }, r) {
    const today = dayKey(now, this.H);
    const [from, to] = dayRange(today, this.H);
    const mem = this.store.getMember(room, user);
    const att = this.store.get('SELECT rank, ts FROM attendance WHERE room = ? AND day = ? AND user = ?', room, today, user);
    const monthAtt = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND user = ? AND day LIKE ?', room, user, monthPrefix(today) + '-%').n;
    const act = this.activeSession(room, user);
    const weekFrom = dayRange(weekStartKey(today), this.H)[0];
    const monthFrom = dayRange(monthPrefix(today) + '-01', this.H)[0];
    const lines = [
      `📊 ${this.you(r, room, user)}님 · ${fmtDayLabel(today)}`,
      `출석: ${att ? `오늘 ${att.rank}등 ${fmtHM(att.ts)}` : '오늘 아직 (ㅊㅊ)'} · 연속 ${this.effectiveStreak(mem, today)}일 (최고 ${mem?.best_streak || 0}) · 이번 달 ${monthAtt}회`,
      `공부: 오늘 ${fmtDuration(this.studyMinutes(room, user, from, to, now))}${act ? ` (⏱ ${fmtHM(act.start_ts)}~ 진행 중)` : ''} · 이번 주 ${fmtDuration(this.studyMinutes(room, user, weekFrom, to, now))} · 이번 달 ${fmtDuration(this.studyMinutes(room, user, monthFrom, to, now))}`,
      `포인트: 이번 달 ${this.store.sumPoints(room, user, monthPrefix(today) + '-01', today).toLocaleString()}점 · 누적 ${this.store.sumPoints(room, user).toLocaleString()}점`,
    ];
    r.text(lines.join('\n'));
  }

  rankingLines(r, room, rows, fmt) {
    if (!rows.length) return ['아직 기록이 없어요.'];
    return rows.map((x, i) => `${MEDAL[i] || `${i + 1}.`} ${this.nameOf(r, room, x.user)} ${fmt(x)}`);
  }

  cmd_ranking({ room, now, args }, r) {
    const today = dayKey(now, this.H);
    const which = (args[0] || '오늘').replace(/\s/g, '');
    let title;
    let lines;
    if (['포인트', '점수'].includes(which)) {
      title = `🏆 ${+today.slice(5, 7)}월 포인트 랭킹`;
      lines = this.rankingLines(r, room, this.store.topPoints(room, monthPrefix(today) + '-01', today), (x) => `${x.total.toLocaleString()}점`);
    } else if (['출석', '연속'].includes(which)) {
      title = '🔥 연속 출석 랭킹';
      const rows = this.store
        .all('SELECT user, streak, last_att_day FROM members WHERE room = ? AND last_att_day >= ? ORDER BY streak DESC, last_seen DESC LIMIT 10', room, addDays(today, -1))
        .filter((x) => x.streak > 0);
      lines = this.rankingLines(r, room, rows, (x) => `${x.streak}일`);
    } else {
      let from;
      let to;
      if (['어제'].includes(which)) {
        [from, to] = dayRange(addDays(today, -1), this.H);
        title = `⏱ 어제 공부 랭킹 · ${fmtDayLabel(addDays(today, -1))}`;
      } else if (['주간', '이번주', '주'].includes(which)) {
        from = dayRange(weekStartKey(today), this.H)[0];
        to = dayRange(today, this.H)[1];
        title = '⏱ 이번 주 공부 랭킹';
      } else if (['지난주'].includes(which)) {
        const ws = addDays(weekStartKey(today), -7);
        from = dayRange(ws, this.H)[0];
        to = dayRange(addDays(ws, 6), this.H)[1];
        title = '⏱ 지난주 공부 랭킹';
      } else {
        [from, to] = dayRange(today, this.H);
        title = `⏱ 오늘 공부 랭킹 · ${fmtDayLabel(today)}`;
      }
      lines = this.rankingLines(r, room, this.studyRanking(room, from, to, now), (x) => fmtDuration(x.min));
      if (which === '오늘' || !args[0]) {
        const n = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND day = ?', room, today).n;
        lines.push('', `✅ 오늘 출석 ${n}명`);
      }
    }
    r.text([title, ...lines].join('\n'));
  }

  // ───────────────────────── 퀴즈 ─────────────────────────
  activeQuiz(room, now) {
    const q = this.store.get('SELECT * FROM quizzes WHERE room = ? AND closed = 0 ORDER BY id DESC LIMIT 1', room);
    if (!q) return null;
    if (q.expires_ts <= now) {
      this.store.run('UPDATE quizzes SET closed = 1 WHERE id = ?', q.id);
      return { expired: q };
    }
    return q;
  }

  quizText(q) {
    const law = this.laws.get(q.law);
    const remain = Math.max(1, Math.ceil((q.expires_ts - this.now()) / MIN));
    if (q.kind === 'number') {
      const a = this.laws.article(q.law, q.article);
      return `🔢 조번호 퀴즈 #${q.id} · ${law.name}\n제○조(${a.title})\n${q.question}\n\n👉 '정답 59'처럼 조 번호로 답해요 (${remain}분 · 힌트/포기)`;
    }
    const a = this.laws.article(q.law, q.article);
    return `📝 빈칸 퀴즈 #${q.id} · ${this.laws.header(q.law, a)}\n${q.question}\n\n👉 '정답 ○○'으로 답해요 (${remain}분 · 힌트/포기)`;
  }

  /** 새 퀴즈 생성 (lawKey 미지정 시 가중치 랜덤) */
  createQuiz(room, now, { lawKey = null, kind = 'blank' } = {}) {
    const weights = lawKey ? { [lawKey]: 1 } : this.cfg.quiz.laws;
    let made = null;
    for (let i = 0; i < 20 && !made; i++) {
      const pick = this.laws.randomArticle(weights, this.rand, kind === 'number' ? (a) => !!a.title && a.text.length >= 40 : hasBlankCandidate);
      if (!pick) return null;
      const q = kind === 'number' ? makeNumberQuiz(pick.article) : makeBlankQuiz(pick.article, this.rand);
      if (q) made = { ...q, key: pick.key, article: pick.article };
    }
    if (!made) return null;
    const expires = now + this.cfg.quiz.expireMin * MIN;
    const res = this.store.run(
      'INSERT INTO quizzes(room, kind, law, article, question, answer, created_ts, expires_ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      room, kind, made.key, made.article.id, made.question, made.answer, now, expires,
    );
    return this.store.get('SELECT * FROM quizzes WHERE id = ?', Number(res.lastInsertRowid));
  }

  articleExcerpt(lawKey, id, max = 380) {
    const a = this.laws.article(lawKey, id);
    if (!a) return '';
    const body = a.text.length > max ? a.text.slice(0, max) + '…' : a.text;
    return `📜 ${this.laws.header(lawKey, a)}\n${body}`;
  }

  revealText(q, prefix) {
    return `${prefix}\n정답: ${displayAnswer(q.kind, q.answer)}\n\n${this.articleExcerpt(q.law, q.article)}`;
  }

  cmd_quiz({ room, now, args }, r) {
    let lawKey = null;
    let kind = 'blank';
    for (const a of args) {
      if (['번호', '조번호', '조문번호'].includes(a)) kind = 'number';
      else if (resolveLawKey(a)) lawKey = resolveLawKey(a);
    }
    if (lawKey && !this.laws.has(lawKey)) { r.text('해당 법령 데이터가 없어요.'); return; }
    const cur = this.activeQuiz(room, now);
    if (cur && !cur.expired) {
      r.text(`진행 중인 퀴즈가 있어요!\n\n${this.quizText(cur)}`);
      return;
    }
    const q = this.createQuiz(room, now, { lawKey, kind });
    if (!q) { r.text('퀴즈를 만들지 못했어요. 잠시 후 다시 시도해 주세요.'); return; }
    if (cur?.expired) r.text(this.revealText(cur.expired, `⏰ 지난 퀴즈 #${cur.expired.id}는 시간 종료!`));
    r.text(this.quizText(q));
  }

  cmd_answer({ room, user, now, args }, r) {
    const input = args.join(' ').trim();
    const who = this.you(r, room, user);
    if (!input) { r.text("정답 뒤에 답을 적어주세요. 예) 정답 3년 / 정답 59"); return; }
    const q = this.activeQuiz(room, now);
    if (!q) { r.text("진행 중인 퀴즈가 없어요. '퀴즈'로 새 문제를 받아보세요."); return; }
    if (q.expired) { r.text(this.revealText(q.expired, `⏰ 퀴즈 #${q.expired.id}는 이미 시간이 끝났어요.`)); return; }
    const wk = `${q.id}:${user}`;
    const tries = this.wrong.get(wk) || 0;
    if (tries >= this.cfg.quiz.maxWrongPerUser) { r.text(`${who}님은 이 문제 기회를 다 썼어요 (${tries}회). 다른 분을 기다려요!`); return; }
    const ok = q.kind === 'number' ? checkNumber(q.answer, input) : checkBlank(q.answer, input);
    if (!ok) {
      this.wrong.set(wk, tries + 1);
      if (this.wrong.size > 5000) this.wrong.clear();
      const left = this.cfg.quiz.maxWrongPerUser - tries - 1;
      r.text(`❌ ${who}님 땡! (남은 기회 ${left}번)`);
      return;
    }
    const pts = q.hint_used ? this.cfg.quiz.pointsWithHint : this.cfg.quiz.points;
    const won = this.store.tx(() => {
      const u = this.store.run('UPDATE quizzes SET closed = 1, solved_by = ?, solved_ts = ? WHERE id = ? AND closed = 0', user, now, q.id);
      if (!u.changes) return false;
      this.store.addPoints(room, user, dayKey(now, this.H), now, pts, 'quiz', String(q.id));
      return true;
    });
    if (!won) { r.text('아쉽! 한발 늦었어요. 이미 정답자가 나왔어요.'); return; }
    r.text(this.revealText(q, `🎉 정답! ${who}님 +${pts}점`));
  }

  cmd_hint({ room, now }, r) {
    const q = this.activeQuiz(room, now);
    if (!q || q.expired) { r.text('진행 중인 퀴즈가 없어요.'); return; }
    this.store.run('UPDATE quizzes SET hint_used = 1 WHERE id = ?', q.id);
    r.text(`💡 힌트: ${hintFor(q.kind, q.answer)}\n(힌트 사용 후 정답은 ${this.cfg.quiz.pointsWithHint}점)`);
  }

  cmd_giveup({ room, now }, r) {
    const q = this.activeQuiz(room, now);
    if (!q) { r.text('진행 중인 퀴즈가 없어요.'); return; }
    const target = q.expired || q;
    this.store.run('UPDATE quizzes SET closed = 1 WHERE id = ?', target.id);
    r.text(this.revealText(target, `🏳️ 퀴즈 #${target.id} 정답 공개`));
  }

  // ───────────────────────── 조문 ─────────────────────────
  cmd_article({ args }, r) {
    const lawNames = LAW_META.filter((m) => this.laws.has(m.key)).map((m) => m.aliases[0]).join('·');
    if (!args.length) {
      const pick = this.laws.randomArticle(this.cfg.quiz.laws, this.rand, (a) => !!a.title && a.text.length >= 40);
      if (!pick) { r.text('법령 데이터가 없어요.'); return; }
      r.text(this.formatArticle(pick.key, pick.article));
      return;
    }
    // "특허 29", "특허법 29조의2", "상표 34 1", "특허법29조"
    const joined = args.join(' ');
    const m = joined.match(/^(\D+?)\s*(제?\s*\d+\s*조?\s*(?:의\s*\d+)?)\s*(?:제?\s*(\d+)\s*항?)?$/);
    const key = m ? resolveLawKey(m[1]) : null;
    const id = m ? parseArticleId(m[2]) : null;
    if (!key || !id) { r.text(`사용법: 조문 특허 29 / 조문 상표 34 1 (1항만)\n법령: ${lawNames}`); return; }
    if (!this.laws.has(key)) { r.text('해당 법령 데이터가 없어요.'); return; }
    const a = this.laws.article(key, id);
    if (!a) { r.text(`${this.laws.get(key).name}에 ${id.replace(/^(\d+)-(\d+)$/, '$1조의$2').replace(/^(\d+)$/, '$1조')}가 없어요.`); return; }
    if (a.deleted) { r.text(`${this.laws.get(key).name} ${a.label}는 삭제된 조문이에요. ${a.notes.join(' ')}`); return; }
    const para = m[3] ? +m[3] : null;
    r.text(this.formatArticle(key, a, para));
  }

  formatArticle(key, a, para = null) {
    const law = this.laws.get(key);
    let body = a.text;
    let suffix = '';
    if (para) {
      const p = extractParagraph(a.text, para);
      if (p) { body = p; suffix = ` 제${para}항`; }
    }
    const head = `📜 ${law.name} ${a.label}${a.title ? `(${a.title})` : ''}${suffix}`;
    const foot = `\n\n[시행 ${law.effectiveDate} 기준 · 국가법령정보센터]`;
    const room = 990 - head.length - foot.length;
    if (body.length > room) body = body.slice(0, room - 1) + '…';
    return `${head}\n${body}${foot}`;
  }

  // ───────────────────────── D-day ─────────────────────────
  cmd_dday({ now }, r) {
    const lines = ['📅 시험 D-day'];
    for (const e of this.exams()) {
      if (!e.date) { lines.push(`• ${e.name}: 날짜 미정`); continue; }
      lines.push(`• ${e.name}: ${e.date} ${fmtDayLabel(e.date).split(' ').pop()} ${fmtDday(daysUntil(e.date, now))}`);
    }
    if (this.exams().some((e) => !e.date)) lines.push('', "관리자는 '관리 디데이 1차 2027-02-20'으로 설정할 수 있어요.");
    r.text(lines.join('\n'));
  }

  // ───────────────────────── 기타 ─────────────────────────
  cmd_nickname({ room, user, args }, r) {
    const name = args.join(' ').trim();
    const who = this.you(r, room, user);
    if (name === '삭제') {
      this.store.setNickname(room, user, null);
      r.text(`${who}님 닉네임을 지웠어요. 랭킹에는 멘션으로 표시돼요.`);
      return;
    }
    if (!name || name.length > 10 || /[@\n{}]/.test(name)) {
      r.text('사용법: 닉네임 홍길동 (1~10자, @·{} 불가) / 닉네임 삭제');
      return;
    }
    if (this.store.nicknameTaken(room, user, name)) { r.text(`'${name}'은(는) 이미 다른 분이 쓰고 있어요.`); return; }
    this.store.setNickname(room, user, name);
    r.text(`🏷 ${who}님 랭킹 표시 이름을 '${name}'(으)로 정했어요.`);
  }

  cmd_help(_ctx, r) {
    r.text(HELP.replace('{H}', String(this.H)));
  }

  cmd_whoami({ room, user }, r) {
    r.text(`${this.you(r, room, user)}님\n사용자 키: ${user}\n방 키: ${room}\n${this.isOwner(user) ? '👑 봇 관리자' : ''}`.trim());
  }

  cmd_admin({ room, user, now, args }, r) {
    if (!this.isOwner(user)) { r.text('관리 명령은 봇 관리자만 쓸 수 있어요.'); return; }
    const [sub, ...rest] = args;
    if (sub === '디데이') {
      const [id, date, ...nameParts] = rest;
      const exam = this.cfg.exams.find((e) => e.id === id);
      if (!exam) { r.text(`시험 구분: ${this.cfg.exams.map((e) => e.id).join(', ')}\n예) 관리 디데이 1차 2027-02-20 [이름]`); return; }
      const over = this.store.getMeta('exams', {});
      if (date === '삭제') {
        over[id] = { ...(over[id] || {}), date: null };
      } else if (date && isValidDateStr(date)) {
        over[id] = { ...(over[id] || {}), date, ...(nameParts.length ? { name: nameParts.join(' ') } : {}) };
      } else {
        r.text('날짜 형식: YYYY-MM-DD (예: 2027-02-20)');
        return;
      }
      this.store.setMeta('exams', over);
      this.cmd_dday({ now }, r);
      return;
    }
    if (sub === '브리핑') {
      const on = rest[0] !== '끄기';
      this.store.setRoomBroadcast(room, on, now);
      r.text(on ? '📣 이 방에 아침 브리핑·밤 랭킹·정기 퀴즈를 보내요.' : '🔕 이 방에는 자동 메시지를 보내지 않아요.');
      return;
    }
    if (sub === '상태') {
      const rooms = this.store.countRooms();
      const since = dayRange(dayKey(now, 0), 0)[0];
      const lawInfo = this.laws.keys().map((k) => `${this.laws.get(k).name} ${this.laws.get(k).effectiveDate}`).join(', ');
      r.text([
        '🛠 봇 상태',
        `가동: ${fmtDuration((now - this.startedAt) / MIN)}`,
        `활성 방: ${rooms.n}개 (자동 메시지 ${rooms.b || 0}개)`,
        `오늘 먼저 보낸 메시지: ${this.store.sendsSince(since)}건 / 일 1,000건`,
        `이 방 자동 메시지: ${this.store.getRoom(room)?.broadcast ? '켜짐' : '꺼짐'}`,
        `법령 시행일: ${lawInfo}`,
      ].join('\n'));
      return;
    }
    r.text('관리 명령: 관리 디데이 1차 2027-02-20 · 관리 브리핑 켜기/끄기 · 관리 상태');
  }

  // ───────────────────── 먼저 보내는 메시지(스케줄) ─────────────────────
  composeMorning(room, now, { weatherLine = null } = {}) {
    const today = dayKey(now, this.H);
    const y = addDays(today, -1);
    const r = new Reply();
    const lines = [`☀️ ${fmtDayLabel(kstDate(now))} 아침 브리핑`];
    const dd = this.ddayCompact(now);
    if (dd) lines.push(dd);
    if (weatherLine) lines.push(weatherLine);
    const [yf, yt] = dayRange(y, this.H);
    const attN = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND day = ?', room, y).n;
    const yRank = this.studyRanking(room, yf, yt, now, 50);
    const totalMin = yRank.reduce((s, x) => s + x.min, 0);
    if (attN || totalMin) {
      lines.push(`✅ 어제 출석 ${attN}명 · 함께 공부 ${fmtDuration(totalMin)}`);
      if (yRank[0]) lines.push(`🏆 어제 공부왕: ${this.nameOf(r, room, yRank[0].user)} ${fmtDuration(yRank[0].min)}`);
    }
    // 월요일: 지난주 TOP3
    if (this.cfg.schedule.weeklyOnMonday && new Date(Date.parse(today + 'T00:00:00Z')).getUTCDay() === 1) {
      const ws = addDays(today, -7);
      const top = this.studyRanking(room, dayRange(ws, this.H)[0], dayRange(addDays(ws, 6), this.H)[1], now, 3);
      if (top.length) {
        lines.push('', '📈 지난주 공부 TOP 3');
        top.forEach((x, i) => lines.push(`${MEDAL[i]} ${this.nameOf(r, room, x.user)} ${fmtDuration(x.min)}`));
      }
    }
    lines.push('', "출석은 'ㅊㅊ' · 공부는 '시작'/'종료' ✍️");
    r.text(lines.join('\n'));
    const daily = this.laws.dailyArticle(today, this.cfg.quiz.laws);
    if (daily) r.text(`📖 오늘의 조문\n${this.articleExcerpt(daily.key, daily.article.id, 450).replace(/^📜 /, '')}`);
    return r.build();
  }

  composeNight(room, now) {
    const today = dayKey(now, this.H);
    const [from, to] = dayRange(today, this.H);
    const rows = this.studyRanking(room, from, to, now, 10);
    const attN = this.store.get('SELECT COUNT(*) AS n FROM attendance WHERE room = ? AND day = ?', room, today).n;
    if (!rows.length && !attN) return null;
    const r = new Reply();
    const total = this.studyRanking(room, from, to, now, 500).reduce((s, x) => s + x.min, 0);
    const lines = [`🌙 오늘의 공부 랭킹 · ${fmtDayLabel(today)}`, ...this.rankingLines(r, room, rows, (x) => fmtDuration(x.min))];
    lines.push('', `✅ 출석 ${attN}명 · 함께 공부 ${fmtDuration(total)}`, '오늘도 수고 많았어요. 푹 자는 것도 공부예요 😴');
    r.text(lines.join('\n'));
    return r.build();
  }

  /** 정기 퀴즈: 진행 중(미만료) 퀴즈가 있으면 건너뜀 */
  composeQuizPost(room, now) {
    const cur = this.activeQuiz(room, now);
    if (cur && !cur.expired) return null;
    const q = this.createQuiz(room, now);
    if (!q) return null;
    return new Reply().text(`⏰ 정기 퀴즈 시간!\n${this.quizText(q)}`).build();
  }

  /** 만료됐는데 아무도 못 푼 퀴즈를 닫고, 방별 정답 공개 메시지를 반환.
   *  rooms(자동 메시지 허용 방)에 없는 방의 퀴즈는 건드리지 않는다 → 다음 '정답/퀴즈' 때 공개됨 */
  expireQuizzes(now, rooms) {
    const allowed = new Set(rooms);
    const rows = this.store.all('SELECT * FROM quizzes WHERE closed = 0 AND expires_ts <= ?', now).filter((q) => allowed.has(q.room));
    const out = [];
    for (const q of rows) {
      const u = this.store.run('UPDATE quizzes SET closed = 1 WHERE id = ? AND closed = 0', q.id);
      if (u.changes) out.push({ room: q.room, response: new Reply().text(this.revealText(q, `⏰ 퀴즈 #${q.id} 시간 종료! 정답자 없음`)).build() });
    }
    return out;
  }
}

// 설정: 비밀값은 환경변수(.env), 동작 설정은 config.json (없으면 기본값).
import { readFileSync, existsSync } from 'node:fs';

export const DEFAULTS = {
  // 봇 이름(카카오 봇 프로필 이름). "@봇이름 출석" 형태의 멘션 접두어를 떼는 데 쓴다.
  botName: '',
  // 공부일 경계(KST 시). 4 → 새벽 3:59까지는 전날 공부로 친다. 출석도 이 시각에 초기화된다.
  dayStartHour: 4,
  // 시험일은 미정이면 null. 방에서 '관리 디데이 1차 2027-02-20'으로도 설정 가능(설정값이 이 값을 덮어씀).
  exams: [
    { id: '1차', name: '변리사 1차', date: null },
    { id: '2차', name: '변리사 2차', date: null },
  ],
  attendance: {
    rankPoints: [8, 5, 3, 2, 2, 2, 2, 2, 2, 2], // 1등부터의 등수 점수, 이후는 defaultPoints
    defaultPoints: 1,
    randomBonusMax: 4, // 0~N 균등 랜덤 보너스
    streakBonus: { 7: 5, 30: 20, 50: 30, 100: 50, 200: 100, 365: 200 }, // 연속 출석 달성 보너스
    weeklyStreakBonus: 2, // 위 표에 없는 7의 배수 연속일 보너스
  },
  study: {
    maxSessionMin: 720, // 한 번에 기록 가능한 최대 시간(타이머 끄기 잊음 방지)
    pointsPerHour: 1,
    dailyPointCap: 10,
  },
  quiz: {
    // 랜덤 출제 가중치 (key: data/laws/<key>.json)
    laws: { patent: 3, trademark: 2, design: 2, utility: 1, civil: 2, civpro: 1 },
    expireMin: 30,
    points: 3,
    pointsWithHint: 2,
    maxWrongPerUser: 3,
    schedule: ['12:30', '21:00'], // 자동 출제 시각(KST). 빈 배열이면 자동 출제 안 함
  },
  schedule: {
    morning: '07:00', // 아침 브리핑 (D-day·어제 기록·오늘의 조문)
    night: '23:30', // 오늘 공부 랭킹
    weeklyOnMonday: true, // 월요일 아침 브리핑에 지난주 랭킹 포함
  },
  weather: { enabled: true, label: '서울', lat: 37.5665, lon: 126.978 },
  welcomeOnJoin: true, // 새 멤버 입장 시 환영 메시지
  rankingMentions: true, // 닉네임 미등록자를 랭킹에서 @멘션으로 표시(알림이 갈 수 있음)
  cooldownMs: 2500, // 같은 사람의 연속 명령 무시 간격
};

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = typeof v === 'object' && v !== null && !Array.isArray(v) && typeof base[k] === 'object' && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

const list = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

export function loadConfig(env = process.env) {
  const path = env.CONFIG_PATH || 'config.json';
  let file = {};
  if (existsSync(path)) file = JSON.parse(readFileSync(path, 'utf8'));
  const cfg = deepMerge(DEFAULTS, file);
  cfg.env = {
    botToken: env.BOT_TOKEN || '',
    mode: env.MODE || 'gateway', // gateway | webhook
    webhookPort: Number(env.WEBHOOK_PORT || 8080),
    webhookPath: env.WEBHOOK_PATH || '/kakao/webhook',
    webhookHeaderName: (env.WEBHOOK_HEADER_NAME || 'x-bot-secret').toLowerCase(),
    webhookHeaderValue: env.WEBHOOK_HEADER_VALUE || '',
    dbPath: env.DB_PATH || 'data/bot.sqlite',
    backupDir: env.BACKUP_DIR || 'data/backups',
    backupKeep: Number(env.BACKUP_KEEP || 14),
    ownerKeys: list(env.OWNER_KEYS),
    allowedRooms: list(env.ALLOWED_ROOMS),
    kapiBase: env.KAPI_BASE || 'https://kapi.kakao.com',
    gatewayUrl: env.GATEWAY_URL || 'wss://bot-gateway.kakao.com/gateway',
  };
  validate(cfg);
  return cfg;
}

export function validate(cfg) {
  const errs = [];
  if (!(cfg.dayStartHour >= 0 && cfg.dayStartHour <= 12)) errs.push('dayStartHour는 0~12');
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const t of [cfg.schedule.morning, cfg.schedule.night, ...cfg.quiz.schedule]) {
    if (t && !hm.test(t)) errs.push(`시각 형식 오류: ${t} (HH:MM)`);
  }
  for (const e of cfg.exams) if (e.date && !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) errs.push(`시험일 형식 오류: ${e.date}`);
  if (errs.length) throw new Error('config 오류: ' + errs.join('; '));
}

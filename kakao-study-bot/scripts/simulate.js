#!/usr/bin/env node
// 카카오 없이 봇 대화를 재현하는 시뮬레이터 (메모리 DB, 가짜 시계).
//   npm run sim              → 대화형
//   npm run sim < demo.txt   → 스크립트 재생
// 입력 형식:
//   거북킹: ㅊㅊ             (거북킹이 메시지 전송)
//   :time 2026-12-21 08:13  (KST 시각 설정)   :+30m / :+2h / :+1d (시간 이동)
//   :invite 거북킹 / :join 꼬북꼼 / :morning / :night / :quizpost / :tick
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/db.js';
import { LawBook } from '../src/laws.js';
import { Bot } from '../src/bot.js';
import { renderPlain } from '../src/reply.js';
import { KST_OFFSET_MS } from '../src/time.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = loadConfig({ ...process.env, CONFIG_PATH: process.env.CONFIG_PATH || join(root, 'config.json') });
cfg.cooldownMs = 0;
cfg.weather.enabled = false;
let clock = Date.parse('2026-12-21T08:00:00+09:00');
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const store = new Store(':memory:');
const bot = new Bot({ store, cfg, laws: new LawBook(join(root, 'data', 'laws')), now: () => clock, rand });
const ROOM = 'bgk_sim_room';
const key = (name) => `buk_${name}`;
const nameOf = (k) => (k.startsWith('buk_') ? k.slice(4) : k.slice(-4));
const show = (label, resp) => {
  if (!resp) return console.log(`   (${label}: 응답 없음)`);
  console.log(renderPlain(resp, nameOf).split('\n').map((l) => '   │ ' + l).join('\n'));
};
const fmtClock = () => new Date(clock + KST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');

function handle(line) {
  line = line.trim();
  if (!line || line.startsWith('#')) return;
  if (line.startsWith(':')) {
    const [cmd, ...rest] = line.slice(1).split(' ');
    const arg = rest.join(' ');
    if (cmd === 'time') { clock = Date.parse(arg.replace(' ', 'T') + ':00+09:00'); console.log(`⏰ ${fmtClock()} KST`); return; }
    const adv = cmd.match(/^\+(\d+)([mhd])$/);
    if (adv) { clock += +adv[1] * { m: 60e3, h: 3600e3, d: 86400e3 }[adv[2]]; console.log(`⏰ ${fmtClock()} KST`); return; }
    if (cmd === 'invite') return show('입장', bot.handle({ type: 'entrance', room: ROOM, user: key(arg), ts: clock }));
    if (cmd === 'join') return show('입장', bot.handle({ type: 'join', room: ROOM, user: key(arg), ts: clock }));
    if (cmd === 'morning') return show('아침', bot.composeMorning(ROOM, clock));
    if (cmd === 'night') return show('밤', bot.composeNight(ROOM, clock));
    if (cmd === 'quizpost') return show('정기퀴즈', bot.composeQuizPost(ROOM, clock));
    if (cmd === 'tick') { for (const x of bot.expireQuizzes(clock, [ROOM])) show('퀴즈만료', x.response); return; }
    if (cmd === 'quit') process.exit(0);
    console.log('알 수 없는 명령'); return;
  }
  const i = line.indexOf(':');
  if (i < 1) { console.log("형식: 이름: 메시지"); return; }
  const name = line.slice(0, i).trim();
  const text = line.slice(i + 1).trim();
  console.log(`[${fmtClock().slice(11)}] ${name}: ${text}`);
  show('봇', bot.handle({ type: 'message', room: ROOM, user: key(name), text, ts: clock }));
}

const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });
if (process.stdin.isTTY) console.log("시뮬레이터: '이름: 메시지' 입력 (:time, :+30m, :morning, :night, :quit)");
rl.on('line', handle);

#!/usr/bin/env node
// 카카오 봇에 추천 명령어(최대 30개)와 도움말을 등록한다. BOT_TOKEN 필요, 호출 허용 IP에서 실행.
//   npm run register
import { loadConfig } from '../src/config.js';
import { KakaoApi } from '../src/kakao/api.js';
import { HELP } from '../src/messages.js';

const COMMANDS = [
  { buttonName: '출석', description: '오늘 출석 (ㅊㅊ)' },
  { buttonName: '시작', description: '공부 타이머 시작' },
  { buttonName: '종료', description: '공부 타이머 종료·기록' },
  { buttonName: '오늘', description: '내 출석·공부·포인트' },
  { buttonName: '랭킹', description: '오늘 공부 랭킹' },
  { buttonName: '퀴즈', description: '조문 빈칸 퀴즈' },
  { buttonName: '힌트', description: '퀴즈 힌트' },
  { buttonName: '포기', description: '퀴즈 정답 공개' },
  { buttonName: '조문', description: '랜덤 조문 (조문 특허 29)' },
  { buttonName: '디데이', description: '시험까지 남은 날' },
  { buttonName: '도움말', description: '전체 명령어' },
];

const cfg = loadConfig();
const api = new KakaoApi({ token: cfg.env.botToken, base: cfg.env.kapiBase });
try {
  const r = await api.updateCommands(COMMANDS);
  console.log('명령어 등록:', r.utterances.map((u) => `${u.buttonName}→${u.value}`).join(', '));
  await api.updateGuide(HELP.replace('{H}', String(cfg.dayStartHour)));
  console.log('도움말 등록 완료');
} catch (e) {
  console.error('실패:', e.message);
  process.exit(1);
}

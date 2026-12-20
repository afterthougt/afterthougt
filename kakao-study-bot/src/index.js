// 실행 진입점: npm start  (MODE=gateway | webhook)
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { Store } from './db.js';
import { LawBook } from './laws.js';
import { Bot } from './bot.js';
import { App } from './app.js';
import { KakaoApi } from './kakao/api.js';
import { Gateway } from './kakao/gateway.js';
import { createWebhookServer } from './kakao/webhook.js';
import { Scheduler } from './scheduler.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 20;
export function log(level, msg, extra = {}) {
  if ((LEVELS[level] ?? 20) < minLevel) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra });
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function main() {
  const cfg = loadConfig();
  if (!cfg.env.botToken) {
    log('error', 'BOT_TOKEN 환경변수가 없습니다 (.env 참고)');
    process.exit(1);
  }
  const store = new Store(cfg.env.dbPath);
  const laws = new LawBook(join(root, 'data', 'laws'));
  if (!laws.keys().length) log('warn', '법령 데이터가 없습니다. npm run fetch-laws 를 실행하세요.');
  const bot = new Bot({ store, cfg, laws, log });
  const api = new KakaoApi({ token: cfg.env.botToken, base: cfg.env.kapiBase, log });
  const app = new App({ store, bot, api, log });
  const scheduler = new Scheduler({ app, bot, store, cfg, log });

  let gateway = null;
  let server = null;
  const onDispatch = (t, d) => app.onDispatch(t, d);

  if (cfg.env.mode === 'webhook') {
    if (!cfg.env.webhookHeaderValue) log('warn', 'WEBHOOK_HEADER_VALUE 미설정: 아무나 웹훅 URL로 이벤트를 보낼 수 있습니다');
    server = createWebhookServer({
      path: cfg.env.webhookPath,
      headerName: cfg.env.webhookHeaderName,
      headerValue: cfg.env.webhookHeaderValue,
      onDispatch,
      log,
    });
    server.listen(cfg.env.webhookPort, () => log('info', 'webhook listening', { port: cfg.env.webhookPort, path: cfg.env.webhookPath }));
  } else {
    gateway = new Gateway({
      token: cfg.env.botToken,
      url: cfg.env.gatewayUrl,
      onDispatch,
      log,
      session: {
        load: () => store.getMeta('gw_session', { id: null, seq: 0 }),
        save: (s) => store.setMeta('gw_session', { id: s.id, seq: s.seq }),
      },
      onFatal: (code) => {
        log('error', `gateway fatal close ${code} — 토큰(4001)/페이로드(4003)/중복 연결(4004)을 확인하세요. 종료합니다.`);
        shutdown(2);
      },
    });
    gateway.start();
  }
  scheduler.start();
  log('info', 'bot started', { mode: cfg.env.mode, laws: laws.keys(), db: cfg.env.dbPath });

  let closing = false;
  function shutdown(code = 0) {
    if (closing) return;
    closing = true;
    log('info', 'shutting down');
    scheduler.stop();
    gateway?.stop();
    server?.close();
    setTimeout(() => {
      try { store.close(); } catch {}
      process.exit(code);
    }, 500);
  }
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('unhandledRejection', (e) => log('error', 'unhandledRejection', { err: String(e?.stack || e) }));
}

main();

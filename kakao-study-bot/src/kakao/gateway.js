// 카카오톡 봇 게이트웨이(웹소켓) 클라이언트. 문서: developers.kakao.com/docs/ko/bot/gateway
// 흐름: 연결 → HELLO(10) → IDENTIFY(2) 또는 RESUME(6) → READY(3) → HEARTBEAT(1)/ACK(11) 반복 + DISPATCH(0) 수신
// 공개 URL이 필요 없어(아웃바운드 연결만) 가정용 PC·저가 VM에서도 돌릴 수 있다.

import { parseJsonSafe, OP, CLOSE } from './protocol.js';

export class Gateway {
  /**
   * @param {object} o
   * @param {string} o.token 봇 인증 토큰
   * @param {(t:string, d:object)=>Promise<void>|void} o.onDispatch
   * @param {{load:()=>({id:string|null, seq:number}), save:(s)=>void}} [o.session] 재시작 후 RESUME용 세션 저장소
   * @param {(code:number)=>void} [o.onFatal] 인증 실패·중복 연결 등 재시도하면 안 되는 종료
   */
  constructor({ token, url = 'wss://bot-gateway.kakao.com/gateway', onDispatch, session, onFatal = () => {}, log = () => {}, WebSocketImpl = globalThis.WebSocket, helloTimeoutMs = 15_000 }) {
    this.token = token;
    this.url = url;
    this.onDispatch = onDispatch;
    this.sessionStore = session || { load: () => ({ id: null, seq: 0 }), save: () => {} };
    this.session = { id: null, seq: 0, ...this.sessionStore.load() };
    this.onFatal = onFatal;
    this.log = log;
    this.WS = WebSocketImpl;
    this.helloTimeoutMs = helloTimeoutMs;
    this.attempt = 0;
    this.stopped = true;
    this.ws = null;
    this.timers = {};
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    clearTimeout(this.timers.reconnect);
    try { this.ws?.close(1000, 'shutdown'); } catch {}
  }

  clearTimers() {
    clearInterval(this.timers.heartbeat);
    clearTimeout(this.timers.hello);
    this.timers.heartbeat = this.timers.hello = null;
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  connect() {
    this.clearTimers();
    let ws;
    try {
      ws = new this.WS(this.url);
    } catch (e) {
      this.log('warn', 'gateway connect failed', { err: e.message });
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.identifying = false;
    // HELLO가 안 오면 연결을 끊고 재시도
    this.timers.hello = setTimeout(() => {
      this.log('warn', 'gateway HELLO timeout');
      try { ws.close(4000, 'hello timeout'); } catch {}
    }, this.helloTimeoutMs);
    ws.addEventListener('message', (ev) => {
      if (ws !== this.ws) return;
      this.onFrame(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
    });
    ws.addEventListener('close', (ev) => {
      if (ws !== this.ws) return;
      this.onClose(ev.code, ev.reason);
    });
    ws.addEventListener('error', (ev) => {
      this.log('warn', 'gateway socket error', { err: ev?.message || ev?.error?.message || 'error' });
    });
  }

  onFrame(raw) {
    let f;
    try {
      f = parseJsonSafe(raw);
    } catch {
      this.log('warn', 'gateway invalid frame');
      return;
    }
    switch (f.op) {
      case OP.HELLO: {
        clearTimeout(this.timers.hello);
        const interval = Number(f.d?.heartbeat_interval) || 41_250;
        this.startHeartbeat(interval);
        if (this.session.id) {
          this.log('info', 'gateway RESUME', { seq: this.session.seq });
          this.send({ op: OP.RESUME, d: { token: this.token, session_id: this.session.id, seq: this.session.seq } });
        } else {
          this.identifying = true;
          this.send({ op: OP.IDENTIFY, d: { token: this.token } });
        }
        break;
      }
      case OP.READY: {
        this.session.id = f.d?.session_id ?? null;
        if (this.identifying) this.session.seq = 0;
        this.identifying = false;
        this.sessionStore.save(this.session);
        this.attempt = 0;
        this.log('info', 'gateway READY', { bot: f.d?.bot?.id });
        break;
      }
      case OP.HEARTBEAT_ACK:
        this.acked = true;
        break;
      case OP.HEARTBEAT:
        this.send({ op: OP.HEARTBEAT });
        break;
      case OP.DISPATCH: {
        if (Number.isInteger(f.s)) {
          this.session.seq = f.s;
          this.sessionStore.save(this.session);
        }
        this.attempt = 0;
        Promise.resolve()
          .then(() => this.onDispatch(f.t, f.d))
          .catch((e) => this.log('error', 'dispatch handler error', { err: e.message }));
        break;
      }
      default:
        break;
    }
  }

  startHeartbeat(interval) {
    clearInterval(this.timers.heartbeat);
    this.acked = true;
    const every = Math.max(1000, Math.floor(interval * 0.9)); // 문서: interval보다 약간 짧게
    this.timers.heartbeat = setInterval(() => {
      if (!this.acked) {
        // 직전 HEARTBEAT에 ACK가 없으면 죽은 연결로 보고 재연결
        this.log('warn', 'gateway heartbeat ACK missing → reconnect');
        try { this.ws?.close(4000, 'zombie'); } catch {}
        return;
      }
      this.acked = false;
      this.send({ op: OP.HEARTBEAT });
    }, every);
  }

  onClose(code, reason) {
    this.clearTimers();
    this.log('warn', 'gateway closed', { code, reason });
    if (this.stopped) return;
    if ([CLOSE.AUTH_FAILED, CLOSE.INVALID_PAYLOAD, CLOSE.REPLACED].includes(code)) {
      this.stopped = true;
      this.onFatal(code);
      return;
    }
    if (code === CLOSE.SESSION_TIMEOUT) {
      this.session = { id: null, seq: 0 };
      this.sessionStore.save(this.session);
    }
    this.scheduleReconnect(code === CLOSE.SERVER_RESTART);
  }

  scheduleReconnect(immediate = false) {
    if (this.stopped) return;
    const base = immediate && this.attempt === 0 ? 0 : Math.min(30_000, 1000 * 2 ** this.attempt);
    const delay = base + Math.floor(Math.random() * 300);
    this.attempt = Math.min(this.attempt + 1, 10);
    this.log('info', 'gateway reconnect scheduled', { delayMs: delay });
    clearTimeout(this.timers.reconnect);
    this.timers.reconnect = setTimeout(() => this.connect(), delay);
  }
}

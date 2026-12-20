// 전송 계층(게이트웨이/웹훅)과 봇 로직(Bot), 카카오 API를 잇는 접착층.
import { toBotEvent } from './kakao/protocol.js';
import { textReply } from './reply.js';

export class App {
  constructor({ store, bot, api, log = () => {}, now = Date.now }) {
    this.store = store;
    this.bot = bot;
    this.api = api;
    this.log = log;
    this.now = now;
  }

  /** 게이트웨이·웹훅 공통 진입점 */
  async onDispatch(t, d) {
    const evt = toBotEvent(t, d);
    if (!evt) {
      this.log('debug', 'ignored event', { t });
      return;
    }
    // 수신 범위 진단용(LOG_LEVEL=debug). 메시지 본문은 남기지 않고 길이만 기록한다.
    this.log('debug', 'event', { t, room: String(evt.room).slice(-6), len: evt.text?.length ?? 0 });
    const now = this.now();
    // 멱등성: RESUME 재전송·웹훅 재시도로 같은 이벤트가 두 번 와도 한 번만 처리
    if (!this.store.markEvent(evt.id, now)) {
      this.log('debug', 'duplicate event', { id: evt.id });
      return;
    }
    let resp = null;
    try {
      resp = this.bot.handle(evt);
    } catch (e) {
      this.log('error', 'handler error', { t, err: e.stack || e.message });
      resp = textReply('앗, 처리 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.', { allowMentions: false });
    }
    if (!resp || !evt.callbackToken) return;
    try {
      await this.api.callback(evt.callbackToken, resp);
      this.store.logSend(this.now(), 'callback', evt.room, true);
    } catch (e) {
      this.store.logSend(this.now(), 'callback', evt.room, false, String(e.message).slice(0, 300));
      this.log('error', 'callback failed', { err: e.message });
    }
  }

  /** 방에 먼저 보내기. 봇이 없는 방(-880)은 비활성화 */
  async push(kind, room, skillResponse) {
    if (!skillResponse) return false;
    try {
      await this.api.sendMessage(room, skillResponse);
      this.store.logSend(this.now(), 'send_message', room, true);
      return true;
    } catch (e) {
      this.store.logSend(this.now(), 'send_message', room, false, `${kind}: ${String(e.message).slice(0, 300)}`);
      this.log('error', 'send_message failed', { kind, room, err: e.message });
      if (e.code === -880 || e.code === -876) this.store.deactivateRoom(room, this.now());
      return false;
    }
  }
}

// 카카오톡 봇 이벤트(DISPATCH) 파싱·정규화.
// 메시지 id는 Long(예: 558185822630215770)으로 JS Number 안전 범위(2^53-1)를 넘으므로
// JSON.parse 리바이버의 원문(source)으로 문자열 보존한다. (Node 21+ / V8 JSON.parse source text access)

export function parseJsonSafe(raw) {
  return JSON.parse(raw, function (key, value, ctx) {
    if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) && ctx?.source) return ctx.source;
    return value;
  });
}

const tsOf = (s) => {
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
};

/** DISPATCH(t, d) → Bot 이벤트. 모르는 이벤트면 null */
export function toBotEvent(t, d) {
  if (!d || typeof d !== 'object') return null;
  const room = d.botGroupKey;
  const ts = tsOf(d.timestamp);
  const cb = d.callbackToken || null;
  switch (t) {
    case 'MESSAGE_CREATE':
      return {
        type: 'message',
        id: `m:${d.id ?? `${room}:${d.botUserKey}:${d.timestamp}`}`,
        room,
        user: d.botUserKey,
        text: typeof d.content === 'string' ? d.content : '',
        ts,
        isChannel: !!d.isChannelChatroom,
        callbackToken: cb,
      };
    case 'ENTRANCE':
      return { type: 'entrance', id: `e:${room}:${d.inviter?.botUserKey}:${d.timestamp}`, room, user: d.inviter?.botUserKey, ts, callbackToken: cb };
    case 'CHAT_JOIN':
      return { type: 'join', id: `j:${room}:${d.user?.botUserKey}:${d.timestamp}`, room, user: d.user?.botUserKey, ts, callbackToken: cb };
    case 'LEAVE':
      return { type: 'leave', id: `l:${room}:${d.timestamp}`, room, ts, callbackToken: null };
    case 'AD_REWARD':
      return { type: 'ad', id: `a:${room}:${d.viewer?.botUserKey}:${d.timestamp}`, room, user: d.viewer?.botUserKey, ts, callbackToken: cb };
    default:
      return null;
  }
}

export const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, READY: 3, RESUME: 6, HELLO: 10, HEARTBEAT_ACK: 11 };
export const CLOSE = { SERVER_RESTART: 1001, AUTH_FAILED: 4001, INVALID_PAYLOAD: 4003, REPLACED: 4004, SESSION_TIMEOUT: 4009 };

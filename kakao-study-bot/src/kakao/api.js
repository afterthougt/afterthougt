// 카카오톡 봇 REST API 클라이언트 (developers.kakao.com/docs/ko/bot/rest-api)
// 인증: Authorization: KakaoAK ${BOT_TOKEN}. 호출 IP는 앱의 '호출 허용 IP'에 등록돼 있어야 한다.

export class KakaoApiError extends Error {
  constructor(status, body) {
    super(`Kakao API ${status}: ${body?.code ?? ''} ${body?.msg ?? ''} ${body?.extras ? JSON.stringify(body.extras) : ''}`.trim());
    this.status = status;
    this.code = body?.code;
    this.body = body;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class KakaoApi {
  constructor({ token, base = 'https://kapi.kakao.com', fetchImpl = fetch, log = () => {} }) {
    if (!token) throw new Error('BOT_TOKEN이 필요합니다');
    this.token = token;
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.log = log;
  }

  async request(method, path, { body, headers = {}, retries = 2 } = {}) {
    let attempt = 0;
    for (;;) {
      let res;
      try {
        res = await this.fetch(this.base + path, {
          method,
          headers: {
            Authorization: `KakaoAK ${this.token}`,
            ...(body ? { 'Content-Type': 'application/json;charset=UTF-8' } : {}),
            ...headers,
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10_000),
        });
      } catch (e) {
        // 네트워크 오류: 재시도 (콜백은 1회용 토큰이라 이미 성공했을 수도 있음 → -881은 무시 대상)
        if (attempt++ < retries) { await sleep(500 * 2 ** attempt); continue; }
        throw e;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 200) }; }
      if (res.ok) return json;
      const err = new KakaoApiError(res.status, json);
      const retryable = res.status >= 500 || res.status === 429 || err.code === -1;
      if (retryable && attempt++ < retries) { await sleep(500 * 2 ** attempt); continue; }
      throw err;
    }
  }

  /** 사용자 발화에 답장 (콜백 토큰 5분 유효, 1회용) */
  callback(callbackToken, skillResponse) {
    return this.request('POST', '/v1/bot/callback', {
      headers: { 'X-Bot-Callback-Token': callbackToken },
      body: { skillResponse },
    });
  }

  /** 봇이 있는 방에 먼저 보내기 (일 1,000건 쿼터, 광고 금지) */
  sendMessage(botGroupKey, skillResponse) {
    return this.request('POST', '/v1/bot/send_message', { body: { botGroupKey, skillResponse } });
  }

  getCommands() { return this.request('GET', '/v1/bot/commands'); }
  /** @param {{buttonName:string, description?:string|null}[]} utterances 최대 30개 */
  updateCommands(utterances) { return this.request('POST', '/v1/bot/commands/update', { body: { utterances } }); }
  getGuide() { return this.request('GET', '/v1/bot/guide'); }
  updateGuide(contents) { return this.request('POST', '/v1/bot/guide/update', { body: { contents } }); }
}

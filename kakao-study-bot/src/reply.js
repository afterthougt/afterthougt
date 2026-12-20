// 카카오 SkillResponse(v2.0) 빌더. 봇 API 문서 기준:
// - outputs 1~3개, SimpleText 최대 1,000자(500자 초과분은 '전체 보기'로 접힘)
// - 멘션은 SimpleText에서만, 한 응답에 최대 15명, 채널채팅 미지원

export const TEXT_MAX = 1000;
export const MENTION_MAX = 15;

export class Reply {
  constructor({ allowMentions = true } = {}) {
    this.outputs = [];
    this.mentions = {};
    this.count = 0;
    this.allowMentions = allowMentions;
  }

  /** 멘션 토큰을 반환. 멘션 불가(채널채팅/15명 초과)면 fallback 문자열 반환 */
  mention(userKey, fallback = '회원') {
    if (!this.allowMentions || this.count >= MENTION_MAX) return fallback;
    const k = `u${++this.count}`;
    this.mentions[k] = { type: 'botUserKey', id: userKey };
    return `{{#mentions.${k}}}`;
  }

  text(s) {
    if (this.outputs.length >= 3) throw new Error('outputs는 최대 3개');
    let t = String(s);
    if (t.length > TEXT_MAX) t = t.slice(0, TEXT_MAX - 1) + '…';
    this.outputs.push({ simpleText: { text: t } });
    return this;
  }

  empty() { return this.outputs.length === 0; }

  build() {
    if (!this.outputs.length) return null;
    const r = { version: '2.0', template: { outputs: this.outputs } };
    if (this.count) r.extra = { mentions: this.mentions };
    return r;
  }
}

export const textReply = (s, opts) => new Reply(opts).text(s).build();

/** 시뮬레이터/로그용: 멘션 토큰을 @이름으로 치환한 평문 */
export function renderPlain(skillResponse, nameOf = (k) => k.slice(-4)) {
  if (!skillResponse) return '';
  const m = skillResponse.extra?.mentions || {};
  return skillResponse.template.outputs
    .map((o) => (o.simpleText?.text ?? JSON.stringify(o)).replace(/\{\{#mentions\.(\w+)\}\}/g, (_, k) => '@' + nameOf(m[k]?.id || k)))
    .join('\n—\n');
}

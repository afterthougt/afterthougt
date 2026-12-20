import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/db.js';
import { LawBook } from '../src/laws.js';
import { Bot } from '../src/bot.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const laws = new LawBook(join(root, 'data', 'laws'));
export const kst = (s) => Date.parse(s.replace(' ', 'T') + ':00+09:00');

export function makeBot({ at = '2026-12-21 08:00', cfgPatch = {}, env = {} } = {}) {
  const cfg = loadConfig({ CONFIG_PATH: '/nonexistent.json', ...env });
  cfg.cooldownMs = 0;
  cfg.weather.enabled = false;
  Object.assign(cfg, cfgPatch);
  const clock = { t: kst(at) };
  let seed = 1;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const store = new Store(':memory:');
  const bot = new Bot({ store, cfg, laws, now: () => clock.t, rand });
  const say = (user, text, room = 'bgk_r1') => bot.handle({ type: 'message', room, user, text, ts: clock.t });
  const text = (resp) => (resp ? resp.template.outputs.map((o) => o.simpleText.text).join('\n') : null);
  return { bot, store, cfg, clock, say, text, set: (s) => (clock.t = kst(s)), adv: (min) => (clock.t += min * 60000) };
}

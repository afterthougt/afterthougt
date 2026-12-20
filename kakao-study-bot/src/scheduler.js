// 정해진 시각(KST)에 먼저 보내는 메시지와 유지보수 작업.
// - 작업별로 하루 한 번만 실행(job_runs에 먼저 기록 → 크래시 시 중복 발송보다 누락을 택함)
// - 재시작 등으로 늦어도 graceMin 안이면 실행, 그 이후면 건너뜀(오후에 아침 브리핑이 가는 일 방지)

import { readdirSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { kstDate, kstTodayAt } from './time.js';
import { fetchWeatherLine } from './weather.js';

const pad = (n) => String(n).padStart(2, '0');

export class Scheduler {
  constructor({ app, bot, store, cfg, now = Date.now, log = () => {}, weather = fetchWeatherLine, graceMin = 60 }) {
    Object.assign(this, { app, bot, store, cfg, now, log, weather, graceMin });
    this.running = false;
  }

  jobs() {
    const { cfg, bot, store } = this;
    const each = async (kind, compose) => {
      for (const room of store.broadcastRooms()) await this.app.push(kind, room, compose(room));
    };
    const list = [];
    if (cfg.schedule.morning) {
      list.push({
        name: 'morning', at: cfg.schedule.morning,
        run: async (now) => {
          const weatherLine = await this.weather(cfg.weather);
          await each('morning', (room) => bot.composeMorning(room, now, { weatherLine }));
        },
      });
    }
    if (cfg.schedule.night) list.push({ name: 'night', at: cfg.schedule.night, run: (now) => each('night', (room) => bot.composeNight(room, now)) });
    cfg.quiz.schedule.forEach((at, i) => list.push({ name: `quiz${i}`, at, run: (now) => each('quiz', (room) => bot.composeQuizPost(room, now)) }));
    list.push({ name: 'maintenance', at: `${pad(cfg.dayStartHour)}:05`, run: (now) => this.maintenance(now) });
    return list;
  }

  async maintenance(now) {
    const closed = this.bot.closeStale(now);
    this.store.pruneEvents(now - 7 * 86400_000);
    if (closed) this.log('info', 'auto-closed stale study sessions', { closed });
    if (this.store.path !== ':memory:') {
      const dir = this.cfg.env.backupDir;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `bot-${kstDate(now)}.sqlite`);
      try {
        this.store.backupTo(file);
        const files = readdirSync(dir).filter((f) => /^bot-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort();
        for (const f of files.slice(0, Math.max(0, files.length - this.cfg.env.backupKeep))) unlinkSync(join(dir, f));
        this.log('info', 'backup done', { file });
      } catch (e) {
        this.log('error', 'backup failed', { err: e.message });
      }
    }
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.now();
      const day = kstDate(now);
      for (const job of this.jobs()) {
        const due = kstTodayAt(now, job.at);
        if (now < due || now - due > this.graceMin * 60_000) continue;
        if (!this.store.claimJob(job.name, day, now)) continue;
        this.log('info', 'job start', { job: job.name });
        try {
          await job.run(now);
        } catch (e) {
          this.log('error', 'job failed', { job: job.name, err: e.stack || e.message });
        }
      }
      // 시간 끝난 퀴즈 정답 공개(자동 메시지 허용 방만)
      for (const { room, response } of this.bot.expireQuizzes(now, this.store.broadcastRooms())) {
        await this.app.push('quiz_expire', room, response);
      }
    } finally {
      this.running = false;
    }
  }

  start(intervalMs = 20_000) {
    this.timer = setInterval(() => this.tick().catch((e) => this.log('error', 'tick error', { err: e.message })), intervalMs);
    this.tick().catch(() => {});
  }

  stop() { clearInterval(this.timer); }
}

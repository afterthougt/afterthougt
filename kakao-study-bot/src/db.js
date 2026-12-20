// SQLite 저장소 (Node 내장 node:sqlite, 동기 API).
// 프로세스 하나가 이벤트를 순서대로 처리하고 DB 호출이 동기이므로, 한 이벤트의 읽기-쓰기는
// 다른 이벤트와 섞이지 않는다. 그래도 여러 행을 쓰는 작업은 tx()로 묶어 원자성을 보장한다.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MIGRATIONS = [
  // v1
  `
  CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE rooms(
    room TEXT PRIMARY KEY,
    active INTEGER NOT NULL DEFAULT 1,
    broadcast INTEGER NOT NULL DEFAULT 0,
    invited_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE members(
    room TEXT NOT NULL,
    user TEXT NOT NULL,
    nickname TEXT,
    streak INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    last_att_day TEXT,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY(room, user)
  );
  CREATE TABLE attendance(
    room TEXT NOT NULL,
    day TEXT NOT NULL,
    user TEXT NOT NULL,
    rank INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    PRIMARY KEY(room, day, user)
  );
  CREATE UNIQUE INDEX attendance_rank ON attendance(room, day, rank);
  CREATE TABLE points(
    id INTEGER PRIMARY KEY,
    room TEXT NOT NULL,
    user TEXT NOT NULL,
    day TEXT NOT NULL,
    ts INTEGER NOT NULL,
    delta INTEGER NOT NULL,
    reason TEXT NOT NULL,
    ref TEXT
  );
  CREATE INDEX points_room_user ON points(room, user);
  CREATE INDEX points_room_day ON points(room, day);
  CREATE TABLE study_sessions(
    id INTEGER PRIMARY KEY,
    room TEXT NOT NULL,
    user TEXT NOT NULL,
    start_ts INTEGER NOT NULL,
    end_ts INTEGER,
    memo TEXT,
    capped INTEGER NOT NULL DEFAULT 0,
    manual INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX study_one_active ON study_sessions(room, user) WHERE end_ts IS NULL;
  CREATE INDEX study_room_start ON study_sessions(room, start_ts);
  CREATE TABLE quizzes(
    id INTEGER PRIMARY KEY,
    room TEXT NOT NULL,
    kind TEXT NOT NULL,
    law TEXT NOT NULL,
    article TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    created_ts INTEGER NOT NULL,
    expires_ts INTEGER NOT NULL,
    hint_used INTEGER NOT NULL DEFAULT 0,
    solved_by TEXT,
    solved_ts INTEGER,
    closed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX quizzes_room_open ON quizzes(room, closed);
  CREATE TABLE events(id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
  CREATE INDEX events_ts ON events(ts);
  CREATE TABLE job_runs(job TEXT NOT NULL, day TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(job, day));
  CREATE TABLE send_log(
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    room TEXT,
    ok INTEGER NOT NULL,
    error TEXT
  );
  CREATE INDEX send_log_ts ON send_log(ts);
  `,
];

export class Store {
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    this.migrate();
    this._stmts = new Map();
  }

  migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_version(v INTEGER NOT NULL)');
    const row = this.db.prepare('SELECT v FROM schema_version').get();
    let v = row ? row.v : 0;
    if (!row) this.db.prepare('INSERT INTO schema_version(v) VALUES (0)').run();
    while (v < MIGRATIONS.length) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[v]);
        this.db.prepare('UPDATE schema_version SET v = ?').run(v + 1);
      });
      v++;
    }
  }

  stmt(sql) {
    let s = this._stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this._stmts.set(sql, s);
    }
    return s;
  }
  get(sql, ...p) { return this.stmt(sql).get(...p); }
  all(sql, ...p) { return this.stmt(sql).all(...p); }
  run(sql, ...p) { return this.stmt(sql).run(...p); }

  tx(fn) {
    if (this._inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this._inTx = true;
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    } finally {
      this._inTx = false;
    }
  }

  // ── meta ──
  getMeta(key, fallback = null) {
    const r = this.get('SELECT value FROM meta WHERE key = ?', key);
    if (!r) return fallback;
    try { return JSON.parse(r.value); } catch { return fallback; }
  }
  setMeta(key, value) {
    this.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  // ── events (멱등성) ──
  /** 처음 보는 이벤트면 true, 이미 처리했으면 false */
  markEvent(id, ts) {
    const r = this.run('INSERT OR IGNORE INTO events(id, ts) VALUES (?, ?)', id, ts);
    return r.changes > 0;
  }
  pruneEvents(beforeTs) {
    this.run('DELETE FROM events WHERE ts < ?', beforeTs);
    this.run('DELETE FROM send_log WHERE ts < ?', beforeTs - 30 * 86400_000);
  }

  // ── rooms / members ──
  touchRoom(room, now) {
    this.run(
      `INSERT INTO rooms(room, active, broadcast, created_at, updated_at) VALUES (?, 1, 0, ?, ?)
       ON CONFLICT(room) DO UPDATE SET active = 1, updated_at = excluded.updated_at`,
      room, now, now,
    );
  }
  getRoom(room) { return this.get('SELECT * FROM rooms WHERE room = ?', room); }
  setRoomBroadcast(room, on, now) {
    this.run('UPDATE rooms SET broadcast = ?, updated_at = ? WHERE room = ?', on ? 1 : 0, now, room);
  }
  setRoomInvitedBy(room, user, now) {
    this.run('UPDATE rooms SET invited_by = ?, updated_at = ? WHERE room = ?', user, now, room);
  }
  deactivateRoom(room, now) {
    this.run('UPDATE rooms SET active = 0, broadcast = 0, updated_at = ? WHERE room = ?', now, room);
  }
  broadcastRooms() { return this.all('SELECT room FROM rooms WHERE active = 1 AND broadcast = 1').map((r) => r.room); }
  countRooms() { return this.get('SELECT COUNT(*) AS n, SUM(broadcast) AS b FROM rooms WHERE active = 1'); }

  touchMember(room, user, now) {
    this.run(
      `INSERT INTO members(room, user, first_seen, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT(room, user) DO UPDATE SET last_seen = excluded.last_seen`,
      room, user, now, now,
    );
  }
  getMember(room, user) { return this.get('SELECT * FROM members WHERE room = ? AND user = ?', room, user); }
  setNickname(room, user, nickname) {
    this.run('UPDATE members SET nickname = ? WHERE room = ? AND user = ?', nickname, room, user);
  }
  nicknameTaken(room, user, nickname) {
    return !!this.get('SELECT 1 FROM members WHERE room = ? AND nickname = ? AND user <> ?', room, nickname, user);
  }

  // ── points (원장: 잔액은 항상 SUM으로 계산) ──
  addPoints(room, user, day, ts, delta, reason, ref = null) {
    if (!delta) return;
    this.run('INSERT INTO points(room, user, day, ts, delta, reason, ref) VALUES (?, ?, ?, ?, ?, ?, ?)', room, user, day, ts, delta, reason, ref);
  }
  sumPoints(room, user, dayFrom = null, dayTo = null) {
    if (dayFrom) {
      return this.get('SELECT COALESCE(SUM(delta), 0) AS s FROM points WHERE room = ? AND user = ? AND day >= ? AND day <= ?', room, user, dayFrom, dayTo).s;
    }
    return this.get('SELECT COALESCE(SUM(delta), 0) AS s FROM points WHERE room = ? AND user = ?', room, user).s;
  }
  sumPointsReason(room, user, day, reason) {
    return this.get('SELECT COALESCE(SUM(delta), 0) AS s FROM points WHERE room = ? AND user = ? AND day = ? AND reason = ?', room, user, day, reason).s;
  }
  topPoints(room, dayFrom, dayTo, limit = 10) {
    return this.all(
      `SELECT user, SUM(delta) AS total FROM points WHERE room = ? AND day >= ? AND day <= ?
       GROUP BY user HAVING total > 0 ORDER BY total DESC, MIN(ts) ASC LIMIT ?`,
      room, dayFrom, dayTo, limit,
    );
  }

  logSend(ts, kind, room, ok, error = null) {
    this.run('INSERT INTO send_log(ts, kind, room, ok, error) VALUES (?, ?, ?, ?, ?)', ts, kind, room, ok ? 1 : 0, error);
  }
  sendsSince(ts) { return this.get('SELECT COUNT(*) AS n FROM send_log WHERE ts >= ? AND kind = ?', ts, 'send_message').n; }

  // ── jobs ──
  /** 해당 job을 그 날짜에 처음 실행하는 경우에만 true (at-most-once) */
  claimJob(job, day, ts) {
    return this.run('INSERT OR IGNORE INTO job_runs(job, day, ts) VALUES (?, ?, ?)', job, day, ts).changes > 0;
  }

  backupTo(path) {
    this.db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
  }

  close() { this.db.close(); }
}

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { openStore, tx } from '../src/store';
import { syncRoster, roster } from '../src/roster';
import { deliver, summarize, type Summary } from '../src/inbox';
import {
  nudgeSnapshot,
  plan,
  startClocks,
  stateOf,
  type NudgeSnapshot,
} from '../src/nudge';
import { runNudge } from '../src/main';
import { setMode } from '../src/mode';
import type { Pane } from '../src/pane';

const T0 = new Date('2026-11-11T00:00:00.000Z');
const NOW = new Date('2026-11-11T00:05:00.000Z');
const PANES = new Map<string, Pane>([
  ['karo', { id: '%1', label: 'test:karo.0' }],
  ['ashigaru1', { id: '%2', label: 'test:ashigaru1.0' }],
  ['ashigaru2', { id: '%3', label: 'test:ashigaru2.0' }],
]);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seeded(path = ':memory:') {
  const db = openStore({ path });
  tx(db, () => syncRoster(db, [
    { id: 'shogun', role: 'commander', cli: 'claude', model: null },
    { id: 'karo', role: 'commander', cli: 'cursor', model: null },
    { id: 'ashigaru1', role: 'worker', cli: 'codex', model: null },
    { id: 'ashigaru2', role: 'worker', cli: 'claude', model: null },
  ]));
  return db;
}

function mail(db: ReturnType<typeof seeded>, id: string, agent: string, type: string) {
  deliver(db, { id, agent, at: T0.toISOString(), type, sender: 'karo', body: '用件' });
}

/** 最適化前と同じく、一人ずつ正本を読む写し。比較試験だけに残す。 */
function legacySnapshot(db: ReturnType<typeof seeded>): NudgeSnapshot {
  const entries = roster(db);
  const summaries = new Map<string, Summary>();
  const states = new Map();
  const oldestUnread = new Map<string, string>();
  for (const entry of entries) {
    summaries.set(entry.id, summarize(db, entry.id));
    states.set(entry.id, stateOf(db, entry.id));
    const row = db.query('SELECT MIN(created_at) oldest FROM inbox WHERE agent = ? AND read = 0')
      .get(entry.id) as { oldest: string | null };
    if (row.oldest !== null) oldestUnread.set(entry.id, row.oldest);
  }
  return { entries, summaries, states, oldestUnread };
}

/** 最適化前の時計更新。比較試験だけに残す。 */
function legacyMarkSince(db: ReturnType<typeof seeded>, agent: string, now: Date): void {
  const cur = db.query('SELECT since FROM nudge WHERE agent = ?').get(agent) as { since: string | null } | null;
  if (cur?.since) {
    const oldest = db
      .query('SELECT MIN(created_at) t FROM inbox WHERE agent = ? AND read = 0')
      .get(agent) as { t: string | null };
    if (oldest.t && oldest.t > cur.since) {
      db.prepare(
        `UPDATE nudge SET since = ?, last_level = NULL, hold_reason = NULL, hold_at = NULL,
         hold_resend_count = 0, hold_resent_at = NULL WHERE agent = ?`,
      ).run(now.toISOString(), agent);
      return;
    }
  }
  db.prepare(
    `INSERT INTO nudge(agent, since) VALUES (?,?)
     ON CONFLICT(agent) DO UPDATE SET since = COALESCE(nudge.since, excluded.since)`,
  ).run(agent, now.toISOString());
}

describe('nudge の一巡写し', () => {
  test('複数人・busy 再計画・保留を含めても旧来の一人ずつの判じと同じ plan になる', () => {
    const db = seeded();
    tx(db, () => {
      mail(db, 'm1', 'ashigaru1', 'report_received');
      mail(db, 'm2', 'ashigaru1', 'cmd_update');
      mail(db, 'm3', 'ashigaru2', 'task_assigned');
      mail(db, 'm4', 'karo', 'report_received');
      legacyMarkSince(db, 'ashigaru1', T0);
      legacyMarkSince(db, 'ashigaru2', T0);
      legacyMarkSince(db, 'karo', T0);
      db.run("UPDATE nudge SET hold_reason = 'undated-limit', hold_at = ? WHERE agent = 'ashigaru2'", [T0.toISOString()]);
    });
    const busy = new Set(['ashigaru1']);
    const busyReason = new Map([['ashigaru1', '画面が処理中']]);
    const oldPlan = plan(db, NOW, {
      autonomous: false, panes: PANES, busy, busyReason, snapshot: legacySnapshot(db),
    });
    const newPlan = plan(db, NOW, {
      autonomous: false, panes: PANES, busy, busyReason, snapshot: nudgeSnapshot(db),
    });
    expect(newPlan).toEqual(oldPlan);
  });

  test('名簿・全員の未読集計・全員の状態を一本の query で読む', () => {
    const db = seeded();
    mail(db, 'm1', 'ashigaru1', 'cmd_update');
    const original = db.query.bind(db);
    let queries = 0;
    Object.defineProperty(db, 'query', {
      value: (sql: string) => {
        queries++;
        return original(sql);
      },
    });
    const snapshot = nudgeSnapshot(db as Database);
    startClocks(db, NOW, { autonomous: false, snapshot });
    plan(db, NOW, { autonomous: false, panes: PANES, snapshot });
    expect(queries).toBe(1);
    expect(snapshot.summaries.get('ashigaru1')).toEqual(summarizeFromRows(1, 'cmd_update'));
  });

  test('pane 列挙中に ack された相手を、古い未読数で計画しない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-nudge-snapshot-'));
    dirs.push(dir);
    const path = join(dir, 'honden.db');
    const db = seeded(path);
    mail(db, 'm1', 'ashigaru1', 'cmd_update');
    let sent = 0;
    const result = await runNudge(
      path, true, false, undefined, 'core',
      () => {
        db.run("UPDATE inbox SET read = 1 WHERE id = 'm1'");
        return PANES;
      },
      () => false,
      () => null,
      async () => { sent++; return { ok: true }; },
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('未読は無い');
    expect(result.out).not.toContain('ashigaru1 未読1');
    expect(sent).toBe(0);
    db.close();
  });

  test('pane 列挙中に attended へ戻れば、将軍へ合図を撃たない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-nudge-snapshot-'));
    dirs.push(dir);
    const path = join(dir, 'honden.db');
    const db = seeded(path);
    mail(db, 'm1', 'shogun', 'cmd_update');
    setMode(db, 'shogun', 'autonomous', { until: '6h' });
    const panes = new Map(PANES);
    panes.set('shogun', { id: '%0', label: 'test:shogun.0' });
    let sent = 0;
    const result = await runNudge(
      path, false, false, undefined, 'core',
      () => {
        setMode(db, 'shogun', 'attended');
        return panes;
      },
      () => false,
      () => null,
      async () => { sent++; return { ok: true }; },
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('殿が在席ゆえ撃たぬ');
    expect(sent).toBe(0);
    db.close();
  });

  test('busy capture 中に attended へ戻れば、再 plan で将軍へ合図を撃たない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-nudge-snapshot-'));
    dirs.push(dir);
    const path = join(dir, 'honden.db');
    const db = seeded(path);
    mail(db, 'm1', 'shogun', 'cmd_update');
    mail(db, 'm2', 'ashigaru1', 'cmd_update');
    legacyMarkSince(db, 'shogun', T0);
    legacyMarkSince(db, 'ashigaru1', T0);
    setMode(db, 'shogun', 'autonomous', { until: '6h' });
    const panes = new Map(PANES);
    panes.set('shogun', { id: '%0', label: 'test:shogun.0' });
    const sent: string[] = [];
    const result = await runNudge(
      path, false, false, undefined, 'core',
      () => panes,
      (pane) => {
        if (pane.id !== '%2') return false;
        setMode(db, 'shogun', 'attended');
        return true;
      },
      () => null,
      async (p) => { sent.push(p.agent); return { ok: true }; },
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('殿が在席ゆえ撃たぬ');
    expect(sent).not.toContain('shogun');
    db.close();
  });

  test('busy capture 中に保留へ変われば、再 plan は新しい状態を読む', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-nudge-snapshot-'));
    dirs.push(dir);
    const path = join(dir, 'honden.db');
    const db = seeded(path);
    mail(db, 'm1', 'ashigaru1', 'cmd_update');
    legacyMarkSince(db, 'ashigaru1', T0);
    const result = await runNudge(
      path, true, false, undefined, 'core',
      () => PANES,
      () => {
        db.run(
          "UPDATE nudge SET hold_reason = 'unresponsive', hold_at = ? WHERE agent = 'ashigaru1'",
          [NOW.toISOString()],
        );
        return true;
      },
      () => null,
      async () => ({ ok: true }),
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('ashigaru1 未読1');
    expect(result.out).toContain('上役の確認待ち（unresponsive');
    expect(result.out).not.toContain('[--dry-run ゆえ撃たぬ]');
    db.close();
  });
});

function summarizeFromRows(count: number, type: string): Summary {
  return { total: count, byType: [{ type, count }], urgent: true };
}

type ClockSeed = {
  unreadAt: Date;
  state?: {
    since: Date;
    lastLevel?: number;
    holdReason?: 'undated-limit' | 'unresponsive';
    holdAt?: Date;
    holdResendCount?: number;
    holdResentAt?: Date;
  };
};

function clockDb(seed: ClockSeed) {
  const db = seeded();
  deliver(db, {
    id: 'clock-mail',
    agent: 'ashigaru1',
    at: seed.unreadAt.toISOString(),
    type: 'cmd_update',
    sender: 'karo',
    body: '時計の比較',
  });
  if (seed.state) {
    db.prepare(
      `INSERT INTO nudge(
         agent, since, last_at, last_level, last_reset_at, reset_count,
         limited_until, hold_reason, hold_at, hold_resend_count, hold_resent_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'ashigaru1',
      seed.state.since.toISOString(),
      T0.toISOString(),
      seed.state.lastLevel ?? 2,
      T0.toISOString(),
      1,
      null,
      seed.state.holdReason ?? null,
      seed.state.holdAt?.toISOString() ?? null,
      seed.state.holdResendCount ?? 0,
      seed.state.holdResentAt?.toISOString() ?? null,
    );
  }
  return db;
}

function nudgeRow(db: ReturnType<typeof seeded>) {
  return db.query('SELECT * FROM nudge WHERE agent = ?').get('ashigaru1');
}

function expectSnapshotClockToMatchMarkSince(seed: ClockSeed) {
  const oldPath = clockDb(seed);
  const snapshotPath = clockDb(seed);
  legacyMarkSince(oldPath, 'ashigaru1', NOW);
  startClocks(snapshotPath, NOW, {
    autonomous: true,
    snapshot: nudgeSnapshot(snapshotPath),
  });
  expect(nudgeRow(snapshotPath)).toEqual(nudgeRow(oldPath));
}

describe('snapshot の時計更新は旧来の判じと同じ', () => {
  test('since が無ければ同じ刻を始点にする', () => {
    expectSnapshotClockToMatchMarkSince({ unreadAt: T0 });
  });

  test('最古未読が since より新しければ時計を戻す', () => {
    expectSnapshotClockToMatchMarkSince({
      unreadAt: new Date(T0.getTime() + 60_000),
      state: { since: T0 },
    });
  });

  test('最古未読が since と同じか古ければ時計を保つ', () => {
    expectSnapshotClockToMatchMarkSince({
      unreadAt: T0,
      state: { since: new Date(T0.getTime() + 60_000) },
    });
  });

  test('新しい未読の山では保留を消す', () => {
    expectSnapshotClockToMatchMarkSince({
      unreadAt: new Date(T0.getTime() + 60_000),
      state: {
        since: T0,
        holdReason: 'undated-limit',
        holdAt: T0,
        holdResendCount: 2,
        holdResentAt: new Date(T0.getTime() + 30_000),
      },
    });
  });
});

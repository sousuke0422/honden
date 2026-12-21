/**
 * 合図の段の試験。
 *
 * 中心は 4 つ。
 *
 *   1. 将軍へ撃たぬこと（殿の入力を潰す）
 *   2. 段が時刻の差で上がること（現行 CLAUDE.md の 2 分 / 4 分）
 *   3. 文脈を消すのが 5 分に一度までであること
 *   4. 片付いた者の覚えを消すこと（消さぬと次がいきなり段 3 から始まる）
 */

import { expect, test, describe } from 'bun:test';
import { openStore, tx } from '../src/store';
import { syncRoster } from '../src/roster';
import { deliver, summarize, ackFor } from '../src/inbox';
import {
  plan,
  record,
  forget,
  levelFor,
  ATTENDED_SILENT,
  LEVEL_2_AFTER_MS,
  LEVEL_3_AFTER_MS,
  RESET_COOLDOWN_MS,
  REPEAT_MS,
  stateOf,
  FOLLOWUP_KEY,
  GIVE_UP_AFTER_RESETS,
  revive,
  startClocks,
} from '../src/nudge';
import type { Pane } from '../src/pane';
import { setMode, getMode, parseUntil } from '../src/mode';
import { inboxWrite } from '../src/cli';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PANES = new Map<string, Pane>([
  ['shogun', { id: '%0', label: 'shogun:main.0' }],
  ['karo', { id: '%1', label: 'multiagent:agents.0' }],
  ['ashigaru1', { id: '%4', label: 'multiagent:agents.1' }],
  ['ashigaru2', { id: '%5', label: 'multiagent:agents.2' }],
]);

/** 試験の未読時計は、本番と同じ一括更新の口から始める。 */
function startClockForTest(db: ReturnType<typeof openStore>, _agent: string, now: Date): void {
  startClocks(db, now, { autonomous: true });
}

const T0 = new Date('2026-08-26T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

function seeded(cli: Record<string, string> = {}) {
  const db = openStore({ path: ':memory:' });
  tx(db, () => {
    syncRoster(db, [
      { id: 'shogun', role: 'commander', cli: cli['shogun'] ?? 'claude', model: null },
      { id: 'karo', role: 'commander', cli: cli['karo'] ?? 'cursor', model: null },
      { id: 'gunshi', role: 'commander', cli: cli['gunshi'] ?? 'claude', model: null },
      { id: 'ashigaru1', role: 'worker', cli: cli['ashigaru1'] ?? 'claude', model: null },
      { id: 'ashigaru2', role: 'worker', cli: cli['ashigaru2'] ?? 'copilot', model: null },
    ]);
  });
  return db;
}

function unreadFor(db: ReturnType<typeof openStore>, agent: string, n = 1) {
  tx(db, () => {
    for (let i = 0; i < n; i++) {
      deliver(db, {
        id: `m_${agent}_${i}`,
        agent,
        at: T0.toISOString(),
        type: 'report_received',
        sender: 'ashigaru1',
        body: '用件',
      });
    }
  });
}

const find = (ps: ReturnType<typeof plan>, a: string) => ps.find((p) => p.agent === a);

describe('段の数え方', () => {
  test('現行の刻みと同じ（2 分 / 4 分）', () => {
    expect(levelFor(0)).toBe(1);
    expect(levelFor(LEVEL_2_AFTER_MS - 1)).toBe(1);
    expect(levelFor(LEVEL_2_AFTER_MS)).toBe(2);
    expect(levelFor(LEVEL_3_AFTER_MS - 1)).toBe(2);
    expect(levelFor(LEVEL_3_AFTER_MS)).toBe(3);
  });
});

describe('殿が在席かで宛先が変わる', () => {
  const withShogunUnread = () => {
    const db = seeded();
    unreadFor(db, ATTENDED_SILENT);
    startClockForTest(db, ATTENDED_SILENT, T0);
    return db;
  };

  test('在席の間は将軍へ撃たぬ', () => {
    const db = withShogunUnread();
    const p = find(plan(db, T0, { panes: PANES }), ATTENDED_SILENT)!;
    expect(p.send).toBe(false);
    expect(p.reason).toContain('殿が在席');
  });

  test('自律運用では将軍も起こす。これが前提であって例外ではない', () => {
    const db = withShogunUnread();
    setMode(db, 'shogun', 'autonomous', { until: '6h', now: T0 });
    const p = find(plan(db, T0, { panes: PANES }), ATTENDED_SILENT)!;
    expect(p.send).toBe(true);
  });

  test('様態は正本から引く。旗を渡さずとも効く', () => {
    const db = withShogunUnread();
    setMode(db, 'shogun', 'autonomous', { now: T0 });
    // opts に何も渡していない
    expect(find(plan(db, T0, { panes: PANES }), ATTENDED_SILENT)!.send).toBe(true);
  });

  test('期限が切れれば在席へ戻り、また撃たぬ', () => {
    // 戻し忘れの害は、まさにこの守りが防ごうとしているもの
    const db = withShogunUnread();
    setMode(db, 'shogun', 'autonomous', { until: '6h', now: T0 });
    expect(find(plan(db, at(5 * 3_600_000), { panes: PANES }), ATTENDED_SILENT)!.send).toBe(true);
    expect(find(plan(db, at(7 * 3_600_000), { panes: PANES }), ATTENDED_SILENT)!.send).toBe(false);
  });

  test('自律でも他の者への扱いは変わらぬ', () => {
    const db = seeded();
    unreadFor(db, 'karo');
    startClockForTest(db, 'karo', T0);
    setMode(db, 'shogun', 'autonomous', { now: T0 });
    expect(find(plan(db, T0, { panes: PANES }), 'karo')!.send).toBe(true);
  });
});

describe('様態そのもの', () => {
  test('既定は在席。何も決めておらぬなら潰さぬほうを採る', () => {
    const db = seeded();
    expect(getMode(db, T0).mode).toBe('attended');
  });

  test('知らぬ様態は弾く', () => {
    const db = seeded();
    const r = setMode(db, 'shogun', '夜', { now: T0 });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('attended');
  });

  test('期限は時刻でも長さでも書ける', () => {
    // 夜に「朝 8 時まで」と書いたら翌朝を指すこと
    const night = new Date('2026-08-26T23:00:00');
    const d = parseUntil('08:00', night)!;
    expect(d.getTime()).toBeGreaterThan(night.getTime());
    expect(d.getHours()).toBe(8);

    expect(parseUntil('6h', T0)!.getTime()).toBe(T0.getTime() + 6 * 3_600_000);
    expect(parseUntil('30m', T0)!.getTime()).toBe(T0.getTime() + 30 * 60_000);
  });

  test('読めぬ期限と過ぎた期限は弾く', () => {
    const db = seeded();
    expect(setMode(db, 'shogun', 'autonomous', { until: 'あした', now: T0 }).ok).toBe(false);
    expect(setMode(db, 'shogun', 'autonomous', { until: '2020-01-01T00:00:00Z', now: T0 }).ok).toBe(false);
  });

  test('期限なしの自律には断りを添える', () => {
    const db = seeded();
    const r = setMode(db, 'shogun', 'autonomous', { now: T0 });
    expect(r.ok).toBe(true);
    expect(r.message).toContain('戻し忘れる');
  });

  test('様態の切り替えは台帳に残る', () => {
    const db = seeded();
    setMode(db, 'shogun', 'autonomous', { until: '6h', now: T0 });
    const led = db.query("SELECT action, detail FROM ledger WHERE action = 'mode.autonomous'").all() as {
      action: string;
      detail: string;
    }[];
    expect(led.length).toBe(1);
    expect(led[0]!.detail).toContain('until=');
  });
});

describe('撃つ中身', () => {
  test('段 1 は合図の形（inbox_notice）', () => {
    const db = seeded();
    unreadFor(db, 'karo', 2);
    startClockForTest(db, 'karo', T0);
    const p = find(plan(db, T0, { panes: PANES }), 'karo')!;
    expect(p.level).toBe(1);
    expect(p.text).toContain('inbox_notice');
    expect(p.text).toContain('unread=2');
  });

  test('Copilot は段 2 で先に Escape×2 と Ctrl-C', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru2');
    startClockForTest(db, 'ashigaru2', T0);
    const p = find(plan(db, at(LEVEL_2_AFTER_MS), { panes: PANES }), 'ashigaru2')!;
    expect(p.level).toBe(2);
    expect(p.hardRecovery).toBe(true);
  });

  test('Claude は段 2 でも素の合図', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const p = find(plan(db, at(LEVEL_2_AFTER_MS), { panes: PANES }), 'ashigaru1')!;
    expect(p.hardRecovery).toBe(false);
  });

  test('段 3 は CLI ごとの文脈消しの命令', () => {
    const db = seeded({ ashigaru1: 'codex' });
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const p = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES }), 'ashigaru1')!;
    expect(p.level).toBe(3);
    expect(p.text).toBe('/new'); // codex は /clear ではない
  });

  test('段 3 の cursor は /new-chat（/clear は cursor に存在せぬ・旧 watcher 実証）', () => {
    const db = seeded({ ashigaru1: 'cursor' });
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const p = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES }), 'ashigaru1')!;
    expect(p.level).toBe(3);
    expect(p.text).toBe('/new-chat');
  });

  test('段 3 の未知 CLI は /new へ倒す（codex に /clear を撃つと CLI ごと死ぬ）', () => {
    const db = seeded({ ashigaru1: 'mystery-cli' });
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const p = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES }), 'ashigaru1')!;
    expect(p.level).toBe(3);
    expect(p.text).toBe('/new');
  });

  test('busy の者への段 3 は素の合図へ降ろして延期（codex は仕事中の /new を拒む）', () => {
    const db = seeded({ ashigaru1: 'codex' });
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const busy = new Set(['ashigaru1']);
    const p = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES, busy }), 'ashigaru1')!;
    expect(p.level).toBe(2); // 撃つのは素の合図
    expect(p.escalationLevel).toBe(3); // 段の時計は 3 のまま
    expect(p.text).toContain('inbox_notice'); // /new ではない
    expect(p.send).toBe(true); // 黙るのではない
    // reset の刻印が残らぬこと = 手すきの周で文脈消しが届く
    record(db, p, at(LEVEL_3_AFTER_MS));
    const st = stateOf(db, 'ashigaru1');
    expect(st.last_reset_at).toBeNull();
  });

  test('busy が明ければ段 3 の文脈消しがそのまま届く', () => {
    const db = seeded({ ashigaru1: 'codex' });
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const p = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES, busy: new Set() }), 'ashigaru1')!;
    expect(p.level).toBe(3);
    expect(p.text).toBe('/new');
  });
});

describe('うるさくせぬ手当て', () => {
  test('同じ段は間を置いて撃ち直す', () => {
    const db = seeded();
    unreadFor(db, 'karo');
    startClockForTest(db, 'karo', T0);
    const first = find(plan(db, T0, { panes: PANES }), 'karo')!;
    record(db, first, T0);

    const soon = find(plan(db, at(1000), { panes: PANES }), 'karo')!;
    expect(soon.send).toBe(false);
    expect(soon.reason).toContain('撃ち直さぬ');

    const later = find(plan(db, at(REPEAT_MS + 1000), { panes: PANES }), 'karo')!;
    expect(later.send).toBe(true);
  });

  test('段が上がったら間を置かずに撃つ', () => {
    const db = seeded();
    unreadFor(db, 'karo');
    startClockForTest(db, 'karo', T0);
    record(db, find(plan(db, at(LEVEL_2_AFTER_MS - 1000), { panes: PANES }), 'karo')!, at(LEVEL_2_AFTER_MS - 1000));
    // 1 秒後だが段は 1 から 2 へ上がっておる
    const p = find(plan(db, at(LEVEL_2_AFTER_MS), { panes: PANES }), 'karo')!;
    expect(p.level).toBe(2);
    expect(p.send).toBe(true);
  });

  test('文脈消しは 5 分に一度まで。塞がれた間は素の合図へ落ちる', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    const first = find(plan(db, at(LEVEL_3_AFTER_MS), { panes: PANES }), 'ashigaru1')!;
    expect(first.level).toBe(3);
    record(db, first, at(LEVEL_3_AFTER_MS));

    // 冷めておらぬ間
    const blocked = find(plan(db, at(LEVEL_3_AFTER_MS + REPEAT_MS + 1000), { panes: PANES }), 'ashigaru1')!;
    expect(blocked.level).toBe(2);
    // 黙るのではない。撃つ相手は残る
    expect(blocked.send).toBe(true);
    expect(blocked.text).toContain('inbox_notice');

    // 冷めた後
    const again = find(plan(db, at(LEVEL_3_AFTER_MS + RESET_COOLDOWN_MS + 1000), { panes: PANES }), 'ashigaru1')!;
    expect(again.level).toBe(3);
  });
});

describe('覚えの後始末', () => {
  test('片付いた者の覚えを消さぬと、次がいきなり段 3 から始まる', () => {
    const db = seeded();
    unreadFor(db, 'karo');
    startClockForTest(db, 'karo', T0);

    // 10 分後に片付いた
    db.run('DELETE FROM inbox WHERE agent = ?', ['karo']);
    forget(db, ['karo']);

    // さらに後で新しい未読が来る
    unreadFor(db, 'karo');
    const later = at(LEVEL_3_AFTER_MS * 3);
    startClockForTest(db, 'karo', later);
    const p = find(plan(db, later, { panes: PANES }), 'karo')!;
    expect(p.level).toBe(1); // 前の続きではなく、いま始まった扱い
  });

  test('未読が無い者は並ばぬ', () => {
    const db = seeded();
    unreadFor(db, 'karo');
    startClockForTest(db, 'karo', T0);
    const ps = plan(db, T0, { panes: PANES });
    expect(ps.map((p) => p.agent)).toEqual(['karo']);
  });
});

describe('ペインが引けぬとき', () => {
  test('ペインが無ければ撃たぬ。黙らずに理由を出す', () => {
    const db = seeded();
    unreadFor(db, 'gunshi'); // PANES に居らぬ
    startClockForTest(db, 'gunshi', T0);
    const p = find(plan(db, T0, { panes: PANES }), 'gunshi')!;
    expect(p.send).toBe(false);
    expect(p.reason).toContain('ペインが見つからぬ');
  });
});

describe('書き込み側も同じ様態で判ずる', () => {
  const write = (db: ReturnType<typeof openStore>, dbPath: string, from: string, to: string) =>
    inboxWrite(dbPath, { flags: { to, from, type: 'report_received', body: '裁定を仰ぐ' } }, false, {
      insideFormation: true,
      selfId: from,
    });

  test('在席の間、家老から将軍へは書けぬ', () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-mode-'));
    const dbPath = join(dir, 'h.db');
    const db = openStore({ path: dbPath });
    tx(db, () => {
      syncRoster(db, [
        { id: 'shogun', role: 'commander', cli: 'claude', model: null },
        { id: 'karo', role: 'commander', cli: 'cursor', model: null },
      ]);
    });
    const r = write(db, dbPath, 'karo', 'shogun');
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('dashboard');
    expect((db.query('SELECT count(*) c FROM inbox').get() as { c: number }).c).toBe(0);
  });

  test('自律運用なら開く。これが escalation の路になる', () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-mode2-'));
    const dbPath = join(dir, 'h.db');
    const db = openStore({ path: dbPath });
    tx(db, () => {
      syncRoster(db, [
        { id: 'shogun', role: 'commander', cli: 'claude', model: null },
        { id: 'karo', role: 'commander', cli: 'cursor', model: null },
      ]);
    });
    setMode(db, 'shogun', 'autonomous', { until: '6h' });
    const r = write(db, dbPath, 'karo', 'shogun');
    expect(r.code).toBe(0);
  });

  test('他の者から将軍へは平時でも通る（塞いだのは家老の路だけ）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'honden-mode3-'));
    const dbPath = join(dir, 'h.db');
    const db = openStore({ path: dbPath });
    tx(db, () => {
      syncRoster(db, [
        { id: 'shogun', role: 'commander', cli: 'claude', model: null },
        { id: 'gunshi', role: 'commander', cli: 'claude', model: null },
      ]);
    });
    expect(write(db, dbPath, 'gunshi', 'shogun').code).toBe(0);
  });
});

describe('一回きりの明示（--wake-shogun）', () => {
  const withShogunUnread = () => {
    const db = seeded();
    unreadFor(db, ATTENDED_SILENT);
    startClockForTest(db, ATTENDED_SILENT, T0);
    return db;
  };

  test('在席のままでも、明示があれば起こす', () => {
    const db = withShogunUnread();
    const p = find(plan(db, T0, { panes: PANES, wakeShogun: true }), ATTENDED_SILENT)!;
    expect(p.send).toBe(true);
    expect(p.byExplicitWake).toBe(true);
  });

  test('正本の様態は動かさぬ。次に呼べばまた撃たぬ', () => {
    // 様態の切り替えで代用すると、一件のために自律へ移し、
    // そのまま殿が席へ戻られる——戻し忘れが常態化する。
    const db = withShogunUnread();
    plan(db, T0, { panes: PANES, wakeShogun: true });
    expect(getMode(db, T0).mode).toBe('attended');
    expect(find(plan(db, T0, { panes: PANES }), ATTENDED_SILENT)!.send).toBe(false);
  });

  test('台帳には別の名で残る', () => {
    const db = withShogunUnread();
    const p = find(plan(db, T0, { panes: PANES, wakeShogun: true }), ATTENDED_SILENT)!;
    record(db, p, T0, '殿の明示: cmd_710 の裁定を仰げ');
    const led = db.query("SELECT action, detail FROM ledger WHERE action = 'nudge.wake_shogun'").all() as {
      action: string;
      detail: string;
    }[];
    expect(led.length).toBe(1);
    expect(led[0]!.detail).toContain('殿の明示');
  });

  test('自律運用では印がつかぬ。そちらは常道ゆえ', () => {
    const db = withShogunUnread();
    setMode(db, 'shogun', 'autonomous', { until: '6h', now: T0 });
    const p = find(plan(db, T0, { panes: PANES, wakeShogun: true }), ATTENDED_SILENT)!;
    expect(p.send).toBe(true);
    expect(p.byExplicitWake).toBeUndefined();
    record(db, p, T0);
    const led = db.query("SELECT action FROM ledger WHERE action LIKE 'nudge.%'").all() as { action: string }[];
    expect(led.map((l) => l.action)).toEqual(['nudge.L1']);
  });

  test('明示があっても、ほかの門は生きておる', () => {
    const db = seeded();
    unreadFor(db, 'gunshi'); // PANES に居らぬ
    startClockForTest(db, 'gunshi', T0);
    const p = find(plan(db, T0, { panes: PANES, wakeShogun: true }), 'gunshi')!;
    expect(p.send).toBe(false);
    expect(p.reason).toContain('ペインが見つからぬ');
  });
});

describe('様態を切り替えられるのは将軍だけ', () => {
  test('足軽は切り替えられぬ', () => {
    const db = seeded();
    const r = setMode(db, 'ashigaru1', 'autonomous', { until: '6h', now: T0 });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('shogun');
    expect(getMode(db, T0).mode).toBe('attended');
  });

  test('家老も切り替えられぬ', () => {
    const db = seeded();
    expect(setMode(db, 'karo', 'autonomous', { now: T0 }).ok).toBe(false);
  });

  test('名乗り無しでは切り替えられぬ', () => {
    const db = seeded();
    const r = setMode(db, undefined, 'autonomous', { now: T0 });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('名乗り無し');
  });

  test('読むのは誰でもよい', () => {
    const db = seeded();
    setMode(db, 'shogun', 'autonomous', { until: '6h', now: T0 });
    // getMode に名乗りは要らぬ。合図を撃つ側が毎回読むゆえ
    expect(getMode(db, T0).mode).toBe('autonomous');
  });

  test('弾かれた時は台帳にも残らぬ', () => {
    const db = seeded();
    setMode(db, 'ashigaru1', 'autonomous', { now: T0 });
    const led = db.query("SELECT action FROM ledger WHERE action LIKE 'mode.%'").all() as { action: string }[];
    expect(led.length).toBe(0);
  });
});


describe('急ぎの合図と follow-up 確認キー', () => {
  test('cmd_update の未読は plan に urgent が立つ', () => {
    const db = seeded({ ashigaru1: 'codex' });
    tx(db, () => {
      deliver(db, { id: 'u1', agent: 'ashigaru1', at: T0.toISOString(), type: 'cmd_update', sender: 'karo', body: '範囲の増減' });
    });
    const p = find(plan(db, at(1000), { panes: PANES }), 'ashigaru1')!;
    expect(p.urgent).toBe(true);
  });

  test('report_received だけなら urgent は立たぬ', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    const p = find(plan(db, at(1000), { panes: PANES }), 'ashigaru1')!;
    expect(p.urgent).toBe(false);
  });

  test('確認キー表: cursor は Enter 二度目（changelog 2026-08-19 のステアリング）・codex は Tab 仮置き・claude は無し', () => {
    expect(FOLLOWUP_KEY['cursor']).toBe('Enter');
    expect(FOLLOWUP_KEY['codex']).toBe('Tab');
    expect(FOLLOWUP_KEY['claude']).toBeUndefined();
  });
});


describe('諦める段 — 撃ち続けて良いことは無い', () => {
  /** 文脈消しを n 回撃った跡を作る。 */
  const afterResets = (db: ReturnType<typeof openStore>, agent: string, n: number) => {
    for (let i = 0; i < n; i++) {
      const at = at3(i);
      const p = find(plan(db, at, { panes: PANES }), agent)!;
      record(db, p, at);
    }
  };
  /** 文脈消しが撃てる時刻（段 3 かつ冷却明け）。 */
  const at3 = (i: number) => at(LEVEL_3_AFTER_MS + i * (RESET_COOLDOWN_MS + 1000));

  test('三度消させても応えぬなら撃つのをやめる', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    afterResets(db, 'ashigaru1', GIVE_UP_AFTER_RESETS);
    const p = find(plan(db, at3(GIVE_UP_AFTER_RESETS), { panes: PANES }), 'ashigaru1')!;
    expect(p.send).toBe(false);
    expect(p.reason).toContain('撃つのをやめた');
  });

  test('二度までは撃ち続ける（早々に諦めぬ）', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    afterResets(db, 'ashigaru1', GIVE_UP_AFTER_RESETS - 1);
    const p = find(plan(db, at3(GIVE_UP_AFTER_RESETS - 1), { panes: PANES }), 'ashigaru1')!;
    expect(p.send).toBe(true);
  });

  test('未読が片付けば数えは消え、次からまた撃てる', () => {
    const db = seeded();
    unreadFor(db, 'ashigaru1');
    startClockForTest(db, 'ashigaru1', T0);
    afterResets(db, 'ashigaru1', GIVE_UP_AFTER_RESETS);
    expect(find(plan(db, at3(GIVE_UP_AFTER_RESETS), { panes: PANES }), 'ashigaru1')!.send).toBe(false);

    forget(db, ['ashigaru1']); // 片付いた（未読 0 で startClocks が呼ぶ）
    tx(db, () => {
      // 新しい報せが来た（先のものとは別の id）
      deliver(db, {
        id: 'm_after_giveup',
        agent: 'ashigaru1',
        at: T0.toISOString(),
        type: 'report_received',
        sender: 'gunshi',
        body: '次の用件',
      });
    });
    startClockForTest(db, 'ashigaru1', at3(GIVE_UP_AFTER_RESETS));
    const p = find(plan(db, at(1000 + LEVEL_3_AFTER_MS * 10), { panes: PANES }), 'ashigaru1')!;
    expect(p.send).toBe(true);
  });

  /**
   * 実測の詰まり（2026-09-09・足軽6号）と、その解き方。
   *
   * 三度の文脈消しの後、pane は生きたまま止まり、**閉じた司令の古い未読 3 件**を
   * 抱えて見放された。未読が残る限り `forget` は走らず数えは凍り、当人は合図を
   * 受けぬゆえ己では ack を打てぬ。輪が閉じており、正本を手で書き換えるほか無かった。
   */
  describe('閉じた輪と、その切り方', () => {
    const abandoned = () => {
      const db = seeded();
      unreadFor(db, 'ashigaru1', 3); // 閉じた司令の古い未読 3 件（誰も消さぬ）
      startClockForTest(db, 'ashigaru1', T0);
      afterResets(db, 'ashigaru1', GIVE_UP_AFTER_RESETS);
      return db;
    };
    const NOW = at3(GIVE_UP_AFTER_RESETS);

    test('未読が残る限り、自ずとは戻らぬ（詰まりの再現）', () => {
      const db = abandoned();
      // 何周まわしても撃たぬ。時が経っても同じ
      for (const t of [NOW, at3(GIVE_UP_AFTER_RESETS + 5), at3(GIVE_UP_AFTER_RESETS + 50)]) {
        const p = find(plan(db, t, { panes: PANES }), 'ashigaru1')!;
        expect(p.send, `${t.toISOString()} でも撃たぬ`).toBe(false);
        expect(p.reason).toContain('撃つのをやめた');
      }
      // 未読は 3 件のまま。当人は合図を受けぬゆえ己では片付けられぬ
      expect(summarize(db, 'ashigaru1').total).toBe(3);
    });

    test('revive で合図が戻る', () => {
      const db = abandoned();
      const r = tx(db, () =>
        revive(db, { agent: 'ashigaru1', by: 'karo', reason: 'ashigaru1 の pane は生きておるが応えぬ。人の手で確かめた' }),
      );
      expect(r.ok, r.message).toBe(true);
      startClockForTest(db, 'ashigaru1', NOW);
      const p = find(plan(db, at3(GIVE_UP_AFTER_RESETS + 1), { panes: PANES }), 'ashigaru1')!;
      expect(p.send, '見放しが解けて撃てる').toBe(true);
    });

    test('戻した跡が台帳に残る（何度消させたか・なぜ解いたか）', () => {
      const db = abandoned();
      tx(db, () => revive(db, { agent: 'ashigaru1', by: 'karo', reason: 'pane は生きておるが応えぬ。人の手で確かめた' }));
      const row = db
        .query("SELECT actor, target, detail FROM ledger WHERE action = 'nudge.revive'")
        .get() as { actor: string; target: string; detail: string } | null;
      expect(row?.actor).toBe('karo');
      expect(row?.target).toBe('ashigaru1');
      expect(row?.detail).toContain(`reset_count=${GIVE_UP_AFTER_RESETS}`);
      expect(row?.detail).toContain('人の手で確かめた');
    });

    test('理由の無い解きは断る（跡が読めぬ解きを残さぬ）', () => {
      const db = abandoned();
      expect(tx(db, () => revive(db, { agent: 'ashigaru1', by: 'karo' })).ok).toBe(false);
      expect(tx(db, () => revive(db, { agent: 'ashigaru1', by: 'karo', reason: 'テスト' })).ok).toBe(false);
      // 断られた以上、見放しは解けておらぬ
      expect(find(plan(db, NOW, { panes: PANES }), 'ashigaru1')!.send).toBe(false);
    });

    test('足軽は解けぬ——見放した見立てが誰のものでもなくなる', () => {
      const db = abandoned();
      const r = tx(db, () =>
        revive(db, { agent: 'ashigaru1', by: 'ashigaru2', reason: 'pane は生きておるが応えぬ。人の手で確かめた' }),
      );
      expect(r.ok).toBe(false);
      expect(r.message).toContain('家老');
    });

    test('見放されておらぬ相手には効かぬ（空振りの解きを残さぬ）', () => {
      const db = seeded();
      const r = tx(db, () =>
        revive(db, { agent: 'ashigaru1', by: 'karo', reason: 'pane は生きておるが応えぬ。人の手で確かめた' }),
      );
      expect(r.ok).toBe(false);
      expect(r.message).toContain('覚えは無い');
    });

    test('当人が動けぬなら、上役が未読を代わりに片付けて輪を切る', () => {
      const db = abandoned();
      // 片付ける側（inbox ack --agent）
      const a = tx(db, () =>
        ackFor(db, { agent: 'ashigaru1', by: 'karo', reason: 'ashigaru1 は止まっており、閉じた司令の未読が残っておる' }),
      );
      expect(a.ok, a.message).toBe(true);
      expect(a.changed.length).toBe(3);
      expect(summarize(db, 'ashigaru1').total).toBe(0);
      // 未読が 0 になれば、芯は次の周で覚えを落とす（forget の既存経路）
      tx(db, () => startClocks(db, at3(GIVE_UP_AFTER_RESETS + 1)));
      expect(find(plan(db, at3(GIVE_UP_AFTER_RESETS + 2), { panes: PANES }), 'ashigaru1')).toBeUndefined();
    });
  });
});

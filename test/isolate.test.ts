/**
 * 隔離（床）の設定解きと包み。
 *
 * 芯は一つ——**頼んで得られなかったときに、黙って弱い方へ倒れぬこと。**
 * 未実装の段、支えられぬ規則、包めぬ命。いずれも拒んで止まる。
 */
import { describe, expect, test } from 'bun:test';
import { parseIsolation as parseOn, wrapLaunch, requiredTools, dnsWarning, fsArgs, LEVELS, IMPLEMENTED } from '../src/isolate';

/** 囲いの振る舞いは Linux の物ゆえ、土地を Linux に留めて解く（macOS の拒みは下で別に見る）。 */
const parseIsolation = (doc: unknown) => parseOn(doc, 'linux');

const y = (s: string) => Bun.YAML.parse(s);

describe('設定を解く', () => {
  test('isolation が無ければ none — 今の状態（殿の下知 2026-09-02）', () => {
    for (const doc of [y('cli: {default: claude}'), null, undefined, {}]) {
      const r = parseIsolation(doc);
      expect(r).toEqual({ ok: true, cfg: { level: 'none', outbound: false, tcpPorts: [] } });
    }
  });

  test('bwrap + outbound を受ける', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow:\n      - outbound\n'));
    expect(r).toEqual({ ok: true, cfg: { level: 'bwrap', outbound: true, tcpPorts: [] } });
  });

  test('bwrap で allow が空なら、外も無し', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n'));
    expect(r).toEqual({ ok: true, cfg: { level: 'bwrap', outbound: false, tcpPorts: [] } });
  });

  test('**予約語の段は「隔離なし」に落ちず、拒む**', () => {
    for (const lv of ['systemd-run', 'lxc']) {
      const r = parseIsolation(y(`isolation:\n  level: ${lv}\n`));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toContain('予約語');
    }
  });

  test('知らぬ段は拒む', () => {
    const r = parseIsolation(y('isolation:\n  level: chroot\n'));
    expect(r.ok).toBe(false);
  });

  test('default: allow は受けぬ（書き漏らしが全通しになる）', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: allow\n'));
    expect(r.ok).toBe(false);
  });

  test('net.deny の節は受けぬ（既定が deny。許す物だけを並べる）', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    deny: [x]\n'));
    expect(r.ok).toBe(false);
  });

  test('bwrap なのに net が無ければ拒む', () => {
    expect(parseIsolation(y('isolation:\n  level: bwrap\n')).ok).toBe(false);
  });

  test('段の一覧と実装済みの表は矛盾せぬ', () => {
    for (const l of IMPLEMENTED) expect(LEVELS).toContain(l);
  });
});

describe('包む', () => {
  const OUT = { level: 'bwrap', outbound: true, tcpPorts: [] as number[] } as const;
  const IN = { level: 'bwrap', outbound: false, tcpPorts: [] as number[] } as const;

  test('none はそのまま', () => {
    expect(wrapLaunch({ level: 'none', outbound: false, tcpPorts: [] }, 'claude --model x')).toEqual({ ok: true, cmd: 'claude --model x' });
  });

  test('outbound あり: pasta が外を作り、その中で bwrap（順序が肝）', () => {
    const r = wrapLaunch(OUT, 'claude --model x');
    if (!r.ok) throw new Error(r.message);
    expect(r.cmd).toBe(
      "pasta --config-net -T none -U none --quiet -- bwrap --dev-bind / / --die-with-parent -- bash -lc 'claude --model x'",
    );
    // -T none を落とすと母屋の loopback が中から見える（実測 2026-09-01）
    expect(r.cmd).toContain('-T none -U none');
    // bwrap 側で網を切ると pasta の路まで切れる
    expect(r.cmd).not.toContain('--unshare-net');
  });

  test('outbound なし: pasta ごと要らず、bwrap が網を切る', () => {
    const r = wrapLaunch(IN, 'codex --search');
    if (!r.ok) throw new Error(r.message);
    expect(r.cmd).toContain('--unshare-net');
    expect(r.cmd).not.toContain('pasta');
  });

  test('**単引用を含む命も、抜けて正しく包む**（外の shell が解けば元の命が戻る）', () => {
    // 足軽ごとの env の値が単引用で来る（CODEX_HOME='…'）。空白・$・!・単引用そのものを含む形
    const inner = `CODEX_HOME='/tmp/a b$c!d'\\''e' codex --search`;
    for (const cfg of [OUT, IN]) {
      const r = wrapLaunch(cfg, inner);
      if (!r.ok) throw new Error(r.message);
      // bash -lc の引数を、外の shell に解かせて取り出す
      const arg = r.cmd.slice(r.cmd.indexOf('bash -lc ') + 'bash -lc '.length);
      const p = Bun.spawnSync(['bash', '-c', `printf %s ${arg}`]);
      expect(p.stdout.toString()).toBe(inner);
    }
  });

  test('要る道具: outbound あり=pasta+bwrap / なし=bwrap / none=無し', () => {
    expect(requiredTools({ level: 'none', outbound: false, tcpPorts: [] })).toEqual([]);
    expect(requiredTools(IN)).toEqual(['bwrap']);
    expect(requiredTools(OUT).sort()).toEqual(['bwrap', 'pasta']);
  });
});

describe('口の許し（fw 機器の流儀・v2）', () => {
  test('tcp の並びを受ける', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [tcp/443, tcp/80]\n'));
    expect(r).toEqual({ ok: true, cfg: { level: 'bwrap', outbound: false, tcpPorts: [443, 80] } });
  });

  test('**udp は縛れぬと言って拒む**', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [udp/53]\n'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('TCP');
  });

  test('**outbound と tcp の混在は拒む**（広い方が勝って口の意図が消える）', () => {
    const r = parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [outbound, tcp/443]\n'));
    expect(r.ok).toBe(false);
  });

  test('口の範囲の外は拒む', () => {
    expect(parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [tcp/0]\n')).ok).toBe(false);
    expect(parseIsolation(y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [tcp/70000]\n')).ok).toBe(false);
  });

  test('包み: pasta → bwrap → 檻 → CLI の順', () => {
    const r = wrapLaunch({ level: 'bwrap', outbound: false, tcpPorts: [443, 80] }, 'claude', '/x/bin/honden-cage');
    if (!r.ok) throw new Error(r.message);
    expect(r.cmd).toBe(
      "pasta --config-net -T none -U none --quiet -- bwrap --dev-bind / / --die-with-parent -- /x/bin/honden-cage --tcp 443 --tcp 80 -- bash -lc 'claude'",
    );
  });

  test('檻の在り処が無ければ包めぬと言う', () => {
    const r = wrapLaunch({ level: 'bwrap', outbound: false, tcpPorts: [443] }, 'claude');
    expect(r.ok).toBe(false);
  });

  test('口の許しにも pasta が要る（母屋の隔てと NAT）', () => {
    expect(requiredTools({ level: 'bwrap', outbound: false, tcpPorts: [443] }).sort()).toEqual(['bwrap', 'pasta']);
  });
});

describe('名前引きの罠（resolv.conf）', () => {
  test('母屋の loopback だけを向いておれば警める', () => {
    expect(dnsWarning('nameserver 127.0.0.53\n')).toContain('loopback');
    expect(dnsWarning('nameserver ::1\n')).toContain('loopback');
  });
  test('外の宛先が一つでもあれば黙る（WSL の形）', () => {
    expect(dnsWarning('nameserver 172.21.96.1\n')).toBeNull();
    expect(dnsWarning('nameserver 127.0.0.53\nnameserver 8.8.8.8\n')).toBeNull();
  });
  test('nameserver が読めねば黙る（別系の resolver かもしれぬ）', () => {
    expect(dnsWarning('# empty\n')).toBeNull();
  });
});

describe('file の縛り（v3・cmd_2 の実測に基づく）', () => {
  const HOME = '/home/x';
  const world = new Set([
    '/w/repo', '/w/repo/.git/hooks', '/w/repo/.git/config',
    '/home/x/.honden', '/home/x/.claude', '/home/x/.claude.json',
    '/home/x/.codex', '/home/x/.codex/packages',
  ]);
  const ex = (p: string) => world.has(p);
  const CFG: import('../src/isolate').IsolationCfg = { level: 'bwrap', outbound: true, tcpPorts: [], fs: { write: ['/w/repo', '~/.honden'] } };

  test('fs 節を解く。default: deny 以外は拒む・知らぬ鍵も拒む・相対の道も拒む', () => {
    const ok = parseIsolation(y('isolation:\n  level: bwrap\n  net: {default: deny, allow: [outbound]}\n  fs:\n    default: deny\n    write: [/w/repo, "~/.honden"]\n'));
    if (!ok.ok) throw new Error(ok.message);
    expect(ok.cfg.fs).toEqual({ write: ['/w/repo', '~/.honden'] });
    expect(parseIsolation(y('isolation:\n  level: bwrap\n  net: {default: deny}\n  fs: {default: allow}\n')).ok).toBe(false);
    expect(parseIsolation(y('isolation:\n  level: bwrap\n  net: {default: deny}\n  fs: {default: deny, tmp: x}\n')).ok).toBe(false);
    expect(parseIsolation(y('isolation:\n  level: bwrap\n  net: {default: deny}\n  fs: {default: deny, write: [repo]}\n')).ok).toBe(false);
  });

  test('組む順: ro が先、rw が後、tmpfs /tmp と dev/proc/unshare-pid は必ず付く', () => {
    const a = fsArgs({ write: ['/w/repo', '~/.honden'] }, undefined, ex, HOME);
    expect(a.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    expect(a.join(' ')).toContain('--bind /w/repo /w/repo');
    expect(a.join(' ')).toContain('--bind /home/x/.honden /home/x/.honden');
    // tmpfs は rw の前。後だと /tmp 配下の rw 許しが影に覆われる（実機で釣った）
    const j = a.join(' ');
    expect(j).toContain('--tmpfs /tmp');
    expect(j.indexOf('--tmpfs /tmp')).toBeLessThan(j.indexOf('--bind /w/repo'));
    expect(a.join(' ')).toContain('--dev /dev --proc /proc --unshare-pid');
  });

  test('**.git の hooks と config は ro で重なる**（檻の中から pre-commit を仕込ませぬ・実測 罠1）', () => {
    const a = fsArgs({ write: ['/w/repo'] }, undefined, ex, HOME).join(' ');
    expect(a).toContain('--ro-bind /w/repo/.git/hooks /w/repo/.git/hooks');
    expect(a).toContain('--ro-bind /w/repo/.git/config /w/repo/.git/config');
    // rw の bind が先、.git の ro が後（後勝ちで ro が効く）
    expect(a.indexOf('--bind /w/repo /w/repo')).toBeLessThan(a.indexOf('--ro-bind /w/repo/.git/hooks'));
  });

  test('**codex は packages だけ ro**（自己更新の道 #13 を封じ、auth は書ける）', () => {
    const a = fsArgs({ write: [] }, 'codex', ex, HOME).join(' ');
    expect(a).toContain('--bind /home/x/.codex /home/x/.codex');
    expect(a).toContain('--ro-bind /home/x/.codex/packages /home/x/.codex/packages');
  });

  test('claude の書き道が自動で足される。無い道は黙って飛ぶ', () => {
    const a = fsArgs({ write: [] }, 'claude', ex, HOME).join(' ');
    expect(a).toContain('--bind /home/x/.claude ');
    expect(a).toContain('--bind /home/x/.claude.json ');
    const b = fsArgs({ write: ['/no/such'] }, undefined, ex, HOME).join(' ');
    expect(b).not.toContain('/no/such');
  });

  test('包みに fs が乗る。fs 無しは従前どおり --dev-bind / /', () => {
    const r = wrapLaunch(CFG, 'claude', undefined, { cli: 'claude', exists: ex, home: HOME });
    if (!r.ok) throw new Error(r.message);
    expect(r.cmd).toContain('--ro-bind / /');
    expect(r.cmd).not.toContain('--dev-bind / /');
    const v1 = wrapLaunch({ level: 'bwrap', outbound: true, tcpPorts: [] }, 'claude');
    if (!v1.ok) throw new Error(v1.message);
    expect(v1.cmd).toContain('--dev-bind / /');
  });
});

describe('macOS では囲いと檻を拒む', () => {
  const bwrap = y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow:\n      - outbound\n');
  const ports = y('isolation:\n  level: bwrap\n  net:\n    default: deny\n    allow: [tcp/443]\n');

  test('bwrap の段は「隔離なし」に落とさず拒み、外す道を示す', () => {
    const r = parseOn(bwrap, 'darwin');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain('isolation.level: bwrap は macOS では使えぬ（名前空間と pasta が無い）');
    expect(r.message).toContain('isolation を外すか none にされよ');
    expect(r.message).not.toContain('Landlock');
  });

  test('口の許し（tcp/<口>）を書けば、檻が無いことも添える', () => {
    const r = parseOn(ports, 'darwin');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain('口の許し（tcp/<口>）は Linux の Landlock に頼る');
  });

  test('none と、書かぬ時は macOS でも今のまま通る', () => {
    expect(parseOn(y('isolation:\n  level: none\n'), 'darwin')).toEqual({ ok: true, cfg: { level: 'none', outbound: false, tcpPorts: [] } });
    expect(parseOn(y('cli: {default: claude}'), 'darwin').ok).toBe(true);
  });

  test('Linux では同じ設定を受ける（拒みは macOS に限る）', () => {
    expect(parseOn(bwrap, 'linux').ok).toBe(true);
    expect(parseOn(ports, 'linux').ok).toBe(true);
  });
});

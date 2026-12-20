/**
 * 偽れぬ名乗りの試験。
 *
 * 要は「環境変数を書き換えても名乗りが変わらぬ」ことである。
 * ゆえに resolve() へ錨と食い違う TMUX_PANE を渡し、**錨が勝つ**を見る。
 */
import { describe, expect, test } from 'bun:test';
import { anchorFrom, parseParents, chainFrom, parsePanes, realProbe } from '../src/anchor';
import { resolve } from '../src/identity';

/** 親の表から引く贋物。 */
const fakeParents = (tree: Record<number, number>) => (pid: number) => tree[pid] ?? null;

describe('parseParents / chainFrom', () => {
  test('ps の pid と ppid の二欄を読み、前後の空白と空行を飛ばす', () => {
    const t = parseParents('    1     0\n  712     1\n\n 9001   712\n');
    expect([...t.entries()]).toEqual([[1, 0], [712, 1], [9001, 712]]);
  });

  test('数でない行は捨てる（見出しが紛れても桁を読み違えぬ）', () => {
    expect([...parseParents('PID PPID\n10 7\nx y\n').entries()]).toEqual([[10, 7]]);
  });

  test('系譜を辿り、init まで来れば止まる', () => {
    // 10 → 7 → 3 → 1
    expect(chainFrom(10, fakeParents({ 10: 7, 7: 3, 3: 1 }))).toEqual([10, 7, 3]);
  });

  test('輪になっても止まる（自分を親に持つ贋物）', () => {
    expect(chainFrom(5, fakeParents({ 5: 5 }))).toEqual([5]);
  });

  test('表に無い pid でそこまでで返る（写した後に祖先が終わった形）', () => {
    expect(chainFrom(10, fakeParents({ 10: 7 }))).toEqual([10, 7]);
  });

  test('写した後に祖先が終わっても、古い親の pid を pane の初発と照らすだけで誤らぬ', () => {
    // 写しでは 10 → 7 → 3。照らす時には 7 はもう居らぬが、pane の初発は 3 のまま
    const chain = chainFrom(10, fakeParents({ 10: 7, 7: 3, 3: 1 }));
    const anchor = anchorFrom({
      chain: () => chain,
      panes: () => [
        { pid: 3, pane: '%1', agentId: 'ashigaru1' },
        { pid: 50, pane: '%2', agentId: 'karo' },
      ],
    });
    expect(anchor).toEqual({ pane: '%1', agentId: 'ashigaru1' });
  });

  test('実物の ps で、己と親が系譜に入る（Linux と macOS で同じ旗）', () => {
    const chain = realProbe().chain();
    expect(chain[0]).toBe(process.pid);
    expect(chain).toContain(process.ppid);
  });
});

describe('parsePanes', () => {
  test('tmux の三欄を読み、@agent_id が空の pane も落とさぬ', () => {
    const rows = parsePanes(['2183328 %51 ashigaru1', '2555877 %0 shogun', '999 %9', '', '  '].join('\n'));
    expect(rows).toEqual([
      { pid: 2183328, pane: '%51', agentId: 'ashigaru1' },
      { pid: 2555877, pane: '%0', agentId: 'shogun' },
      { pid: 999, pane: '%9', agentId: '' },
    ]);
  });
});

describe('anchorFrom', () => {
  const panes = () => [
    { pid: 100, pane: '%0', agentId: 'shogun' },
    { pid: 200, pane: '%51', agentId: 'ashigaru1' },
    { pid: 300, pane: '%9', agentId: '' },
  ];

  test('系譜の先に pane があれば、その pane が我が家', () => {
    expect(anchorFrom({ chain: () => [500, 400, 200, 99], panes })).toEqual({ pane: '%51', agentId: 'ashigaru1' });
  });

  test('一番近い先祖を採る（入れ子でも手前が勝つ）', () => {
    expect(anchorFrom({ chain: () => [500, 200, 100], panes })?.agentId).toBe('ashigaru1');
  });

  test('当たらねば null（布陣の外か、系譜を切った者）', () => {
    expect(anchorFrom({ chain: () => [1, 2, 3], panes })).toBeNull();
  });

  test('tmux が居らねば null', () => {
    expect(anchorFrom({ chain: () => [100], panes: () => [] })).toBeNull();
  });

  test('@agent_id の無い pane は agentId 無しで返る（布陣内だが持ち場でない）', () => {
    expect(anchorFrom({ chain: () => [300], panes })).toEqual({ pane: '%9', agentId: undefined });
  });
});

describe('resolve — 錨は環境変数に勝つ', () => {
  const anchored = (agentId?: string) => () => ({ pane: '%51', agentId });
  const never = () => {
    throw new Error('錨がある時に pane を引いてはならぬ');
  };

  test('TMUX_PANE を空にしても布陣外を騙れぬ（critical の塞ぎ）', () => {
    const id = resolve({ tmuxPane: '', agentIdEnv: 'shogun', lookup: never, anchor: anchored('ashigaru1') });
    expect(id.insideFormation).toBe(true);
    expect(id.anchored).toBe(true);
    expect(id.id).toBe('ashigaru1'); // env の「shogun」は通らぬ
  });

  test('他人の pane を指しても、系譜が勝ち、断りが出る', () => {
    const id = resolve({ tmuxPane: '%0', agentIdEnv: undefined, lookup: never, anchor: anchored('ashigaru1') });
    expect(id.id).toBe('ashigaru1');
    expect(id.conflict).toContain('%0');
    expect(id.conflict).toContain('系譜');
  });

  test('錨と TMUX_PANE が合えば断りは出ぬ', () => {
    const id = resolve({ tmuxPane: '%51', agentIdEnv: undefined, lookup: never, anchor: anchored('ashigaru1') });
    expect(id.conflict).toBeUndefined();
  });

  test('錨の pane に @agent_id が無ければ、env へ落ちぬ', () => {
    const id = resolve({ tmuxPane: '', agentIdEnv: 'karo', lookup: never, anchor: anchored(undefined) });
    expect(id.id).toBeUndefined();
    expect(id.source).toBe('none');
    expect(id.anchored).toBe(true);
  });

  test('錨が取れねば従前どおり（陽性対照: 塞ぎが効いておるのは錨のある時だけ）', () => {
    const id = resolve({ tmuxPane: '', agentIdEnv: 'shogun', lookup: never, anchor: () => null });
    expect(id.insideFormation).toBe(false);
    expect(id.anchored).toBeUndefined();
    expect(id.id).toBe('shogun'); // 錨が無ければ env を採る——ゆえに bot は錨を要求する
  });
});

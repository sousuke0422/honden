/**
 * 偽れぬ名乗り — 親子の系譜から自分の pane を割り出す。
 *
 * ## なぜ要るか
 *
 * `TMUX_PANE` は環境変数であり、**子は自分の環境を自由にできる**。
 * ゆえに二つの騙りが通っておった（敵対レビュー 2026-08-29・実証済み）:
 *
 *   TMUX_PANE= honden-bot ...          → 「布陣の外」を騙る
 *   TMUX_PANE=%0 honden-bot ...        → 家老の pane を騙る
 *
 * src/identity.ts は「引けなかった時に env へ落ちる」筋を既に塞いでいたが、
 * **TMUX_PANE そのものが偽物**という筋が残っていた。名乗りの根が env に
 * ある限り、この種は尽きぬ。
 *
 * ## 何を根にするか
 *
 * 系譜（親子）である。tmux は各 pane の初発のプロセス（pane_pid）を知る。
 * 我が身から親を辿り、そのいずれかが pane_pid に当たれば、その pane が我が家。
 * **系譜は kernel の持ち物で、環境変数では書き換えられぬ。**
 *
 * 逃げ道は二重フォークで系譜を切ることだが、それは init へ里子に出す所作で
 * あって「うっかり」では起こらぬ。そして切れた者は錨を失う——**錨無しを
 * 拒む側（bot）では、逃げても得るものが無い**。
 *
 * ## 限界（正直に）
 *
 * 全エージェントが同じ OS ユーザで走る限り、これは**堀であって城壁ではない**。
 * app.pem は同じユーザが読めるゆえ、その気になれば錠前ごと迂回して自ら
 * JWT を鋳られる。真の境は uid 分離か仲介デーモンを要する。
 * ここが止めるのは「注入された足軽が honden-bot を呼ぶ」筋である。
 */

import { ownSessions } from './pane';
export interface PaneRow {
  pid: number;
  pane: string;
  agentId: string;
}

export interface Anchor {
  pane: string;
  agentId?: string;
}

export interface AncestryProbe {
  /** 我が身から親へ辿った pid の列（自身を含む・上から順）。 */
  chain: () => number[];
  /** tmux が知る pane の一覧。 */
  panes: () => PaneRow[];
}

/**
 * 系譜と pane 一覧を突き合わせ、我が pane を割り出す。
 * 見つからねば null——**布陣の外か、系譜を切った者**。どちらかは判じられぬ。
 */
export function anchorFrom(p: AncestryProbe): Anchor | null {
  const rows = p.panes();
  if (rows.length === 0) return null;
  const byPid = new Map<number, PaneRow>();
  for (const r of rows) byPid.set(r.pid, r);
  for (const pid of p.chain()) {
    const hit = byPid.get(pid);
    if (hit) return { pane: hit.pane, agentId: hit.agentId.trim() || undefined };
  }
  return null;
}

/**
 * `ps -axo pid=,ppid=` の出力を親の表（pid → ppid）にする。
 *
 * 系譜は `/proc/<pid>/stat` から一段ずつ読んでおったが、`/proc` は Linux にしか無い。
 * `ps` のこの旗は Linux（procps）でも macOS（BSD の ps）でも同じに通るゆえ、両方とも
 * この道に揃える。`=` で見出しを消し、欄は pid と ppid の二つだけにする（comm を
 * 載せぬゆえ、名の中の空白や括弧で桁がずれる筋も無い）。
 */
export function parseParents(text: string): Map<number, number> {
  const parents = new Map<number, number>();
  for (const line of text.split('\n')) {
    const [a, b] = line.trim().split(/\s+/);
    const pid = Number(a);
    const ppid = Number(b);
    if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) && ppid >= 0) parents.set(pid, ppid);
  }
  return parents;
}

/**
 * 系譜を辿る。輪や深すぎる木で止まらぬよう上限を置く。
 *
 * `parentOf` は親を引く。表（`parseParents`）は撃った一時の写しゆえ、写した後に
 * 祖先が終わっても、表は古い親を指したまま辿る。名乗りはその pid を pane の初発の
 * pid と照らすだけで、照らす相手（pane_pid）は pane が生きる間は変わらぬ。
 * 古い祖先の pid が、写しと照らしの間に**別の pane の初発の pid として使い回される**
 * 時だけ誤るが、それは `/proc` を一段ずつ読んでおった時も同じ類の窓である。
 */
export function chainFrom(pid: number, parentOf: (pid: number) => number | null, max = 24): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  let cur: number | null = pid;
  while (cur !== null && cur > 1 && out.length < max && !seen.has(cur)) {
    out.push(cur);
    seen.add(cur);
    cur = parentOf(cur);
  }
  return out;
}

/** 実物の親の表。`ps` が撃てねば空（＝錨無し）。 */
function psParents(): Map<number, number> {
  const p = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=']);
  if (!p.success) return new Map();
  return parseParents(new TextDecoder().decode(p.stdout));
}

/** `tmux list-panes -a` の出力を読む。形は `<pid> <pane> <agent_id>`。 */
export function parsePanes(text: string): PaneRow[] {
  const rows: PaneRow[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    const parts = t.split(/\s+/);
    const pid = Number(parts[0]);
    if (!Number.isInteger(pid) || parts.length < 2) continue;
    rows.push({ pid, pane: parts[1]!, agentId: parts[2] ?? '' });
  }
  return rows;
}

/** 実物の探り。tmux が居らねば空を返す（＝錨無し）。 */
export function realProbe(): AncestryProbe {
  return {
    chain: () => {
      const parents = psParents();
      return chainFrom(process.pid, (p) => parents.get(p) ?? null);
    },
    panes: () => {
      // **印（@honden）の付いた陣だけを見る。** `-a` は他人の陣まで拾い、
      // 並走中の旧環境の pane が honden の役職として通った——旧陣の将軍
      // pane から打つと、系譜が「honden の shogun」と判じた（実測 2026-09-02）。
      // 印がどこにも無ければ従前どおり `-a`（手で立てた陣を締め出さぬ）。
      const own = ownSessions();
      const argsets =
        own.length > 0
          ? own.map((s) => ['list-panes', '-s', '-t', s, '-F', '#{pane_pid} #{pane_id} #{@agent_id}'])
          : [['list-panes', '-a', '-F', '#{pane_pid} #{pane_id} #{@agent_id}']];
      const rows: PaneRow[] = [];
      for (const args of argsets) {
        const p = Bun.spawnSync(['tmux', ...args]);
        if (!p.success) continue;
        rows.push(...parsePanes(new TextDecoder().decode(p.stdout)));
      }
      return rows;
    },
  };
}

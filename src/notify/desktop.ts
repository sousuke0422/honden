/**
 * 卓上へ報せる（Windows の対話式通知）。
 *
 * # 借り物を使わぬ
 *
 * BurntToast のような module は入れぬ。素の COM（`Windows.UI.Notifications`）で
 * 足りることを実測した（2026-08-30）——module を入れれば D011 の伺いが要り、
 * 機が変わるたびに据え直しになる。
 *
 * # ボタンの行き先は http
 *
 * 独自の protocol（`honden:`）でボタンを受けるには registry の登録が要る。
 * だが**配信の窓が既に立っておる**ゆえ、`http://127.0.0.1:8788` を指せば
 * 既定の browser が開くだけで済む。登録も COM server も要らぬ。
 *
 * # 符号化して渡す。ファイルにも BOM にも頼らぬ
 *
 * PowerShell 5.1 は BOM の無い `.ps1` を**既定の符号系**（この機では Shift-JIS）で
 * 読む。WSL から書いた UTF-8 の日本語は化ける——最初の試し撃ちで実際に化けた。
 * `-EncodedCommand`（UTF-16LE の base64）なら、ファイルを置かず符号系にも
 * 依らぬ。中身が無傷で届くことを文字符号で確かめてある。
 *
 * # macOS は osascript。**題と本文は argv で渡し、AppleScript の字には埋めぬ**
 *
 * 通知の中身は配下が書いた文である。AppleScript の文字列へ差し込むと、`"` や `\` や
 * 改行で字面が切れ、`do shell script` などの命が走りうる（escape を誤れば注入になる）。
 * ゆえに script は**固定の三行**とし、題と本文は `on run argv` の引数で受ける。
 * 引数は文字列の値として届くだけで、script の字としては読まれぬ。
 */
import type { Notice, Sink } from '../notify';

/** 通知を借りる名。既存の AppUserModelID を借りれば登録が要らぬ。 */
const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

/** XML へ差し込む字を殺す。**通知の中身は配下が書いた文である。** */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 報せから通知の XML を組む。純関数ゆえ試験できる。 */
export function toastXml(n: Notice): string {
  const action = n.url
    ? `<action content="戦況を見る" activationType="protocol" arguments="${esc(n.url)}" />`
    : '';
  return (
    '<toast scenario="reminder">' +
    '<visual><binding template="ToastGeneric">' +
    `<text>${esc(n.title)}</text>` +
    `<text>${esc(n.body)}</text>` +
    '</binding></visual>' +
    `<actions>${action}<action content="後で" activationType="system" arguments="dismiss" /></actions>` +
    '</toast>'
  );
}

/** 撃つための PowerShell を組む。 */
export function script(n: Notice): string {
  // ここへ差し込むのは XML だけで、既に escape 済み。PowerShell の
  // here-string（@"…"@）は展開を行うが、`$` を含む字は escape で潰れておる。
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime] > $null',
    '$doc = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$doc.LoadXml(@'\n${toastXml(n)}\n'@)`,
    '$t = New-Object Windows.UI.Notifications.ToastNotification $doc',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}').Show($t)`,
  ].join('\n');
}

/** UTF-16LE の base64。PowerShell の `-EncodedCommand` が食う形。 */
export function encode(ps: string): string {
  return Buffer.from(ps, 'utf16le').toString('base64');
}

/**
 * osascript に渡す固定の script。**ここへは通知の中身を一字も入れぬ。**
 * `argv` の 1 番目は番兵（下の注）、2 番目が題、3 番目が本文。
 */
export const OSASCRIPT_LINES = [
  'on run argv',
  'display notification (item 3 of argv) with title (item 2 of argv)',
  'end run',
] as const;

/** osascript の引数。純関数ゆえ試験できる。 */
export function osascriptArgs(n: Notice): string[] {
  // 押した先は、macOS の通知には押せるボタンが無いので、本文の末尾に添える。
  const body = n.url ? `${n.body}\n${n.url}` : n.body;
  return [
    'osascript',
    ...OSASCRIPT_LINES.flatMap((line) => ['-e', line]),
    // **番兵。** script の後ろの最初の字を、必ず旗でない物にする。題が `-` で始まっても、
    // osascript の旗として読まれず、そのまま argv の値になる。
    'honden',
    n.title,
    body,
  ];
}

export interface Runner {
  (args: string[]): { ok: boolean; detail?: string };
}

const realRun: Runner = (args) => {
  try {
    const p = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
    if (p.success) return { ok: true };
    return { ok: false, detail: new TextDecoder().decode(p.stderr).slice(0, 200) };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
};

/**
 * 卓上の送り口。
 *
 * macOS では osascript の `display notification`。それ以外（WSL を含む）は PowerShell で、
 * 振る舞いは変えておらぬ。
 *
 * Windows が居らぬ機（真の Linux 等）では `powershell.exe` が無く、
 * **黙って成功と言わぬ**——落ちたと言う。届かなんだ報せを届いたことにすれば、
 * 見張りが嘘をつく。
 */
export function desktopSink(run: Runner = realRun, platform: string = process.platform): Sink {
  return {
    name: 'desktop',
    send: (n) =>
      platform === 'darwin'
        ? run(osascriptArgs(n))
        : run(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script(n))]),
  };
}

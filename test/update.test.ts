/**
 * 更新の試験。
 *
 * ここは**外から来た実行可能な物を置く**層である。判断を一つ誤れば、
 * 検めを通らぬ物が `bin/` に座る。ゆえに釘は「置かぬ」側へ厚く打つ。
 */
import { describe, expect, test } from 'bun:test';
import { VERSION, REPO, parseVersion, isNewer, compareVersions, isPrerelease } from '../src/version';
import {
  BINARIES, SUMS, platformOf, assetName, parseSums, planFor, decide, tagFrom, verify,
  releaseApiUrl, assetUrl, releasesListUrl, resolveRelease, newestPublished, prereleaseNotice,
  NO_RELEASE_MESSAGE, type ApiAnswer,
} from '../src/update';

describe('版の比べ', () => {
  test('数の並びへ解ける（v は付いても付かなくても）', () => {
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
  });

  test('仮の版の札を**捨てずに**持つ', () => {
    // 捨てておった。ゆえに 0.1.0-rc.1 と 0.1.0 が同じ版に見えた（殿のご指摘）
    expect(parseVersion('v0.1.0-rc.1')!.pre).toEqual(['rc', 1]);
    expect(parseVersion('1.0.0-alpha')!.pre).toEqual(['alpha']);
    expect(parseVersion('1.0.0-0.3.7')!.pre).toEqual([0, 3, 7]);
  });

  test('build（+ の後）は比べに与らぬ', () => {
    expect(compareVersions('1.0.0+abc', '1.0.0+xyz')).toBe(0);
    expect(compareVersions('1.0.0-rc.1+a', '1.0.0-rc.1')).toBe(0);
  });

  test('形が違えば解かぬ（部分一致で読まぬ）', () => {
    for (const s of ['', 'latest', 'v1.2', 'v1.2.3.4', 'main', 'v1.2.3-', '1.2.3-rc..1', 'v1.2.3 rc'])
      expect(parseVersion(s)).toBeNull();
  });

  test('頭の 0 は認めぬ（読み方が二通りある物を推さぬ）', () => {
    expect(parseVersion('01.2.3')).toBeNull();
    expect(parseVersion('1.0.0-rc.01')).toBeNull();
  });

  test('段ごとに比べる（10 > 9 を字で誤らぬ）', () => {
    expect(isNewer('v0.10.0', 'v0.9.0')).toBe(true);
    expect(isNewer('v1.0.0', 'v0.99.99')).toBe(true);
    expect(isNewer('v0.1.1', 'v0.1.0')).toBe(true);
  });

  test('同じなら新しくない', () => {
    expect(isNewer('v1.2.3', '1.2.3')).toBe(false);
  });

  test('**解けぬ版は新しくないと見る**（壊れた札一つで全員降ろさぬ）', () => {
    expect(isNewer('latest', '0.1.0')).toBe(false);
    expect(isNewer('v9.9.9', 'こわれた')).toBe(false);
  });

  test('**解けぬ物は「等しい」に化けぬ**（compare は null を返す）', () => {
    expect(compareVersions('latest', '1.0.0')).toBeNull();
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});

describe('仮の版（rc / beta / alpha）— SemVer 2.0.0 の順序', () => {
  test('**仮の版は、同じ数の正式版より低い**', () => {
    expect(isNewer('1.0.0', '1.0.0-rc.1')).toBe(true);
    expect(isNewer('1.0.0-rc.1', '1.0.0')).toBe(false);
    // これが直った所である——rc を使う者に正式版が出たと告げられる
    expect(isNewer('0.1.0', '0.1.0-rc.1')).toBe(true);
  });

  test('仮の版どうしも順が付く', () => {
    expect(isNewer('0.1.0-rc.2', '0.1.0-rc.1')).toBe(true);
    expect(isNewer('1.0.0-beta', '1.0.0-alpha')).toBe(true);
  });

  test('**数の札は数として比べる**（beta.11 > beta.2）', () => {
    // 字で比べると "11" < "2" となり、11 が古いことになる
    expect(isNewer('1.0.0-beta.11', '1.0.0-beta.2')).toBe(true);
  });

  test('数の札は字の札より低い（1.0.0-1 < 1.0.0-alpha）', () => {
    expect(isNewer('1.0.0-alpha', '1.0.0-1')).toBe(true);
  });

  test('札が多いほうが上（alpha < alpha.1）', () => {
    expect(isNewer('1.0.0-alpha.1', '1.0.0-alpha')).toBe(true);
  });

  test('SemVer が示す並びを、端から端まで通す', () => {
    const chain = [
      '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta',
      '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0',
    ];
    for (let i = 1; i < chain.length; i++) {
      expect(isNewer(chain[i]!, chain[i - 1]!)).toBe(true);
      expect(isNewer(chain[i - 1]!, chain[i]!)).toBe(false);
    }
  });

  test('仮の版かを見分けられる', () => {
    expect(isPrerelease('1.0.0-rc.1')).toBe(true);
    expect(isPrerelease('1.0.0')).toBe(false);
    expect(isPrerelease('こわれた')).toBe(false);
  });
});

describe('decide — 降りるべきか', () => {
  test('新しい札があれば降りる', () => {
    expect(decide('v99.0.0')).toEqual({ kind: 'update', tag: 'v99.0.0' });
  });

  test('同じなら何もせぬ', () => {
    expect(decide(`v${VERSION}`).kind).toBe('current');
  });

  test('**己のほうが新しければ被せぬ**（手元で建てて先へ進んでおる時）', () => {
    expect(decide('v0.0.1')).toEqual({ kind: 'ahead', latest: 'v0.0.1' });
  });

  test('札が取れなんだら、分からぬと言う（黙って現状維持にせぬ）', () => {
    expect(decide(null).kind).toBe('unknown');
  });
});

describe('tagFrom', () => {
  test('拾う', () => {
    expect(tagFrom({ tag_name: 'v1.0.0' })).toBe('v1.0.0');
  });
  test('形が違えば null', () => {
    for (const j of [null, {}, { tag_name: '' }, { tag_name: 42 }, '文字列']) expect(tagFrom(j)).toBeNull();
  });
});

describe('土地', () => {
  test('配っておる土地', () => {
    expect(platformOf({ platform: 'linux', arch: 'x64' })).toEqual({ os: 'linux', arch: 'x64' });
    expect(platformOf({ platform: 'linux', arch: 'arm64' })).toEqual({ os: 'linux', arch: 'arm64' });
  });

  test('**macOS は配っておらぬ**（芯は inotify 一本ゆえ建たぬ）', () => {
    // 「配っておらぬ」と言うほうが、404 を掴ませるより親切である
    expect(platformOf({ platform: 'darwin', arch: 'arm64' })).toBeNull();
  });

  test('**知らぬ土地には当て推量で渡さぬ**', () => {
    expect(platformOf({ platform: 'win32', arch: 'x64' })).toBeNull();
    expect(platformOf({ platform: 'linux', arch: 'ia32' })).toBeNull();
  });

  test('配り物の名', () => {
    expect(assetName('honden-watch', { os: 'linux', arch: 'arm64' })).toBe('honden-watch-linux-arm64');
  });
});

describe('取りに行く先 — 出所を固定する', () => {
  test('出し物の口も配り物の口も REPO の下だけ', () => {
    expect(releaseApiUrl()).toBe(`https://api.github.com/repos/${REPO}/releases/latest`);
    expect(assetUrl('v1.0.0', 'honden-linux-x64')).toBe(
      `https://github.com/${REPO}/releases/download/v1.0.0/honden-linux-x64`,
    );
  });

  test('札や名に妙な字があっても道を跨がせぬ', () => {
    const u = assetUrl('../../evil', 'a/b');
    expect(u).not.toContain('../');
    expect(u.startsWith(`https://github.com/${REPO}/releases/download/`)).toBe(true);
  });
});

describe('planFor — 四つとも取る', () => {
  test('binary は五つ、数の紙も一枚', () => {
    const p = planFor('v1.0.0', { os: 'linux', arch: 'x64' });
    expect(p.items.map((i) => i.name)).toEqual([...BINARIES]);
    expect(p.items[0]!.asset).toBe('honden-linux-x64');
    expect(p.sumsUrl).toContain(SUMS);
    expect(p.current).toBe(VERSION);
  });
});

describe('parseSums', () => {
  const good = `abc${'0'.repeat(61)}  honden-linux-x64\n${'f'.repeat(64)}  honden-watch-linux-x64\n`;

  test('読める', () => {
    const r = parseSums(good);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sums.get('honden-linux-x64')).toBe(`abc${'0'.repeat(61)}`);
  });

  test('空行と注記は飛ばす', () => {
    const r = parseSums(`# 覚え\n\n${good}`);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sums.size).toBe(2);
  });

  test('`*` 付き（binary 扱い）も読む', () => {
    const r = parseSums(`${'a'.repeat(64)}  *honden-linux-x64\n`);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sums.has('honden-linux-x64')).toBe(true);
  });

  test('**形が違う行は黙って捨てぬ**（捨てれば「無い」理由が辿れぬ）', () => {
    const r = parseSums(`${'a'.repeat(64)}  ok\nこれは数ではない\n`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('2 行目');
  });

  test('空なら落第（無い物を通さぬ）', () => {
    expect(parseSums('').ok).toBe(false);
    expect(parseSums('\n# 注記だけ\n').ok).toBe(false);
  });
});

describe('verify — 一つでも違えば一つも置かぬ', () => {
  const sums = new Map([['honden-linux-x64', 'a'.repeat(64)], ['honden-watch-linux-x64', 'b'.repeat(64)]]);

  test('揃って合えば通る', () => {
    expect(verify([{ asset: 'honden-linux-x64', sha256: 'A'.repeat(64) }], sums).ok).toBe(true); // 大小は問わぬ
  });

  test('数が違えば止める', () => {
    const r = verify([{ asset: 'honden-linux-x64', sha256: 'c'.repeat(64) }], sums);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('数が違う');
  });

  test('**紙に載っておらぬ物は通さぬ**（載せ忘れを「無検査で通す」にせぬ）', () => {
    const r = verify([{ asset: 'honden-parse-linux-x64', sha256: 'a'.repeat(64) }], sums);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('載っておらぬ');
  });

  test('駄目な物が二つあれば二つとも言う（一つ直して次で躓かぬ）', () => {
    const r = verify(
      [{ asset: 'honden-linux-x64', sha256: 'c'.repeat(64) }, { asset: 'よそ者', sha256: 'd'.repeat(64) }],
      sums,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain('honden-linux-x64');
      expect(r.message).toContain('よそ者');
    }
  });
});

describe('降ろす版の引き方（resolveRelease）', () => {
  /** 贋の API。URL ごとの応えを返し、引いた URL を控える */
  function fakeApi(answers: { latest: ApiAnswer; list?: ApiAnswer }) {
    const calls: string[] = [];
    const get = async (url: string): Promise<ApiAnswer> => {
      calls.push(url);
      if (url === releaseApiUrl()) return answers.latest;
      if (url === releasesListUrl()) return answers.list ?? { status: 404, json: null };
      throw new Error(`知らぬ口へ行った: ${url}`);
    };
    return { get, calls };
  }
  const rel = (tag: string, o: { draft?: boolean; prerelease?: boolean } = {}) => ({
    tag_name: tag,
    draft: o.draft ?? false,
    prerelease: o.prerelease ?? false,
  });

  test('latest が在れば、それを採る（一覧は引かぬ・仮の版ではない）', async () => {
    const api = fakeApi({ latest: { status: 200, json: rel('v1.2.3') } });
    expect(await resolveRelease(api.get)).toEqual({ kind: 'found', tag: 'v1.2.3', prerelease: false });
    expect(api.calls).toEqual([releaseApiUrl()]);
  });

  test('latest が 404 で、一覧に rc だけ在れば、最新の rc を採る（仮の版と分かる）', async () => {
    const api = fakeApi({
      latest: { status: 404, json: null },
      list: { status: 200, json: [rel('v0.1.0-rc.5', { prerelease: true }), rel('v0.1.0-rc.4', { prerelease: true })] },
    });
    expect(await resolveRelease(api.get)).toEqual({ kind: 'found', tag: 'v0.1.0-rc.5', prerelease: true });
    expect(api.calls).toEqual([releaseApiUrl(), releasesListUrl()]);
  });

  test('一覧では draft を飛ばして、その次を採る', async () => {
    const api = fakeApi({
      latest: { status: 404, json: null },
      list: { status: 200, json: [rel('v0.1.0-rc.6', { draft: true, prerelease: true }), rel('v0.1.0-rc.5', { prerelease: true })] },
    });
    expect(await resolveRelease(api.get)).toEqual({ kind: 'found', tag: 'v0.1.0-rc.5', prerelease: true });
  });

  test('一覧が空なら「出し物が無い」', async () => {
    const api = fakeApi({ latest: { status: 404, json: null }, list: { status: 200, json: [] } });
    expect(await resolveRelease(api.get)).toEqual({ kind: 'none', message: NO_RELEASE_MESSAGE });
  });

  test('一覧が draft だけでも「出し物が無い」', async () => {
    const api = fakeApi({
      latest: { status: 404, json: null },
      list: { status: 200, json: [rel('v0.1.0-rc.6', { draft: true, prerelease: true })] },
    });
    expect((await resolveRelease(api.get)).kind).toBe('none');
  });

  test('**403 は「無い」ではなく「断られた」**（回数の制限の恐れ。一覧へは進まぬ）', async () => {
    const api = fakeApi({ latest: { status: 403, json: null } });
    const r = await resolveRelease(api.get);
    expect(r.kind).toBe('unreachable');
    if (r.kind === 'unreachable') {
      expect(r.message).toContain('断られた');
      expect(r.message).toContain('回数の制限');
      expect(r.message).toContain('HTTP 403');
      expect(r.message).not.toContain(NO_RELEASE_MESSAGE);
    }
    expect(api.calls).toEqual([releaseApiUrl()]);
  });

  test('429・5xx・通信の失敗も「届かなんだ／断られた」', async () => {
    for (const latest of [{ status: 429, json: null }, { status: 503, json: null }, { error: 'ECONNREFUSED' }] as ApiAnswer[]) {
      const r = await resolveRelease(fakeApi({ latest }).get);
      expect(r.kind).toBe('unreachable');
    }
  });

  test('一覧が 403 でも「無い」と言わず「断られた」', async () => {
    const r = await resolveRelease(fakeApi({ latest: { status: 404, json: null }, list: { status: 403, json: null } }).get);
    expect(r.kind).toBe('unreachable');
  });

  test('latest が 200 でも札が読めねば、一覧へ進む', async () => {
    const api = fakeApi({
      latest: { status: 200, json: {} },
      list: { status: 200, json: [rel('v0.1.0-rc.5', { prerelease: true })] },
    });
    expect(await resolveRelease(api.get)).toEqual({ kind: 'found', tag: 'v0.1.0-rc.5', prerelease: true });
  });

  test('一覧の先頭を採る（版の大小では選ばぬ。GitHub は新しい順）', () => {
    expect(newestPublished([rel('v0.1.0-rc.2'), rel('v0.1.0-rc.9')])).toEqual({ tag: 'v0.1.0-rc.2', prerelease: false });
    expect(newestPublished({})).toBeNull();
    expect(newestPublished([{ draft: false }])).toBeNull();
  });

  test('一覧の口は repo の下の releases だけ・仮の版の知らせは札を含む', () => {
    expect(releasesListUrl()).toBe(`https://api.github.com/repos/${REPO}/releases?per_page=30`);
    expect(prereleaseNotice('v0.1.0-rc.5')).toContain('v0.1.0-rc.5');
  });
});

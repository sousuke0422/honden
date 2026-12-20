/**
 * `honden update` が仮の版（prerelease）を降ろす時の**知らせの出る順**。
 *
 * 知らせは「降ろす前に」出ねばならぬ。置いた後の出力にしか出ぬなら、署名で断られた道・
 * 降ろせなんだ道では、何も知らされぬまま終わる。ここでは本物の CLI を子として走らせ、
 * `fetch` だけを差し替えて（--preload）、**出る順**を見る。
 *
 * 差し替えた fetch は、呼ばれるたびに標準エラーへ `FETCH <url>` と書く。知らせも
 * 標準エラーへ出るゆえ、一本の流れの中で先後が決まる。
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BINARIES, SUMS, platformOf, planFor, releaseApiUrl, releasesListUrl } from '../src/update';

const REPO = join(import.meta.dir, '..');
const TAG = 'v99.0.0-rc.1';
const NOTICE = '仮の版（prerelease）を降ろす';

let work: string | undefined;
let preload: string;

/**
 * 配り物の在る土地。macOS（darwin）の配り物はまだ無い（配り物の組を土地ごとにする段で足す）ゆえ、
 * その土地ではこの試験を撃たぬ。
 */
const PLAT = platformOf({ platform: process.platform, arch: process.arch });

beforeAll(() => {
  if (!PLAT) return;
  work = mkdtempSync(join(tmpdir(), 'honden-update-notice-'));
  const plan = planFor(TAG, PLAT);
  const sums = plan.items.map((i) => `${new Bun.CryptoHasher('sha256').update(`中身 ${i.asset}`).digest('hex')}  ${i.asset}`).join('\n') + '\n';
  preload = join(work, 'fake-fetch.ts');
  writeFileSync(
    preload,
    `
const LATEST = ${JSON.stringify(releaseApiUrl())};
const LIST = ${JSON.stringify(releasesListUrl())};
const SUMS_URL = ${JSON.stringify(plan.sumsUrl)};
const SUMS_BODY = ${JSON.stringify(sums)};
const ASSETS = new Set(${JSON.stringify(plan.items.map((i) => i.url))});
globalThis.fetch = (async (input: any) => {
  const url = String(input);
  process.stderr.write('FETCH ' + url + '\\n');
  if (url === LATEST) return new Response('{}', { status: 404 });
  if (url === LIST) return Response.json([{ tag_name: ${JSON.stringify(TAG)}, draft: false, prerelease: true }]);
  if (process.env.FAKE_FAIL_SUMS === '1' && url === SUMS_URL) return new Response('', { status: 500 });
  if (url === SUMS_URL) return new Response(SUMS_BODY);
  if (ASSETS.has(url)) return new Response('中身 ' + url.slice(url.lastIndexOf('/') + 1));
  return new Response('', { status: 404 });
}) as any;
`,
  );
});

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}) {
  const root = mkdtempSync(join(work!, 'root-'));
  mkdirSync(join(root, 'bin'));
  const p = Bun.spawnSync(['bun', '--preload', preload, join(REPO, 'src/main.ts'), 'update', ...args], {
    cwd: REPO,
    env: { ...process.env, HONDEN_ROOT: root, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: p.exitCode,
    out: new TextDecoder().decode(p.stdout),
    err: new TextDecoder().decode(p.stderr),
    root,
  };
}

const firstDownload = (err: string) => err.indexOf(`FETCH ${planFor(TAG, platformOf({ platform: process.platform, arch: process.arch })!).sumsUrl}`);

describe.skipIf(!PLAT)('honden update — 仮の版の知らせは、降ろす前に出る', () => {
  test('--yes: 知らせは数の紙を取りに行く前に標準エラーへ出て、最後の出力には残らぬ', () => {
    const r = run(['--yes', '--insecure-skip-signature']);
    expect(r.code).toBe(0);
    const at = r.err.indexOf(NOTICE);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(firstDownload(r.err)).toBeGreaterThan(at);
    expect(r.out).not.toContain(NOTICE);
    expect(r.out).toContain(`${TAG} を置いた`);
    expect(readdirSync(join(r.root, 'bin')).sort()).toEqual([...BINARIES].sort());
  });

  test('--yes: 署名で断られる道でも、知らせは先に出ておる（何も降ろさぬ）', () => {
    const r = run(['--yes'], { HONDEN_COSIGN: 'cosign-が-無い-道具' });
    expect(r.code).not.toBe(0);
    const at = r.err.indexOf(NOTICE);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(r.err.indexOf('cosign')).toBeGreaterThan(at);
    expect(firstDownload(r.err)).toBe(-1);
    expect(existsSync(join(r.root, 'bin', 'honden'))).toBe(false);
  });

  test('--yes: 降ろせなんだ道でも、知らせは先に出ておる', () => {
    const r = run(['--yes', '--insecure-skip-signature'], { FAKE_FAIL_SUMS: '1' });
    expect(r.code).not.toBe(0);
    const at = r.err.indexOf(NOTICE);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(firstDownload(r.err)).toBeGreaterThan(at);
    expect(r.err).toContain('降ろせなんだ');
    expect(existsSync(join(r.root, 'bin', 'honden'))).toBe(false);
  });

  test('--yes 無し: 確かめの問いと一緒に標準出力へ出て、問いの前にある（何も降ろさぬ）', () => {
    const r = run([]);
    expect(r.code).toBe(0);
    const at = r.out.indexOf(NOTICE);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(r.out.indexOf('取り替えるなら --yes')).toBeGreaterThan(at);
    expect(firstDownload(r.err)).toBe(-1);
    expect(readdirSync(join(r.root, 'bin'))).toEqual([]);
  });

  test('--check: 一覧の前に知らせが出る（何も降ろさぬ）', () => {
    const r = run(['--check']);
    expect(r.code).toBe(0);
    const at = r.out.indexOf(NOTICE);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(r.out.indexOf(`${TAG} が出ておる`)).toBeGreaterThan(at);
    expect(firstDownload(r.err)).toBe(-1);
  });
});

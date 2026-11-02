import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startServer, stopServer } from '../server.mjs';

const root = mkdtempSync(join(tmpdir(), 'nolane-jacket-'));
const jackets = join(root, 'Jackets');
let base;

before(async () => {
  mkdirSync(join(root, 'Charts'));
  base = `http://127.0.0.1:${await startServer(0, { resources: root, backups: join(root, 'backups') })}/api/jacket`;
});

after(async () => {
  await stopServer();
  rmSync(root, { recursive: true, force: true });
});

const put = (name, ext, body) => fetch(`${base}?name=${encodeURIComponent(name)}&ext=${ext}`, { method: 'PUT', body });

test('ジャケットは音声と同じ名前で置き、読み出せる', async () => {
  assert.equal((await fetch(`${base}?name=Song`)).status, 404);
  assert.equal((await put('Song', '.png', 'first')).status, 200);
  assert.ok(existsSync(join(jackets, 'Song.png')));
  const res = await fetch(`${base}?name=Song`);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(await res.text(), 'first');
});

test('同じ拡張子で置き換えると .meta を残し、別の拡張子なら古い画像と .meta を消す', async () => {
  await put('Swap', '.png', 'old');
  writeFileSync(join(jackets, 'Swap.png.meta'), 'guid');
  await put('Swap', '.png', 'new');
  assert.ok(existsSync(join(jackets, 'Swap.png.meta')));
  assert.equal(await (await fetch(`${base}?name=Swap`)).text(), 'new');

  await put('Swap', '.JPG', 'jpeg');
  assert.ok(!existsSync(join(jackets, 'Swap.png')));
  assert.ok(!existsSync(join(jackets, 'Swap.png.meta')));
  assert.equal(await (await fetch(`${base}?name=Swap`)).text(), 'jpeg');
});

test('外すと画像と .meta を消す。画像がなくても失敗しない', async () => {
  await put('Gone', '.png', 'x');
  writeFileSync(join(jackets, 'Gone.png.meta'), 'guid');
  assert.equal((await fetch(`${base}?name=Gone`, { method: 'DELETE' })).status, 200);
  assert.ok(!existsSync(join(jackets, 'Gone.png')));
  assert.ok(!existsSync(join(jackets, 'Gone.png.meta')));
  assert.equal((await fetch(`${base}?name=Gone`, { method: 'DELETE' })).status, 200);
});

test('画像以外の拡張子、空のファイル、パスを含む名前は断る', async () => {
  assert.equal((await put('Bad', '.gif', 'x')).status, 400);
  assert.equal((await put('Bad', '.png', '')).status, 400);
  assert.ok(!existsSync(join(jackets, 'Bad.png')));
  assert.equal((await put('../Bad', '.png', 'x')).status, 400);
  assert.equal((await fetch(`${base}?name=${encodeURIComponent('../Bad')}`, { method: 'DELETE' })).status, 400);
});

test('置き換えに失敗しても今の画像は残る', async () => {
  await put('Keep', '.png', 'kept');
  assert.equal((await put('Keep', '.jpg', '')).status, 400);
  assert.equal(await (await fetch(`${base}?name=Keep`)).text(), 'kept');
});

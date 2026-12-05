import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { backupsFor, findResources, resourcesIn } from '../project-paths.mjs';

const root = mkdtempSync(join(tmpdir(), 'nolane-paths-'));
after(() => rmSync(root, { recursive: true, force: true }));

const project = join(root, 'Game');
const resources = join(project, 'Assets', 'Resources');
const exeDir = join(project, 'ChartEditor', 'dist', 'win-unpacked');
const elsewhere = join(root, 'elsewhere');
mkdirSync(join(resources, 'Charts'), { recursive: true });
mkdirSync(exeDir, { recursive: true });
mkdirSync(elsewhere);

test('選んだフォルダがプロジェクト / Assets / Resources のどれでも Resources を見つける', () => {
  assert.equal(resourcesIn(project), resources);
  assert.equal(resourcesIn(join(project, 'Assets')), resources);
  assert.equal(resourcesIn(resources), resources);
  assert.equal(resourcesIn(elsewhere), null);
});

test('実行ファイルの場所から親へたどってプロジェクトを見つける', () => {
  assert.equal(findResources([exeDir]), resources);
  assert.equal(findResources([elsewhere, exeDir]), resources);
  assert.equal(findResources([elsewhere]), null);
});

test('バックアップはプロジェクトの ChartEditor に置き、なければ代わりの場所に置く', () => {
  assert.equal(backupsFor(resources, 'other'), 'other');
  writeFileSync(join(project, 'ChartEditor', 'server.mjs'), '');
  assert.equal(backupsFor(resources, 'other'), join(project, 'ChartEditor', 'backups'));
});

test('リリースしたゲームでは、エディタの場所から親へたどってゲームの Songs を見つける', () => {
  const game = join(root, 'Release');
  const songs = join(game, 'Songs');
  const editorDir = join(game, 'ChartEditor');
  mkdirSync(join(songs, 'Charts'), { recursive: true });
  mkdirSync(editorDir, { recursive: true });
  assert.equal(findResources([editorDir]), songs);
  assert.equal(resourcesIn(game), songs);
  assert.equal(resourcesIn(songs), songs);
  assert.equal(backupsFor(songs, 'other'), 'other');
});

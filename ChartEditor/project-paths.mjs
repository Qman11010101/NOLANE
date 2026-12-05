// デスクトップアプリが読み書きするフォルダの探し方。Electron に頼らない部分。

import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const hasCharts = (resources) => isDir(join(resources, 'Charts'));

// 譜面・音声・ジャケットのフォルダ（以下 Resources と呼ぶ）は2通り:
// - Unity プロジェクトの Assets/Resources
// - リリースしたゲームの Songs（NOLANE.exe の隣。ゲームは起動時にここから読む）

// 利用者が選んだフォルダ（Unity プロジェクト / Assets / Resources / ゲームのフォルダ / Songs のどれでもよい）から Resources を見つける
export function resourcesIn(folder) {
  const found = [join(folder, 'Assets', 'Resources'), join(folder, 'Resources'), join(folder, 'Songs'), folder].find(hasCharts);
  return found ? resolve(found) : null;
}

// starts のそれぞれから親へたどり、最初に見つかった Unity プロジェクトの Assets/Resources かゲームの Songs を返す
export function findResources(starts) {
  for (const start of starts) {
    let dir = resolve(start);
    for (;;) {
      const resources = [join(dir, 'Assets', 'Resources'), join(dir, 'Songs')].find(hasCharts);
      if (resources) return resources;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

// バックアップの置き場所。プロジェクトに ChartEditor があればそこ、なければ fallback
export function backupsFor(resources, fallback) {
  const editor = join(resources, '..', '..', 'ChartEditor');
  return existsSync(join(editor, 'server.mjs')) ? join(editor, 'backups') : fallback;
}

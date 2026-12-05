// NOLANE 譜面エディタのデスクトップアプリ本体（Electron のメインプロセス）。
// server.mjs を同じプロセスで動かし、public/ の画面を自分のウィンドウに出す。
//   electron . [--resources <Assets/Resources のパス>]

import { app, BrowserWindow, dialog, Menu } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { backupsFor, findResources, resourcesIn } from './project-paths.mjs';
import { setFolders, startServer } from './server.mjs';

// ブラウザで動かす server.mjs の既定（5174）とぶつからない番号。
// 番号が変わると画面の記憶（最後に開いた譜面）が引き継がれないので、いつもはこの番号を使う
const PreferredPort = 5175;

let win = null;
let address = null;

const settingsPath = () => join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    return JSON.parse(readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function saveSettings(changes) {
  try {
    writeFileSync(settingsPath(), JSON.stringify({ ...loadSettings(), ...changes }, null, 2));
  } catch (err) {
    console.error(`設定を保存できません: ${err.message}`);
  }
}

const foldersFor = (resources) => ({ resources, backups: backupsFor(resources, join(app.getPath('userData'), 'backups')) });

// フォルダを選んでもらう。Resources が見つからなければ選び直すか尋ね、やめたら null
async function pickResources(message) {
  for (;;) {
    const { canceled, filePaths } = await dialog.showOpenDialog(win ?? undefined, {
      title: 'NOLANE のフォルダを選ぶ',
      message,
      properties: ['openDirectory'],
    });
    if (canceled) return null;
    const resources = resourcesIn(filePaths[0]);
    if (resources) return resources;
    const { response } = await dialog.showMessageBox(win ?? undefined, {
      type: 'warning',
      message: 'このフォルダには譜面フォルダがありません',
      detail: `${filePaths[0]}\n\nゲームのフォルダ（Songs/Charts があるところ）か、Unity プロジェクトのフォルダ（Assets/Resources/Charts があるところ）を選んでください。`,
      buttons: ['選び直す', 'やめる'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 1) return null;
  }
}

// 起動時に使うフォルダ: --resources、ゲームに同梱されていればそのゲームの Songs、前回選んだフォルダ、
// この実行ファイルのある場所から親へたどる、選んでもらう
async function chooseResources() {
  const i = process.argv.indexOf('--resources');
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const bundled = findResources([dirname(app.getPath('exe'))]);
  if (bundled && basename(bundled) === 'Songs') return bundled;
  const saved = loadSettings().resources;
  if (saved && resourcesIn(saved)) return resourcesIn(saved);
  const found = findResources([dirname(app.getPath('exe')), app.getAppPath()]);
  if (found) return found;
  const picked = await pickResources('譜面を読み書きするゲームのフォルダ（NOLANE.exe のあるところ）か Unity プロジェクトのフォルダを選んでください');
  if (picked) saveSettings({ resources: picked });
  return picked;
}

async function changeResources() {
  const picked = await pickResources('切り替える先のゲームのフォルダか Unity プロジェクトのフォルダを選んでください');
  if (!picked) return;
  // いったん画面を閉じる。未保存の変更があって「戻る」を選ぶと、ここで止まり何も変えない
  await win.loadURL('about:blank').catch(() => {});
  if (win.webContents.getURL() !== 'about:blank') return;
  setFolders(foldersFor(picked));
  saveSettings({ resources: picked });
  await win.loadURL(address);
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'ファイル(&F)',
        submenu: [
          { label: '譜面のフォルダを切り替える…', click: () => changeResources() },
          { type: 'separator' },
          { label: '終了', role: 'quit' },
        ],
      },
      {
        label: '表示(&V)',
        submenu: [
          { label: '読み直す', accelerator: 'F5', click: () => win?.webContents.reload() },
          { label: '全画面', role: 'togglefullscreen' },
          { type: 'separator' },
          { label: '拡大', role: 'zoomIn' },
          { label: '縮小', role: 'zoomOut' },
          { label: '拡大をもとに戻す', role: 'resetZoom' },
          { type: 'separator' },
          { label: '開発者ツール', role: 'toggleDevTools' },
        ],
      },
    ]),
  );
}

function createWindow() {
  const { bounds, maximized } = loadSettings();
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    ...bounds,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#121318',
    title: 'NOLANE 譜面エディタ',
    webPreferences: {
      // ブラウザと違い、最初の操作の前でも音を鳴らせるようにする
      autoplayPolicy: 'no-user-gesture-required',
      // 別のウィンドウの裏に隠れても再生と表示を止めない
      backgroundThrottling: false,
    },
  });
  if (maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  // ページの beforeunload が止めたとき、Electron は何も尋ねずに閉じるのをやめるだけなので、ここで尋ねる
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: '保存していない変更があります。破棄しますか？',
      buttons: ['破棄する', '戻る'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) e.preventDefault();
  });

  // ファイルを落としたときなどに、画面が別のページへ移らないようにする
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(address)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('close', () => saveSettings({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(address);
}

async function start() {
  await app.whenReady();
  buildMenu();
  const resources = await chooseResources();
  if (!resources) return app.quit();

  const folders = foldersFor(resources);
  const port = await startServer(PreferredPort, folders).catch((err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    return startServer(0, folders);
  });
  address = `http://localhost:${port}/`;
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // 2つ目を起動しようとしたら、開いているウィンドウを前に出す
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  start().catch((err) => {
    dialog.showErrorBox('NOLANE 譜面エディタを起動できません', err.stack ?? String(err));
    app.quit();
  });
}

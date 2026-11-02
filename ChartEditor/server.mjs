// NOLANE 譜面エディタのローカルサーバー。外部パッケージなしで動く。
// デスクトップアプリ（main.mjs）が startServer で動かす。開発用に単体でも動かせる。
//   node server.mjs [--port 5174] [--resources <Assets/Resources のパス>] [--no-open]
// 譜面は <resources>/Charts/*.txt、曲は譜面の music 行が指す <resources>/Music/<名前>.wav などを使う。
// ジャケットは音声と同じ名前の <resources>/Jackets/<名前>.png など。
// 上書き保存の前に元のファイルを backups/ に残す。

import { createServer } from 'node:http';
import { createReadStream, createWriteStream, watch } from 'node:fs';
import { once } from 'node:events';
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { exec } from 'node:child_process';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DIFFICULTY, parseDifficulty, parseLevel } from './public/common.js';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, 'public');
// setFolders で決まる
let resources, chartDir, musicDir, jacketDir, backupDir;
const BackupsPerChart = 30;
// 自動保存では、前のバックアップからこれだけ経っていなければバックアップを残さない
const AutoBackupIntervalMs = 5 * 60 * 1000;
const MaxMusicBytes = 500 * 1024 * 1024;
const MaxJacketBytes = 50 * 1024 * 1024;

const MusicExtensions = ['.wav', '.ogg', '.mp3'];
const JacketExtensions = ['.png', '.jpg', '.jpeg'];
const MimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

// 譜面名はファイル名の拡張子なしの部分。パスを含む名前は受け付けない
const validName = (name) => typeof name === 'string' && /^[\w\-. ]{1,100}$/.test(name) && !name.startsWith('.');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function exists(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function findMusic(name) {
  for (const ext of MusicExtensions) {
    const path = join(musicDir, name + ext);
    if (await exists(path)) return path;
  }
  return null;
}

async function findJacket(name) {
  for (const ext of JacketExtensions) {
    const path = join(jacketDir, name + ext);
    if (await exists(path)) return path;
  }
  return null;
}

// ゲームは拡張子なしの名前で読むので、1曲に画像は1つだけ置く。.meta も一緒に消す
async function removeJackets(name, keep = null) {
  for (const ext of JacketExtensions) {
    if (ext === keep) continue;
    const path = join(jacketDir, name + ext);
    await unlink(path).catch(() => {});
    await unlink(`${path}.meta`).catch(() => {});
  }
}

// 譜面の title / artist / music / difficulty / level / preview 行（ChartLoader.ReadInfo と同じ読み方。読めない難易度・レベルは書いていない扱い）
function readInfo(text, name) {
  const info = { title: name, artist: null, music: name, difficulty: DEFAULT_DIFFICULTY, level: null, preview: null };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^(title|artist|music|difficulty|level|preview)\s+(.+)$/.exec(line);
    if (!m) continue;
    const value = m[2].trim();
    try {
      if (m[1] === 'difficulty') info.difficulty = parseDifficulty(value);
      else if (m[1] === 'level') info.level = parseLevel(value);
      else info[m[1]] = value;
    } catch {}
  }
  return info;
}

async function listCharts() {
  const files = await readdir(chartDir).catch(() => []);
  const names = files.filter((f) => extname(f) === '.txt').map((f) => f.slice(0, -4));
  return Promise.all(
    names.map(async (name) => {
      const info = readInfo(await readFile(join(chartDir, `${name}.txt`), 'utf8'), name);
      return { name, ...info, musicFound: (await findMusic(info.music)) !== null };
    }),
  );
}

async function listMusic() {
  const files = await readdir(musicDir).catch(() => []);
  return [...new Set(files.filter((f) => MusicExtensions.includes(extname(f).toLowerCase())).map((f) => f.slice(0, -extname(f).length)))].sort();
}

// 送られてきたファイルを一時ファイルに書いてから置く
async function receiveFile(req, path, kind, maxBytes) {
  const temp = `${path}.${process.pid}.tmp`;
  const out = createWriteStream(temp);
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) throw new HttpError(413, `${kind}ファイルが大きすぎます（${maxBytes / 1024 / 1024}MB まで）`);
      if (!out.write(chunk)) await once(out, 'drain');
    }
    out.end();
    await once(out, 'finish');
    if (size === 0) throw new HttpError(400, `${kind}ファイルが空です`);
    await rename(temp, path);
  } catch (err) {
    out.destroy();
    await unlink(temp).catch(() => {});
    throw err;
  }
}

const lastBackups = new Map();

async function backup(name, auto = false) {
  const source = join(chartDir, `${name}.txt`);
  if (!(await exists(source))) return;
  if (auto && Date.now() - (lastBackups.get(name) ?? 0) < AutoBackupIntervalMs) return;
  lastBackups.set(name, Date.now());
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  await copyFile(source, join(backupDir, `${name}.${stamp}.txt`));
  const old = (await readdir(backupDir)).filter((f) => f.startsWith(`${name}.`) && f.endsWith('.txt')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - BackupsPerChart))) await unlink(join(backupDir, f));
}

async function readBody(req, limit = 4 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '譜面が大きすぎます');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function sendFile(req, res, path) {
  const info = await stat(path);
  const type = MimeTypes[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : info.size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${info.size}`,
      'Accept-Ranges': 'bytes',
    });
    createReadStream(path, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  createReadStream(path).pipe(res);
}

// 譜面フォルダを見張り、書き換えられた譜面の名前を開いているページへ送る（Server-Sent Events）
const listeners = new Set();
const pendingChanges = new Map();

function notifyChange(name) {
  clearTimeout(pendingChanges.get(name));
  // 書き込みの途中で何度も届くので、落ち着いてから1回だけ送る
  pendingChanges.set(
    name,
    setTimeout(() => {
      pendingChanges.delete(name);
      for (const res of listeners) res.write(`data: ${JSON.stringify({ name })}\n\n`);
    }, 150),
  );
}

let chartWatcher = null;

function watchCharts() {
  chartWatcher?.close();
  chartWatcher = null;
  try {
    chartWatcher = watch(chartDir, (_, file) => {
      if (file && extname(file) === '.txt') notifyChange(file.slice(0, -4));
    }).on('error', (err) => console.error(`譜面フォルダを見張れません: ${err.message}`));
  } catch (err) {
    console.error(`譜面フォルダを見張れません（外部の変更は自動で読み直しません）: ${err.message}`);
  }
}

function openEvents(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write(': connected\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 30000);
  listeners.add(res);
  req.on('close', () => {
    clearInterval(ping);
    listeners.delete(res);
  });
}

async function handleApi(req, res, url) {
  const name = url.searchParams.get('name');
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /api/events':
      return openEvents(req, res);
    case 'GET /api/charts':
      return send(res, 200, { resources, charts: await listCharts() });
    case 'GET /api/chart': {
      if (!validName(name)) throw new HttpError(400, '譜面名が不正です');
      const path = join(chartDir, `${name}.txt`);
      if (!(await exists(path))) throw new HttpError(404, `${name}.txt がありません`);
      return send(res, 200, await readFile(path, 'utf8'), 'text/plain; charset=utf-8');
    }
    case 'PUT /api/chart': {
      if (!validName(name)) throw new HttpError(400, '譜面名が不正です');
      const text = await readBody(req);
      const path = join(chartDir, `${name}.txt`);
      const creating = url.searchParams.get('create') === '1';
      if (creating && (await exists(path))) throw new HttpError(409, `${name}.txt はすでにあります`);
      await mkdir(chartDir, { recursive: true });
      if (!creating) await backup(name, url.searchParams.get('auto') === '1');
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, text, 'utf8');
      await rename(temp, path);
      return send(res, 200, { saved: path });
    }
    case 'GET /api/musics':
      return send(res, 200, { music: await listMusic() });
    case 'PUT /api/music': {
      // 新しい曲の音声を Music/<name><ext> に置く。同じ名前の音声があれば断る
      const ext = (url.searchParams.get('ext') ?? '').toLowerCase();
      if (!validName(name)) throw new HttpError(400, '曲名に使えるのは英数字と - _ . と空白です');
      if (!MusicExtensions.includes(ext)) throw new HttpError(400, `音声は ${MusicExtensions.join(' ')} のどれかにしてください`);
      if (await findMusic(name)) throw new HttpError(409, `Music/${name} の音声はすでにあります`);
      await mkdir(musicDir, { recursive: true });
      await receiveFile(req, join(musicDir, name + ext), '音声', MaxMusicBytes);
      return send(res, 200, { saved: name + ext });
    }
    case 'GET /api/music': {
      if (!validName(name)) throw new HttpError(400, '曲名が不正です');
      const path = await findMusic(name);
      if (!path) throw new HttpError(404, `Music/${name} の音声ファイルがありません`);
      return sendFile(req, res, path);
    }
    case 'GET /api/jacket': {
      if (!validName(name)) throw new HttpError(400, '曲名が不正です');
      const path = await findJacket(name);
      if (!path) throw new HttpError(404, `Jackets/${name} の画像がありません`);
      return sendFile(req, res, path);
    }
    case 'PUT /api/jacket': {
      // ジャケットを Jackets/<name><ext> に置く。すでにあれば置き換える
      const ext = (url.searchParams.get('ext') ?? '').toLowerCase();
      if (!validName(name)) throw new HttpError(400, '曲名に使えるのは英数字と - _ . と空白です');
      if (!JacketExtensions.includes(ext)) throw new HttpError(400, `画像は ${JacketExtensions.join(' ')} のどれかにしてください`);
      await mkdir(jacketDir, { recursive: true });
      await receiveFile(req, join(jacketDir, name + ext), '画像', MaxJacketBytes);
      await removeJackets(name, ext);
      return send(res, 200, { saved: name + ext });
    }
    case 'DELETE /api/jacket': {
      if (!validName(name)) throw new HttpError(400, '曲名が不正です');
      await removeJackets(name);
      return send(res, 200, {});
    }
  }
  throw new HttpError(404, 'not found');
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const path = resolve(publicDir, file);
    if (!path.startsWith(publicDir + sep) || !(await exists(path))) throw new HttpError(404, 'not found');
    return await sendFile(req, res, path);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: err.message });
    else res.destroy();
  }
});

// 読み書きするフォルダを決める（動いている間に変えてもよい）
export function setFolders(folders) {
  resources = resolve(folders.resources);
  chartDir = join(resources, 'Charts');
  musicDir = join(resources, 'Music');
  jacketDir = join(resources, 'Jackets');
  backupDir = resolve(folders.backups);
  if (server.listening) watchCharts();
}

// 待ち受けを始めて、実際のポート番号を返す（port が 0 なら空いている番号になる）
export function startServer(port, folders) {
  setFolders(folders);
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', fail);
      watchCharts();
      done(server.address().port);
    });
  });
}

export function stopServer() {
  chartWatcher?.close();
  chartWatcher = null;
  server.closeAllConnections();
  return new Promise((done) => server.close(done));
}

async function runCommandLine() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };
  const port = Number(option('--port', process.env.PORT ?? 5174));
  const address = `http://localhost:${port}/`;
  const openBrowser = () => {
    if (args.includes('--no-open')) return;
    const command = process.platform === 'win32' ? `start "" "${address}"` : process.platform === 'darwin' ? `open "${address}"` : `xdg-open "${address}"`;
    exec(command);
  };

  try {
    await startServer(port, {
      resources: option('--resources', join(here, '..', 'Assets', 'Resources')),
      backups: join(here, 'backups'),
    });
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    // ポートが使われているとき、それがこのエディタならブラウザで開くだけにする
    try {
      const res = await fetch(`${address}api/charts`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok || !('charts' in (await res.json()))) throw new Error();
      console.log(`NOLANE 譜面エディタはすでに起動しています: ${address}`);
      openBrowser();
    } catch {
      console.error(`ポート ${port} は別のプログラムが使っています。--port で別の番号を指定してください（例: node server.mjs --port 5180）`);
      process.exitCode = 1;
    }
    return;
  }
  console.log(`NOLANE 譜面エディタ: ${address}`);
  console.log(`譜面フォルダ: ${chartDir}`);
  openBrowser();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runCommandLine();

// chart.js と layout.js が共有する定数と小さな道具。書式は Docs/ChartFormat.md

// 1小節のティック数 2^10・3^3・5^2・7・11。1980, 1920, 1536, 1024, 768 分割など、
// 2・3・5・7・11 を掛け合わせた 1980 以下の分割を整数で表せる
export const TPB = 53222400;
export const MAX_DIVISION = 1980;
export const DEFAULT_BPM = 150;
export const DEFAULT_OFFSET = 0;
export const DEFAULT_LANE_WIDTH = 1.4;
// 専用キーの番号。1〜4 が標準（D F J K）、0 と 5 は特殊な用途の追加キー（S L）
export const MIN_KEY = 0;
export const MAX_KEY = 5;
export const STANDARD_KEYS = [1, 2, 3, 4];
// 専用キーの組と任意キーレーンの上限
export const MAX_SETS = 32;
export const MAX_ANY_LANES = 256;

// レーンの動きで変えられる値（StageLayout.cs の LayoutProp と同じ順）
export const PROPS = ['x', 'y', 'rot', 'scale', 'sy', 'alpha'];
export const PROP_DEFAULTS = [0, 0, 0, 1, 1, 1];
export const EASES = [
  'linear', 'smooth', 'sinein', 'sineout', 'sineinout', 'quadin', 'quadout', 'quadinout',
  'cubicin', 'cubicout', 'cubicinout', 'expoin', 'expoout', 'backin', 'backout', 'elasticout',
];

// 譜面の難易度（1曲に1つずつ持てる）。書かなければ normal
export const DIFFICULTIES = ['easy', 'normal', 'hard'];
export const DEFAULT_DIFFICULTY = 'normal';
export const DIFFICULTY_NAMES = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD' };
// レベルは 1〜10.9 を 0.1 刻み
export const MIN_LEVEL = 1;
export const MAX_LEVEL = 10.9;
const LEVEL = /^([0-9]{1,2})(?:\.([0-9]))?$/;

export const GROUP_NAME = /^[A-Za-z_][A-Za-z0-9_]+$/;
const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const LANE_NAME = /^(?:d-(\d+)(?:-(\d+))?|a-(\d+))$/;

export class ChartError extends Error {
  constructor(lineNo, message) {
    super(lineNo ? `${lineNo} 行目: ${message}` : message);
    this.lineNo = lineNo;
  }
}

export const isNumber = (text) => NUMBER.test(text.trim());

export function parseNumber(text, lineNo) {
  const t = text.trim();
  if (!NUMBER.test(t)) throw new ChartError(lineNo, `数値 '${t}' が読めません`);
  return Number(t);
}

export const formatNumber = (n) => String(Math.round(n * 1e6) / 1e6);

export function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

// 分割数がエディタで扱えるか（1980 以下で、1小節のティック数を割り切れる）
export const isSupportedDivision = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_DIVISION && TPB % n === 0;

// レーン名 d-<組>-<キー> / d-<キー> / a-<番号>。id は正規の名前（d-<組>-<キー> か a-<番号>）
export function parseLaneName(text, lineNo) {
  const m = LANE_NAME.exec(text);
  if (!m) throw new ChartError(lineNo, `レーン '${text}' が読めません（d-1, d-2-3, a-12 のように書きます）`);
  if (m[3] !== undefined) {
    const number = Number(m[3]);
    if (number < 1 || number > MAX_ANY_LANES) throw new ChartError(lineNo, `レーン '${text}' の番号は 1〜${MAX_ANY_LANES} で書きます`);
    return { any: true, number, id: `a-${number}` };
  }
  const set = m[2] !== undefined ? Number(m[1]) : 1;
  const key = Number(m[2] ?? m[1]);
  if (set < 1 || set > MAX_SETS) throw new ChartError(lineNo, `レーン '${text}' の組は 1〜${MAX_SETS} で書きます`);
  if (key < MIN_KEY || key > MAX_KEY) throw new ChartError(lineNo, `レーン '${text}' のキーは ${MIN_KEY}〜${MAX_KEY} で書きます`);
  return { any: false, set, key, id: `d-${set}-${key}` };
}

// d-1..d-4,a-1..a-12,a-20 のようなレーンの並び。正規の名前の配列で返す
export function parseLanes(spec, lineNo) {
  const list = [];
  const add = (id) => !list.includes(id) && list.push(id);
  for (const part of spec.split(',')) {
    const dots = part.indexOf('..');
    if (dots < 0) {
      add(parseLaneName(part, lineNo).id);
      continue;
    }
    const from = parseLaneName(part.slice(0, dots), lineNo);
    const to = parseLaneName(part.slice(dots + 2), lineNo);
    if (from.any !== to.any) throw new ChartError(lineNo, `範囲 '${part}' の両端は同じ種類のレーンにします`);
    if (from.any) {
      if (from.number > to.number) throw new ChartError(lineNo, `範囲 '${part}' が逆向きです`);
      for (let n = from.number; n <= to.number; n++) add(`a-${n}`);
      continue;
    }
    if (from.set > to.set || (from.set === to.set && from.key > to.key)) throw new ChartError(lineNo, `範囲 '${part}' が逆向きです`);
    // 組をまたぐ範囲では、各組のキーを 1〜4 で並べる。始まりが 0 なら各組 0 から、終わりが 5 なら各組 5 まで
    const low = from.key === MIN_KEY ? MIN_KEY : STANDARD_KEYS[0];
    const high = to.key === MAX_KEY ? MAX_KEY : STANDARD_KEYS[STANDARD_KEYS.length - 1];
    for (let set = from.set; set <= to.set; set++) {
      const last = set === to.set ? to.key : high;
      for (let key = set === from.set ? from.key : low; key <= last; key++) add(`d-${set}-${key}`);
    }
  }
  return list;
}

// 専用キーが1組だけなら d-<キー> と短く書く
export const displayLaneName = (id, multiSet) => (multiSet || id.startsWith('a-') ? id : `d-${id.split('-')[2]}`);

// レーンの並びを d-1..d-4,a-1..a-3 のように縮めて書く（書いたものを parseLanes で読むと同じ並びに戻る）
export function laneSpec(ids, multiSet) {
  const parsed = [...new Set(ids)].map((id) => parseLaneName(id, 0));
  const order = (n) => (n.any ? 1e9 + n.number : n.set * 100 + n.key);
  parsed.sort((a, b) => order(a) - order(b));
  const name = (n) => displayLaneName(n.id, multiSet);
  const parts = [];
  for (let i = 0; i < parsed.length; ) {
    // 同じ組の中で続くキー、または続く番号をひとまとめにする
    let j = i;
    while (j + 1 < parsed.length && parsed[j + 1].any === parsed[i].any) {
      const a = parsed[j];
      const b = parsed[j + 1];
      if (!(a.any ? b.number === a.number + 1 : b.set === a.set && b.key === a.key + 1)) break;
      j++;
    }
    parts.push(j - i >= 2 ? `${name(parsed[i])}..${name(parsed[j])}` : parsed.slice(i, j + 1).map(name).join(','));
    i = j + 1;
  }
  // 標準の 1〜4 がそろった組が続くところは d-1-1..d-3-4 のように組をまたいでまとめる
  const full = /^d-(\d+)-1\.\.d-\1-4$/;
  const short = (p) => (multiSet ? full.exec(p) : /^d-1\.\.d-4$/.exec(p) && [p, '1']);
  const merged = [];
  for (const p of parts) {
    const m = short(p);
    const prev = merged.length && merged[merged.length - 1];
    const pm = prev && /^d-(\d+)-1\.\.d-(\d+)-4$/.exec(prev);
    if (m && pm && Number(m[1]) === Number(pm[2]) + 1) merged[merged.length - 1] = `d-${pm[1]}-1..d-${m[1]}-4`;
    else merged.push(p);
  }
  return merged.join(',');
}

// 値をカンマ区切りで対象ごとに書いたもの。1つなら全部に同じ値
export function parseValues(spec, count, lineNo) {
  const parts = spec.split(',');
  if (parts.length !== 1 && parts.length !== count) {
    throw new ChartError(lineNo, `値の数（${parts.length}）が対象の数（${count}）と合いません`);
  }
  return Array.from({ length: count }, (_, i) => parseNumber(parts[parts.length === 1 ? 0 : i], lineNo));
}

// easy / normal / hard（大文字小文字は問わない）。小文字にして返す
export function parseDifficulty(text, lineNo) {
  const d = text.trim().toLowerCase();
  if (!DIFFICULTIES.includes(d)) throw new ChartError(lineNo, 'difficulty は easy / normal / hard のどれかで書きます');
  return d;
}

// 1〜10.9 を 0.1 刻みで（7、7.5、10.9）。ChartLoader.TryParseLevel と同じ
export function parseLevel(text, lineNo) {
  const m = LEVEL.exec(text.trim());
  const tenths = m ? Number(m[1]) * 10 + Number(m[2] ?? 0) : NaN;
  if (!(tenths >= MIN_LEVEL * 10 && tenths <= MAX_LEVEL * 10)) {
    throw new ChartError(lineNo, 'level は 1〜10.9 を 0.1 刻みで書きます（例 7、7.5、10.9）');
  }
  return tenths / 10;
}

// レベルを「7.0」「10.9」の形にする（未設定は null）
export const formatLevel = (level) => (level == null ? null : level.toFixed(1));

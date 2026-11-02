// NOLANE 譜面テキスト（Assets/Resources/Charts/*.txt）の読み書き。書式は Docs/ChartFormat.md
// 読み方は Assets/Scripts/ChartLoader.cs に合わせる。
// 保存時は内容の変わっていない行を元の文字列のまま残し、手書きのコメントや並びを崩さない。
import {
  TPB, MAX_DIVISION, DEFAULT_BPM, DEFAULT_OFFSET, PROPS, EASES, GROUP_NAME, ChartError,
  gcd, formatNumber, isNumber, parseNumber, parseLaneName, parseLanes, laneSpec, isSupportedDivision,
  parseDifficulty, parseLevel, formatLevel,
} from './common.js';
import { buildLayout } from './layout.js';

export { TPB, MAX_DIVISION, ChartError, formatNumber, gcd, buildLayout, laneSpec, isSupportedDivision, parseLaneName, parseLanes };
export { MAX_SETS, MAX_ANY_LANES, DIFFICULTIES, DEFAULT_DIFFICULTY, DIFFICULTY_NAMES, MIN_LEVEL, MAX_LEVEL, parseLevel, formatLevel } from './common.js';
export { applyEase, buildScrolls } from './layout.js';

const ITEM = /^(d-\d+(?:-\d+)?|a-\d+)(?:h(\d+)|(p))?(?:x(\d+))?$/;
// 曲の情報の行（値は行の残り全部）
const SONG_KEYS = ['title', 'artist', 'music'];
// 譜面の難易度とレベルの行。値は1語
const RANK_KEYS = ['difficulty', 'level'];
const parseRank = { difficulty: parseDifficulty, level: parseLevel };
const formatRank = { difficulty: (d) => d, level: formatLevel };
// 設定の行（新しい項目はこれらの最後の行のあとに足す）
const HEADER_TYPES = [...SONG_KEYS, ...RANK_KEYS, 'preview', 'bpm', 'offset'];

// preview がない譜面のプレビュー区間（ChartLoader と同じ。小節 0 の頭から16小節）
export const DEFAULT_PREVIEW = { tick: 0, len: 16 * TPB };
// これより短い区間はゲームがここまで延ばす（秒）
const MIN_PREVIEW_SEC = 1;

// 項目の種類と、譜面オブジェクトでの置き場所
export const ITEM_KINDS = { speed: 'speeds', lane: 'lanes', group: 'groups', motion: 'motions' };

export function tickToSec(chart, tick) {
  return chart.offset + (tick / TPB) * (240 / chart.bpm);
}

export function secToTick(chart, sec) {
  return ((sec - chart.offset) * chart.bpm * TPB) / 240;
}

// ゲームが実際にループする区間（秒）。NolaneGame.BeginPreview と同じ
export function previewSeconds(chart, duration) {
  const { tick, len } = chart.preview ?? DEFAULT_PREVIEW;
  let start = tickToSec(chart, tick);
  if (start < 0 || start + MIN_PREVIEW_SEC > duration) start = 0;
  const length = Math.max((len / TPB) * (240 / chart.bpm), MIN_PREVIEW_SEC);
  return { start, end: start + Math.min(length, duration - start) };
}

function stripComment(line) {
  const hash = line.indexOf('#');
  return (hash >= 0 ? line.slice(0, hash) : line).trim();
}

const toTick = (bar, pos, lineNo) => (parseNumber(bar, lineNo) + parseNumber(pos, lineNo) / 16) * TPB;
const toLen = (len, lineNo) => {
  const v = parseNumber(len, lineNo);
  if (v < 0) throw new ChartError(lineNo, '長さが負です');
  return (v * TPB) / 16;
};

function checkValues(spec, lineNo) {
  for (const part of spec.split(',')) parseNumber(part, lineNo);
  return spec;
}

// bpm / offset / 行以外の1行（speed, lane, group, 動き）を読む。該当しなければ null
export function parseItemWords(words, lineNo) {
  const [head] = words;
  if (head === 'speed') {
    // speed <小節> <16分の位置> <倍率> [<対象>]。対象がなければ全レーン
    if (words.length !== 4 && words.length !== 5) throw new ChartError(lineNo, 'speed は「speed 小節 16分の位置 倍率 [対象]」で書きます');
    const targets = words[4] ?? null;
    if (targets) for (const part of targets.split(',')) if (part.includes('-')) parseLanes(part, lineNo);
    return { kind: 'speed', item: { tick: toTick(words[1], words[2], lineNo), mult: parseNumber(words[3], lineNo), targets } };
  }
  if (head === 'lane') {
    if (words.length !== 2 && (words.length !== 4 || words[2] !== 'width')) {
      throw new ChartError(lineNo, 'lane は「lane レーン」か「lane レーン width 幅」で書きます');
    }
    parseLanes(words[1], lineNo);
    const width = words[3] ?? null;
    if (width != null) parseNumber(width, lineNo);
    return { kind: 'lane', item: { lanes: words[1], width } };
  }
  if (head === 'group') {
    if (words.length < 2 || !GROUP_NAME.test(words[1])) throw new ChartError(lineNo, 'グループ名は英字で始まる2文字以上の英数字で書きます');
    let next = 2;
    let members = '';
    if (next < words.length && words[next] !== 'in') {
      members = words[next++];
      parseLanes(members, lineNo);
    }
    let parent = null;
    if (next < words.length) {
      if (words[next] !== 'in' || next + 2 !== words.length) throw new ChartError(lineNo, 'group の最後は「in 親グループ」だけ書けます');
      parent = words[next + 1];
    }
    return { kind: 'group', item: { name: words[1], members, parent } };
  }
  if (head === 'wave' || head === 'jitter') {
    const jitter = head === 'jitter';
    if (words.length < 8 || (words.length - 8) % 2 !== 0) {
      throw new ChartError(lineNo, `${head} は「${head} 対象 値 小節 16分の位置 長さ 振幅 周期」のあとに「名前 値」の組を書きます`);
    }
    if (!PROPS.includes(words[2])) throw new ChartError(lineNo, `'${words[2]}' は揺らせる値ではありません（x y rot scale sy alpha）`);
    const period = parseNumber(words[7], lineNo);
    if (period <= 0) throw new ChartError(lineNo, '周期は正の数で書きます');
    const opts = [];
    for (let k = 8; k < words.length; k += 2) {
      const [name, value] = [words[k], words[k + 1]];
      const allowed = jitter ? ['fade', 'seed'] : ['phase', 'step', 'fade', 'shape'];
      if (!allowed.includes(name)) throw new ChartError(lineNo, `${head} に '${name}' は書けません`);
      if (name === 'shape') {
        if (value !== 'sin' && value !== 'pulse') throw new ChartError(lineNo, `shape '${value}' はありません（sin pulse）`);
      } else parseNumber(value, lineNo);
      opts.push([name, value]);
    }
    return {
      kind: 'motion',
      item: {
        cmd: head,
        targets: words[1],
        prop: words[2],
        tick: toTick(words[3], words[4], lineNo),
        len: toLen(words[5], lineNo),
        amp: checkValues(words[6], lineNo),
        period: words[7],
        opts,
      },
    };
  }
  if (head === 'pos' || PROPS.includes(head)) {
    const valueCount = head === 'pos' ? 2 : 1;
    const usage = `${head} は「${head} 対象 値」か「${head} 対象 小節 16分の位置 長さ 値 [イージング]」で書きます`;
    if (words.length < 2 + valueCount) throw new ChartError(lineNo, usage);
    let rest = words.slice(2);
    let ease = null;
    if (rest.length === 4 + valueCount) {
      ease = rest.pop().toLowerCase();
      if (!EASES.includes(ease)) throw new ChartError(lineNo, `イージング '${ease}' はありません`);
    }
    const item = { cmd: head, targets: words[1], tick: null, len: 0, values: [], ease };
    if (rest.length === 3 + valueCount) {
      item.tick = toTick(rest[0], rest[1], lineNo);
      item.len = toLen(rest[2], lineNo);
      rest = rest.slice(3);
    } else if (rest.length !== valueCount) throw new ChartError(lineNo, usage);
    item.values = rest.map((v) => checkValues(v, lineNo));
    return { kind: 'motion', item };
  }
  return null;
}

// エディタで1行だけ書き直すとき用
export function parseItemLine(text, lineNo = 0) {
  const words = stripComment(text).split(/\s+/).filter(Boolean);
  if (!words.length) throw new ChartError(lineNo, '空の行です');
  const result = parseItemWords(words, lineNo);
  if (!result) throw new ChartError(lineNo, `'${words[0]}' で始まる行は書けません（lane group x y rot scale sy alpha pos wave jitter speed）`);
  return result;
}

const timeWords = (tick) => {
  const bar = Math.floor(tick / TPB + 1e-9);
  return `${bar} ${formatNumber(((tick - bar * TPB) / TPB) * 16)}`;
};
const lenWords = (len) => formatNumber((len / TPB) * 16);
const formatPreview = (preview) => `preview ${timeWords(preview.tick)} ${lenWords(preview.len)}`;

export function formatItem(kind, item) {
  switch (kind) {
    case 'speed':
      return `speed ${timeWords(item.tick)} ${formatNumber(item.mult)}${item.targets ? ` ${item.targets}` : ''}`;
    case 'lane':
      return `lane ${item.lanes}${item.width != null ? ` width ${item.width}` : ''}`;
    case 'group':
      return ['group', item.name, item.members, item.parent ? `in ${item.parent}` : ''].filter(Boolean).join(' ');
    default: {
      if (item.cmd === 'wave' || item.cmd === 'jitter') {
        const opts = item.opts.map(([k, v]) => ` ${k} ${v}`).join('');
        return `${item.cmd} ${item.targets} ${item.prop} ${timeWords(item.tick)} ${lenWords(item.len)} ${item.amp} ${item.period}${opts}`;
      }
      const time = item.tick == null ? '' : ` ${timeWords(item.tick)} ${lenWords(item.len)}`;
      return `${item.cmd} ${item.targets}${time} ${item.values.join(' ')}${item.ease ? ` ${item.ease}` : ''}`;
    }
  }
}

const noteKey = (n, base) => `${n.tick - base}|${n.lane}|${n.kind}|${n.len}|${n.combo}`;

function barSignature(notes, bar) {
  return notes.map((n) => noteKey(n, bar * TPB)).sort().join(';');
}

function groupByBar(notes) {
  const map = new Map();
  for (const n of notes) {
    const bar = Math.floor(n.tick / TPB);
    if (!map.has(bar)) map.set(bar, []);
    map.get(bar).push(n);
  }
  return map;
}

// レーンの正規の名前 → 宣言順の番号
export const laneOrder = (chart) => buildLayout(chart).laneIndex;

export function parseChart(text) {
  const finalNewline = text.endsWith('\n');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  if (finalNewline) lines.pop();

  const chart = {
    title: null, artist: null, music: null, difficulty: null, level: null, preview: null, bpm: DEFAULT_BPM, offset: DEFAULT_OFFSET,
    notes: [], speeds: [], lanes: [], groups: [], motions: [], entries: [], eol, finalNewline,
  };
  const noteLines = [];

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = stripComment(raw);
    if (line.length === 0) {
      chart.entries.push({ type: 'raw', text: raw });
      return;
    }
    const words = line.split(/\s+/);
    if (SONG_KEYS.includes(words[0])) {
      const value = line.slice(words[0].length).trim();
      if (!value) throw new ChartError(lineNo, `${words[0]} のあとに名前を書きます`);
      chart[words[0]] = value;
      chart.entries.push({ type: words[0], text: raw, value });
      return;
    }
    if (RANK_KEYS.includes(words[0])) {
      // 値が1語でなければ空の値として読み、書き方の誤りを出す
      const value = parseRank[words[0]](words.length === 2 ? words[1] : '', lineNo);
      chart[words[0]] = value;
      chart.entries.push({ type: words[0], text: raw, value });
      return;
    }
    if (words[0] === 'preview') {
      const usage = 'preview は「preview 小節 16分の位置 長さ」で書きます（長さは正の数）';
      if (words.length !== 4) throw new ChartError(lineNo, usage);
      if (parseNumber(words[1], lineNo) < 0 || parseNumber(words[2], lineNo) < 0 || parseNumber(words[3], lineNo) <= 0) throw new ChartError(lineNo, usage);
      chart.preview = { tick: toTick(words[1], words[2], lineNo), len: toLen(words[3], lineNo) };
      chart.entries.push({ type: 'preview', text: raw, sig: formatPreview(chart.preview) });
      return;
    }
    if (words[0] === 'bpm') {
      chart.bpm = parseNumber(line.slice(3), lineNo);
      if (chart.bpm <= 0) throw new ChartError(lineNo, 'bpm は正の数で書きます');
      chart.entries.push({ type: 'bpm', text: raw, value: chart.bpm });
      return;
    }
    if (words[0] === 'offset') {
      chart.offset = parseNumber(line.slice(6), lineNo);
      chart.entries.push({ type: 'offset', text: raw, value: chart.offset });
      return;
    }
    const parsed = parseItemWords(words, lineNo);
    if (parsed) {
      parsed.item.src = i;
      chart[ITEM_KINDS[parsed.kind]].push(parsed.item);
      chart.entries.push({ type: 'item', kind: parsed.kind, text: raw, sig: formatItem(parsed.kind, parsed.item) });
      return;
    }

    const colon = line.indexOf(':');
    if (colon < 0) throw new ChartError(lineNo, '「小節: スロット…」の形式ではありません');
    const slots = line.slice(colon + 1).trim().split(/\s+/).filter(Boolean);
    if (slots.length === 0) throw new ChartError(lineNo, 'スロットがありません');
    if (TPB % slots.length !== 0) {
      throw new ChartError(lineNo, `${slots.length} 分割の行はエディタで扱えません（2・3・5・7・11 を掛け合わせた ${MAX_DIVISION} 以下の分割にしてください）`);
    }
    const bars = line
      .slice(0, colon)
      .split(',')
      .map((b) => {
        const t = b.trim();
        if (!/^\d+$/.test(t)) throw new ChartError(lineNo, `小節番号 '${t}' が不正です`);
        return Number(t);
      });

    const step = TPB / slots.length;
    for (const bar of bars) {
      slots.forEach((slot, s) => {
        if (slot === '.') return;
        for (const item of slot.split('+')) {
          const m = ITEM.exec(item);
          if (!m) throw new ChartError(lineNo, `ノーツ '${item}' が読めません`);
          const note = { lane: parseLaneName(m[1], lineNo).id, tick: bar * TPB + s * step, len: 0, kind: m[3] ? 'p' : 'tap', combo: m[4] ? Number(m[4]) : 1 };
          if (m[2]) {
            const length = Number(m[2]);
            if (length <= 0) throw new ChartError(lineNo, `'${item}' の長さが 0 です`);
            note.kind = 'hold';
            note.len = length * step;
          }
          chart.notes.push(note);
          noteLines.push([note.lane, lineNo]);
        }
      });
    }
    const hash = raw.indexOf('#');
    chart.entries.push({ type: 'row', text: raw, bars, slotCount: slots.length, comment: hash >= 0 ? raw.slice(hash) : '' });
  });

  const order = buildLayout(chart).laneIndex;
  for (const [lane, lineNo] of noteLines) {
    if (!order.has(lane)) throw new ChartError(lineNo, `レーン '${lane}' は lane 行で宣言されていません`);
  }

  chart.notes.sort((a, b) => a.tick - b.tick || order.get(a.lane) - order.get(b.lane));
  const byBar = groupByBar(chart.notes);
  chart.orig = {
    bpm: chart.bpm,
    offset: chart.offset,
    barSig: new Map([...byBar].map(([bar, notes]) => [bar, barSignature(notes, bar)])),
  };
  return chart;
}

// 1小節分のノーツをスロット文字列にする。preferred の分割で書ければそれを使う
function formatSlots(notes, bar, preferred, order, names) {
  const base = bar * TPB;
  const fits = (n) => TPB % n === 0 && notes.every((x) => (x.tick - base) % (TPB / n) === 0 && x.len % (TPB / n) === 0);
  let count;
  if (preferred && fits(preferred)) count = preferred;
  else if (fits(16)) count = 16;
  else {
    let step = TPB;
    for (const x of notes) step = gcd(gcd(step, x.tick - base), x.len);
    count = TPB / step;
    while (count < 8 && TPB % (count * 2) === 0) count *= 2;
  }
  const step = TPB / count;
  const slots = Array.from({ length: count }, () => []);
  for (const n of [...notes].sort((a, b) => order.get(a.lane) - order.get(b.lane))) {
    let item = names.get(n.lane) ?? n.lane;
    if (n.kind === 'hold') item += `h${n.len / step}`;
    else if (n.kind === 'p') item += 'p';
    if (n.combo !== 1) item += `x${n.combo}`;
    slots[(n.tick - base) / step].push(item);
  }
  return slots.map((s) => (s.length ? s.join('+') : '.')).join(' ');
}

export function serializeChart(chart) {
  const { orig } = chart;
  const stage = buildLayout(chart);
  const order = stage.laneIndex;
  const names = new Map(stage.lanes.map((l) => [l.id, l.name]));
  const byBar = groupByBar(chart.notes);
  const relSig = (bar) => barSignature(byBar.get(bar) ?? [], bar);
  const allBars = new Set([...byBar.keys(), ...orig.barSig.keys()]);
  const changed = new Set([...allBars].filter((b) => relSig(b) !== (orig.barSig.get(b) ?? '')));

  const rows = chart.entries.filter((e) => e.type === 'row');
  const owner = new Map();
  for (const r of rows) for (const b of r.bars) if (!owner.has(b)) owner.set(b, r);

  // 元の行がない小節は、それより前の小節で始まる行のうち最も近いものの直後に置く
  const after = new Map();
  const leading = [];
  for (const bar of [...changed].filter((b) => !owner.has(b) && byBar.has(b)).sort((a, b) => a - b)) {
    let anchor = null;
    for (const r of rows) {
      const first = Math.min(...r.bars);
      if (first < bar && (!anchor || first >= Math.min(...anchor.bars))) anchor = r;
    }
    if (anchor) {
      if (!after.has(anchor)) after.set(anchor, []);
      after.get(anchor).push(bar);
    } else leading.push(bar);
  }

  // 同じ内容になった小節は「a,b:」でまとめる
  const formatBars = (bars, preferred, comment = '') => {
    const groups = new Map();
    for (const bar of bars) {
      const key = barSignature(byBar.get(bar), bar);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(bar);
    }
    return [...groups.values()].map((group, i) => {
      const line = `${group.join(',')}:  ${formatSlots(byBar.get(group[0]), group[0], preferred, order, names)}`;
      return i === 0 && comment ? `${line}  ${comment}` : line;
    });
  };

  // speed / lane / group / 動きの項目。元の行のある項目は src で対応を取る
  const current = new Map();
  const added = [];
  for (const [kind, key] of Object.entries(ITEM_KINDS)) {
    const fresh = [];
    for (const item of chart[key]) {
      if (item.src != null && chart.entries[item.src]?.kind === kind && !current.has(item.src)) current.set(item.src, item);
      else fresh.push(item);
    }
    // 動きは同時刻なら後に書いたほうが勝つので、並べ替えない
    if (kind === 'speed') fresh.sort((a, b) => a.tick - b.tick);
    for (const item of fresh) added.push([kind, item]);
  }

  // 新しい項目は同じ種類の最後の行のあと、なければ最後の設定行のあと（なければ最初の行の前）に足す
  const insertAt = new Map();
  let lastDirective = -1;
  let lastHeader = -1;
  const lastOfKind = {};
  chart.entries.forEach((e, i) => {
    if ([...HEADER_TYPES, 'item'].includes(e.type)) lastDirective = i;
    if (HEADER_TYPES.includes(e.type)) lastHeader = i;
    if (e.type === 'item') lastOfKind[e.kind] = i;
  });
  if (lastDirective < 0) {
    const firstRow = chart.entries.findIndex((e) => e.type === 'row');
    lastDirective = firstRow < 0 ? chart.entries.length - 1 : firstRow - 1;
  }
  const extraHeader = [];
  for (const key of SONG_KEYS) if (!chart.entries.some((e) => e.type === key) && chart[key]) extraHeader.push(`${key} ${chart[key]}`);
  for (const key of RANK_KEYS) if (!chart.entries.some((e) => e.type === key) && chart[key] != null) extraHeader.push(`${key} ${formatRank[key](chart[key])}`);
  if (!chart.entries.some((e) => e.type === 'preview') && chart.preview) extraHeader.push(formatPreview(chart.preview));
  if (!chart.entries.some((e) => e.type === 'bpm') && chart.bpm !== DEFAULT_BPM) extraHeader.push(`bpm ${formatNumber(chart.bpm)}`);
  if (!chart.entries.some((e) => e.type === 'offset') && chart.offset !== DEFAULT_OFFSET) extraHeader.push(`offset ${formatNumber(chart.offset)}`);
  // 足りない設定の行は、今ある設定の行のすぐあとに足す
  if (extraHeader.length) insertAt.set(lastHeader >= 0 ? lastHeader : lastDirective, extraHeader);
  for (const [kind, item] of added) {
    const at = lastOfKind[kind] ?? lastDirective;
    if (!insertAt.has(at)) insertAt.set(at, []);
    insertAt.get(at).push(formatItem(kind, item));
  }

  const out = [...(insertAt.get(-1) ?? [])];
  let leadingWritten = false;
  chart.entries.forEach((e, i) => {
    if (e.type === 'row' && !leadingWritten) {
      out.push(...formatBars(leading));
      leadingWritten = true;
    }
    switch (e.type) {
      case 'raw':
        out.push(e.text);
        break;
      case 'title':
      case 'artist':
      case 'music':
        if (chart[e.type] === e.value) out.push(e.text);
        else if (chart[e.type]) out.push(`${e.type} ${chart[e.type]}`);
        break;
      case 'preview':
        if (chart.preview) out.push(formatPreview(chart.preview) === e.sig ? e.text : formatPreview(chart.preview));
        break;
      case 'difficulty':
      case 'level':
        if (chart[e.type] === e.value) out.push(e.text);
        else if (chart[e.type] != null) out.push(`${e.type} ${formatRank[e.type](chart[e.type])}`);
        break;
      case 'bpm':
        out.push(chart.bpm === e.value ? e.text : `bpm ${formatNumber(chart.bpm)}`);
        break;
      case 'offset':
        out.push(chart.offset === e.value ? e.text : `offset ${formatNumber(chart.offset)}`);
        break;
      case 'item': {
        const item = current.get(i);
        if (!item) break;
        const text = formatItem(e.kind, item);
        out.push(text === e.sig ? e.text : text);
        break;
      }
      case 'row': {
        if (e.bars.every((b) => !changed.has(b))) out.push(e.text);
        else {
          const keep = e.bars.filter((b) => !changed.has(b));
          if (keep.length) {
            const colon = e.text.indexOf(':');
            const indent = e.text.match(/^\s*/)[0];
            out.push(indent + keep.join(',') + e.text.slice(colon));
          }
          const regen = e.bars.filter((b) => changed.has(b) && owner.get(b) === e && byBar.has(b));
          out.push(...formatBars(regen, e.slotCount, keep.length ? '' : e.comment));
        }
        out.push(...formatBars(after.get(e) ?? []));
        break;
      }
    }
    if (i >= 0 && insertAt.has(i)) out.push(...insertAt.get(i));
  });
  if (!leadingWritten) out.push(...formatBars(leading));

  return out.join(chart.eol) + (chart.finalNewline || out.length === 0 ? chart.eol : '');
}

// 保存したテキストを新しい基準にする（項目の src と、変更を見分けるための元の内容を付け直す）
export function rebase(chart, text) {
  const parsed = parseChart(text);
  for (const key of Object.values(ITEM_KINDS)) chart[key] = parsed[key];
  chart.entries = parsed.entries;
  chart.orig = parsed.orig;
  chart.eol = parsed.eol;
  chart.finalNewline = parsed.finalNewline;
}

// 新しい譜面の雛形（標準の4レーン d-1..d-4）
// artist と preview（preview 行の値のまま）は同じ曲の譜面から引き継ぐ
export function newChartText({ title, artist = null, music, difficulty = null, level = null, preview = null, bpm = DEFAULT_BPM, offset = DEFAULT_OFFSET }) {
  return [
    `# NOLANE 譜面: ${title}`,
    '#',
    '# 書式は Docs/ChartFormat.md',
    '',
    `title ${title}`,
    ...(artist ? [`artist ${artist}`] : []),
    `music ${music}`,
    ...(difficulty ? [`difficulty ${difficulty}`] : []),
    ...(level != null ? [`level ${formatLevel(level)}`] : []),
    ...(preview ? [`preview ${preview}`] : []),
    `bpm ${formatNumber(bpm)}`,
    `offset ${formatNumber(offset)}`,
    '',
    'lane d-1..d-4',
    'group main d-1..d-4',
    'pos d-1..d-4 -2.25,-0.75,0.75,2.25 -3.6',
    '',
  ].join('\n');
}

// 同じレーンで重なっているノーツ（同時刻、または HOLD の途中に始まるもの）
export function findOverlaps(notes) {
  const bad = new Set();
  const byLane = new Map();
  for (const n of notes) {
    if (!byLane.has(n.lane)) byLane.set(n.lane, []);
    byLane.get(n.lane).push(n);
  }
  for (const list of byLane.values()) {
    list.sort((a, b) => a.tick - b.tick);
    let prev = null;
    for (const n of list) {
      if (prev && n.tick < prev.tick + Math.max(prev.len, 1)) {
        bad.add(prev);
        bad.add(n);
      }
      if (!prev || n.tick + n.len > prev.tick + prev.len) prev = n;
    }
  }
  return bad;
}

export { isNumber };

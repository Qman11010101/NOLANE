import {
  TPB, MAX_DIVISION, ITEM_KINDS, parseChart, serializeChart, newChartText, findOverlaps, buildLayout, parseItemLine, formatItem,
  rebase, tickToSec, secToTick, previewSeconds, formatNumber, laneSpec, isSupportedDivision, parseLanes, MAX_SETS, MAX_ANY_LANES, applyEase, buildScrolls,
  DEFAULT_PREVIEW, DIFFICULTIES, DEFAULT_DIFFICULTY, DIFFICULTY_NAMES, parseLevel, formatLevel,
} from './chart.js';
import { HIDDEN_ALPHA, appearItems, showFrom, hideAt, visibilityRuns } from './visibility.js';

// 色はゲーム本体（NolaneGame.cs）に合わせる
// 専用キーの番号 0〜5（S D F J K L）の色。1〜4 が標準、0 と 5 は特殊な用途の追加キー
const KEY_COLORS = ['#61e0cc', '#4fc2f7', '#f58fb0', '#ffd64f', '#a6d6a6', '#9eadff'];
const ANY_COLOR = '#ffb300';
// Pノーツの枠の色（本体はレーンの色のまま）
const P_FRAME_COLOR = '#ff40f2';
const KEY_NAMES = 'SDFJKL';
const MOTION_COLORS = {
  pos: '#4fc3f7', x: '#4fc3f7', y: '#4fc3f7', rot: '#ffb74d', scale: '#81c784', sy: '#81c784',
  alpha: '#e0e0e0', wave: '#ba68c8', jitter: '#f06292',
};

const HEADER_H = 30;
const JUDGE_FROM_BOTTOM = 140;
const BAR_COL_W = 56;
const WAVE_COL_W = 84;
const SPEED_COL_W = 76;
const MOTION_COL_W = 132;
const GROUP_GAP = 14;
const SUBGROUP_GAP = 5;
const HEAD_H = 9;
const TOOLS = ['select', 'tap', 'hold', 'speed', 'p'];
// [ ] で切り替える分割。ほかの分割（1980 まで）は欄に直接入れる
const SNAPS = [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 1920, 1980];
// ゲーム画面（NolaneGame.cs）の寸法
const VIEW_W = 19.2;
const VIEW_H = 10.8;
const LANE_LENGTH = 9;
const SPEED_UNIT = 2;

const $ = (id) => document.getElementById(id);
const canvas = $('timeline');
const g = canvas.getContext('2d');
const stageCanvas = $('stage');
const sg = stageCanvas.getContext('2d');

// 譜面ファイルの一覧（name title music difficulty level musicFound）。曲名・難易度の順に並べる
let chartList = [];

const state = {
  name: null,
  chart: null,
  // buildLayout の結果（レーン一覧と動き）
  stage: null,
  stageError: '',
  savedText: '',
  tool: 'tap',
  snap: 16,
  pxPerBar: 360,
  viewTick: 0,
  selection: new Set(),
  // 選択中のレーン・グループ・動きの項目
  itemSel: null,
  hover: null,
  drag: null,
  undo: [],
  redo: [],
  clipboard: null,
  overlaps: new Set(),
  noteCache: [],
  // レーンごとの見え方（visibilityRuns の結果）
  visibility: [],
  motionCols: { items: [], count: 1 },
};

const audio = {
  ctx: null,
  buffer: null,
  peaks: null,
  peaksPerSec: 200,
  gain: null,
  sfxGain: null,
  clicks: null,
  source: null,
  scheduled: [],
  playing: false,
  startCtxTime: 0,
  startSec: 0,
  startTick: 0,
  scheduledUntil: 0,
  rate: 1,
};

// ---------------------------------------------------------------- レーン

const lanes = () => state.stage?.lanes ?? [];
// レーンは正規の名前（d-<組>-<キー> / a-<番号>）で扱い、表示には lane.name（1組だけなら d-<キー>）を使う
const laneIndex = (id) => state.stage?.laneIndex.get(id) ?? -1;
const laneDef = (id) => lanes()[laneIndex(id)];
const laneName = (id) => laneDef(id)?.name ?? id;
const isKeyLane = (id) => (laneDef(id)?.key ?? -1) >= 0;

function laneColor(id) {
  const key = laneDef(id)?.key ?? -1;
  return key >= 0 ? KEY_COLORS[key % KEY_COLORS.length] : ANY_COLOR;
}

// 列の間のすき間。専用キーと任意キーの境目と、専用キーの組の境目で広げ、任意キーは4本ごとに少し空ける
function laneGaps() {
  const list = lanes();
  let anyRun = 0;
  return list.map((lane, i) => {
    const prev = list[i - 1];
    if (lane.key < 0) anyRun++;
    if (!prev) return 0;
    if ((lane.key < 0) !== (prev.key < 0)) {
      anyRun = lane.key < 0 ? 1 : 0;
      return GROUP_GAP;
    }
    if (lane.key >= 0) return lane.set !== prev.set ? GROUP_GAP : 0;
    return (anyRun - 1) % 4 === 0 ? SUBGROUP_GAP : 0;
  });
}

// 左右反転の対応。同じ組の中で キー 1↔4、2↔3、0↔5
function mirrorMap() {
  const map = new Map();
  for (const lane of lanes()) {
    if (lane.key < 0) continue;
    const mirrored = `d-${lane.set}-${5 - lane.key}`;
    if (laneIndex(mirrored) >= 0) map.set(lane.id, mirrored);
  }
  return map;
}

const toSpec = (ids) => laneSpec(ids, state.stage?.multiSet ?? false);

// ---------------------------------------------------------------- タイムラインの配置

let layout = null;

const fixedWidth = () => BAR_COL_W + WAVE_COL_W + SPEED_COL_W + MOTION_COL_W + GROUP_GAP * 3 + laneGaps().reduce((a, b) => a + b, 0);
const laneWidthFor = (width) => Math.max(18, Math.min(34, Math.floor((width - fixedWidth()) / Math.max(1, lanes().length))));

function computeLayout() {
  const width = canvas.clientWidth;
  const laneW = laneWidthFor(width);
  const map = new Map();
  const gaps = laneGaps();
  let x = BAR_COL_W + WAVE_COL_W + GROUP_GAP;
  lanes().forEach((lane, i) => {
    x += gaps[i];
    map.set(lane.id, x);
    x += laneW;
  });
  const lanesStart = BAR_COL_W + WAVE_COL_W + GROUP_GAP;
  const speedX = x + GROUP_GAP;
  const motionX = speedX + SPEED_COL_W + GROUP_GAP;
  layout = { laneW, lanes: map, lanesStart, lanesEnd: x, speedX, motionX, height: canvas.clientHeight, width };
}

const judgeY = () => layout.height - JUDGE_FROM_BOTTOM;
const tickToY = (tick) => judgeY() - ((tick - state.viewTick) / TPB) * state.pxPerBar;
const yToTick = (y) => state.viewTick + ((judgeY() - y) / state.pxPerBar) * TPB;
const snapStep = () => TPB / state.snap;
const snapTick = (tick) => Math.round(tick / snapStep()) * snapStep();

function laneAtX(x) {
  for (const [lane, left] of layout.lanes) if (x >= left && x < left + layout.laneW) return lane;
  return null;
}

function minTick() {
  return Math.min(0, Math.floor(secToTick(state.chart, 0) / TPB) * TPB);
}

function maxTick() {
  let end = TPB * 8;
  if (audio.buffer) end = Math.max(end, secToTick(state.chart, audio.buffer.duration));
  for (const n of state.chart.notes) end = Math.max(end, n.tick + n.len);
  return end + TPB;
}

function setViewTick(tick) {
  state.viewTick = Math.max(minTick(), Math.min(maxTick(), tick));
  render();
}

// ---------------------------------------------------------------- 描画

let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    draw();
  });
}

// 全レーンが入らない幅では横にスクロールさせる
function resizeCanvas() {
  const wrap = $('timeline-wrap');
  const avail = wrap.clientWidth;
  canvas.style.width = `${Math.max(avail, fixedWidth() + laneWidthFor(avail) * lanes().length)}px`;
  canvas.style.height = `${wrap.clientHeight}px`;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  stageCanvas.width = Math.round(stageCanvas.clientWidth * dpr);
  stageCanvas.height = Math.round(stageCanvas.clientHeight * dpr);
  sg.setTransform(dpr, 0, 0, dpr, 0, 0);
  computeLayout();
  render();
}

function draw() {
  if (audio.playing) updatePlayback();
  const { width, height, laneW } = layout;
  g.fillStyle = '#121318';
  g.fillRect(0, 0, width, height);
  if (!state.chart) {
    drawStage();
    return;
  }

  const chart = state.chart;
  const top = yToTick(0);
  const bottom = yToTick(height);

  // レーン背景
  for (const [lane, x] of layout.lanes) {
    const odd = laneIndex(lane) % 2;
    g.fillStyle = isKeyLane(lane) ? (odd ? '#1c1f27' : '#191b22') : odd ? '#1d1b17' : '#1a1814';
    g.fillRect(x, 0, laneW, height);
  }
  drawLaneVisibility(bottom, top);
  g.fillStyle = '#16171c';
  g.fillRect(layout.speedX, 0, SPEED_COL_W, height);
  g.fillRect(layout.motionX, 0, MOTION_COL_W, height);
  g.fillRect(BAR_COL_W, 0, WAVE_COL_W, height);

  // 曲の範囲外
  const songStart = tickToY(secToTick(chart, 0));
  if (songStart < height) {
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.fillRect(BAR_COL_W, songStart, width - BAR_COL_W, height - songStart);
  }
  if (audio.buffer) {
    const songEnd = tickToY(secToTick(chart, audio.buffer.duration));
    if (songEnd > 0) {
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(BAR_COL_W, 0, width - BAR_COL_W, songEnd);
    }
  }

  drawWaveform();
  drawGrid(bottom, top);
  drawSpeeds(bottom, top);
  drawMotions(bottom, top);
  drawNotes(bottom, top);
  drawHover();

  if (state.drag?.type === 'box') {
    const { x0, y0, x1, y1 } = state.drag;
    g.strokeStyle = '#4fc3f7';
    g.fillStyle = 'rgba(79,195,247,0.12)';
    g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    g.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
  }

  // 再生位置
  const jy = judgeY();
  g.fillStyle = audio.playing ? '#ff5252' : '#4fc3f7';
  g.fillRect(BAR_COL_W, jy - 1, width - BAR_COL_W, 2);
  g.beginPath();
  g.moveTo(BAR_COL_W - 8, jy - 6);
  g.lineTo(BAR_COL_W, jy);
  g.lineTo(BAR_COL_W - 8, jy + 6);
  g.fill();

  drawHeader();
  drawStage();
  updateClock();
  updateStatus();
  refreshListActive();
  if (audio.playing) render();
}

let hatch = null;
function hatchPattern() {
  if (hatch) return hatch;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 8;
  const tg = tile.getContext('2d');
  tg.strokeStyle = 'rgba(255,255,255,0.09)';
  tg.beginPath();
  tg.moveTo(0, 8);
  tg.lineTo(8, 0);
  tg.stroke();
  hatch = g.createPattern(tile, 'repeat');
  return hatch;
}

// レーンが隠れている（alpha がほぼ 0）区間は斜線、半透明の区間は暗くする
function drawLaneVisibility(bottom, top) {
  for (const [lane, x] of layout.lanes) {
    for (const run of state.visibility[laneIndex(lane)] ?? []) {
      if (run.alpha >= 0.98 || run.to < bottom || run.from > top) continue;
      const y0 = tickToY(Math.min(run.to, top));
      const y1 = tickToY(Math.max(run.from, bottom));
      g.fillStyle = `rgba(0,0,0,${0.55 * (1 - run.alpha)})`;
      g.fillRect(x, y0, layout.laneW, y1 - y0);
      if (run.alpha <= HIDDEN_ALPHA) {
        g.fillStyle = hatchPattern();
        g.fillRect(x, y0, layout.laneW, y1 - y0);
      }
    }
  }
}

function drawWaveform() {
  if (!audio.peaks) return;
  const { peaks, peaksPerSec } = audio;
  const center = BAR_COL_W + WAVE_COL_W / 2;
  const half = WAVE_COL_W / 2 - 4;
  g.fillStyle = '#3b6f86';
  for (let y = HEADER_H; y < layout.height; y += 2) {
    const s0 = tickToSec(state.chart, yToTick(y + 2));
    const s1 = tickToSec(state.chart, yToTick(y));
    let i0 = Math.max(0, Math.floor(s0 * peaksPerSec));
    const i1 = Math.min(peaks.length, Math.ceil(s1 * peaksPerSec));
    let peak = 0;
    for (; i0 < i1; i0++) if (peaks[i0] > peak) peak = peaks[i0];
    if (peak > 0) {
      const w = Math.max(1, peak * half);
      g.fillRect(center - w, y, w * 2, 2);
    }
  }
}

function drawGrid(bottom, top) {
  const step = snapStep();
  const beat = TPB / 4;
  const stepPx = (step / TPB) * state.pxPerBar;
  const x0 = layout.lanesStart;
  const x1 = layout.motionX + MOTION_COL_W;
  g.font = '12px "Segoe UI", sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'right';
  const first = Math.floor(bottom / step) * step;
  for (let t = first; t <= top; t += step) {
    const y = Math.round(tickToY(t)) + 0.5;
    if (t % TPB === 0) {
      g.fillStyle = '#7d8495';
      g.fillRect(x0, y - 0.5, x1 - x0, 1.5);
      g.fillStyle = '#c9cdd6';
      g.fillText(String(t / TPB), BAR_COL_W - 10, y);
    } else if (t % beat === 0) {
      g.fillStyle = '#454a57';
      g.fillRect(x0, y - 0.5, x1 - x0, 1);
      g.fillStyle = '#5f6573';
      g.fillRect(BAR_COL_W - 18, y - 0.5, 8, 1);
    } else if (stepPx >= 5) {
      g.fillStyle = '#272a33';
      g.fillRect(x0, y - 0.5, x1 - x0, 1);
    }
  }
}

function drawSpeeds(bottom, top) {
  g.font = '12px "Segoe UI", sans-serif';
  g.textAlign = 'left';
  g.textBaseline = 'bottom';
  for (const s of state.chart.speeds) {
    if (s.tick < bottom - TPB || s.tick > top + TPB) continue;
    const y = Math.round(tickToY(s.tick)) + 0.5;
    const selected = state.selection.has(s);
    // 全レーンの速度変化は全部の列に、対象のあるものはそのレーンの列にだけ線を引く
    g.strokeStyle = selected ? '#ffffff' : s.targets ? 'rgba(206,147,216,0.7)' : 'rgba(129,212,250,0.45)';
    g.setLineDash([4, 4]);
    g.beginPath();
    if (s.targets) {
      for (const i of state.stage?.resolveLanes(s.targets) ?? []) {
        const x = layout.lanes.get(lanes()[i].id);
        g.moveTo(x, y);
        g.lineTo(x + layout.laneW, y);
      }
      g.moveTo(layout.lanesEnd, y);
    } else g.moveTo(layout.lanesStart, y);
    g.lineTo(layout.speedX + SPEED_COL_W, y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = s.mult === 0 ? '#ff8a65' : s.mult < 0 ? '#ef5350' : s.targets ? '#ce93d8' : '#81d4fa';
    g.fillRect(layout.speedX, y - 2, SPEED_COL_W, 3);
    g.fillText(`×${formatNumber(s.mult)}${s.targets ? ` ${s.targets}` : ''}`, layout.speedX + 4, y - 3, SPEED_COL_W - 6);
  }
}

// 時刻のある動きの行を、重ならないよう細い列に詰めて並べる
function packMotions() {
  const timed = state.chart.motions.filter((m) => m.tick != null).sort((a, b) => a.tick - b.tick);
  const ends = [];
  const items = timed.map((item) => {
    const end = item.tick + Math.max(item.len, TPB / 32);
    let col = ends.findIndex((e) => e <= item.tick);
    if (col < 0) col = ends.push(end) - 1;
    else ends[col] = end;
    return { item, col };
  });
  state.motionCols = { items, count: Math.max(1, ends.length) };
}

const motionColWidth = () => Math.max(4, Math.min(14, (MOTION_COL_W - 4) / state.motionCols.count));

function motionRect({ item, col }) {
  const w = motionColWidth();
  const x = layout.motionX + 2 + col * w;
  const y = tickToY(item.tick);
  const yEnd = Math.min(y - 3, tickToY(item.tick + item.len));
  return { x, y, yEnd, w };
}

function drawMotions(bottom, top) {
  for (const entry of state.motionCols.items) {
    const { item } = entry;
    if (item.tick > top || item.tick + item.len < bottom - TPB / 4) continue;
    const { x, y, yEnd, w } = motionRect(entry);
    const selected = state.itemSel === item;
    g.globalAlpha = selected ? 1 : 0.75;
    g.fillStyle = MOTION_COLORS[item.cmd] ?? '#cccccc';
    g.fillRect(x, yEnd, w - 2, y - yEnd);
    g.globalAlpha = 1;
    if (selected) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2;
      g.strokeRect(x - 1, yEnd - 1, w, y - yEnd + 2);
      g.lineWidth = 1;
    }
  }
}

function noteRect(n) {
  const x = layout.lanes.get(n.lane);
  const y = tickToY(n.tick);
  const yEnd = tickToY(n.tick + n.len);
  return { x, y, yEnd, w: layout.laneW };
}

function drawNote(n, alpha = 1) {
  const { x, y, yEnd, w } = noteRect(n);
  if (x === undefined) return;
  const color = laneColor(n.lane);
  g.globalAlpha = alpha;
  if (n.kind === 'hold') {
    g.fillStyle = color;
    g.globalAlpha = alpha * 0.45;
    g.fillRect(x + w * 0.2, yEnd, w * 0.6, y - yEnd);
    g.globalAlpha = alpha;
    g.fillRect(x + 2, yEnd - 1, w - 4, 2);
  }
  g.globalAlpha = alpha;
  if (n.kind === 'p') {
    g.fillStyle = P_FRAME_COLOR;
    g.fillRect(x, y - HEAD_H / 2 - 3, w, HEAD_H + 6);
  }
  g.fillStyle = color;
  g.fillRect(x + 2, y - HEAD_H / 2, w - 4, HEAD_H);
  if (n.combo !== 1) {
    g.font = 'bold 10px "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillStyle = '#ffffff';
    g.fillText(`x${n.combo}`, x + w / 2, y - HEAD_H / 2 - 1);
  }
  g.globalAlpha = 1;
}

function drawNotes(bottom, top) {
  for (const n of state.chart.notes) {
    if (n.tick > top + TPB / 8 || n.tick + n.len < bottom - TPB / 8) continue;
    drawNote(n);
    const selected = state.selection.has(n);
    const overlap = state.overlaps.has(n);
    if ((selected || overlap) && layout.lanes.has(n.lane)) {
      const { x, y, yEnd, w } = noteRect(n);
      g.strokeStyle = overlap ? '#ff1744' : '#ffffff';
      g.lineWidth = 2;
      const y0 = (n.len ? yEnd : y) - HEAD_H / 2 - 1;
      g.strokeRect(x + 1, y0, w - 2, y + HEAD_H / 2 + 1 - y0);
      g.lineWidth = 1;
    }
  }
}

function drawHover() {
  const h = state.hover;
  if (!h || state.drag || audio.playing) return;
  if (h.area === 'lanes' && ['tap', 'hold', 'p'].includes(state.tool) && !h.note) {
    const len = state.tool === 'hold' ? snapStep() : 0;
    drawNote({ lane: h.lane, tick: h.tick, len, kind: state.tool, combo: 1 }, 0.4);
  } else if (h.area === 'speed' || (h.area === 'lanes' && state.tool === 'speed')) {
    const y = tickToY(h.tick);
    g.fillStyle = 'rgba(129,212,250,0.5)';
    g.fillRect(layout.speedX, y - 1.5, SPEED_COL_W, 3);
  } else if (h.area === 'seek') {
    const y = tickToY(h.tick);
    g.fillStyle = 'rgba(79,195,247,0.5)';
    g.fillRect(BAR_COL_W, y - 0.5, layout.width - BAR_COL_W, 1);
  }
}

function drawHeader() {
  g.fillStyle = '#1b1d24';
  g.fillRect(0, 0, layout.width, HEADER_H);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const highlight = highlightedLanes();
  for (const [lane, x] of layout.lanes) {
    const def = laneDef(lane);
    const cx = x + layout.laneW / 2;
    if (highlight.has(laneIndex(lane))) {
      g.fillStyle = '#2f4a5a';
      g.fillRect(x, 0, layout.laneW, HEADER_H);
    }
    // 上の段にレーン名の d- / a- を除いた部分（種類は色で分かる）、下の段に専用キーのキー名
    const short = def.name.slice(2);
    g.font = `${short.length > 3 ? 9 : 11}px "Segoe UI", sans-serif`;
    g.fillStyle = def.key >= 0 ? KEY_COLORS[def.key % 4] : '#d9a441';
    g.fillText(short, cx, 10, layout.laneW);
    if (def.key >= 0) {
      g.font = '10px "Segoe UI", sans-serif';
      g.fillStyle = '#9097a6';
      g.fillText(KEY_NAMES[def.key], cx, 23);
    }
  }
  g.font = '12px "Segoe UI", sans-serif';
  g.fillStyle = '#9097a6';
  g.fillText('小節', BAR_COL_W / 2, HEADER_H / 2);
  g.fillText('波形', BAR_COL_W + WAVE_COL_W / 2, HEADER_H / 2);
  g.fillText('速度', layout.speedX + SPEED_COL_W / 2, HEADER_H / 2);
  g.fillText('演出', layout.motionX + MOTION_COL_W / 2, HEADER_H / 2);
  g.fillStyle = '#30343f';
  g.fillRect(0, HEADER_H - 1, layout.width, 1);
}

// ---------------------------------------------------------------- ゲーム画面のプレビュー

// 選んでいる動きの行が動かすレーン、またはタイムラインでカーソルのあるレーン
function highlightedLanes() {
  const set = new Set();
  if (state.itemSel && state.stage && state.itemSel.targets) for (const i of state.stage.resolveLanes(state.itemSel.targets)) set.add(i);
  if (state.itemSel?.lanes || state.itemSel?.members) {
    for (const i of state.stage?.resolveLanes(state.itemSel.lanes ?? state.itemSel.members) ?? []) set.add(i);
  }
  if (state.hover?.lane) set.add(laneIndex(state.hover.lane));
  return set;
}

// レーンごとの流れた位置（ゲームの Chart.Scroll と同じ計算）と、ノーツの位置を前もって求める
function cacheNotes() {
  const chart = state.chart;
  const scrolls = state.stage ? buildScrolls(chart, state.stage) : [];
  state.scrolls = scrolls;
  state.noteCache = chart.notes
    .map((n) => {
      const lane = laneIndex(n.lane);
      const scroll = scrolls[lane] ?? ((t) => t);
      return {
        note: n,
        lane,
        end: tickToSec(chart, n.tick + n.len),
        s0: scroll(tickToSec(chart, n.tick)),
        s1: scroll(tickToSec(chart, n.tick + n.len)),
      };
    })
    .filter((c) => c.lane >= 0);
}

function cacheVisibility() {
  state.visibility = state.stage ? visibilityRuns(state.chart, state.stage) : [];
}

function drawStage() {
  const w = stageCanvas.clientWidth;
  const h = stageCanvas.clientHeight;
  sg.fillStyle = '#0a0a14';
  sg.fillRect(0, 0, w, h);
  if (!state.chart || !state.stage) return;
  const chart = state.chart;
  const k = w / VIEW_W;
  const now = tickToSec(chart, state.viewTick);
  const unit = (Number($('hispeed').value) || 4) * SPEED_UNIT;

  const highlight = highlightedLanes();
  const labels = $('labels').checked;
  const byLane = new Map();
  for (const c of state.noteCache) {
    if (!byLane.has(c.lane)) byLane.set(c.lane, []);
    byLane.get(c.lane).push(c);
  }
  const labelAt = [];

  lanes().forEach((def, i) => {
    const st = state.stage.evaluate(i, now);
    const sNow = (state.scrolls[i] ?? ((x) => x))(now);
    const color = laneColor(def.id);
    const width = def.width;
    const cx = w / 2 + st.x * k;
    const cy = h / 2 - st.y * k;
    sg.save();
    sg.translate(cx, cy);
    sg.rotate((-st.rot * Math.PI) / 180);
    sg.scale(st.scale * k, -st.scale * st.sy * k);
    if (st.alpha > 0.005) {
      sg.globalAlpha = 0.3 * st.alpha;
      sg.fillStyle = color;
      sg.fillRect(-width / 2, 0, width, LANE_LENGTH);
      sg.globalAlpha = st.alpha;
      sg.fillStyle = '#ffffff';
      sg.fillRect(-width / 2, -0.04, width, 0.08);
      sg.fillStyle = color;
      sg.globalAlpha = 0.8 * st.alpha;
      sg.fillRect(-width * 0.45, -0.75, width * 0.9, 0.6);
    }
    if (highlight.has(i)) {
      sg.globalAlpha = 1;
      sg.strokeStyle = '#ffffff';
      sg.lineWidth = 0.12;
      sg.strokeRect(-width / 2, -0.75, width, LANE_LENGTH + 0.75);
    }
    // ノーツはレーンを隠していても見える（ゲームと同じ）
    sg.globalAlpha = 1;
    for (const c of byLane.get(i) ?? []) {
      const n = c.note;
      const y0 = (c.s0 - sNow) * unit;
      const y1 = (c.s1 - sNow) * unit;
      if (y0 > LANE_LENGTH || (n.kind !== 'hold' ? y0 < -0.3 : c.end < now)) continue;
      if (n.kind === 'hold') {
        sg.fillStyle = color;
        sg.globalAlpha = 0.55;
        const from = Math.max(0, y0);
        const bw = width * 0.7;
        sg.fillRect(-bw / 2, from, bw, Math.min(y1, LANE_LENGTH) - from);
        sg.globalAlpha = 1;
      }
      if (y0 >= -0.3) {
        const hh = n.combo >= 25 ? 0.42 : 0.26;
        if (n.kind === 'p') {
          sg.fillStyle = P_FRAME_COLOR;
          sg.fillRect(-width * 0.497, y0 - hh * 0.8, width * 0.994, hh * 1.6);
        }
        sg.fillStyle = color;
        sg.fillRect(-width * 0.46, y0 - hh / 2, width * 0.92, hh);
      }
    }
    sg.restore();
    if (labels && (st.alpha > 0.05 || highlight.has(i)) && cx > -20 && cx < w + 20 && cy > -20 && cy < h + 20) labelAt.push([def.name, cx, cy, color]);
  });

  sg.globalAlpha = 1;
  sg.font = 'bold 10px "Segoe UI", sans-serif';
  sg.textAlign = 'center';
  sg.textBaseline = 'middle';
  for (const [name, x, y, color] of labelAt) {
    const half = sg.measureText(name).width / 2 + 2;
    sg.fillStyle = 'rgba(0,0,0,0.6)';
    sg.fillRect(x - half, y - 6, half * 2, 12);
    sg.fillStyle = color;
    sg.fillText(name, x, y);
  }
  if (state.stageError) {
    sg.fillStyle = 'rgba(80,0,0,0.75)';
    sg.fillRect(0, h - 22, w, 22);
    sg.fillStyle = '#ffffff';
    sg.font = '11px "Segoe UI", sans-serif';
    sg.textAlign = 'left';
    sg.fillText(state.stageError, 6, h - 11);
  }
}

// ---------------------------------------------------------------- 表示の更新

function formatClock(sec) {
  const sign = sec < 0 ? '-' : '';
  sec = Math.abs(sec);
  const m = Math.floor(sec / 60);
  return `${sign}${m}:${(sec - m * 60).toFixed(3).padStart(6, '0')}`;
}

function formatPosition(tick) {
  const bar = Math.floor(tick / TPB);
  const rest = tick - bar * TPB;
  const slot = rest / snapStep();
  const slotText = Number.isInteger(slot) ? `${slot}/${state.snap}` : `${formatNumber((rest / TPB) * 16)}/16`;
  return `小節 ${bar}  ${slotText}`;
}

function updateClock() {
  $('clock').textContent = formatClock(tickToSec(state.chart, state.viewTick));
}

function updateStatus() {
  const h = state.hover;
  const parts = [`再生位置 ${formatPosition(Math.round(state.viewTick))}`];
  if (h && h.area !== 'none') {
    parts.push(`カーソル ${formatPosition(h.tick)}  ${formatClock(tickToSec(state.chart, h.tick))}`);
    if (h.lane) {
      const def = laneDef(h.lane);
      parts.push(def.key >= 0 ? `レーン ${def.name}（${KEY_NAMES[def.key]}）` : `レーン ${def.name}（任意キー）`);
    }
    if (h.motion) parts.push(formatItem('motion', h.motion.item));
  }
  $('status').textContent = parts.join('　|　');
}

// 同じ音声のほかの譜面（保存済みのファイルから）と、難易度が重なっていないか
function difficultyInfo(chart) {
  const music = musicOf();
  const difficulty = chart.difficulty ?? DEFAULT_DIFFICULTY;
  const others = chartList.filter((c) => c.name !== state.name && c.music === music);
  const clash = others.filter((c) => c.difficulty === difficulty).map((c) => `${c.name}.txt`);
  const parts = [];
  if (chart.level == null) parts.push('レベルが未設定です。');
  if (clash.length) parts.push(`${clash.join('、')} も同じ曲の ${DIFFICULTY_NAMES[difficulty]} です（ゲームではファイル名順で先の1つだけが出る）。`);
  if (others.length) {
    const list = others
      .sort((a, b) => DIFFICULTIES.indexOf(a.difficulty) - DIFFICULTIES.indexOf(b.difficulty))
      .map((c) => `${DIFFICULTY_NAMES[c.difficulty]} ${formatLevel(c.level) ?? '-'}（${c.name}）`);
    parts.push(`この曲のほかの譜面: ${list.join(' / ')}`);
  }
  return parts.join(' ');
}

function updatePanels() {
  const chart = state.chart;
  $('dirty').hidden = !isDirty();
  document.title = `${isDirty() ? '● ' : ''}${state.name ?? ''} - NOLANE 譜面エディタ`;

  if (document.activeElement !== $('bpm')) $('bpm').value = chart ? chart.bpm : '';
  if (document.activeElement !== $('offset')) $('offset').value = chart ? chart.offset : '';
  if (document.activeElement !== $('title')) $('title').value = chart?.title ?? '';
  $('title').placeholder = state.name ?? '';
  if (document.activeElement !== $('artist')) $('artist').value = chart?.artist ?? '';
  updateSongPreviewPanel();
  if (jacketMusic !== musicOf()) loadJacket();
  $('difficulty').value = chart?.difficulty ?? DEFAULT_DIFFICULTY;
  if (document.activeElement !== $('level')) $('level').value = chart?.level != null ? formatLevel(chart.level) : '';
  $('difficulty-info').textContent = chart ? difficultyInfo(chart) : '';

  const notes = selectedNotes();
  const speeds = [...state.selection].filter((s) => !s.lane);
  $('selection-count').textContent = speeds.length ? `${notes.length}（速度 ${speeds.length}）` : notes.length;
  $('selection-panel').classList.toggle('empty', state.selection.size === 0);
  const same = (key) => (notes.length && notes.every((n) => n[key] === notes[0][key]) ? notes[0][key] : null);
  const kind = same('kind');
  $('sel-kind').value = kind ?? '';
  $('sel-kind').disabled = !notes.length;
  $('sel-combo').disabled = !notes.length;
  $('sel-mirror').disabled = !notes.length;
  const mult = speeds.length && speeds.every((s) => s.mult === speeds[0].mult) ? speeds[0].mult : null;
  $('sel-speed').value = mult ?? '';
  $('sel-speed').disabled = !speeds.length;
  const targets = speeds.length && speeds.every((s) => (s.targets ?? '') === (speeds[0].targets ?? '')) ? speeds[0].targets ?? '' : '';
  if (document.activeElement !== $('sel-speed-targets')) $('sel-speed-targets').value = targets;
  $('sel-speed-targets').disabled = !speeds.length;
  const len = same('len');
  $('sel-length').value = len ? formatNumber(len / snapStep()) : '';
  $('sel-length').disabled = !notes.length || notes.every((n) => n.kind !== 'hold');
  $('sel-length-unit').textContent = `${state.snap}分`;
  const combo = same('combo');
  $('sel-combo').value = combo ?? '';

  if (!chart) return;
  const counts = { tap: 0, hold: 0, p: 0 };
  let comboSum = 0;
  let lastEnd = 0;
  for (const n of chart.notes) {
    counts[n.kind]++;
    // HOLD は始点と8分ごとの途中判定点（終点より前）それぞれでコンボ増加量を全量加算する
    comboSum += n.kind === 'hold' ? n.combo * Math.ceil(n.len / (TPB / 8)) : n.combo;
    lastEnd = Math.max(lastEnd, n.tick + n.len);
  }
  const stats = [
    ['ノーツ', chart.notes.length],
    ['TAP / HOLD / P', `${counts.tap} / ${counts.hold} / ${counts.p}`],
    ['コンボ合計', comboSum],
    ['レーン', lanes().length],
    ['演出の行', chart.motions.length],
    ['速度変化', chart.speeds.length],
    ['最後のノーツ', chart.notes.length ? `${formatClock(tickToSec(chart, lastEnd))}（小節 ${Math.floor(lastEnd / TPB)}）` : '—'],
    ['重なり', state.overlaps.size, state.overlaps.size > 0],
  ];
  $('stats').innerHTML = '';
  for (const [label, value, warn] of stats) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (warn) dd.className = 'warn';
    $('stats').append(dt, dd);
  }
}

function showBanner(message, kind = '') {
  const banner = $('banner');
  banner.hidden = !message;
  banner.textContent = message ?? '';
  banner.className = `banner ${kind}`;
  requestAnimationFrame(resizeCanvas);
}

// ---------------------------------------------------------------- レーンと演出の行

// 一覧に出す項目: レーン、グループ、初期値、時刻のある動き（時刻順）
function listItems() {
  const chart = state.chart;
  const initial = chart.motions.filter((m) => m.tick == null);
  const timed = [
    ...chart.motions.filter((m) => m.tick != null).map((item) => ({ kind: 'motion', item })),
    ...chart.speeds.map((item) => ({ kind: 'speed', item })),
  ].sort((a, b) => a.item.tick - b.item.tick);
  return [
    ...chart.lanes.map((item) => ({ kind: 'lane', item })),
    ...chart.groups.map((item) => ({ kind: 'group', item })),
    ...initial.map((item) => ({ kind: 'motion', item })),
    ...timed,
  ];
}

const isNear = (item) => {
  if (item.tick == null) return true;
  const margin = TPB * 2;
  return state.viewTick >= item.tick - margin && state.viewTick <= item.tick + (item.len ?? 0) + margin;
};

let listEntries = [];
function renderItemList() {
  const list = $('item-list');
  list.innerHTML = '';
  if (!state.chart) return;
  const near = $('item-near').checked;
  listEntries = listItems().filter(({ item }) => !near || isNear(item));
  for (const [i, { kind, item }] of listEntries.entries()) {
    const li = document.createElement('li');
    li.textContent = formatItem(kind, item);
    li.dataset.index = i;
    if (item === state.itemSel) li.classList.add('selected');
    list.append(li);
  }
  lastActiveTick = null;
  refreshListActive();
}

// 再生位置で動いている行に印を付ける（再生中は間引く）
let lastActiveTick = null;
let lastActiveAt = 0;
function refreshListActive() {
  if (!state.chart || $('tab-layout').hidden) return;
  const now = performance.now();
  if (lastActiveTick === state.viewTick || (audio.playing && now - lastActiveAt < 200)) return;
  if ($('item-near').checked && lastActiveTick !== null && Math.abs(lastActiveTick - state.viewTick) > TPB / 2) {
    lastActiveTick = state.viewTick;
    renderItemList();
    return;
  }
  lastActiveTick = state.viewTick;
  lastActiveAt = now;
  const lis = $('item-list').children;
  listEntries.forEach(({ item }, i) => {
    const active = item.tick != null && state.viewTick >= item.tick && state.viewTick <= item.tick + (item.len ?? 0);
    lis[i]?.classList.toggle('active', active);
  });
}

function selectItem(item, { scroll = true } = {}) {
  state.itemSel = item;
  const kind = item ? kindOf(item) : null;
  setItemText(item ? formatItem(kind, item) : '');
  $('item-error').textContent = '';
  updateItemButtons();
  setTab('layout');
  // 一覧に出ている行なら作り直さずに印だけ付け替える（ダブルクリックが効くように）
  const shown = listEntries.findIndex((e) => e.item === item);
  if (item && shown < 0) renderItemList();
  else listEntries.forEach((e, i) => $('item-list').children[i]?.classList.toggle('selected', e.item === item));
  if (scroll && item) $('item-list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  render();
}

function kindOf(item) {
  for (const [kind, key] of Object.entries(ITEM_KINDS)) if (state.chart[key].includes(item)) return kind;
  return null;
}

function updateItemButtons() {
  $('item-apply').disabled = !state.itemSel;
  $('item-delete').disabled = !state.itemSel;
}

// 変更後の譜面が読めるか確かめる。読めなければ理由を返す
function validate(candidate) {
  try {
    const stage = buildLayout(candidate);
    for (const n of candidate.notes) if (!stage.laneIndex.has(n.lane)) return `レーン '${n.lane}' にノーツがあるので、このレーンはなくせません`;
    return '';
  } catch (err) {
    return err.message;
  }
}

function replaceItem(oldItem, text) {
  let parsed;
  try {
    parsed = parseItemLine(text);
  } catch (err) {
    $('item-error').textContent = err.message.replace(/^0 行目: /, '');
    return;
  }
  const chart = state.chart;
  const oldKind = oldItem ? kindOf(oldItem) : null;
  const next = { ...chart };
  for (const key of Object.values(ITEM_KINDS)) next[key] = [...chart[key]];
  const newItem = parsed.item;
  if (oldItem && oldKind === parsed.kind) {
    newItem.src = oldItem.src;
    const list = next[ITEM_KINDS[oldKind]];
    list[list.indexOf(oldItem)] = newItem;
  } else {
    if (oldItem) next[ITEM_KINDS[oldKind]] = next[ITEM_KINDS[oldKind]].filter((x) => x !== oldItem);
    next[ITEM_KINDS[parsed.kind]].push(newItem);
  }
  const error = validate(next);
  if (error) {
    $('item-error').textContent = error;
    return;
  }
  edit(() => {
    for (const key of Object.values(ITEM_KINDS)) chart[key] = next[key];
  });
  selectItem(newItem);
}

function deleteItem(item) {
  const chart = state.chart;
  const kind = kindOf(item);
  if (!kind) return;
  const next = { ...chart, [ITEM_KINDS[kind]]: chart[ITEM_KINDS[kind]].filter((x) => x !== item) };
  const error = validate(next);
  if (error) {
    $('item-error').textContent = error;
    return;
  }
  edit(() => (chart[ITEM_KINDS[kind]] = next[ITEM_KINDS[kind]]));
  selectItem(null);
}

// ---------------------------------------------------------------- レーンの数

const STANDARD_X = { 0: -3.75, 1: -2.25, 2: -0.75, 3: 0.75, 4: 2.25, 5: 3.75 };
const JUDGE_Y = -3.6;

function laneCounts() {
  const sets = [...new Set(lanes().filter((l) => l.key >= 0).map((l) => l.set))].sort((a, b) => a - b);
  const extra = sets.length > 0 && sets.every((s) => laneIndex(`d-${s}-0`) >= 0 && laneIndex(`d-${s}-5`) >= 0);
  const anyNumbers = lanes().filter((l) => l.key < 0).map((l) => l.number).sort((a, b) => a - b);
  return { sets, extra, anyNumbers };
}

function updateLaneCounts() {
  if (!state.chart) return;
  const { sets, extra, anyNumbers } = laneCounts();
  $('set-count').textContent = sets.length;
  $('set-extra').checked = extra;
  $('set-extra').disabled = !sets.length;
  if (document.activeElement !== $('any-count')) $('any-count').value = anyNumbers.length;
}

// 1つの行の対象（1-4,main など）を、なくすレーンを除いて書き直す。
// 値がカンマ区切りで対象ごとにあれば、その値も除く。行の対象がすべてなくなるなら null
function shrinkMotion(item, removed, multiSet) {
  const entries = [];
  const parts = [];
  for (const part of item.targets.split(',')) {
    if (!part.includes('-')) {
      entries.push(true);
      parts.push(part);
      continue;
    }
    const ids = parseLanes(part, 0);
    const kept = ids.filter((id) => !removed.has(id));
    for (const id of ids) entries.push(!removed.has(id));
    if (!kept.length) continue;
    const spec = kept.length === ids.length ? part : laneSpec(kept, multiSet);
    if (parseLanes(spec, 0).join() !== kept.join()) throw new Error(`「${formatItem('motion', item)}」の対象の並びを保てないので、先にこの行を直してください`);
    parts.push(spec);
  }
  if (!parts.length) return null;
  const filter = (spec) => {
    const values = spec.split(',');
    return values.length === 1 ? spec : values.filter((_, i) => entries[i]).join(',');
  };
  const next = { ...item, targets: parts.join(',') };
  if (item.amp) next.amp = filter(item.amp);
  else next.values = item.values.map(filter);
  return next;
}

// レーンを足し、消す。消すレーンを使っている group / 動きの行は書き直し、対象が残らない動きの行は消す
function changeLanes({ add = [], remove = [], positions = [] }) {
  const chart = state.chart;
  const removed = new Set(remove);
  const notes = chart.notes.filter((n) => removed.has(n.lane));
  if (notes.length) {
    const names = [...new Set(notes.map((n) => laneName(n.lane)))];
    $('lane-error').textContent = `${names.slice(0, 6).join(' ')}${names.length > 6 ? ' など' : ''} にノーツが ${notes.length} 個あるので、このレーンはなくせません`;
    return;
  }
  const multiSet = state.stage?.multiSet ?? false;
  const next = { ...chart, lanes: [], groups: [], motions: [] };
  // lane 行のない譜面は標準の4レーンなので、まずそれを行として書き出す
  const sourceLanes = chart.lanes.length ? chart.lanes : [{ lanes: 'd-1..d-4', width: null }];
  if (!chart.lanes.length) positions = [`pos d-1..d-4 ${[1, 2, 3, 4].map((k) => STANDARD_X[k]).join(',')} ${JUDGE_Y}`, ...positions];
  try {
    for (const item of sourceLanes) {
      const ids = parseLanes(item.lanes, 0);
      const kept = ids.filter((id) => !removed.has(id));
      if (!kept.length) continue;
      next.lanes.push(kept.length === ids.length ? item : { ...item, lanes: laneSpec(kept, multiSet) });
    }
    for (const item of chart.groups) {
      const ids = item.members ? parseLanes(item.members, 0) : [];
      const kept = ids.filter((id) => !removed.has(id));
      next.groups.push(kept.length === ids.length ? item : { ...item, members: kept.length ? laneSpec(kept, multiSet) : '' });
    }
    for (const item of chart.motions) {
      const shrunk = shrinkMotion(item, removed, multiSet);
      if (shrunk) next.motions.push(shrunk);
    }
    // 対象のある速度変化も同じように書き直し、対象が残らなければ消す
    next.speeds = [];
    for (const item of chart.speeds) {
      if (!item.targets) {
        next.speeds.push(item);
        continue;
      }
      const shrunk = shrinkMotion({ ...item, values: [] }, removed, multiSet);
      if (shrunk) next.speeds.push({ ...item, targets: shrunk.targets });
    }
  } catch (err) {
    $('lane-error').textContent = err.message;
    return;
  }

  // 足すレーン: 専用キーは同じ組の行か最後の専用キーの行、任意キーは最後の任意キーの行に書き足す
  for (const id of add) {
    const isAny = id.startsWith('a-');
    const set = isAny ? 0 : Number(id.split('-')[1]);
    const owns = (item) => parseLanes(item.lanes, 0).some((x) => (isAny ? x.startsWith('a-') : x.startsWith(`d-${set}-`)));
    let at = next.lanes.findLastIndex(owns);
    if (at >= 0) {
      const ids = [...parseLanes(next.lanes[at].lanes, 0), id];
      const spec = laneSpec(ids, true);
      // 並びが変わらないときだけ同じ行に書き足す
      if (parseLanes(spec, 0).length === ids.length) {
        next.lanes[at] = { ...next.lanes[at], lanes: spec };
        continue;
      }
    }
    at = next.lanes.findLastIndex((item) => parseLanes(item.lanes, 0).some((x) => x.startsWith(isAny ? 'a-' : 'd-')));
    if (at < 0) at = isAny ? next.lanes.length - 1 : -1;
    next.lanes.splice(at + 1, 0, { lanes: id, width: null });
  }
  for (const line of positions) next.motions.push(parseItemLine(line).item);

  // 書き直した行と、組の数が 1 と 2 以上の間で変わったときの全部の行を、
  // 1組だけなら d-<キー>、2組以上なら d-<組>-<キー> の名前で書き直す
  const finalMulti = buildLayoutSafe(next)?.multiSet;
  if (finalMulti !== undefined) {
    next.lanes = next.lanes.map((item) =>
      chart.lanes.includes(item) && finalMulti === multiSet ? item : { ...item, lanes: laneSpec(parseLanes(item.lanes, 0), finalMulti) },
    );
  }
  // 足したレーンを再生位置から出すときは、曲の最初は隠しておく
  if (add.length && $('lane-appear').checked) {
    next.motions.push(...appearItems(laneSpec(add, finalMulti ?? true), snapTick(Math.max(0, state.viewTick)), visibilityLen()));
  }

  const error = validate(next);
  if (error) {
    $('lane-error').textContent = error;
    return;
  }
  $('lane-error').textContent = '';
  edit(() => {
    for (const key of ['lanes', 'groups', 'motions', 'speeds']) chart[key] = next[key];
  });
}

function buildLayoutSafe(chart) {
  try {
    return buildLayout(chart);
  } catch {
    return null;
  }
}

function addSet() {
  const { sets, extra } = laneCounts();
  const set = (sets.length ? Math.max(...sets) : 0) + 1;
  if (set > MAX_SETS) return ($('lane-error').textContent = `専用キーの組は ${MAX_SETS} までです`);
  const keys = extra ? [0, 1, 2, 3, 4, 5] : [1, 2, 3, 4];
  const ids = keys.map((k) => `d-${set}-${k}`);
  // 足した組は標準の並びに置く。位置は「レーンと演出」で変えられる
  const spec = laneSpec(ids, true);
  changeLanes({ add: ids, positions: [`pos ${spec} ${keys.map((k) => STANDARD_X[k]).join(',')} ${JUDGE_Y}`] });
}

function removeSet() {
  const { sets } = laneCounts();
  if (!sets.length) return;
  const set = Math.max(...sets);
  changeLanes({ remove: lanes().filter((l) => l.key >= 0 && l.set === set).map((l) => l.id) });
}

function setExtraKeys(on) {
  const { sets } = laneCounts();
  if (on) {
    const add = sets.flatMap((s) => [`d-${s}-0`, `d-${s}-5`]).filter((id) => laneIndex(id) < 0);
    const positions = sets.map((s) => {
      const ids = [`d-${s}-0`, `d-${s}-5`].filter((id) => add.includes(id));
      return ids.length ? `pos ${ids.join(',')} ${ids.map((id) => STANDARD_X[id.endsWith('-0') ? 0 : 5]).join(',')} ${JUDGE_Y}` : null;
    });
    changeLanes({ add, positions: positions.filter(Boolean) });
  } else changeLanes({ remove: lanes().filter((l) => l.key === 0 || l.key === 5).map((l) => l.id) });
  updateLaneCounts();
}

function setAnyCount(count) {
  const { anyNumbers } = laneCounts();
  count = Math.max(0, Math.min(MAX_ANY_LANES, Math.round(count)));
  if (count > anyNumbers.length) {
    const used = new Set(anyNumbers);
    const add = [];
    for (let n = 1; n <= MAX_ANY_LANES && anyNumbers.length + add.length < count; n++) if (!used.has(n)) add.push(`a-${n}`);
    // 番号の若い空きから埋める（a-1..a-24 があれば a-25 から）
    changeLanes({ add: add.sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))) });
  } else if (count < anyNumbers.length) changeLanes({ remove: anyNumbers.slice(count).map((n) => `a-${n}`) });
  updateLaneCounts();
}

// ひな形の対象: 選んでいるノーツのレーン、選んでいる行の対象、なければ最初の専用キーの組
function templateTargets() {
  const ids = selectedNotes().map((n) => n.lane);
  if (ids.length) return toSpec(ids);
  if (state.itemSel?.targets) return state.itemSel.targets;
  const first = lanes().filter((l) => l.key >= 0 && l.set === 1).map((l) => l.id);
  return toSpec(first.length ? first : lanes().slice(0, 1).map((l) => l.id));
}

// 足すときの次の任意キーレーン
function nextFreeLane() {
  return `a-${Math.max(0, ...lanes().map((l) => l.number)) + 1}`;
}

// ---------------------------------------------------------------- レーンを途中で出す・消す

// 出し入れにかける長さ（ティック）
const visibilityLen = () => (Math.max(0, Number($('vis-len').value) || 0) * TPB) / 16;

// 欄に書いた対象、空ならタイムラインで選んでいるノーツのレーン
function visibilityTargets() {
  const typed = $('vis-targets').value.replace(/\s+/g, '');
  if (typed) return typed;
  const ids = selectedNotes().map((n) => n.lane);
  return ids.length ? toSpec(ids) : '';
}

function changeVisibility(show) {
  const targets = visibilityTargets();
  if (!targets) return ($('vis-error').textContent = '対象を書くか、タイムラインでノーツを選んでください');
  if (!state.stage) return ($('vis-error').textContent = state.stageError);
  let result;
  try {
    result = (show ? showFrom : hideAt)(state.chart, state.stage, targets, snapTick(Math.max(0, state.viewTick)), visibilityLen());
  } catch (err) {
    return ($('vis-error').textContent = err.message);
  }
  const error = validate({ ...state.chart, motions: result.motions });
  if (error) return ($('vis-error').textContent = error);
  edit(() => (state.chart.motions = result.motions));
  const hidden = result.stillHidden ?? [];
  $('vis-error').textContent = hidden.length
    ? `${hidden.slice(0, 6).map(laneName).join(' ')}${hidden.length > 6 ? ' など' : ''} は親グループで隠れているので、まだ見えません`
    : '';
  selectItem(result.item);
}

// ---------------------------------------------------------------- 編集と履歴

const isDirty = () => state.chart && serializeChart(state.chart) !== state.savedText;

function snapshot() {
  const { title, artist, music, difficulty, level, preview, notes, speeds, bpm, offset, lanes: laneItems, groups, motions } = state.chart;
  return JSON.stringify({ title, artist, music, difficulty, level, preview, notes, speeds, bpm, offset, lanes: laneItems, groups, motions });
}

function restore(text) {
  Object.assign(state.chart, JSON.parse(text));
  state.selection.clear();
  state.itemSel = null;
}

// 変更の前に begin() で状態を取り、変更後に commit(before) で履歴に積む
const begin = () => snapshot();
function commit(before) {
  if (snapshot() === before) return;
  state.undo.push(before);
  if (state.undo.length > 300) state.undo.shift();
  state.redo = [];
  changed();
}

// レーンと動きを組み立て直す。書き方の誤りは画面の下に出す
function refreshStage() {
  try {
    state.stage = buildLayout(state.chart);
    state.stageError = '';
  } catch (err) {
    state.stageError = err.message;
  }
}

function changed() {
  const before = lanes().map((l) => l.name).join(',');
  refreshStage();
  const order = state.stage?.laneIndex ?? new Map();
  state.chart.notes.sort((a, b) => a.tick - b.tick || (order.get(a.lane) ?? 0) - (order.get(b.lane) ?? 0));
  state.chart.speeds.sort((a, b) => a.tick - b.tick);
  state.overlaps = findOverlaps(state.chart.notes);
  cacheNotes();
  cacheVisibility();
  packMotions();
  if (lanes().map((l) => l.name).join(',') !== before) resizeCanvas();
  if (state.itemSel && !kindOf(state.itemSel)) state.itemSel = null;
  // 音声の変更（元に戻す・やり直すを含む）に合わせて読み込み直す
  if (audio.musicName !== undefined && audio.musicName !== musicOf()) loadMusic(musicOf());
  if ([...$('music').options].some((o) => o.value === musicOf())) $('music').value = musicOf();
  updateItemButtons();
  updatePanels();
  updateLaneCounts();
  fillGroupSelects();
  updateFormInfo();
  renderItemList();
  render();
  scheduleAutosave();
}

function undo() {
  if (!state.undo.length) return;
  state.redo.push(snapshot());
  restore(state.undo.pop());
  changed();
}

function redo() {
  if (!state.redo.length) return;
  state.undo.push(snapshot());
  restore(state.redo.pop());
  changed();
}

function edit(fn) {
  const before = begin();
  fn();
  commit(before);
}

const selectedNotes = () => [...state.selection].filter((s) => s.lane);

function deleteSelection() {
  if (!state.selection.size) {
    if (state.itemSel) deleteItem(state.itemSel);
    return;
  }
  edit(() => {
    state.chart.notes = state.chart.notes.filter((n) => !state.selection.has(n));
    state.chart.speeds = state.chart.speeds.filter((s) => !state.selection.has(s));
    state.selection.clear();
  });
}

function addNote(lane, tick, kind) {
  const exists = state.chart.notes.find((n) => n.lane === lane && n.tick === tick);
  if (exists) return exists;
  const combo = Math.max(0, Math.floor(Number($('combo').value) || 0));
  const note = { lane, tick, len: kind === 'hold' ? snapStep() : 0, kind, combo };
  state.chart.notes.push(note);
  return note;
}

function clampLaneShift(notes, dLane) {
  if (!notes.length) return 0;
  const idx = notes.map((n) => laneIndex(n.lane));
  return Math.max(-Math.min(...idx), Math.min(lanes().length - 1 - Math.max(...idx), dLane));
}

function moveSelection(dTick, dLane) {
  const notes = selectedNotes();
  const speeds = [...state.selection].filter((s) => !s.lane);
  if (!notes.length && !speeds.length) return;
  dLane = clampLaneShift(notes, dLane);
  dTick = Math.max(-Math.min(...[...notes, ...speeds].map((n) => n.tick)), dTick);
  if (!dTick && !dLane) return;
  edit(() => {
    for (const n of notes) {
      n.tick += dTick;
      n.lane = lanes()[laneIndex(n.lane) + dLane].id;
    }
    for (const s of speeds) s.tick += dTick;
  });
}

// 専用キーの組の中で左右を入れ替える
function mirrorSelection() {
  const map = mirrorMap();
  const notes = selectedNotes().filter((n) => map.has(n.lane));
  if (!notes.length) return;
  edit(() => {
    for (const n of notes) n.lane = map.get(n.lane);
  });
}

function copySelection(cut) {
  const notes = selectedNotes();
  if (!notes.length) return;
  const base = Math.min(...notes.map((n) => n.tick));
  state.clipboard = notes.map((n) => ({ ...n, tick: n.tick - base }));
  if (cut) deleteSelection();
}

function paste() {
  if (!state.clipboard) return;
  const at = state.hover?.area === 'lanes' ? state.hover.tick : snapTick(state.viewTick);
  edit(() => {
    state.selection.clear();
    for (const c of state.clipboard) {
      const tick = c.tick + at;
      if (tick < 0 || laneIndex(c.lane) < 0) continue;
      const old = state.chart.notes.findIndex((n) => n.lane === c.lane && n.tick === tick);
      if (old >= 0) state.chart.notes.splice(old, 1);
      const note = { ...c, tick };
      state.chart.notes.push(note);
      state.selection.add(note);
    }
  });
}

// ---------------------------------------------------------------- マウス

function hitNote(x, y) {
  const lane = laneAtX(x);
  if (!lane) return null;
  const notes = state.chart.notes;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.lane !== lane) continue;
    const { y: ny, yEnd } = noteRect(n);
    if (n.len && Math.abs(y - yEnd) <= 5) return { note: n, tail: true };
    if (Math.abs(y - ny) <= HEAD_H / 2 + 2) return { note: n, tail: false };
    if (n.len && y < ny && y > yEnd) return { note: n, tail: false };
  }
  return null;
}

function hitSpeed(y) {
  for (const s of state.chart.speeds) if (Math.abs(tickToY(s.tick) - y) <= 5) return s;
  return null;
}

function hitMotion(x, y) {
  for (let i = state.motionCols.items.length - 1; i >= 0; i--) {
    const entry = state.motionCols.items[i];
    const r = motionRect(entry);
    if (x < r.x || x >= r.x + r.w || y < r.yEnd - 3 || y > r.y + 3) continue;
    return { ...entry, tail: entry.item.len > 0 && Math.abs(y - r.yEnd) <= 4 };
  }
  return null;
}

// 選択中のノーツと速度変化をまとめて動かすドラッグ。startLane が null なら縦にだけ動かす
function moveDrag(before, y, startLane) {
  return {
    type: 'move',
    before,
    startTick: yToTick(y),
    startLane,
    items: [...state.selection].map((it) => ({ it, tick: it.tick, lane: it.lane })),
  };
}

function hoverAt(x, y) {
  const tick = Math.max(0, snapTick(yToTick(y)));
  if (y < HEADER_H) return { area: 'none', tick };
  if (x < BAR_COL_W + WAVE_COL_W) return { area: 'seek', tick: snapTick(yToTick(y)) };
  if (x >= layout.speedX && x < layout.speedX + SPEED_COL_W) return { area: 'speed', tick };
  if (x >= layout.motionX && x < layout.motionX + MOTION_COL_W) return { area: 'motion', tick, motion: hitMotion(x, y) };
  const lane = laneAtX(x);
  if (lane) return { area: 'lanes', lane, tick, note: hitNote(x, y) };
  if (x >= layout.lanesStart && x < layout.lanesEnd) return { area: 'gap', tick };
  return { area: 'none', tick };
}

function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('mousedown', (e) => {
  if (!state.chart) return;
  const { x, y } = canvasPoint(e);
  const h = hoverAt(x, y);
  state.hover = h;

  if (e.button === 2) {
    if (h.area === 'lanes' && h.note) {
      edit(() => {
        state.chart.notes.splice(state.chart.notes.indexOf(h.note.note), 1);
        state.selection.delete(h.note.note);
      });
    } else if (h.area === 'speed' || (h.area === 'lanes' && state.tool === 'speed')) {
      const s = hitSpeed(y);
      if (s) edit(() => state.chart.speeds.splice(state.chart.speeds.indexOf(s), 1));
    } else if (h.area === 'motion' && h.motion) deleteItem(h.motion.item);
    return;
  }
  if (e.button !== 0) return;

  if (h.area === 'seek') {
    const wasPlaying = audio.playing;
    if (wasPlaying) stop();
    setViewTick(h.tick);
    if (wasPlaying) play();
    return;
  }
  if (h.area === 'motion') {
    if (!h.motion) {
      selectItem(null);
      return;
    }
    const { item } = h.motion;
    selectItem(item);
    state.drag = { type: h.motion.tail ? 'motion-len' : 'motion-move', item, before: begin(), startTick: yToTick(y), tick: item.tick, len: item.len };
    return;
  }
  if (h.area === 'speed' || (h.area === 'lanes' && state.tool === 'speed' && !h.note)) {
    const before = begin();
    let s = hitSpeed(y);
    if (s && (e.shiftKey || e.ctrlKey)) {
      if (state.selection.has(s)) state.selection.delete(s);
      else state.selection.add(s);
    } else if (s) {
      if (!state.selection.has(s)) {
        state.selection.clear();
        state.selection.add(s);
      }
    } else {
      const mult = Number($('speed-mult').value);
      s = { tick: h.tick, mult: Number.isFinite(mult) ? mult : 1, targets: null };
      state.chart.speeds.push(s);
      if (!e.shiftKey) state.selection.clear();
      state.selection.add(s);
    }
    state.drag = moveDrag(before, y, null);
    updatePanels();
    render();
    return;
  }
  if (h.area !== 'lanes') {
    if (!e.shiftKey) state.selection.clear();
    // レーンの間からは、どのツールでも範囲選択できる
    if (h.area === 'gap') state.drag = { type: 'box', x0: x, y0: y, x1: x, y1: y, base: new Set(state.selection) };
    updatePanels();
    render();
    return;
  }

  const before = begin();
  if (h.note?.tail) {
    state.drag = { type: 'resize', note: h.note.note, before };
  } else if (h.note) {
    const n = h.note.note;
    if (e.shiftKey || e.ctrlKey) {
      if (state.selection.has(n)) state.selection.delete(n);
      else state.selection.add(n);
    } else if (!state.selection.has(n)) {
      state.selection.clear();
      state.selection.add(n);
    }
    state.drag = moveDrag(before, y, laneIndex(h.lane));
  } else if (state.tool === 'select') {
    if (!e.shiftKey) state.selection.clear();
    state.drag = { type: 'box', x0: x, y0: y, x1: x, y1: y, base: new Set(state.selection) };
  } else {
    state.selection.clear();
    const note = addNote(h.lane, h.tick, state.tool);
    state.selection.add(note);
    state.drag = note.kind !== 'hold' ? { type: 'place', before } : { type: 'resize', note, before };
  }
  updatePanels();
  render();
});

window.addEventListener('mousemove', (e) => {
  if (!state.chart || !layout) return;
  const { x, y } = canvasPoint(e);
  const d = state.drag;
  if (!d) {
    if (e.target === canvas) {
      state.hover = hoverAt(x, y);
      const h = state.hover;
      const tail = h.note?.tail || h.motion?.tail;
      const grab = h.note || h.motion || (h.area === 'speed' && hitSpeed(y));
      canvas.style.cursor = tail ? 'ns-resize' : grab ? 'move' : h.area === 'seek' ? 'pointer' : 'crosshair';
    } else state.hover = null;
    render();
    return;
  }
  if (d.type === 'resize') {
    const end = snapTick(yToTick(y));
    d.note.len = Math.max(snapStep(), end - d.note.tick);
  } else if (d.type === 'move') {
    let dTick = Math.round((yToTick(y) - d.startTick) / snapStep()) * snapStep();
    const lane = laneAtX(x);
    let dLane = lane ? laneIndex(lane) - d.startLane : d.lastLane ?? 0;
    d.lastLane = dLane;
    const notes = d.items.filter((i) => i.it.lane);
    dLane = d.startLane === null ? 0 : clampLaneShift(notes, dLane);
    dTick = Math.max(-Math.min(...d.items.map((i) => i.tick)), dTick);
    for (const i of d.items) {
      i.it.tick = i.tick + dTick;
      if (i.it.lane) i.it.lane = lanes()[laneIndex(i.lane) + dLane].id;
    }
  } else if (d.type === 'motion-move' || d.type === 'motion-len') {
    const delta = Math.round((yToTick(y) - d.startTick) / snapStep()) * snapStep();
    if (d.type === 'motion-move') d.item.tick = Math.max(0, d.tick + delta);
    else d.item.len = Math.max(0, d.len + delta);
    setItemText(formatItem('motion', d.item));
    refreshStage();
    cacheVisibility();
    packMotions();
  } else if (d.type === 'box') {
    d.x1 = x;
    d.y1 = y;
    const t0 = yToTick(Math.max(d.y0, d.y1));
    const t1 = yToTick(Math.min(d.y0, d.y1));
    const xa = Math.min(d.x0, d.x1);
    const xb = Math.max(d.x0, d.x1);
    state.selection = new Set(d.base);
    for (const n of state.chart.notes) {
      const left = layout.lanes.get(n.lane);
      if (left + layout.laneW >= xa && left <= xb && n.tick >= t0 && n.tick <= t1) state.selection.add(n);
    }
    if (xb >= layout.speedX) for (const s of state.chart.speeds) if (s.tick >= t0 && s.tick <= t1) state.selection.add(s);
  }
  state.hover = hoverAt(x, y);
  render();
});

window.addEventListener('mouseup', () => {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  if (d.before) commit(d.before);
  updatePanels();
  render();
});

canvas.addEventListener('mouseleave', () => {
  if (state.drag) return;
  state.hover = null;
  render();
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if (!state.chart) return;
    e.preventDefault();
    if (e.ctrlKey) {
      setZoom(state.pxPerBar * Math.exp(-e.deltaY * 0.0015));
      return;
    }
    const delta = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    const wasPlaying = audio.playing;
    if (wasPlaying) stop();
    setViewTick(state.viewTick - (delta / state.pxPerBar) * TPB);
    if (wasPlaying) play();
  },
  { passive: false },
);

function setZoom(px) {
  state.pxPerBar = Math.max(80, Math.min(1600, px));
  $('zoom').value = state.pxPerBar;
  render();
}

// ---------------------------------------------------------------- 音

function ensureAudio() {
  if (audio.ctx) return audio.ctx;
  audio.ctx = new AudioContext();
  audio.gain = audio.ctx.createGain();
  audio.gain.gain.value = Number($('music-volume').value);
  audio.gain.connect(audio.ctx.destination);
  audio.sfxGain = audio.ctx.createGain();
  audio.sfxGain.gain.value = 0.5;
  audio.sfxGain.connect(audio.ctx.destination);
  audio.clicks = { key: makeClick(1800, 0.25), any: makeClick(1100, 0.55) };
  return audio.ctx;
}

// ゲーム本体の打鍵音に近い、短いノイズ混じりの音
function makeClick(frequency, noise) {
  const ctx = audio.ctx;
  const length = Math.floor(ctx.sampleRate * 0.05);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const t = i / ctx.sampleRate;
    const env = Math.exp(-t * 90);
    data[i] = env * ((1 - noise) * Math.sin(2 * Math.PI * frequency * t) + noise * (Math.random() * 2 - 1)) * 0.8;
  }
  return buffer;
}

function computePeaks(buffer) {
  const per = Math.max(1, Math.floor(buffer.sampleRate / audio.peaksPerSec));
  const count = Math.ceil(buffer.length / per);
  const peaks = new Float32Array(count);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < count; i++) {
      let peak = peaks[i];
      const end = Math.min(data.length, (i + 1) * per);
      for (let j = i * per; j < end; j++) {
        const v = data[j] < 0 ? -data[j] : data[j];
        if (v > peak) peak = v;
      }
      peaks[i] = peak;
    }
  }
  let max = 0;
  for (const p of peaks) if (p > max) max = p;
  if (max > 0) for (let i = 0; i < count; i++) peaks[i] /= max;
  return peaks;
}

const currentSec = () => audio.startSec + (audio.ctx.currentTime - audio.startCtxTime) * audio.rate;

// 曲選択のプレビュー区間をゲームと同じようにループして聴く（タイムラインの再生とは別に鳴らす）
function startSongPreview() {
  stopSongPreview();
  if (!state.chart || !audio.buffer) return;
  stop();
  const ctx = ensureAudio();
  ctx.resume();
  const { start, end } = previewSeconds(state.chart, audio.buffer.duration);
  const source = ctx.createBufferSource();
  source.buffer = audio.buffer;
  source.loop = true;
  source.loopStart = start;
  source.loopEnd = end;
  source.connect(audio.gain);
  source.start(ctx.currentTime + 0.05, start);
  audio.previewSource = source;
  $('song-preview-loop').textContent = '■ 試聴を止める';
}

function stopSongPreview() {
  audio.previewSource?.stop();
  audio.previewSource = null;
  $('song-preview-loop').textContent = '▶ ループで試聴';
}

function play() {
  if (!state.chart || audio.playing) return;
  stopSongPreview();
  const ctx = ensureAudio();
  ctx.resume();
  audio.rate = Number($('rate').value);
  audio.startTick = state.viewTick;
  audio.startSec = tickToSec(state.chart, state.viewTick);
  audio.startCtxTime = ctx.currentTime + 0.05;
  audio.scheduledUntil = audio.startSec;
  if (audio.buffer && audio.startSec < audio.buffer.duration) {
    const source = ctx.createBufferSource();
    source.buffer = audio.buffer;
    source.playbackRate.value = audio.rate;
    source.connect(audio.gain);
    if (audio.startSec >= 0) source.start(audio.startCtxTime, audio.startSec);
    else source.start(audio.startCtxTime - audio.startSec / audio.rate, 0);
    audio.source = source;
  }
  audio.playing = true;
  $('play').textContent = '■';
  render();
}

function stop() {
  if (!audio.playing) return;
  audio.source?.stop();
  audio.source = null;
  for (const s of audio.scheduled) s.stop();
  audio.scheduled = [];
  audio.playing = false;
  $('play').textContent = '▶';
  render();
}

function updatePlayback() {
  const sec = currentSec();
  state.viewTick = secToTick(state.chart, sec);
  const end = Math.max(audio.buffer?.duration ?? 0, tickToSec(state.chart, maxTick()));
  if (sec > end) {
    stop();
    return;
  }
  // 少し先までの打鍵音を予約する
  const until = sec + 0.15 * audio.rate;
  if ($('hitsound').checked) {
    const played = new Set();
    for (const n of state.chart.notes) {
      const t = tickToSec(state.chart, n.tick);
      if (t < audio.scheduledUntil || t >= until) continue;
      const type = isKeyLane(n.lane) ? 'key' : 'any';
      const key = `${n.tick}|${type}`;
      if (played.has(key)) continue;
      played.add(key);
      const s = audio.ctx.createBufferSource();
      s.buffer = audio.clicks[type];
      s.connect(audio.sfxGain);
      s.start(Math.max(audio.ctx.currentTime, audio.startCtxTime + (t - audio.startSec) / audio.rate));
      s.onended = () => {
        const i = audio.scheduled.indexOf(s);
        if (i >= 0) audio.scheduled.splice(i, 1);
      };
      audio.scheduled.push(s);
    }
  }
  audio.scheduledUntil = Math.max(audio.scheduledUntil, until);
}

// 譜面の music 行が指す音声（なければ譜面と同じ名前）
const musicOf = () => state.chart?.music ?? state.name;

async function loadMusic(name) {
  stop();
  audio.musicName = name;
  stopSongPreview();
  audio.buffer = null;
  audio.peaks = null;
  const info = $('music-info');
  info.textContent = '曲を読み込み中…';
  try {
    const res = await fetch(`/api/music?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error((await res.json()).error);
    const data = await res.arrayBuffer();
    const buffer = await ensureAudio().decodeAudioData(data);
    if (audio.musicName !== name) return;
    audio.buffer = buffer;
    audio.peaks = computePeaks(buffer);
    info.textContent = `音声: Music/${name}（${formatClock(buffer.duration)}）`;
  } catch (err) {
    if (audio.musicName !== name) return;
    info.textContent = `音声がありません: ${err.message}`;
  }
  render();
}

async function fetchMusicList() {
  const res = await fetch('/api/musics');
  return (await res.json()).music;
}

// 表示しているジャケットの曲。ジャケットは譜面の行ではなく音声と同じ名前のファイルなので、選んだらすぐ置く
let jacketMusic;

function showJacket(found) {
  $('jacket-image').hidden = !found;
  $('jacket-empty').hidden = found;
  $('jacket-remove').disabled = !found;
}

function loadJacket() {
  jacketMusic = musicOf();
  $('jacket-error').textContent = '';
  $('jacket-choose').disabled = !jacketMusic;
  if (!jacketMusic) {
    $('jacket-image').removeAttribute('src');
    return showJacket(false);
  }
  // 同じ名前のまま置き換えても読み直すように、毎回別の URL にする
  $('jacket-image').src = `/api/jacket?name=${encodeURIComponent(jacketMusic)}&v=${Date.now()}`;
}

$('jacket-image').addEventListener('load', () => showJacket(true));
$('jacket-image').addEventListener('error', () => showJacket(false));
$('jacket-choose').addEventListener('click', () => $('jacket-file').click());

$('jacket-file').addEventListener('change', async () => {
  const file = $('jacket-file').files[0];
  $('jacket-file').value = '';
  if (!file) return;
  const music = musicOf();
  const fail = (message) => ($('jacket-error').textContent = message);
  try {
    // 読めない画像は Unity でも読めないので、取り込む前に断る
    (await createImageBitmap(file)).close();
  } catch {
    return fail(`${file.name} を画像として読めません`);
  }
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  const res = await fetch(`/api/jacket?name=${encodeURIComponent(music)}&ext=${encodeURIComponent(ext)}`, { method: 'PUT', body: file }).catch(() => null);
  if (!res) return fail('サーバーに届きません');
  if (!res.ok) return fail((await res.json()).error);
  if (music === musicOf()) loadJacket();
});

$('jacket-remove').addEventListener('click', async () => {
  const music = musicOf();
  if (!confirm(`${music} のジャケット画像を消しますか？（同じ音声の譜面すべてに共通）`)) return;
  const res = await fetch(`/api/jacket?name=${encodeURIComponent(music)}`, { method: 'DELETE' }).catch(() => null);
  if (!res?.ok) return ($('jacket-error').textContent = '画像を消せませんでした');
  if (music === musicOf()) loadJacket();
});

// 譜面の「音声」欄。今の music がないときもその名前を選べるように残す
async function fillMusicSelect() {
  const select = $('music');
  const list = await fetchMusicList().catch(() => []);
  const current = musicOf();
  select.innerHTML = '';
  for (const name of [...new Set([...list, ...(current ? [current] : [])])].sort()) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = list.includes(name) ? name : `${name}（ファイルなし）`;
    select.append(option);
  }
  select.value = current ?? '';
}

// ---------------------------------------------------------------- ファイル

async function fetchList() {
  const res = await fetch('/api/charts');
  const { charts } = await res.json();
  charts.sort((a, b) =>
    a.title.localeCompare(b.title) || a.music.localeCompare(b.music) ||
    DIFFICULTIES.indexOf(a.difficulty) - DIFFICULTIES.indexOf(b.difficulty) || a.name.localeCompare(b.name));
  chartList = charts;
  const select = $('chart-select');
  select.innerHTML = '';
  for (const c of charts) {
    const option = document.createElement('option');
    option.value = c.name;
    const rank = `[${DIFFICULTY_NAMES[c.difficulty]} ${formatLevel(c.level) ?? '-'}]`;
    option.textContent = `${c.title} ${rank}${c.title === c.name ? '' : `（${c.name}）`}${c.musicFound ? '' : ' ※音声なし'}`;
    select.append(option);
  }
  if (state.chart) $('difficulty-info').textContent = difficultyInfo(state.chart);
  return charts;
}

function confirmDiscard() {
  return !isDirty() || confirm('保存していない変更があります。破棄しますか？');
}

async function openChart(name, { keepView = false } = {}) {
  const res = await fetch(`/api/chart?name=${encodeURIComponent(name)}`);
  if (!res.ok) {
    showBanner(`譜面を開けません: ${(await res.json()).error}`, 'error');
    return;
  }
  const text = await res.text();
  let chart;
  try {
    chart = parseChart(text);
  } catch (err) {
    stop();
    state.chart = null;
    state.stage = null;
    state.name = name;
    showBanner(`${name}.txt を読めません（${err.message}）。テキストエディタで直すと自動で読み直します。`, 'error');
    updatePanels();
    renderItemList();
    resizeCanvas();
    return;
  }
  stop();
  state.name = name;
  state.chart = chart;
  state.savedText = text;
  state.selection.clear();
  state.itemSel = null;
  state.undo = [];
  state.redo = [];
  if (!keepView) state.viewTick = 0;
  $('chart-select').value = name;
  location.hash = encodeURIComponent(name);
  try {
    localStorage.setItem('nolane.editor.chart', name);
  } catch {}
  showBanner('');
  setItemText('');
  changed();
  resizeCanvas();
  fillMusicSelect();
  if (audio.musicName !== musicOf()) loadMusic(musicOf());
}

// 保存中は、自分の書き込みを外部の変更と取り違えないよう読み直さない
let saving = false;

async function save({ auto = false } = {}) {
  if (!state.chart) return;
  const text = serializeChart(state.chart);
  saving = true;
  try {
    const res = await fetch(`/api/chart?name=${encodeURIComponent(state.name)}${auto ? '&auto=1' : ''}`, { method: 'PUT', body: text });
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (err) {
    showBanner(`保存できませんでした: ${err.message}`, 'error');
    return;
  } finally {
    saving = false;
  }
  // 保存した内容を新しい基準にする。選択中の行は同じ文字列の行へ引き継ぐ
  const selText = state.itemSel ? formatItem(kindOf(state.itemSel), state.itemSel) : null;
  rebase(state.chart, text);
  state.savedText = text;
  state.itemSel = selText ? listItems().find(({ kind, item }) => formatItem(kind, item) === selText)?.item ?? null : null;
  showBanner('');
  changed();
  $('status').textContent = `${state.name}.txt を${auto ? '自動' : ''}保存しました`;
}

// 操作が 3 秒止まったら、変更があれば自動で保存する
const AUTOSAVE_DELAY_MS = 3000;
let autosaveTimer = null;

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosave, AUTOSAVE_DELAY_MS);
}

async function autosave() {
  // ドラッグ中や保存中は、終わってからまた待つ
  if (state.drag || saving) return scheduleAutosave();
  if (!isDirty()) return;
  // 外部で書き換えられていたら上書きしない（知らせて、保存か再読込を選んでもらう）
  const name = state.name;
  const res = await fetch(`/api/chart?name=${encodeURIComponent(name)}`).catch(() => null);
  if (!res?.ok || name !== state.name) return;
  if ((await res.text()) !== state.savedText) {
    showBanner(`${name}.txt が外部で変更されているので自動保存を止めています。保存すると上書きします。読み直すには「再読込」を押してください。`);
    return;
  }
  if (isDirty()) await save({ auto: true });
}

for (const type of ['keydown', 'mousedown', 'mouseup', 'wheel', 'input']) window.addEventListener(type, scheduleAutosave, { capture: true, passive: true });

// ---------------------------------------------------------------- 新しい譜面

const validFileName = (name) => /^[\w\-. ]{1,100}$/.test(name) && !name.startsWith('.');
// ファイル名に使えない文字を _ にする
const safeName = (name) => name.replace(/[^\w\-. ]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'song';
let chartNames = [];

function uniqueChartName(base) {
  let name = base;
  for (let i = 2; chartNames.includes(name); i++) name = `${base}-${i}`;
  return name;
}

function updateNewDialog() {
  const upload = $('new-mode').value === 'upload';
  $('new-existing-row').hidden = upload;
  $('new-file-row').hidden = !upload;
  $('new-music-name-row').hidden = !upload;
}

// 同じ曲の譜面のうち、曲の情報を引き継ぐ元
const songMainChart = (siblings) => siblings.find((c) => c.difficulty === DEFAULT_DIFFICULTY) ?? siblings[0];

// 音声を選び直したら、まだない難易度を選び、曲名と譜面ファイル名の欄を埋める（手で直した欄はそのまま）。
// 今ある曲なら曲名はその曲の譜面から取る。ファイル名は「<名前>_<難易度>」にする
function suggestNewNames(base, { pickDifficulty = true } = {}) {
  const music = $('new-mode').value === 'upload' ? null : base;
  const siblings = music ? chartList.filter((c) => c.music === music) : [];
  if (pickDifficulty) {
    const free = ['normal', 'hard', 'easy'].find((d) => !siblings.some((c) => c.difficulty === d));
    $('new-difficulty').value = free ?? DEFAULT_DIFFICULTY;
  }
  const difficulty = $('new-difficulty').value;
  const main = songMainChart(siblings);
  const title = main?.title ?? base;
  // 今ある譜面の名前から難易度の部分を除いたものを元にする（Dogbite → Dogbite_Easy）
  const stem = main ? main.name.replace(/[_-](easy|normal|hard)$/i, '') : safeName(base);
  const suffix = difficulty[0].toUpperCase() + difficulty.slice(1);
  for (const [id, value] of [['new-title', title], ['new-name', uniqueChartName(`${stem}_${suffix}`)]]) {
    if (!$(id).dataset.edited) $(id).value = value;
  }
}

// 新規の欄の音声（取り込むときは取り込み後の名前）
const newMusicName = () => ($('new-mode').value === 'upload' ? $('new-music-name').value.trim() : $('new-music').value);

async function createChart() {
  if (!confirmDiscard()) return;
  const music = await fetchMusicList().catch(() => []);
  chartNames = [...$('chart-select').options].map((o) => o.value);
  const select = $('new-music');
  select.innerHTML = '';
  for (const name of music) select.append(new Option(name, name));
  $('new-mode').value = music.length ? 'existing' : 'upload';
  $('new-mode').options[0].disabled = !music.length;
  $('new-file').value = '';
  $('new-music-name').value = '';
  for (const id of ['new-title', 'new-name']) delete $(id).dataset.edited;
  $('new-difficulty').value = DEFAULT_DIFFICULTY;
  $('new-level').value = '';
  $('new-bpm').value = 150;
  $('new-offset').value = 0;
  $('new-error').textContent = '';
  updateNewDialog();
  if (music.length) suggestNewNames(select.value);
  $('new-dialog').showModal();
}

async function submitNewChart() {
  const upload = $('new-mode').value === 'upload';
  const file = $('new-file').files[0];
  const musicName = newMusicName();
  const title = $('new-title').value.trim();
  const difficulty = $('new-difficulty').value;
  const name = $('new-name').value.trim();
  const bpm = Number($('new-bpm').value);
  const offset = Number($('new-offset').value);
  const fail = (message) => ($('new-error').textContent = message);
  if (upload && !file) return fail('音声ファイルを選んでください');
  if (!validFileName(musicName)) return fail('音声の名前に使えるのは英数字と - _ . と空白です');
  if (!title || title.includes('#')) return fail('曲名を入れてください（# は使えません）');
  if (!validFileName(name)) return fail('譜面ファイル名に使えるのは英数字と - _ . と空白です');
  if (chartNames.includes(name)) return fail(`${name}.txt はすでにあります`);
  if (!(bpm > 0) || !Number.isFinite(offset)) return fail('BPM と offset を数で入れてください');
  let level = null;
  if ($('new-level').value.trim() !== '') {
    try {
      level = parseLevel($('new-level').value);
    } catch {
      return fail('レベルは 1〜10.9 を 0.1 刻みで入れてください（空なら未設定）');
    }
  }
  const taken = chartList.find((c) => c.music === musicName && c.difficulty === difficulty);
  if (taken) return fail(`この曲の ${DIFFICULTY_NAMES[difficulty]} は ${taken.name}.txt にあります`);

  $('new-create').disabled = true;
  try {
    if (upload) {
      const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
      $('new-error').textContent = '音声を取り込み中…';
      const res = await fetch(`/api/music?name=${encodeURIComponent(musicName)}&ext=${encodeURIComponent(ext)}`, { method: 'PUT', body: file });
      if (!res.ok) return fail((await res.json()).error);
    }
    const main = songMainChart(chartList.filter((c) => c.music === musicName));
    const text = newChartText({ title, artist: main?.artist, music: musicName, difficulty, level, preview: main?.preview, bpm, offset });
    const res = await fetch(`/api/chart?name=${encodeURIComponent(name)}&create=1`, { method: 'PUT', body: text });
    if (!res.ok) return fail((await res.json()).error);
  } finally {
    $('new-create').disabled = false;
  }
  $('new-dialog').close();
  await fetchList();
  await openChart(name);
}

$('new-mode').addEventListener('change', updateNewDialog);
$('new-music').addEventListener('change', () => suggestNewNames($('new-music').value));
$('new-difficulty').addEventListener('change', () => suggestNewNames(newMusicName(), { pickDifficulty: false }));
$('new-file').addEventListener('change', () => {
  const file = $('new-file').files[0];
  if (!file) return;
  const base = file.name.replace(/\.[^.]*$/, '');
  $('new-music-name').value = safeName(base);
  suggestNewNames(base);
});
for (const id of ['new-title', 'new-name']) $(id).addEventListener('input', () => ($(id).dataset.edited = '1'));
$('new-form').addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'create') return;
  e.preventDefault();
  submitNewChart();
});

// 他のエディタで譜面ファイルが書き換えられたら読み直す。
// 続けて呼ばれたら、今の読み直しが終わってからもう1回だけ見る
let externalCheck = null;
let externalCheckAgain = false;

async function checkExternalChange() {
  if (externalCheck) {
    externalCheckAgain = true;
    return externalCheck;
  }
  externalCheck = (async () => {
    do {
      externalCheckAgain = false;
      await readExternalChange();
    } while (externalCheckAgain);
  })();
  try {
    await externalCheck;
  } finally {
    externalCheck = null;
  }
}

async function readExternalChange() {
  if (!state.name || saving) return;
  const res = await fetch(`/api/chart?name=${encodeURIComponent(state.name)}`);
  if (!res.ok) return;
  const text = await res.text();
  // 読めなかった譜面は、前に読めた内容へ戻されたときも読み直す
  if (state.chart && text === state.savedText) return;
  if (!state.chart || !isDirty()) {
    // 再生中なら、読み直したあと同じ位置から続ける
    const wasPlaying = audio.playing;
    await openChart(state.name, { keepView: true });
    if (wasPlaying && state.chart) play();
    if (state.chart) $('status').textContent = `${state.name}.txt が外部で変更されたので読み直しました`;
  } else {
    showBanner(`${state.name}.txt が外部で変更されています。保存すると上書きします。読み直すには「再読込」を押してください。`);
  }
}

// サーバーが譜面フォルダの変更を知らせてくる。開いている譜面なら読み直し、曲選択の一覧も作り直す
function listenChartChanges() {
  const events = new EventSource('/api/events');
  // サーバーを起動し直したあとは、止まっていた間の変更を拾う
  events.addEventListener('open', () => checkExternalChange());
  events.addEventListener('message', async (e) => {
    const { name } = JSON.parse(e.data);
    if (name === state.name) checkExternalChange();
    try {
      await fetchList();
      if (state.name) $('chart-select').value = state.name;
    } catch {}
  });
}

// ---------------------------------------------------------------- UI

function setTool(tool) {
  state.tool = tool;
  for (const b of document.querySelectorAll('#tools button')) b.classList.toggle('active', b.dataset.tool === tool);
  render();
}

function setSnap(snap) {
  if (!isSupportedDivision(snap)) {
    $('status').textContent = `${snap} 分は使えません。2・3・5・7・11 を掛け合わせた ${MAX_DIVISION} 以下の数にしてください（例 1980, 1920, 1536, 768）`;
    $('snap').value = String(state.snap);
    return;
  }
  state.snap = snap;
  $('snap').value = String(snap);
  updatePanels();
  render();
}

function setTab(tab) {
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.tab === tab);
  $('tab-notes').hidden = tab !== 'notes';
  $('tab-layout').hidden = tab !== 'layout';
  if (tab === 'layout') refreshListActive();
}

for (const b of document.querySelectorAll('#tools button')) b.addEventListener('click', () => setTool(b.dataset.tool));
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
$('snap').addEventListener('change', () => setSnap(Number($('snap').value)));
$('zoom').addEventListener('input', () => setZoom(Number($('zoom').value)));
$('play').addEventListener('click', () => (audio.playing ? stop() : play()));
$('rate').addEventListener('change', () => {
  if (audio.playing) {
    stop();
    play();
  }
});
$('music-volume').addEventListener('input', () => {
  if (audio.gain) audio.gain.gain.value = Number($('music-volume').value);
});
$('save').addEventListener('click', save);
$('reload').addEventListener('click', () => state.name && confirmDiscard() && openChart(state.name, { keepView: true }));
$('new-chart').addEventListener('click', createChart);
$('chart-select').addEventListener('change', () => {
  const name = $('chart-select').value;
  if (confirmDiscard()) openChart(name);
  else $('chart-select').value = state.name;
});
$('hispeed').addEventListener('input', render);
$('labels').addEventListener('change', render);
$('preview-size').addEventListener('click', () => {
  document.body.classList.toggle('wide-side');
  $('preview-size').textContent = document.body.classList.contains('wide-side') ? '縮小' : '拡大';
  requestAnimationFrame(resizeCanvas);
});

$('set-add').addEventListener('click', addSet);
$('set-remove').addEventListener('click', removeSet);
$('set-extra').addEventListener('change', () => setExtraKeys($('set-extra').checked));
$('any-add').addEventListener('click', () => setAnyCount(laneCounts().anyNumbers.length + 1));
$('any-remove').addEventListener('click', () => setAnyCount(laneCounts().anyNumbers.length - 1));
$('any-count').addEventListener('change', () => {
  const value = Number($('any-count').value);
  if (Number.isFinite(value)) setAnyCount(value);
  else updateLaneCounts();
});
$('vis-show').addEventListener('click', () => changeVisibility(true));
$('vis-hide').addEventListener('click', () => changeVisibility(false));

$('item-apply').addEventListener('click', () => state.itemSel && replaceItem(state.itemSel, $('item-text').value));
$('item-add').addEventListener('click', () => replaceItem(null, $('item-text').value));
$('item-delete').addEventListener('click', () => state.itemSel && deleteItem(state.itemSel));
$('item-near').addEventListener('change', renderItemList);
$('item-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (state.itemSel && !e.ctrlKey) replaceItem(state.itemSel, $('item-text').value);
    else replaceItem(null, $('item-text').value);
  } else if (e.key === 'Escape') {
    setItemText(state.itemSel ? formatItem(kindOf(state.itemSel), state.itemSel) : '');
    $('item-error').textContent = '';
    $('item-text').blur();
  }
  e.stopPropagation();
});
$('item-list').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (li) selectItem(listEntries[Number(li.dataset.index)].item, { scroll: false });
});
$('item-list').addEventListener('dblclick', (e) => {
  const li = e.target.closest('li');
  const item = li && listEntries[Number(li.dataset.index)].item;
  if (item?.tick != null) setViewTick(item.tick);
});

function numberInput(id, apply) {
  $(id).addEventListener('change', () => {
    const value = Number($(id).value);
    if (!state.chart || $(id).value === '' || !Number.isFinite(value)) {
      updatePanels();
      return;
    }
    apply(value);
  });
}

numberInput('bpm', (v) => v > 0 && edit(() => (state.chart.bpm = v)));
$('title').addEventListener('change', () => {
  const title = $('title').value.trim();
  if (!state.chart || title.includes('#')) return updatePanels();
  edit(() => (state.chart.title = title || null));
});
$('artist').addEventListener('change', () => {
  const artist = $('artist').value.trim();
  if (!state.chart || artist.includes('#')) return updatePanels();
  edit(() => (state.chart.artist = artist || null));
});
$('music').addEventListener('change', () => {
  if (!state.chart) return;
  edit(() => (state.chart.music = $('music').value));
});

// プレビュー区間の欄。空の欄は既定の値（placeholder）を指す
function updateSongPreviewPanel() {
  const preview = state.chart?.preview;
  const [bar, pos] = preview ? tickWords(preview.tick) : ['', ''];
  const len = preview ? formatNumber((preview.len / TPB) * 16) : '';
  for (const [id, value] of [['song-preview-bar', bar], ['song-preview-pos', pos], ['song-preview-len', len]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }
  $('song-preview-reset').disabled = !preview;
}

function setSongPreview(preview) {
  edit(() => (state.chart.preview = preview));
  // 試聴中なら新しい区間で聴き直す
  if (audio.previewSource) startSongPreview();
}

for (const id of ['song-preview-bar', 'song-preview-pos', 'song-preview-len']) {
  $(id).addEventListener('change', () => {
    if (!state.chart) return;
    const [bar, pos, len] = ['song-preview-bar', 'song-preview-pos', 'song-preview-len'].map((i) => $(i).value.trim());
    if (!bar && !pos && !len) return setSongPreview(null);
    const defaults = state.chart.preview ?? DEFAULT_PREVIEW;
    const [defaultBar, defaultPos] = tickWords(defaults.tick);
    const b = Number(bar || defaultBar);
    const p = Number(pos || defaultPos);
    const l = len ? Number(len) : (defaults.len / TPB) * 16;
    if (!(b >= 0) || !(p >= 0) || !(l > 0)) return updatePanels();
    setSongPreview({ tick: (b + p / 16) * TPB, len: (l * TPB) / 16 });
  });
}
$('song-preview-now').addEventListener('click', () => {
  if (!state.chart) return;
  setSongPreview({ tick: snapTick(Math.max(0, state.viewTick)), len: (state.chart.preview ?? DEFAULT_PREVIEW).len });
});
$('song-preview-reset').addEventListener('click', () => {
  if (state.chart) setSongPreview(null);
});
$('song-preview-loop').addEventListener('click', () => {
  if (audio.previewSource) stopSongPreview();
  else startSongPreview();
});
$('difficulty').addEventListener('change', () => {
  if (!state.chart) return;
  edit(() => (state.chart.difficulty = $('difficulty').value));
});
$('level').addEventListener('change', () => {
  if (!state.chart) return;
  const text = $('level').value.trim();
  let level = null;
  if (text !== '') {
    try {
      level = parseLevel(text);
    } catch (err) {
      showBanner(err.message, 'error');
      return updatePanels();
    }
  }
  if (level !== state.chart.level) edit(() => (state.chart.level = level));
});
numberInput('offset', (v) => edit(() => (state.chart.offset = v)));
numberInput('sel-length', (v) => {
  const len = Math.round(v) * snapStep();
  if (len <= 0) return updatePanels();
  edit(() => {
    for (const n of selectedNotes()) if (n.kind === 'hold') n.len = len;
  });
});
numberInput('sel-combo', (v) => {
  const combo = Math.max(0, Math.floor(v));
  edit(() => {
    for (const n of selectedNotes()) n.combo = combo;
  });
});
numberInput('sel-speed', (v) => {
  edit(() => {
    for (const s of state.selection) if (!s.lane) s.mult = v;
  });
});
$('sel-speed-targets').addEventListener('change', () => {
  const targets = compact(fv('sel-speed-targets')) || null;
  const speeds = [...state.selection].filter((s) => !s.lane);
  if (!state.chart || !speeds.length) return;
  const next = { ...state.chart, speeds: state.chart.speeds.map((s) => (speeds.includes(s) ? { ...s, targets } : s)) };
  const error = validate(next);
  if (error) {
    $('status').textContent = `速度の対象: ${error.replace(/^\d+ 行目: /, '')}`;
    return updatePanels();
  }
  edit(() => {
    for (const s of speeds) s.targets = targets;
  });
});
$('sel-kind').addEventListener('change', () => {
  const kind = $('sel-kind').value;
  if (!kind) return;
  edit(() => {
    for (const n of selectedNotes()) {
      n.kind = kind;
      if (kind !== 'hold') n.len = 0;
      else if (!n.len) n.len = snapStep();
    }
  });
});
$('sel-delete').addEventListener('click', deleteSelection);
$('sel-mirror').addEventListener('click', mirrorSelection);

window.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
    return;
  }
  if (e.target.closest('dialog')) return;
  if (e.target.closest('input, select, textarea')) {
    if (e.key === 'Escape' || e.key === 'Enter') e.target.blur();
    return;
  }
  if (!state.chart) return;
  const step = snapStep();
  const key = e.key.toLowerCase();
  const handled = () => e.preventDefault();

  if (ctrl) {
    if (key === 'z' && !e.shiftKey) undo();
    else if (key === 'y' || (key === 'z' && e.shiftKey)) redo();
    else if (key === 'a') {
      state.selection = new Set(state.chart.notes);
      updatePanels();
      render();
    } else if (key === 'c') copySelection(false);
    else if (key === 'x') copySelection(true);
    else if (key === 'v') paste();
    else if (e.key === 'ArrowUp') moveSelection(step, 0);
    else if (e.key === 'ArrowDown') moveSelection(-step, 0);
    else if (e.key === 'ArrowLeft') moveSelection(0, -1);
    else if (e.key === 'ArrowRight') moveSelection(0, 1);
    else return;
    return handled();
  }

  const seek = (tick) => {
    const wasPlaying = audio.playing;
    if (wasPlaying) stop();
    setViewTick(tick);
    if (wasPlaying) play();
  };
  switch (e.key) {
    case ' ':
      audio.playing ? stop() : play();
      break;
    case 'Enter':
      if (audio.playing) {
        stop();
        setViewTick(audio.startTick);
      }
      break;
    case 'Escape':
      stop();
      state.selection.clear();
      state.itemSel = null;
      updatePanels();
      renderItemList();
      render();
      break;
    case 'Delete':
    case 'Backspace':
      deleteSelection();
      break;
    case 'ArrowUp':
      seek(Math.round(state.viewTick / step) * step + step);
      break;
    case 'ArrowDown':
      seek(Math.round(state.viewTick / step) * step - step);
      break;
    case 'PageUp':
      seek(Math.floor(state.viewTick / TPB + 1e-6) * TPB + TPB);
      break;
    case 'PageDown':
      seek(Math.ceil(state.viewTick / TPB - 1e-6) * TPB - TPB);
      break;
    case 'Home':
      seek(0);
      break;
    case 'End':
      seek(Math.max(0, ...state.chart.notes.map((n) => n.tick + n.len)));
      break;
    case '[':
    case ']': {
      const up = e.key === ']';
      const next = up ? SNAPS.find((s) => s > state.snap) : [...SNAPS].reverse().find((s) => s < state.snap);
      if (next) setSnap(next);
      break;
    }
    case '+':
    case ';':
      setZoom(state.pxPerBar * 1.2);
      break;
    case '-':
      setZoom(state.pxPerBar / 1.2);
      break;
    case 'm':
    case 'M':
      mirrorSelection();
      break;
    default: {
      const tool = TOOLS[Number(e.key) - 1];
      if (!tool || e.key.length !== 1) return;
      setTool(tool);
    }
  }
  handled();
});

window.addEventListener('beforeunload', (e) => {
  if (isDirty()) e.preventDefault();
});
window.addEventListener('focus', () => checkExternalChange());
window.addEventListener('resize', resizeCanvas);

// ---------------------------------------------------------------- 行の編集フォーム
// フォームの欄から譜面の1行を組み立て、「テキストで直接書く」欄と行き来させる

const PROP_KINDS = ['pos', 'x', 'y', 'rot', 'scale', 'sy', 'alpha'];

const KIND_HELP = {
  pos: 'レーン（判定位置）を指定の位置へ置く・動かす',
  x: 'レーンを横にだけ動かす',
  y: 'レーンを縦にだけ動かす',
  rot: 'レーンを判定位置を中心に回す',
  scale: 'レーンを大きく・小さくする',
  sy: 'ノーツの流れる向きを変える。-1 で上下反転',
  alpha: 'レーンを見せる・隠す',
  wave: '指定の区間だけ、値を波のように揺らす（ほかの動きに足される）',
  jitter: '指定の区間だけ、周期ごとに別の位置へ跳ねさせる（ほかの動きに足される）',
  lane: '譜面で使うレーンを用意する。書いた順がタイムラインの列の並びになる',
  speed: 'その時刻から、ノーツと小節線の流れる速さを変える（判定のタイミングは変わらない）。対象を空にすると全レーン、書くとそのレーンだけ（全体の速さと掛け合わさる）',
  group: 'レーンをまとめて動かすための親を作る。グループを動かすと中のレーンが一緒に動く',
};

const POS_HELP_X = 'X は画面の中心が 0、右が +（画面の端は ±9.6）';
const POS_HELP_Y = 'Y は画面の中心が 0、上が +（画面の端は ±5.4、標準の判定位置は -3.6）';
const PER_TARGET = 'カンマ区切りで対象ごとに書ける（例 -2.25,-0.75,0.75,2.25）';
const VALUE_INFO = {
  pos: ['横位置 X', `${POS_HELP_X}。${POS_HELP_Y}。グループに入ったレーンはグループからの相対位置。${PER_TARGET}`, ['0', '-3.6']],
  x: ['横位置 X', `${POS_HELP_X}。${PER_TARGET}`, ['0']],
  y: ['縦位置 Y', `${POS_HELP_Y}。${PER_TARGET}`, ['-3.6']],
  rot: ['回転（度）', '反時計回りが +。0 でノーツは上から、90 で左から、180 で下から流れてくる', ['90']],
  scale: ['大きさ（倍）', '1 が等倍、0.5 で半分。幅・長さ・ノーツの間隔がまとめて変わる', ['1']],
  sy: ['流れる向き（倍）', '1 が通常、-1 で上下反転（ノーツが反対側から流れる）。0 に近いほどレーンが縮む', ['-1']],
  alpha: ['見え方', '1 で見える、0 で隠れる（ノーツは隠れない）。0.5 で半透明', ['0']],
  speed: ['速さ（倍）', '1 が普通、2 で倍速、0.5 で半分、0 で止まる、マイナスで逆に流れる。次の速度変化まで続く', ['0']],
};

const fv = (id) => $(id).value.trim();
const compact = (text) => text.replace(/\s+/g, '');
const num = (id, fallback) => (fv(id) === '' ? fallback : formatNumber(Number(fv(id))));

function formContext() {
  const kind = $('f-kind').value;
  const set = new Set([kind]);
  if (kind === 'speed') return set;
  if (PROP_KINDS.includes(kind)) {
    set.add('motion');
    if ($('f-when-timed').checked) set.add('timed');
  }
  return set;
}

function updateFormVisibility() {
  const ctx = formContext();
  for (const el of document.querySelectorAll('.item-form [data-kinds]')) {
    el.hidden = !el.dataset.kinds.split(' ').some((k) => ctx.has(k));
  }
  const kind = $('f-kind').value;
  $('f-kind-help').textContent = KIND_HELP[kind] ?? '';
  const info = VALUE_INFO[kind];
  if (info) {
    $('f-value1-label').textContent = info[0];
    $('f-value-help').textContent = info[1];
  }
  $('f-period-label').textContent = kind === 'jitter' ? '跳ぶ間隔（16分の数）' : '1往復の長さ（16分の数）';
}

// 16分の数を「N 拍（M 小節）」で言い直す
function beatsText(sixteenths) {
  if (!Number.isFinite(sixteenths) || sixteenths <= 0) return '';
  return `= ${formatNumber(sixteenths / 4)} 拍（${formatNumber(sixteenths / 16)} 小節）`;
}

function updateFormInfo() {
  $('f-len-info').textContent = beatsText(Number(fv('f-len')));
  const period = Number(fv('f-period'));
  $('f-period-info').textContent = period > 0 ? `${beatsText(period)}${$('f-kind').value === 'jitter' ? 'ごとに跳ぶ' : 'で1往復'}` : '';
  // 対象が何本のどのレーンかを見せる
  const spec = compact(fv('f-targets'));
  let info = !spec && $('f-kind').value === 'speed' ? '空なので全レーンにかかる' : '';
  if (spec && state.stage) {
    const ids = state.stage.resolveLanes(spec);
    const groups = spec.split(',').filter((p) => !p.includes('-'));
    const unknown = groups.filter((g) => !state.stage.groupNames.includes(g));
    if (unknown.length) info = `グループ ${unknown.join(', ')} はありません`;
    else if (!ids.length) info = '対象のレーンが見つかりません（d-1..d-4 / a-1..a-12 / グループ名）';
    else {
      const names = ids.map((i) => lanes()[i].name);
      info = `${names.length} 本: ${names.slice(0, 12).join(' ')}${names.length > 12 ? ' …' : ''}${groups.length ? `（グループ ${groups.join(', ')} を含む）` : ''}`;
    }
  }
  $('f-targets-info').textContent = info;
  drawEaseCurve();
}

function drawEaseCurve() {
  const c = $('f-ease-curve');
  const ctx = c.getContext('2d');
  const w = c.width;
  const h = c.height;
  const pad = 8;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = '#30343f';
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  ctx.strokeStyle = '#4fc3f7';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const p = i / 40;
    const x = 4 + p * (w - 8);
    const y = h - pad - applyEase($('f-ease').value, p) * (h - pad * 2);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

// フォームの欄から譜面の1行を作る
function formToText() {
  const kind = $('f-kind').value;
  if (kind === 'lane') return `lane ${compact(fv('f-lanes'))}${fv('f-width') ? ` width ${num('f-width')}` : ''}`;
  if (kind === 'group') {
    const parent = $('f-parent').value;
    return ['group', fv('f-gname'), compact(fv('f-members')), parent ? `in ${parent}` : ''].filter(Boolean).join(' ');
  }
  const targets = compact(fv('f-targets'));
  if (kind === 'speed') return `speed ${num('f-bar', 0)} ${num('f-pos', 0)} ${compact(fv('f-value1')) || '1'}${targets ? ` ${targets}` : ''}`;
  const time = `${num('f-bar', 0)} ${num('f-pos', 0)} ${num('f-len', 0)}`;
  if (kind === 'wave' || kind === 'jitter') {
    let line = `${kind} ${targets} ${$('f-prop').value} ${time} ${compact(fv('f-amp')) || '0'} ${num('f-period', 16)}`;
    if (kind === 'wave') {
      if (Number(fv('f-phase'))) line += ` phase ${num('f-phase')}`;
      if (Number(fv('f-step'))) line += ` step ${num('f-step')}`;
    }
    if (Number(fv('f-fade'))) line += ` fade ${num('f-fade')}`;
    if (kind === 'wave' && $('f-shape').value === 'pulse') line += ' shape pulse';
    if (kind === 'jitter' && Number(fv('f-seed'))) line += ` seed ${num('f-seed')}`;
    return line;
  }
  const values = [compact(fv('f-value1')) || '0'];
  if (kind === 'pos') values.push(compact(fv('f-value2')) || '0');
  if (!$('f-when-timed').checked) return `${kind} ${targets} ${values.join(' ')}`;
  const ease = $('f-ease').value;
  return `${kind} ${targets} ${time} ${values.join(' ')}${ease === 'linear' ? '' : ` ${ease}`}`;
}

const tickWords = (tick) => {
  const bar = Math.floor(tick / TPB + 1e-9);
  return [bar, formatNumber(((tick - bar * TPB) / TPB) * 16)];
};

// 譜面の1行をフォームの欄に入れる。読めない行（速度変化など）はフォームを変えない
function textToForm(text) {
  let parsed;
  try {
    parsed = parseItemLine(text);
  } catch {
    return false;
  }
  const { kind, item } = parsed;
  const set = (id, value) => ($(id).value = value ?? '');
  if (kind === 'speed') {
    const [bar, pos] = tickWords(item.tick);
    set('f-kind', 'speed');
    set('f-targets', item.targets ?? '');
    set('f-bar', bar);
    set('f-pos', pos);
    set('f-value1', formatNumber(item.mult));
    updateFormVisibility();
    updateFormInfo();
    return true;
  }
  if (kind === 'lane') {
    set('f-kind', 'lane');
    set('f-lanes', item.lanes);
    set('f-width', item.width ?? '');
  } else if (kind === 'group') {
    set('f-kind', 'group');
    set('f-gname', item.name);
    set('f-members', item.members);
    fillGroupSelects();
    set('f-parent', item.parent ?? '');
  } else {
    set('f-kind', item.cmd);
    set('f-targets', item.targets);
    if (item.tick != null) {
      const [bar, pos] = tickWords(item.tick);
      set('f-bar', bar);
      set('f-pos', pos);
      set('f-len', formatNumber((item.len / TPB) * 16));
    }
    if (item.cmd === 'wave' || item.cmd === 'jitter') {
      const opt = Object.fromEntries(item.opts);
      set('f-prop', item.prop);
      set('f-amp', item.amp);
      set('f-period', item.period);
      set('f-phase', opt.phase ?? 0);
      set('f-step', opt.step ?? 0);
      set('f-fade', opt.fade ?? 0);
      set('f-shape', opt.shape ?? 'sin');
      set('f-seed', opt.seed ?? 0);
    } else {
      $(item.tick == null ? 'f-when-initial' : 'f-when-timed').checked = true;
      set('f-ease', item.ease ?? 'linear');
      set('f-value1', item.values[0]);
      set('f-value2', item.values[1] ?? '');
    }
  }
  updateFormVisibility();
  updateFormInfo();
  return true;
}

function fillGroupSelects() {
  const names = state.stage?.groupNames ?? [];
  for (const id of ['f-add-group', 'f-parent']) {
    const select = $(id);
    const keep = select.value;
    select.length = 1;
    for (const name of names) select.append(new Option(name, name));
    select.value = names.includes(keep) ? keep : '';
  }
}

// 「テキストで直接書く」欄と、組み立てた行の表示をそろえる
function setItemText(text) {
  $('item-text').value = text;
  $('f-line').textContent = text;
  if (text) textToForm(text);
  $('f-mode').textContent = state.itemSel ? '（選んだ行）' : '（新しい行）';
}

function onFormInput() {
  updateFormVisibility();
  updateFormInfo();
  const text = formToText();
  $('item-text').value = text;
  $('f-line').textContent = text;
  try {
    parseItemLine(text);
    $('item-error').textContent = '';
  } catch (err) {
    $('item-error').textContent = err.message.replace(/^0 行目: /, '');
  }
}

// 種類を変えたときは、その種類で意味のある値を入れ直す
function onKindChange() {
  const kind = $('f-kind').value;
  const info = VALUE_INFO[kind];
  if (info) {
    $('f-value1').value = info[2][0];
    $('f-value2').value = info[2][1] ?? '';
    if (!$('f-when-initial').checked && !$('f-when-timed').checked) $('f-when-timed').checked = true;
  }
  if (kind === 'wave' || kind === 'jitter') {
    if (!fv('f-amp')) $('f-amp').value = '0.5';
    if (!fv('f-period')) $('f-period').value = kind === 'jitter' ? '4' : '16';
    if (!fv('f-len') || fv('f-len') === '0') $('f-len').value = '64';
  }
  if (kind === 'lane' && !fv('f-lanes')) $('f-lanes').value = nextFreeLane();
  if (!fv('f-targets') && kind !== 'speed') $('f-targets').value = templateTargets();
  if (kind === 'speed') $('f-value1').value = '0';
  onFormInput();
}

// 選択を外し、再生位置から始まる新しい行を書き始める
function startNewItem() {
  selectItem(null, { scroll: false });
  const tick = snapTick(Math.max(0, state.viewTick));
  const [bar, pos] = tickWords(tick);
  $('f-bar').value = bar;
  $('f-pos').value = pos;
  $('f-len').value = 8;
  $('f-targets').value = templateTargets();
  $('f-when-timed').checked = true;
  $('f-ease').value = 'smooth';
  onKindChange();
  $('f-mode').textContent = '（新しい行）';
}

for (const el of document.querySelectorAll('.item-form input, .item-form select:not(#f-add-group)')) {
  el.addEventListener('input', onFormInput);
  el.addEventListener('change', onFormInput);
}
$('f-kind').addEventListener('change', onKindChange);
$('f-now').addEventListener('click', () => {
  const [bar, pos] = tickWords(snapTick(Math.max(0, state.viewTick)));
  $('f-bar').value = bar;
  $('f-pos').value = pos;
  onFormInput();
});
$('f-use-selection').addEventListener('click', () => {
  const ids = selectedNotes().map((n) => n.lane);
  if (!ids.length) return ($('item-error').textContent = 'タイムラインでノーツを選んでから押してください');
  $('f-targets').value = toSpec(ids);
  onFormInput();
});
$('f-add-group').addEventListener('change', () => {
  const name = $('f-add-group').value;
  if (!name) return;
  const current = compact(fv('f-targets'));
  $('f-targets').value = current ? `${current},${name}` : name;
  $('f-add-group').value = '';
  onFormInput();
});
$('item-text').addEventListener('input', () => {
  $('f-line').textContent = $('item-text').value;
  textToForm($('item-text').value);
});
$('item-new').addEventListener('click', startNewItem);
// フォームの欄で Enter: 選んだ行があれば反映、なければ（または Ctrl+Enter で）新しい行として追加
document.querySelector('.item-form').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.closest('textarea') || e.isComposing) return;
  e.preventDefault();
  e.stopPropagation();
  if (state.itemSel && !e.ctrlKey) replaceItem(state.itemSel, $('item-text').value);
  else replaceItem(null, $('item-text').value);
});

async function init() {
  setTool('tap');
  setTab('notes');
  $('f-kind').value = 'pos';
  $('f-when-timed').checked = true;
  updateFormVisibility();
  drawEaseCurve();
  updateItemButtons();
  resizeCanvas();
  let charts = [];
  try {
    charts = await fetchList();
  } catch {
    showBanner('サーバーに接続できません。ChartEditor フォルダで start.cmd（または node server.mjs）を実行してください。', 'error');
    return;
  }
  if (!charts.length) {
    showBanner('Assets/Resources/Charts に譜面がありません。「新規」から作れます。');
    updatePanels();
    return;
  }
  let last = null;
  try {
    last = localStorage.getItem('nolane.editor.chart');
  } catch {}
  const wanted = [decodeURIComponent(location.hash.slice(1)), last].find((n) => charts.some((c) => c.name === n));
  await openChart(wanted ?? charts[0].name);
}

init().then(listenChartChanges);

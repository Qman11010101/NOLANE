// レーンの構成と動き。ゲームの StageLayout.cs / ChartLoader.cs と同じ計算をする。書式は Docs/ChartFormat.md
import {
  TPB, PROPS, PROP_DEFAULTS, EASES, GROUP_NAME, STANDARD_KEYS, DEFAULT_LANE_WIDTH, ChartError,
  parseLaneName, parseLanes, displayLaneName, parseValues, parseNumber,
} from './common.js';

const DEFAULT_LANE_X = [-2.25, -0.75, 0.75, 2.25];
const DEFAULT_JUDGE_Y = -3.6;
const ALPHA = PROPS.indexOf('alpha');

const lineOf = (item) => (item.src != null ? item.src + 1 : 0);

function newNode() {
  return { parent: -1, initial: [...PROP_DEFAULTS], tweens: PROPS.map(() => []), waves: [] };
}

// 譜面の lane / group / 動きの項目からレーン一覧と動きを組み立てる。書き方の誤りは ChartError を投げる
export function buildLayout(chart) {
  const sixteenth = 15 / chart.bpm;
  const time = (tick) => chart.offset + (tick / TPB) * 16 * sixteenth;
  const lanes = [];
  const laneIndex = new Map();
  const nodes = [];
  const groups = [];
  const groupIndex = new Map();

  // id は正規の名前（d-<組>-<キー> / a-<番号>）。key は専用キーの番号 0〜5（任意キーは -1）
  const addLane = (id, width) => {
    const n = parseLaneName(id, 0);
    laneIndex.set(id, lanes.length);
    lanes.push({ id, key: n.any ? -1 : n.key, set: n.any ? 0 : n.set, number: n.any ? n.number : 0, width });
    const node = newNode();
    nodes.push(node);
    return node;
  };

  if (chart.lanes.length === 0) {
    for (const [k, key] of STANDARD_KEYS.entries()) {
      const node = addLane(`d-1-${key}`, DEFAULT_LANE_WIDTH);
      node.initial[0] = DEFAULT_LANE_X[k];
      node.initial[1] = DEFAULT_JUDGE_Y;
    }
  }
  for (const item of chart.lanes) {
    const line = lineOf(item);
    const width = item.width != null ? parseNumber(item.width, line) : DEFAULT_LANE_WIDTH;
    for (const id of parseLanes(item.lanes, line)) {
      if (laneIndex.has(id)) throw new ChartError(line, `レーン '${id}' が2回宣言されています`);
      addLane(id, width);
    }
  }
  // 専用キーが2組以上あるときは名前を d-<組>-<キー> で書く
  const multiSet = lanes.some((l) => l.set > 1);
  for (const l of lanes) l.name = displayLaneName(l.id, multiSet);

  const lane = (id, line) => {
    if (!laneIndex.has(id)) throw new ChartError(line, `レーン '${id}' は lane 行で宣言されていません`);
    return laneIndex.get(id);
  };

  for (const item of chart.groups) {
    const line = lineOf(item);
    if (!GROUP_NAME.test(item.name)) throw new ChartError(line, 'グループ名は英字で始まる2文字以上の英数字で書きます');
    if (groupIndex.has(item.name)) throw new ChartError(line, `グループ '${item.name}' が2回宣言されています`);
    const node = newNode();
    if (item.parent) {
      if (!groupIndex.has(item.parent)) throw new ChartError(line, `親グループ '${item.parent}' はこの行より前に宣言してください`);
      node.parent = groupIndex.get(item.parent);
    }
    const index = groups.length;
    for (const id of item.members ? parseLanes(item.members, line) : []) {
      const target = nodes[lane(id, line)];
      if (target.parent >= 0) throw new ChartError(line, `レーン '${id}' はすでに別のグループに入っています`);
      target.parent = index;
    }
    groupIndex.set(item.name, index);
    groups.push(node);
  }

  const targetsOf = (spec, line) => {
    const list = [];
    const add = (n) => !list.includes(n) && list.push(n);
    // `-` を含まないものはグループ名
    for (const part of spec.split(',')) {
      if (part.includes('-')) for (const id of parseLanes(part, line)) add(nodes[lane(id, line)]);
      else if (groupIndex.has(part)) add(groups[groupIndex.get(part)]);
      else throw new ChartError(line, `グループ '${part}' は宣言されていません`);
    }
    return list;
  };

  // 対象のある速度変化の対象が読めるか確かめる
  for (const item of chart.speeds) if (item.targets) targetsOf(item.targets, lineOf(item));

  for (const item of chart.motions) {
    const line = lineOf(item);
    const targets = targetsOf(item.targets, line);
    if (item.cmd === 'wave' || item.cmd === 'jitter') {
      const prop = PROPS.indexOf(item.prop);
      const amps = parseValues(item.amp, targets.length, line);
      const opt = Object.fromEntries(item.opts);
      const step = Number(opt.step ?? 0);
      targets.forEach((node, i) => {
        node.waves.push({
          prop,
          shape: item.cmd === 'jitter' ? 'jitter' : opt.shape ?? 'sin',
          start: time(item.tick),
          end: time(item.tick + item.len),
          fade: Number(opt.fade ?? 0) * sixteenth,
          period: Number(item.period) * sixteenth,
          phase: Number(opt.phase ?? 0) + i * step,
          amp: amps[i],
          seed: Number(opt.seed ?? 0) + i,
        });
      });
      continue;
    }
    const props = item.cmd === 'pos' ? [0, 1] : [PROPS.indexOf(item.cmd)];
    props.forEach((prop, v) => {
      const values = parseValues(item.values[v], targets.length, line);
      targets.forEach((node, i) => {
        if (item.tick == null) node.initial[prop] = values[i];
        else node.tweens[prop].push({ start: time(item.tick), end: time(item.tick + item.len), to: values[i], ease: item.ease ?? 'linear' });
      });
    });
  }

  // 同時刻は書いた順のまま（sort は安定）。開始値を前の変化から求める
  for (const node of [...nodes, ...groups]) {
    node.tweens.forEach((list, p) => {
      list.sort((a, b) => a.start - b.start);
      list.forEach((tw, i) => (tw.from = valueAt(list, i, node.initial[p], tw.start)));
    });
  }

  const origin = chart.offset;
  const local = (node, t) => {
    const v = node.tweens.map((list, p) => valueAt(list, list.length, node.initial[p], t));
    for (const w of node.waves) v[w.prop] += waveValue(w, t, origin);
    return { x: v[0], y: v[1], rot: v[2], scale: v[3], sy: v[4], alpha: v[5] };
  };

  // グループが入れ子になっていても、その下にあるレーンをすべて返す
  const inGroup = (laneNode, group) => {
    for (let g = laneNode.parent; g >= 0; g = groups[g].parent) if (groups[g] === group) return true;
    return false;
  };

  return {
    lanes,
    laneIndex,
    multiSet,
    groupNames: [...groupIndex.keys()],
    // 対象の並び（1-4,main など）が動かすレーンの番号。読めなければ空
    resolveLanes(spec) {
      try {
        const targets = targetsOf(spec, 0);
        return nodes.map((n, i) => (targets.includes(n) || targets.some((t) => inGroup(n, t)) ? i : -1)).filter((i) => i >= 0);
      } catch {
        return [];
      }
    },
    // レーン番号と秒から { x, y, rot, scale, sy, alpha }
    evaluate(index, t) {
      const node = nodes[index];
      let state = local(node, t);
      for (let g = node.parent; g >= 0; g = groups[g].parent) state = compose(local(groups[g], t), state);
      state.alpha = Math.max(0, Math.min(1, state.alpha));
      return state;
    },
    // レーンの不透明度が変わりうる区間 [始まり, 終わり]（秒）。レーンと親グループの alpha の変化と揺れ
    alphaChanges(index) {
      const spans = [];
      const add = (node) => {
        for (const tw of node.tweens[ALPHA]) spans.push([tw.start, tw.end]);
        for (const w of node.waves) if (w.prop === ALPHA) spans.push([w.start, w.end]);
      };
      const node = nodes[index];
      add(node);
      for (let g = node.parent; g >= 0; g = groups[g].parent) add(groups[g]);
      return spans;
    },
  };
}

// 速度倍率を時刻で積分した位置（ゲームの ScrollTrack と同じ）。changes は時刻順で、同じ時刻なら後のものが勝つ
function scrollTrack(changes) {
  const positions = [];
  changes.forEach((c, i) => (positions[i] = i === 0 ? c.time : positions[i - 1] + (c.time - changes[i - 1].time) * changes[i - 1].mult));
  return (t) => {
    let lo = 0;
    let hi = changes.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (changes[mid].time < t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found < 0 ? t : positions[found] + (t - changes[found].time) * changes[found].mult;
  };
}

const multiplierAt = (changes, t) => {
  let mult = 1;
  for (const c of changes) {
    if (c.time > t) break;
    mult = c.mult;
  }
  return mult;
};

// レーンごとの「時刻 → 流れた位置（秒）」。対象のない速度変化は全レーン、対象のあるものはそのレーンだけにかかり、掛け合わさる
export function buildScrolls(chart, stage) {
  const sec = (tick) => chart.offset + (tick / TPB) * (240 / chart.bpm);
  const global = [];
  const perLane = stage.lanes.map(() => []);
  for (const s of chart.speeds) {
    const change = { time: sec(s.tick), mult: s.mult };
    if (!s.targets) global.push(change);
    else for (const i of stage.resolveLanes(s.targets)) perLane[i].push(change);
  }
  const byTime = (a, b) => a.time - b.time;
  global.sort(byTime);
  const shared = scrollTrack(global);
  return perLane.map((own) => {
    if (!own.length) return shared;
    own.sort(byTime);
    const times = [...new Set([...global, ...own].map((c) => c.time))].sort((a, b) => a - b);
    return scrollTrack(times.map((time) => ({ time, mult: multiplierAt(global, time) * multiplierAt(own, time) })));
  });
}

function compose(parent, child) {
  const ox = child.x * parent.scale;
  const oy = child.y * parent.scale * parent.sy;
  const r = (parent.rot * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return {
    x: parent.x + ox * c - oy * s,
    y: parent.y + ox * s + oy * c,
    rot: parent.rot + (parent.sy < 0 ? -child.rot : child.rot),
    scale: parent.scale * child.scale,
    sy: parent.sy * child.sy,
    alpha: parent.alpha * child.alpha,
  };
}

function valueAt(list, count, initial, t) {
  let lo = 0;
  let hi = count - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return initial;
  const tw = list[found];
  if (t >= tw.end) return tw.to;
  return tw.from + (tw.to - tw.from) * applyEase(tw.ease, (t - tw.start) / (tw.end - tw.start));
}

export const smooth = (edge0, edge1, x) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

function hash(n, seed) {
  const v = Math.sin(n * 12.9898 + seed * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

function waveValue(w, t, origin) {
  if (t < w.start || t >= w.end) return 0;
  const env = w.fade > 0 ? smooth(w.start, w.start + w.fade, t) * (1 - smooth(w.end - w.fade, w.end, t)) : 1;
  const cycles = (t - origin) / w.period + w.phase / 360;
  let value;
  if (w.shape === 'pulse') value = Math.exp(-6 * (cycles - Math.floor(cycles)));
  else if (w.shape === 'jitter') {
    const n = Math.floor(cycles);
    const from = hash(n - 1, w.seed);
    value = from + (hash(n, w.seed) - from) * smooth(0, 0.25, cycles - n);
  } else value = Math.sin(cycles * 2 * Math.PI);
  return w.amp * env * value;
}

export function applyEase(ease, p) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const c4 = (2 * Math.PI) / 3;
  switch (ease) {
    case 'smooth': return p * p * (3 - 2 * p);
    case 'sinein': return 1 - Math.cos((p * Math.PI) / 2);
    case 'sineout': return Math.sin((p * Math.PI) / 2);
    case 'sineinout': return -(Math.cos(Math.PI * p) - 1) / 2;
    case 'quadin': return p * p;
    case 'quadout': return 1 - (1 - p) * (1 - p);
    case 'quadinout': return p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
    case 'cubicin': return p * p * p;
    case 'cubicout': return 1 - (1 - p) ** 3;
    case 'cubicinout': return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    case 'expoin': return p <= 0 ? 0 : 2 ** (10 * p - 10);
    case 'expoout': return p >= 1 ? 1 : 1 - 2 ** (-10 * p);
    case 'backin': return c3 * p * p * p - c1 * p * p;
    case 'backout': return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
    case 'elasticout': return p <= 0 ? 0 : p >= 1 ? 1 : 2 ** (-10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1;
    default: return p;
  }
}

export { EASES };

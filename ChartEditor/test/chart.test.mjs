import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  TPB, parseChart, serializeChart, findOverlaps, newChartText, buildLayout, parseItemLine, formatItem,
  laneSpec, isSupportedDivision, buildScrolls, parseLevel, previewSeconds, ChartError,
} from '../public/chart.js';
import { parseLanes } from '../public/common.js';

const sample = readFileSync(fileURLToPath(new URL('../../Assets/Resources/Charts/PsychedFevereiro.txt', import.meta.url)), 'utf8');

const reparse = (chart) => parseChart(serializeChart(chart));
const summary = (chart) =>
  chart.notes
    .map((n) => `${n.tick}|${n.lane}|${n.kind}|${n.len}|${n.combo}`)
    .sort()
    .join('\n');

const newChart = () => newChartText({ title: 'テスト', music: 'Test' });

test('変更しなければ元のテキストのまま保存される', () => {
  assert.equal(serializeChart(parseChart(sample)), sample);
});

test('ChartLoader と同じ数のノーツを読む', () => {
  // スロット中の '+' 区切りの項目数 × 行の小節数を数える
  let expected = 0;
  for (const raw of sample.split('\n')) {
    const line = raw.split('#')[0].trim();
    const colon = line.indexOf(':');
    if (!line || colon < 0 || !/^\d/.test(line)) continue;
    const bars = line.slice(0, colon).split(',').length;
    const items = line.slice(colon + 1).trim().split(/\s+/).filter((s) => s !== '.').flatMap((s) => s.split('+'));
    expected += bars * items.length;
  }
  const chart = parseChart(sample);
  assert.equal(chart.notes.length, expected);
  assert.equal(chart.bpm, 150);
  assert.equal(chart.speeds.length, 11);
  assert.equal(chart.title, 'Psyched Fevereiro');
  assert.equal(chart.music, 'PsychedFevereiro');
});

test('ノーツを足すとその小節の行だけが変わる', () => {
  const chart = parseChart(sample);
  chart.notes.push({ lane: 'd-1-4', tick: 25 * TPB + (TPB / 16) * 1, len: 0, kind: 'tap', combo: 1 });
  const text = serializeChart(chart);
  const before = sample.split('\n');
  const after = text.split('\n');
  assert.equal(after.length, before.length);
  const diff = before.map((l, i) => [l, after[i]]).filter(([a, b]) => a !== b);
  assert.deepEqual(diff, [[
    '25:  d-1-4 . d-1-1 d-1-2 . d-1-1 . d-1-4 . d-1-3 . d-1-1 d-1-2 . d-1-3 .',
    '25:  d-1-4 d-1-4 d-1-1 d-1-2 . d-1-1 . d-1-4 . d-1-3 . d-1-1 d-1-2 . d-1-3 .',
  ]]);
  assert.equal(summary(reparse(chart)), summary(chart));
});

test('まとめ書きの小節を1つだけ変えると行が分かれる', () => {
  const chart = parseChart(sample);
  const target = chart.notes.find((n) => n.tick === 11 * TPB && n.lane === 'd-1-1');
  chart.notes.splice(chart.notes.indexOf(target), 1);
  const text = serializeChart(chart);
  assert.match(text, /^9,13,15:  d-1-1h3 \. \. \. d-1-2/m);
  assert.match(text, /^11:  \. \. \. \. d-1-2 \. \. d-1-3 \. d-1-3 d-1-4 \. d-1-2 \. d-1-1 \.$/m);
  assert.equal(summary(reparse(chart)), summary(chart));
});

test('行のない小節は前の小節の行の直後に入る', () => {
  const chart = parseChart(sample);
  chart.notes.push({ lane: 'a-1', tick: 8 * TPB, len: TPB / 2, kind: 'hold', combo: 3 });
  chart.notes.push({ lane: 'd-1-2', tick: 8 * TPB + TPB / 12, len: 0, kind: 'tap', combo: 1 });
  const lines = serializeChart(chart).split('\n');
  const i = lines.findIndex((l) => l.startsWith('8:'));
  assert.ok(lines[i - 1].startsWith('7:'));
  assert.equal(lines[i], '8:  a-1h6x3 d-1-2 . . . . . . . . . .');
  assert.equal(summary(reparse(chart)), summary(chart));
});

test('速度変化と BPM の変更', () => {
  const chart = parseChart(sample);
  chart.speeds.push({ tick: 30 * TPB + TPB / 4, mult: 2 });
  chart.bpm = 151;
  const text = serializeChart(chart);
  assert.match(text, /^bpm 151$/m);
  assert.match(text, /^speed 30 4 2$/m);
  const again = parseChart(text);
  assert.equal(again.speeds.length, 12);
  assert.equal(summary(again), summary(chart));
});

test('曲名と音声の変更', () => {
  const chart = parseChart(sample);
  chart.title = 'Psyched Fevereiro (Hard)';
  const text = serializeChart(chart);
  assert.deepEqual(lineDiff(sample, text), { removed: ['title Psyched Fevereiro'], added: ['title Psyched Fevereiro (Hard)'] });

  // 書いていない譜面に足すと設定の行の並びに入る
  const plain = parseChart('bpm 120\n\n0: d-1\n');
  plain.music = 'Other';
  assert.equal(serializeChart(plain), 'bpm 120\nmusic Other\n\n0: d-1\n');
});

test('空の小節は行ごと消え、コメントは残る', () => {
  const chart = parseChart(sample);
  chart.notes = chart.notes.filter((n) => Math.floor(n.tick / TPB) !== 48);
  const text = serializeChart(chart);
  assert.doesNotMatch(text, /^48:/m);
  assert.match(text, /# ドロップへのリフ/);
});

test('Pノーツを読み書きできる', () => {
  const chart = parseChart(newChart());
  chart.notes.push({ lane: 'd-1-1', tick: TPB, len: 0, kind: 'p', combo: 1 });
  chart.notes.push({ lane: 'd-1-2', tick: TPB, len: 0, kind: 'p', combo: 10 });
  const text = serializeChart(chart);
  assert.match(text, /^1:  d-1p\+d-2px10 /m);
  assert.equal(summary(parseChart(text)), summary(chart));
});

test('HOLD の長さと p は同時に書けない', () => {
  assert.throws(() => parseChart(`${newChart()}\n1:  d-1h4p\n`), /読めません/);
});

test('新しい譜面にノーツを書ける', () => {
  const chart = parseChart(newChart());
  assert.equal(chart.title, 'テスト');
  assert.equal(chart.music, 'Test');
  chart.notes.push({ lane: 'd-1-1', tick: TPB, len: 0, kind: 'tap', combo: 1 });
  chart.speeds.push({ tick: TPB * 2, mult: 0.5 });
  const text = serializeChart(chart);
  assert.match(text, /^pos d-1..d-4 -2.25,-0.75,0.75,2.25 -3.6\nspeed 2 0 0.5$/m);
  assert.match(text, /^1:  d-1 \. \. \. \. \. \. \. \. \. \. \. \. \. \. \.$/m);
  assert.equal(summary(parseChart(text)), summary(chart));
});

test('1980 分まで書ける', () => {
  for (const n of [1980, 1920, 1536, 1024, 768, 384, 192, 96, 48, 24, 12, 7, 11]) assert.ok(isSupportedDivision(n), String(n));
  for (const n of [13, 2048, 1981]) assert.ok(!isSupportedDivision(n), String(n));
  const chart = parseChart(newChart());
  chart.notes.push({ lane: 'd-1-2', tick: TPB + TPB / 1980, len: 0, kind: 'tap', combo: 1 });
  chart.notes.push({ lane: 'd-1-3', tick: TPB + (TPB / 1980) * 7, len: (TPB / 1980) * 3, kind: 'hold', combo: 1 });
  const text = serializeChart(chart);
  const row = text.split('\n').find((l) => l.startsWith('1:'));
  const slots = row.slice(2).trim().split(/\s+/);
  assert.equal(slots.length, 1980);
  assert.equal(slots[1], 'd-2');
  assert.equal(slots[7], 'd-3h3');
  assert.equal(summary(parseChart(text)), summary(chart));
  assert.throws(() => parseChart('0: ' + Array(13).fill('.').join(' ') + '\n'), /13 分割の行は/);
});

test('重なりを見つける', () => {
  const notes = [
    { lane: 'd-1-1', tick: 0, len: TPB, kind: 'hold', combo: 1 },
    { lane: 'd-1-1', tick: TPB / 2, len: 0, kind: 'tap', combo: 1 },
    { lane: 'd-1-2', tick: 0, len: 0, kind: 'tap', combo: 1 },
    { lane: 'd-1-2', tick: TPB / 16, len: 0, kind: 'tap', combo: 1 },
  ];
  assert.deepEqual([...findOverlaps(notes)], notes.slice(0, 2));
  assert.equal(findOverlaps(parseChart(sample).notes).size, 0);
});

// ---- レーンの名前・宣言と動き

const lineDiff = (before, after) => {
  const a = before.split('\n');
  const b = after.split('\n');
  return { removed: a.filter((l) => !b.includes(l)), added: b.filter((l) => !a.includes(l)) };
};

test('レーンの名前と範囲', () => {
  assert.deepEqual(parseLanes('d-1..d-4', 0), ['d-1-1', 'd-1-2', 'd-1-3', 'd-1-4']);
  assert.deepEqual(parseLanes('d-1-3..d-2-2', 0), ['d-1-3', 'd-1-4', 'd-2-1', 'd-2-2']);
  assert.deepEqual(parseLanes('a-99..a-101,d-5-4,a-100', 0), ['a-99', 'a-100', 'a-101', 'd-5-4']);
  // 0 と 5 は特殊な用途の追加キー。組は 32、任意キーは 256 まで
  assert.deepEqual(parseLanes('d-0,d-5', 0), ['d-1-0', 'd-1-5']);
  assert.equal(parseLanes('d-1-0..d-2-5', 0).length, 12);
  assert.deepEqual(parseLanes('d-32-1..d-32-4,a-256', 0), ['d-32-1', 'd-32-2', 'd-32-3', 'd-32-4', 'a-256']);
  assert.throws(() => parseLanes('d-6', 0), /キーは 0〜5/);
  assert.throws(() => parseLanes('d-33-1', 0), /組は 1〜32/);
  assert.throws(() => parseLanes('a-257', 0), /1〜256/);
  assert.throws(() => parseLanes('a-0', 0), /1〜256/);
  assert.throws(() => parseLanes('a-3..d-4', 0), /同じ種類/);
  assert.equal(laneSpec(['d-1-1', 'd-1-2', 'd-1-3', 'd-1-4', 'a-2', 'a-3', 'a-4', 'a-7'], false), 'd-1..d-4,a-2..a-4,a-7');
  assert.equal(laneSpec(['d-1-1', 'd-1-2', 'd-1-3', 'd-1-4', 'd-2-1', 'd-2-2', 'd-2-3', 'd-2-4'], true), 'd-1-1..d-2-4');
  // 書いた並びを読むと同じ並びに戻る
  for (const [ids, multi] of [
    [['d-1-3', 'd-1-4', 'd-2-1', 'd-2-2'], true],
    [['d-1-0', 'd-1-1', 'd-1-2', 'd-1-3', 'd-1-4', 'd-1-5', 'd-2-1', 'd-2-2', 'd-2-3', 'd-2-4'], true],
    [['d-1-0', 'd-1-5', 'a-1', 'a-2', 'a-3', 'a-256'], false],
  ]) assert.deepEqual(parseLanes(laneSpec(ids, multi), 0), ids);
});

test('レーンを宣言順に読む', () => {
  const layout = buildLayout(parseChart(sample));
  assert.equal(layout.lanes.length, 32);
  assert.deepEqual(layout.lanes.slice(0, 9).map((l) => l.name), ['d-1-1', 'd-1-2', 'd-1-3', 'd-1-4', 'd-2-1', 'd-2-2', 'd-2-3', 'd-2-4', 'a-1']);
  assert.equal(layout.lanes[31].name, 'a-24');
  assert.deepEqual(layout.lanes.slice(0, 8).map((l) => l.key), [1, 2, 3, 4, 1, 2, 3, 4]);
  assert.equal(layout.lanes[8].key, -1);
  assert.deepEqual(layout.groupNames, ['flip', 'main', 'sub', 'ring', 'inner', 'outer']);
});

test('lane 行のない譜面は標準の4レーン d-1..d-4', () => {
  const chart = parseChart('bpm 120\n0: d-1 d-2 d-3 d-1-4\n');
  const layout = buildLayout(chart);
  assert.deepEqual(layout.lanes.map((l) => l.name), ['d-1', 'd-2', 'd-3', 'd-4']);
  const s = layout.evaluate(2, 0);
  assert.deepEqual([s.x, s.y, s.alpha], [0.75, -3.6, 1]);
  // 1組だけの譜面は d-<キー> で書き直す
  chart.notes.push({ lane: 'd-1-4', tick: TPB, len: 0, kind: 'tap', combo: 1 });
  assert.match(serializeChart(chart), /^1:  d-4 \./m);
  assert.throws(() => parseChart('0: a-5\n'), /1 行目: レーン 'a-5' は lane 行で宣言されていません/);
});

test('任意キーレーンは256本、専用キーは32組まで書ける', () => {
  const big = parseChart('lane d-1-0..d-32-5\nlane a-1..a-256\n0: a-256 d-32-5 d-1-0\n');
  assert.equal(buildLayout(big).lanes.length, 32 * 6 + 256);
  assert.equal(big.notes.length, 3);

  const chart = parseChart('lane d-1..d-4\nlane a-1..a-150\n0: a-150+a-101x2 d-4\n');
  const layout = buildLayout(chart);
  assert.equal(layout.lanes.length, 154);
  assert.equal(chart.notes.length, 3);
  chart.notes.push({ lane: 'a-120', tick: TPB, len: 0, kind: 'tap', combo: 1 });
  assert.match(serializeChart(chart), /^1:  a-120 \./m);
});

test('グループと変化と揺れを計算する', () => {
  const chart = parseChart(
    [
      'bpm 60',
      'lane d-1,d-2',
      'group gr d-1..d-2',
      'x d-1..d-2 -1,1',
      'rot gr 1 0 16 90 linear',
      'alpha d-2 0',
      'wave d-1 y 0 0 64 2 16',
    ].join('\n'),
  );
  const layout = buildLayout(chart);
  // 60 BPM なので1小節 4 秒。小節 1 の途中でグループが回る
  const mid = layout.evaluate(0, 6);
  assert.ok(Math.abs(mid.rot - 45) < 1e-9);
  const end = layout.evaluate(0, 8);
  assert.ok(Math.abs(end.x) < 1e-9 && Math.abs(end.y - -1) < 1e-9 && end.rot === 90);
  assert.equal(layout.evaluate(1, 3).alpha, 0);
  // 周期 16（1小節）の正弦波は 1/4 小節で振幅いっぱい
  assert.ok(Math.abs(layout.evaluate(0, 1).y - 2) < 1e-9);
});

test('動きの行を1つ変えるとその行だけが変わる', () => {
  const chart = parseChart(sample);
  const item = chart.motions.find((m) => m.cmd === 'sy' && m.targets === 'flip' && m.values[0] === '-1');
  item.tick += TPB;
  item.ease = 'cubicout';
  const diff = lineDiff(sample, serializeChart(chart));
  assert.deepEqual(diff, { removed: ['sy flip 40 2.4 11.2 -1 smooth'], added: ['sy flip 41 2.4 11.2 -1 cubicout'] });
});

test('動きの行を足すと最後の動きの行のあとに入り、消すとその行だけが消える', () => {
  const chart = parseChart(sample);
  const { item } = parseItemLine('alpha a-1..a-24 70 0 4 0.5 sineout');
  chart.motions.push(item);
  let text = serializeChart(chart);
  const lines = text.split('\n');
  const at = lines.indexOf('alpha a-1..a-24 70 0 4 0.5 sineout');
  assert.ok(at > 0);
  assert.ok(lines.slice(0, at).some((l) => /^(rot|alpha) a-1\.\.a-12/.test(l)));
  assert.equal(lines.slice(at + 1).filter((l) => /^(x|y|rot|scale|sy|alpha|pos|wave|jitter) /.test(l)).length, 0);

  const again = parseChart(text);
  again.motions = again.motions.filter((m) => !(m.cmd === 'alpha' && m.targets === 'a-1..a-24' && m.tick != null));
  text = serializeChart(again);
  assert.deepEqual(lineDiff(sample, text), { removed: [], added: [] });
});

test('1行の書き直し', () => {
  const { kind, item } = parseItemLine('wave d-1..d-4 y 9 0 128 0.6 16 step 90 fade 8');
  assert.equal(kind, 'motion');
  assert.equal(formatItem(kind, item), 'wave d-1..d-4 y 9 0 128 0.6 16 step 90 fade 8');
  assert.equal(item.tick, 9 * TPB);
  assert.equal(formatItem('lane', parseItemLine('lane a-1..a-200 width 1.2').item), 'lane a-1..a-200 width 1.2');
  assert.throws(() => parseItemLine('lane 1-4 key 1-4'), /lane は/);
  assert.throws(() => parseItemLine('rot d-1 0 0'), /rot は/);
  assert.throws(() => parseItemLine('x d-1 0 0 4 1 bounce'), /イージング 'bounce'/);
  assert.throws(() => buildLayout({ ...parseChart(sample), motions: [{ cmd: 'x', targets: 'nogroup', tick: null, len: 0, values: ['1'] }] }), /グループ 'nogroup'/);
});

// ---- レーンごとの速度変化

test('速度変化に対象を書ける', () => {
  const { kind, item } = parseItemLine('speed 40 0 0 d-2-1..d-2-4');
  assert.equal(kind, 'speed');
  assert.equal(item.targets, 'd-2-1..d-2-4');
  assert.equal(formatItem('speed', item), 'speed 40 0 0 d-2-1..d-2-4');
  assert.equal(formatItem('speed', parseItemLine('speed 8 0 -0.5').item), 'speed 8 0 -0.5');
  assert.throws(() => parseItemLine('speed 1 0 1 d-9'), /キーは 0〜5/);
  assert.throws(() => buildLayout({ ...parseChart(sample), speeds: [{ tick: 0, mult: 1, targets: 'nogroup' }] }), /グループ 'nogroup'/);

  const chart = parseChart(sample);
  chart.speeds.push({ tick: 50 * TPB, mult: 0, targets: 'sub' });
  const diff = lineDiff(sample, serializeChart(chart));
  assert.deepEqual(diff, { removed: [], added: ['speed 50 0 0 sub'] });
});

test('全体の速度とレーンの速度は掛け合わさる', () => {
  // 60 BPM（1小節 4 秒）。全体は 2 小節目から 2 倍、d-2 だけ 1 小節目から停止、3 小節目から逆走
  const chart = parseChart(
    ['bpm 60', 'lane d-1,d-2', 'group gr d-2', 'speed 2 0 2', 'speed 1 0 0 gr', 'speed 3 0 -1 d-2', '0: d-1 d-2'].join('\n'),
  );
  const stage = buildLayout(chart);
  const [s1, s2] = buildScrolls(chart, stage);
  // d-1: 8 秒までは等速、そのあと 2 倍
  assert.equal(s1(4), 4);
  assert.equal(s1(10), 8 + 2 * 2);
  // d-2: 4 秒で止まり、12 秒から 2×(-1) で戻る
  assert.equal(s2(6), 4);
  assert.equal(s2(10), 4);
  assert.equal(s2(13), 4 - 2);
});

test('難易度とレベルを読む', () => {
  const chart = parseChart(sample);
  assert.equal(chart.difficulty, 'hard');
  assert.equal(chart.level, 9.5);
  const plain = parseChart(newChart());
  assert.equal(plain.difficulty, null);
  assert.equal(plain.level, null);
  const upper = parseChart(newChart().replace('bpm', 'difficulty Easy\nlevel 7\nbpm'));
  assert.equal(upper.difficulty, 'easy');
  assert.equal(upper.level, 7);
});

test('レベルは 1〜10.9 を 0.1 刻みでだけ書ける', () => {
  for (const ok of ['1', '1.0', '7.5', '10', '10.9']) assert.doesNotThrow(() => parseLevel(ok), ok);
  for (const bad of ['0', '0.9', '11', '11.0', '7.25', '7.', '.5', '-1', 'abc', '']) {
    assert.throws(() => parseLevel(bad), /level は 1〜10.9/, bad);
  }
  assert.equal(parseLevel('10.9'), 10.9);
  assert.throws(() => parseChart(newChart().replace('bpm', 'level 12\nbpm')), /level は 1〜10.9/);
  assert.throws(() => parseChart(newChart().replace('bpm', 'level 7 8\nbpm')), /level は 1〜10.9/);
  assert.throws(() => parseChart(newChart().replace('bpm', 'difficulty expert\nbpm')), /difficulty は easy/);
});

test('難易度とレベルを変えるとその行だけが変わる', () => {
  const chart = parseChart(sample);
  chart.difficulty = 'normal';
  chart.level = 6;
  const after = serializeChart(chart).split('\n');
  const before = sample.split('\n');
  const diff = before.map((l, i) => [l, after[i]]).filter(([a, b]) => a !== b);
  assert.deepEqual(diff, [['difficulty hard', 'difficulty normal'], ['level 9.5', 'level 6.0']]);
});

test('難易度とレベルの行がなければ設定の行のすぐあとに足し、レベルを消すと行も消える', () => {
  const chart = parseChart(newChart());
  chart.difficulty = 'hard';
  chart.level = 10.9;
  const text = serializeChart(chart);
  assert.match(text, /\noffset 0\ndifficulty hard\nlevel 10\.9\n\nlane d-1\.\.d-4\n/);
  const again = parseChart(text);
  assert.equal(again.difficulty, 'hard');
  assert.equal(again.level, 10.9);
  again.level = null;
  assert.doesNotMatch(serializeChart(again), /level/);
});

test('新しい譜面の雛形に難易度とレベルを書ける', () => {
  const chart = parseChart(newChartText({ title: 'テスト', music: 'Test', difficulty: 'easy', level: 3 }));
  assert.equal(chart.difficulty, 'easy');
  assert.equal(chart.level, 3);
  assert.match(newChartText({ title: 'テスト', music: 'Test', difficulty: 'easy', level: 3 }), /\ndifficulty easy\nlevel 3\.0\n/);
});

test('アーティスト名を読み書きできる', () => {
  const source = newChart();
  const chart = parseChart(source);
  assert.equal(chart.artist, null);
  chart.artist = 'テスト アーティスト';
  const text = serializeChart(chart);
  assert.deepEqual(lineDiff(source, text), { removed: [], added: ['artist テスト アーティスト'] });
  const again = parseChart(text);
  assert.equal(again.artist, 'テスト アーティスト');
  again.artist = null;
  assert.doesNotMatch(serializeChart(again), /artist/);
  assert.throws(() => parseChart(source.replace('bpm', 'artist\nbpm')), /artist のあとに名前を書きます/);
});

test('プレビュー区間を読み書きでき、変えていなければ元の行のまま残す', () => {
  const source = newChart().replace('bpm', 'preview  8 0 128  # サビ\nbpm');
  const chart = parseChart(source);
  assert.deepEqual(chart.preview, { tick: 8 * TPB, len: 8 * TPB });
  assert.equal(serializeChart(chart), source);
  chart.preview = { tick: 16.5 * TPB, len: 4 * TPB };
  assert.deepEqual(lineDiff(source, serializeChart(chart)), { removed: ['preview  8 0 128  # サビ'], added: ['preview 16 8 64'] });
  chart.preview = null;
  assert.doesNotMatch(serializeChart(chart), /preview/);

  const plain = parseChart(newChart());
  plain.preview = { tick: 2 * TPB, len: 2 * TPB };
  assert.match(serializeChart(plain), /^preview 2 0 32$/m);
});

test('プレビューの書き方の誤りを知らせる', () => {
  for (const line of ['preview 1 0', 'preview -1 0 16', 'preview 1 -1 16', 'preview 1 0 0', 'preview a 0 16']) {
    assert.throws(() => parseChart(newChart().replace('bpm', `${line}\nbpm`)), ChartError, line);
  }
});

test('プレビュー区間の秒はゲームと同じ決め方にする', () => {
  // bpm 120 なら1小節 2 秒
  const chart = parseChart(newChart().replace(/bpm .*/, 'bpm 120').replace(/offset .*/, 'offset 1'));
  assert.deepEqual(previewSeconds(chart, 100), { start: 1, end: 33 });
  chart.preview = { tick: 2 * TPB, len: TPB };
  assert.deepEqual(previewSeconds(chart, 100), { start: 5, end: 7 });
  // 曲の終わりで切る
  assert.deepEqual(previewSeconds(chart, 6), { start: 5, end: 6 });
  // 曲の外なら頭から
  assert.deepEqual(previewSeconds(chart, 5), { start: 0, end: 2 });
  // 短すぎる区間は 1 秒まで延ばす
  chart.preview = { tick: 2 * TPB, len: TPB / 16 };
  assert.deepEqual(previewSeconds(chart, 100), { start: 5, end: 6 });
});

test('新しい譜面の雛形に同じ曲のアーティスト名とプレビューを書ける', () => {
  const chart = parseChart(newChartText({ title: 'テスト', artist: '誰か', music: 'Test', preview: '8 0 128' }));
  assert.equal(chart.artist, '誰か');
  assert.deepEqual(chart.preview, { tick: 8 * TPB, len: 8 * TPB });
  assert.doesNotMatch(newChart(), /artist|preview/);
});

test('難易度とレベルはタブで区切っても読める（ChartLoader.ReadInfo と同じ）', () => {
  const chart = parseChart(newChart().replace('bpm', 'difficulty\thard\nlevel\t9.5\nbpm'));
  assert.equal(chart.difficulty, 'hard');
  assert.equal(chart.level, 9.5);
});

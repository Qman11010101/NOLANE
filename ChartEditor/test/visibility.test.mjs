import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TPB, parseChart, serializeChart, newChartText, buildLayout, tickToSec } from '../public/chart.js';
import { showFrom, hideAt, appearItems, visibilityRuns } from '../public/visibility.js';

// 標準の4レーン（group main d-1..d-4）に行を足した譜面
const chartWith = (...lines) => parseChart(newChartText({ title: 'テスト', music: 'Test' }) + lines.map((l) => `${l}\n`).join(''));
const BAR = TPB;
const alphaOf = (chart, motions, lane, tick) => {
  const stage = buildLayout({ ...chart, motions });
  return stage.evaluate(stage.laneIndex.get(lane), tickToSec(chart, tick));
};
const added = (chart, motions) => serializeChart({ ...chart, motions }).split('\n').filter((l) => !serializeChart(chart).split('\n').includes(l));

test('出す: 曲の最初から見えているレーンは最初から隠す行も書く', () => {
  const chart = chartWith();
  const { motions, item, stillHidden } = showFrom(chart, buildLayout(chart), 'd-1', 8 * BAR, BAR / 4);
  assert.deepEqual(added(chart, motions), ['alpha d-1 0', 'alpha d-1 8 0 4 1 smooth']);
  assert.equal(motions.at(-1), item);
  assert.deepEqual(stillHidden, []);
  assert.equal(alphaOf(chart, motions, 'd-1-1', 8 * BAR - 1).alpha, 0);
  assert.equal(alphaOf(chart, motions, 'd-1-1', 9 * BAR).alpha, 1);
  assert.equal(alphaOf(chart, motions, 'd-1-2', 0).alpha, 1);
});

test('出す: 長さ 0 なら瞬時に見せる', () => {
  const chart = chartWith();
  const { motions } = showFrom(chart, buildLayout(chart), 'd-1..d-4', 2 * BAR, 0);
  assert.deepEqual(added(chart, motions), ['alpha d-1..d-4 0', 'alpha d-1..d-4 2 0 0 1']);
});

test('出す: すでに最初から隠れているレーンには隠す行を足さない', () => {
  const chart = chartWith('alpha d-1..d-4 0');
  const { motions } = showFrom(chart, buildLayout(chart), 'd-2', 4 * BAR, BAR / 4);
  assert.deepEqual(added(chart, motions), ['alpha d-2 4 0 4 1 smooth']);
});

test('出す: 再生位置より前に見え方の変化があれば隠す行を足さない', () => {
  const chart = chartWith('alpha d-1 2 0 4 0.5');
  const { motions } = showFrom(chart, buildLayout(chart), 'd-1', 4 * BAR, BAR / 4);
  assert.deepEqual(added(chart, motions), ['alpha d-1 4 0 4 1 smooth']);
});

test('出す: 同じ対象の初期値の行は書き換える', () => {
  const chart = chartWith('alpha d-1 1');
  const { motions } = showFrom(chart, buildLayout(chart), 'd-1', 4 * BAR, BAR / 4);
  assert.equal(motions.length, chart.motions.length + 1);
  const text = serializeChart({ ...chart, motions });
  assert.match(text, /^alpha d-1 0$/m);
  assert.doesNotMatch(text, /^alpha d-1 1$/m);
});

test('出す: 書き換えた初期値があとの行で上書きされるなら行を足す', () => {
  const chart = chartWith('alpha d-1 1', 'alpha d-1..d-4 1');
  const { motions } = showFrom(chart, buildLayout(chart), 'd-1', 4 * BAR, BAR / 4);
  assert.equal(alphaOf(chart, motions, 'd-1-1', 4 * BAR - 1).alpha, 0);
  assert.equal(alphaOf(chart, motions, 'd-1-1', 5 * BAR).alpha, 1);
});

test('出す: グループの一部だけ隠すときはレーンの名前で書く', () => {
  const chart = chartWith('alpha d-1 0');
  const { motions } = showFrom(chart, buildLayout(chart), 'main', 4 * BAR, 0);
  assert.deepEqual(added(chart, motions), ['alpha d-2..d-4 0', 'alpha d-1..d-4 4 0 0 1']);
  for (const lane of ['d-1-1', 'd-1-2', 'd-1-3', 'd-1-4']) {
    assert.equal(alphaOf(chart, motions, lane, 4 * BAR - 1).alpha, 0);
    assert.equal(alphaOf(chart, motions, lane, 4 * BAR).alpha, 1);
  }
});

test('出す: 親グループに隠されたままのレーンを知らせる', () => {
  const chart = chartWith('lane a-1', 'alpha main 0');
  const { stillHidden } = showFrom(chart, buildLayout(chart), 'd-1,a-1', 4 * BAR, 0);
  assert.deepEqual(stillHidden, ['d-1-1']);
  // 対象がすべて隠されたままなら行を書かない
  assert.throws(() => showFrom(chart, buildLayout(chart), 'd-1', 4 * BAR, 0), /グループを対象にしてください/);
  assert.deepEqual(showFrom(chart, buildLayout(chart), 'main', 4 * BAR, 0).stillHidden, []);
});

test('出す・消す: 対象のレーンがなければ誤り', () => {
  const chart = chartWith();
  assert.throws(() => showFrom(chart, buildLayout(chart), 'a-1', 0, 0), /対象のレーンが見つかりません/);
  assert.throws(() => hideAt(chart, buildLayout(chart), 'nogroup', 0, 0), /対象のレーンが見つかりません/);
});

test('消す: 再生位置から隠す行だけを書く', () => {
  const chart = chartWith();
  const { motions } = hideAt(chart, buildLayout(chart), 'd-3,d-4', 6 * BAR + BAR / 2, BAR / 2);
  assert.deepEqual(added(chart, motions), ['alpha d-3,d-4 6 8 8 0 smooth']);
});

test('足したレーンを出す行', () => {
  const [initial, timed] = appearItems('a-1..a-4', 3 * BAR, BAR / 4);
  const chart = chartWith('lane a-1..a-4');
  assert.deepEqual(added(chart, [...chart.motions, initial, timed]), ['alpha a-1..a-4 0', 'alpha a-1..a-4 3 0 4 1 smooth']);
});

test('タイムラインの見え方: 隠れている区間と見えている区間に分かれる', () => {
  const chart = chartWith('alpha d-1 0', 'alpha d-1 8 0 4 1', 'alpha d-2 0.5');
  const runs = visibilityRuns(chart, buildLayout(chart));
  const d1 = runs[0];
  assert.equal(d1[0].from, -Infinity);
  assert.equal(d1[0].alpha, 0);
  assert.ok(d1[0].to >= 8 * BAR && d1[0].to < 8 * BAR + BAR / 4);
  assert.equal(d1.at(-1).alpha, 1);
  assert.equal(d1.at(-1).to, Infinity);
  assert.deepEqual(runs[1], [{ from: -Infinity, to: Infinity, alpha: 0.5 }]);
  assert.deepEqual(runs[2], [{ from: -Infinity, to: Infinity, alpha: 1 }]);
});

test('タイムラインの見え方: グループの見え方もかかる', () => {
  const chart = chartWith('alpha main 0', 'alpha main 4 0 0 1');
  const runs = visibilityRuns(chart, buildLayout(chart));
  for (const lane of runs) {
    assert.deepEqual(lane, [
      { from: -Infinity, to: 4 * BAR, alpha: 0 },
      { from: 4 * BAR, to: Infinity, alpha: 1 },
    ]);
  }
});

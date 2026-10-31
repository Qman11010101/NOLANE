// レーンを途中で出す・消す alpha の行の組み立てと、タイムラインに示すレーンの見え方。書式は Docs/ChartFormat.md
import { TPB, tickToSec, secToTick, laneSpec, buildLayout } from './chart.js';

// これ以下の不透明度は隠れているとみなす
export const HIDDEN_ALPHA = 0.005;
// 不透明度が変わっている区間を調べる細かさ
const SAMPLE_STEP = TPB / 32;
const MAX_SAMPLES = 256;

const alphaItem = (targets, tick, len, value) => ({
  cmd: 'alpha', targets, tick, len, values: [value], ease: tick != null && len > 0 ? 'smooth' : null,
});

// 足したばかりのレーンを、曲の最初は隠して tick から len（ティック）かけて見せる行
export const appearItems = (targets, tick, len) => [alphaItem(targets, null, 0, '0'), alphaItem(targets, tick, len, '1')];

// 再生位置 tick から len（ティック）かけて対象を見せる。
// 曲の最初から見えていて、tick より前に alpha の変化がないレーンは、曲の最初から隠す行（alpha 対象 0）も書く。
// 戻り値の motions は新しい動きの行の一覧、item は見せる行、stillHidden は親グループに隠されてまだ見えないレーン。
// 対象がすべて親グループに隠されたままなら誤りにする
export function showFrom(chart, stage, targets, tick, len) {
  const ids = stage.resolveLanes(targets);
  if (!ids.length) throw new Error('対象のレーンが見つかりません（d-1..d-4 / a-1..a-12 / グループ名）');
  const start = tickToSec(chart, tick);
  const hide = ids.filter(
    (i) => stage.evaluate(i, -Infinity).alpha > HIDDEN_ALPHA && !stage.alphaChanges(i).some(([s]) => s < start),
  );
  // 一部のレーンだけ隠すときは、隠す行も見せる行もレーンの名前で書く（グループに書くと隠したレーンが出てこない）
  const whole = hide.length === 0 || hide.length === ids.length;
  const spec = (list) => laneSpec(list.map((i) => stage.lanes[i].id), stage.multiSet);
  const item = alphaItem(whole ? targets : spec(ids), tick, len, '1');

  const candidates = [];
  if (hide.length) {
    const hideTargets = whole ? targets : spec(hide);
    // 同じ対象の初期値の行があれば書き換え、なければ足す
    const same = chart.motions.findIndex((m) => m.cmd === 'alpha' && m.tick == null && m.targets === hideTargets);
    if (same >= 0) candidates.push(chart.motions.map((m, k) => (k === same ? { ...m, values: ['0'] } : m)));
    candidates.push([...chart.motions, alphaItem(hideTargets, null, 0, '0')]);
  } else candidates.push([...chart.motions]);

  for (const [k, list] of candidates.entries()) {
    const motions = [...list, item];
    const next = buildLayout({ ...chart, motions });
    // 書き換えた初期値があとの行に上書きされるなら、行を足すほうにする
    if (k < candidates.length - 1 && hide.some((i) => next.evaluate(i, start - 1e-6).alpha > HIDDEN_ALPHA)) continue;
    const end = tickToSec(chart, tick + len);
    const stillHidden = ids.filter((i) => next.evaluate(i, end).alpha <= HIDDEN_ALPHA).map((i) => stage.lanes[i].id);
    if (stillHidden.length === ids.length) throw new Error('対象のレーンは親グループで隠れているので、この行では見えません。グループを対象にしてください');
    return { motions, item, stillHidden };
  }
  throw new Error('見せる行を組み立てられませんでした');
}

// 再生位置 tick から len（ティック）かけて対象を隠す
export function hideAt(chart, stage, targets, tick, len) {
  if (!stage.resolveLanes(targets).length) throw new Error('対象のレーンが見つかりません（d-1..d-4 / a-1..a-12 / グループ名）');
  const item = alphaItem(targets, tick, len, '0');
  return { motions: [...chart.motions, item], item };
}

// レーンごとの見え方を、不透明度がほぼ一定の区間 { from, to, alpha }（ティック）の並びにする
export function visibilityRuns(chart, stage) {
  return stage.lanes.map((_, i) => {
    const spans = stage.alphaChanges(i).map(([s, e]) => [secToTick(chart, s), secToTick(chart, e)]);
    const cuts = [...new Set(spans.flat())].sort((a, b) => a - b);
    const alphaAt = (tick) => stage.evaluate(i, tickToSec(chart, tick)).alpha;
    const runs = [];
    const push = (from, to, alpha) => {
      const last = runs[runs.length - 1];
      if (last && Math.abs(last.alpha - alpha) < 0.02) last.to = to;
      else runs.push({ from, to, alpha });
    };
    let from = -Infinity;
    for (const to of [...cuts, Infinity]) {
      if (to <= from) continue;
      if (spans.some(([s, e]) => s < to && e > from)) {
        // 変わっている区間は細かく分けて、それぞれの真ん中の値で代表させる
        const count = Math.min(MAX_SAMPLES, Math.ceil((to - from) / SAMPLE_STEP));
        for (let k = 0; k < count; k++) {
          const a = from + ((to - from) * k) / count;
          const b = from + ((to - from) * (k + 1)) / count;
          push(a, b, alphaAt((a + b) / 2));
        }
      } else {
        const probe = Number.isFinite(from) ? (Number.isFinite(to) ? (from + to) / 2 : from + 1) : Number.isFinite(to) ? to - 1 : 0;
        push(from, to, alphaAt(probe));
      }
      from = to;
    }
    return runs;
  });
}

/* occlusion-prob.js —— 概率空间单特征替换实验的独立复算脚本
 *
 * 口径与论文一致：
 *   1. 取训练集划分的 480 条留出测试记录；
 *   2. 对每条记录先用当前仓库权重做一次前向，固定其原预测类别；
 *   3. 逐个特征替换为训练集均值（MODEL.mean[i]），重跑前向；
 *   4. 记录原预测类别概率在替换前后的绝对变化量 |Δp|。
 * 统计：每条记录的最大 |Δp|、全部 480×21=10080 个 |Δp| 的中位数与分位数。
 *
 * 运行： node tools/occlusion-prob.js
 * 输出： docs/occlusion-probability.json
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(ROOT, 'js', 'core', f + '.js')));
require(path.join(ROOT, 'model', 'weights.js'));
require(path.join(ROOT, 'js', 'core', 'model.js'));
const C = globalThis.CardioCore;

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function median(a) { return quantile(a, 0.5); }

const rows = fs.readFileSync(path.join(ROOT, 'training', 'dataset.jsonl'), 'utf8')
  .trim().split('\n').map(l => JSON.parse(l));
const test = rows.filter(r => r.split === 'test');

const mean = C.MODEL.mean;
const all = [];
const perRecordMax = [];
const byClass = {};
const predPs = [];
const margins = [];
let nTop1Ge099 = 0;
let nTop1Ge0999 = 0;
let nHasFeatureGe001 = 0;

for (const rec of test) {
  const x = rec.x;
  const base = C.Model.predict(x);
  const target = base.top.id;
  let p0 = null;
  for (const row of base.probs) if (row.id === target) p0 = row.p;
  predPs.push(p0);
  margins.push(base.margin);

  let mx = 0;
  for (let i = 0; i < x.length; i++) {
    const probe = x.slice();
    probe[i] = mean[i];
    const out = C.Model.predict(probe);
    let p1 = null;
    for (const row of out.probs) if (row.id === target) p1 = row.p;
    const d = Math.abs(p0 - p1);
    all.push(d);
    if (d > mx) mx = d;
    if (d >= 0.001) nHasFeatureGe001++;
  }
  perRecordMax.push(mx);
  if (mx >= 0.99) nTop1Ge099++;
  if (mx >= 0.999) nTop1Ge0999++;
  byClass[rec.y] = byClass[rec.y] || { n: 0, maxSum: 0, maxGe099: 0 };
  byClass[rec.y].n++;
  byClass[rec.y].maxSum += mx;
  if (mx >= 0.99) byClass[rec.y].maxGe099++;
}

const sorted = all.slice().sort((a, b) => a - b);
const sortedMax = perRecordMax.slice().sort((a, b) => a - b);
const sortedP = predPs.slice().sort((a, b) => a - b);
const sortedMargin = margins.slice().sort((a, b) => a - b);
const result = {
  generatedBy: 'tools/occlusion-prob.js',
  nTest: test.length,
  nFeatures: mean.length,
  nComparisons: all.length,
  modelConfidence: {
    predictedProbabilityMedian: median(sortedP),
    predictedProbabilityP25: quantile(sortedP, 0.25),
    predictedProbabilityP75: quantile(sortedP, 0.75),
    fractionPredictedProbabilityGe099: +(predPs.filter(v => v >= 0.99).length / predPs.length * 100).toFixed(2),
    marginMedian: median(sortedMargin),
    marginP25: quantile(sortedMargin, 0.25)
  },
  perRecordMax: {
    min: sortedMax[0],
    p25: quantile(sortedMax, 0.25),
    median: median(sortedMax),
    mean: perRecordMax.reduce((a, b) => a + b, 0) / perRecordMax.length,
    p75: quantile(sortedMax, 0.75),
    max: sortedMax[sortedMax.length - 1],
    countGe099: nTop1Ge099,
    fractionGe099: +(nTop1Ge099 / test.length * 100).toFixed(2),
    countGe0999: nTop1Ge0999
  },
  allValues: {
    median: median(sorted),
    mean: all.reduce((a, b) => a + b, 0) / all.length,
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
    p95: quantile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    fractionGe099: +(all.filter(v => v >= 0.99).length / all.length * 100).toFixed(2),
    countGe0001: all.filter(v => v >= 0.0001).length
  },
  perClassMax: Object.keys(byClass).map(k => ({
    cls: k, n: byClass[k].n,
    meanMax: +(byClass[k].maxSum / byClass[k].n).toFixed(4),
    countGe099: byClass[k].maxGe099
  }))
};
fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'docs', 'occlusion-probability.json'),
  JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

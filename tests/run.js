/* ------------------------------------------------------------------
 * tests/run.js — 单元/回归测试
 *
 * 覆盖：模拟器确定性、R 峰检测、21 维特征、QRS 宽度与真值误差、
 *       浏览器推理与权重导出的一致性、规则层、单特征替换解释。
 *
 * 用法：node tests/run.js
 * 退出码 0 表示全部通过；任一断言失败返回 1。
 * ------------------------------------------------------------------ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(ROOT, 'js', 'core', f + '.js')));
require(path.join(ROOT, 'model', 'weights.js'));
require(path.join(ROOT, 'js', 'core', 'model.js'));
const C = globalThis.CardioCore;
const CLASS_IDS = C.CLASSES.map(c => c.id);
const NAMES = C.Features.NAMES;

/* ---------------- 迷你断言框架 ---------------- */
let passed = 0;
const failures = [];
let sectionName = '';
let sectionPassed = 0;

function section(name) {
  if (sectionName) console.log(`  ${String(sectionPassed).padStart(2)} 通过  ${sectionName}`);
  sectionName = name;
  sectionPassed = 0;
}
function ok(cond, msg, detail) {
  if (cond) { passed++; sectionPassed++; return true; }
  failures.push({ section: sectionName, msg, detail });
  return false;
}
function eq(a, b, msg) {
  return ok(a === b, msg, `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}
function close(a, b, tol, msg) {
  const d = Math.abs(a - b);
  return ok(d <= tol, msg, `期望 ${b} ± ${tol}，实际 ${a}（差 ${d.toExponential(2)}）`);
}
function truthy(v, msg) { return ok(!!v, msg, `实际 ${JSON.stringify(v)}`); }
function finiteVector(v, len) {
  return Array.isArray(v) && v.length === len && v.every(x => typeof x === 'number' && isFinite(x));
}
function fmt(x, n) { return Number(x).toFixed(n === undefined ? 2 : n); }

/* ---------------- 1. 模型与权重结构 ---------------- */
section('权重结构与模型就绪');
truthy(C.MODEL && typeof C.MODEL === 'object', 'CardioCore.MODEL 已加载');
eq(C.Model.ready, true, 'Model.ready === true');
eq(JSON.stringify(C.Model.classes), JSON.stringify(CLASS_IDS), 'Model.classes 与 CLASSES 顺序一致');
eq(C.MODEL.features.length, 21, 'features 为 21 维');
eq(JSON.stringify(C.MODEL.features), JSON.stringify(NAMES), 'weights 特征顺序与 Features.NAMES 一致');
eq(C.MODEL.mean.length, 21, 'mean 长度 21');
eq(C.MODEL.scale.length, 21, 'scale 长度 21');
truthy(C.MODEL.scale.every(v => v > 0), 'scale 全为正');
eq(C.MODEL.layers.length, 3, '网络共 3 层');
eq(C.MODEL.layers[0].W.length, 32, '第 1 层输出 32');
eq(C.MODEL.layers[0].W[0].length, 21, '第 1 层输入 21（W 方向 out×in）');
eq(C.MODEL.layers[1].W.length, 16, '第 2 层输出 16');
eq(C.MODEL.layers[1].W[0].length, 32, '第 2 层输入 32');
eq(C.MODEL.layers[2].W.length, 6, '第 3 层输出 6');
eq(C.MODEL.layers[2].W[0].length, 16, '第 3 层输入 16');
eq(C.MODEL.layers[2].act, 'softmax', '输出层 act 为 softmax');
truthy(C.MODEL.layers.slice(0, 2).every(l => l.act === 'relu'), '隐层 act 为 relu');
truthy(C.MODEL.meta && C.MODEL.meta.nTrain === 2160, 'meta.nTrain = 2160');

/* ---------------- 2. 模拟器确定性 ---------------- */
section('模拟器确定性');
{
  let same = true, n = 0;
  for (const cls of CLASS_IDS) {
    const a = C.simulate(C.sampleClass(cls, 11));
    const b = C.simulate(C.sampleClass(cls, 11));
    if (a.signal.length !== b.signal.length) { same = false; continue; }
    for (let i = 0; i < a.signal.length; i++) {
      n++;
      if (a.signal[i] !== b.signal[i]) { same = false; break; }
    }
  }
  truthy(same, '6 个类别同参数两次生成的信号逐样点相等（' + n + ' 个样点）');

  const p1 = JSON.stringify(C.sampleClass('PVC', 42));
  const p2 = JSON.stringify(C.sampleClass('PVC', 42));
  eq(p1, p2, 'sampleClass 同 index 返回完全相同的参数对象');

  const s1 = C.simulate(C.sampleClass('AF', 7)).signal;
  const s2 = C.simulate(C.sampleClass('AF', 8)).signal;
  let diff = 0;
  for (let i = 0; i < Math.min(s1.length, s2.length); i++) if (s1[i] !== s2[i]) diff++;
  truthy(diff > 1000, '不同 index 的信号不同（' + diff + ' 个样点存在差异）');

  const ra = C.simulate(C.sampleClass('NSR', 7)).truth.rPeaks;
  const rb = C.simulate(C.sampleClass('NSR', 8)).truth.rPeaks;
  truthy(JSON.stringify(ra) !== JSON.stringify(rb), '不同 index 的 R 峰真值序列不同');
}

/* ---------------- 3. R 峰检测 ---------------- */
/* 固定回归夹具：每类 index 400 / 402（test 划分）。不按检测结果挑记录。
   逐条 sensitivity 只统计 [0.2, 9.8] s 内的真值心搏：10 s 窗首尾各 200 ms 的
   QRS 被截断，任何检测器都无法完整定位，把它们算进 sensitivity 测的是窗长
   而不是检测器。整段 sensitivity（含边界）另用汇总断言单独覆盖。
   全量 2880 条的检测指标见 training/summary.json。 */
section('R 峰检测（12 条记录）');
{
  const EDGE_LO = 0.2, EDGE_HI = 9.8;
  let allSe = true, worst = 1;
  let agg = { tp: 0, fp: 0, fn: 0, intTp: 0, intFn: 0 };
  for (const cls of CLASS_IDS) {
    for (const idx of [400, 402]) {
      const sim = C.simulate(C.sampleClass(cls, idx));
      const det = C.detectRPeaks(sim.signal, sim.fs);
      const m = C.matchPeaks(det.peaks, sim.truth.rPeaks, sim.fs, 0.10);
      /* 与 matchPeaks 同序的配对，得到每条真值心搏是否被检出 */
      const used = new Array(sim.truth.rPeaks.length).fill(false);
      const tol = Math.round(0.10 * sim.fs);
      for (const p of det.peaks) {
        let bi = -1, bd = tol + 1;
        for (let j = 0; j < sim.truth.rPeaks.length; j++) {
          if (used[j]) continue;
          const d = Math.abs(p - sim.truth.rPeaks[j]);
          if (d <= tol && d < bd) { bd = d; bi = j; }
        }
        if (bi >= 0) used[bi] = true;
      }
      let intTp = 0, intN = 0;
      for (let j = 0; j < sim.truth.rPeaks.length; j++) {
        const t = sim.truth.rPeaks[j] / sim.fs;
        if (t < EDGE_LO || t > EDGE_HI) continue;
        intN++;
        if (used[j]) intTp++;
      }
      const seInt = intTp / intN;
      agg.tp += m.tp; agg.fp += m.fp; agg.fn += m.fn;
      agg.intTp += intTp; agg.intFn += intN - intTp;
      if (seInt < worst) worst = seInt;
      if (!ok(seInt >= 0.98, `${cls}#${idx} 内部 sensitivity ≥ 0.98`,
        `实际 ${fmt(seInt, 4)}（tp=${intTp} fn=${intN - intTp}）`)) allSe = false;
      let sorted = true;
      for (let i = 1; i < det.peaks.length; i++) if (det.peaks[i] <= det.peaks[i - 1]) sorted = false;
      if (!ok(sorted, `${cls}#${idx} 峰值序列严格递增`)) allSe = false;
    }
  }
  truthy(allSe, '12 条记录内部 sensitivity 全部达标（最差 ' + fmt(worst, 4) + '）');
  const seInt = agg.intTp / (agg.intTp + agg.intFn);
  const seFull = agg.tp / (agg.tp + agg.fn);
  const ppv = agg.tp / (agg.tp + agg.fp);
  const f1 = 2 * seInt * ppv / (seInt + ppv);
  truthy(seInt >= 0.98, '12 条记录汇总内部 sensitivity ≥ 0.98', `实际 ${fmt(seInt, 4)}`);
  truthy(seFull >= 0.95, '12 条记录整段 sensitivity ≥ 0.95（含首尾被截断的心搏）',
    `实际 ${fmt(seFull, 4)}（fn=${agg.fn}）`);
  truthy(f1 >= 0.98, '12 条记录汇总检测 F1 ≥ 0.98', `实际 ${fmt(f1, 4)}（se=${fmt(seInt, 4)}, ppv=${fmt(ppv, 4)}）`);
  truthy(ppv >= 0.95, '12 条记录汇总 PPV ≥ 0.95', `实际 ${fmt(ppv, 4)}（fp=${agg.fp}）`);
}

/* ---------------- 4. 21 维特征 ---------------- */
section('特征提取');
{
  let allOk = true;
  for (const cls of CLASS_IDS) {
    const sim = C.simulate(C.sampleClass(cls, 402));
    const det = C.detectRPeaks(sim.signal, sim.fs);
    const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
    const lenOk = ok(fe.vector.length === 21, `${cls} 特征向量长度 21`, `实际 ${fe.vector.length}`);
    const finOk = ok(finiteVector(fe.vector, 21), `${cls} 21 维特征全部 finite`);
    const namesOk = ok(JSON.stringify(fe.names) === JSON.stringify(NAMES), `${cls} 特征名顺序与 NAMES 一致`);
    if (!(lenOk && finOk && namesOk)) allOk = false;
  }
  truthy(allOk, '6 个类别特征提取全部通过');
  const sim = C.simulate(C.sampleClass('NSR', 402));
  const det = C.detectRPeaks(sim.signal, sim.fs);
  const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
  const rrOk = ok(fe.detail.rr.length >= 3, 'detail.rr 至少 3 个间期', `实际 ${fe.detail.rr.length}`);
  truthy(rrOk && fe.detail.counts.beats >= 1, 'detail.beats 至少 1 个有效心搏');
}

/* ---------------- 5. QRS 宽度与真值 ---------------- */
section('QRS 宽度估计');
{
  let err = 0, n = 0, byType = {};
  for (const cls of CLASS_IDS) {
    for (const idx of [400, 401]) {
      const sim = C.simulate(C.sampleClass(cls, idx));
      const det = C.detectRPeaks(sim.signal, sim.fs);
      const smooth = C.bandpass(C.removeBaseline(sim.signal, sim.fs), sim.fs, 0.6, 22);
      const truth = sim.beats.map(b => ({ t: b.t * sim.fs, qrs: C.MORPH[b.type].qrs * 1000, type: b.type }));
      for (let i = 0; i < det.peaks.length; i++) {
        const p = det.peaks[i];
        if (p < 0.4 * sim.fs || p > smooth.length - 0.5 * sim.fs) continue;
        let best = null, bd = 0.12 * sim.fs;
        for (const t of truth) { const d = Math.abs(t.t - p); if (d < bd) { bd = d; best = t; } }
        if (!best) continue;
        const m = C.Features.beatMetrics(smooth, sim.fs, p, det.peaks[i + 1] || 0, {});
        const e = Math.abs(m.widthMs - best.qrs);
        err += e; n++;
        (byType[best.type] = byType[best.type] || []).push(e);
      }
    }
  }
  const mae = err / n;
  truthy(mae < 10, 'QRS 宽度 MAE < 10 ms', `实际 ${fmt(mae, 2)} ms（n=${n}）`);
  const sum = k => (byType[k] || []).reduce((a, b) => a + b, 0) / ((byType[k] || []).length || 1);
  truthy(sum('V') < 15, '宽 QRS（V 型）宽度误差 < 15 ms', `实际 ${fmt(sum('V'), 2)} ms`);
  truthy(sum('N') < 10, '窄 QRS（N 型）宽度误差 < 10 ms', `实际 ${fmt(sum('N'), 2)} ms`);
  const wide = C.MORPH.V.qrs * 1000, narrow = C.MORPH.N.qrs * 1000;
  truthy(wide - narrow > 50, '真值上 V 型 QRS 明显宽于 N 型（' + wide + ' vs ' + narrow + ' ms）');
}

/* ---------------- 6. 模型推理 ---------------- */
section('模型推理');
{
  let sumOk = true, sortOk = true, margOk = true;
  for (const cls of CLASS_IDS) {
    const sim = C.simulate(C.sampleClass(cls, 403));
    const det = C.detectRPeaks(sim.signal, sim.fs);
    const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
    const r = C.Model.predict(fe.vector);
    const s = r.probs.reduce((a, b) => a + b.p, 0);
    if (!close(s, 1, 1e-6, `${cls} 概率和为 1 ± 1e-6`)) sumOk = false;
    if (!eq(r.probs.length, 6, `${cls} 输出 6 类概率`)) sumOk = false;
    for (let i = 1; i < r.probs.length; i++) if (r.probs[i].p > r.probs[i - 1].p + 1e-15) sortOk = false;
    if (Math.abs(r.margin - (r.probs[0].p - r.probs[1].p)) > 1e-12) margOk = false;
    if (r.top.id !== r.probs[0].id || r.top.p !== r.probs[0].p) margOk = false;
  }
  truthy(sumOk, '6 类样本概率归一且维度为 6');
  truthy(sortOk, 'probs 按概率降序');
  truthy(margOk, 'top 与 margin 和 probs 一致');

  let threw = false;
  try { C.Model.predict([0, 1, 2]); } catch (e) { threw = true; }
  ok(threw, '输入维度错误时 predict 抛异常');

  let threwNaN = false;
  const bad = new Array(21).fill(0); bad[5] = NaN;
  try { C.Model.predict(bad); } catch (e) { threwNaN = true; }
  ok(threwNaN, '输入含 NaN 时 predict 抛异常');
}

/* ---------------- 7. 数据集与回归一致性 ---------------- */
section('数据集与 JS/Python 一致性');
const DATASET = path.join(ROOT, 'training', 'dataset.jsonl');
const METRICS = path.join(ROOT, 'model', 'metrics.json');
let rows = null;
if (fs.existsSync(DATASET)) {
  rows = fs.readFileSync(DATASET, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  eq(rows.length, 2880, 'dataset.jsonl 共 2880 条');
  const counts = { calib: 0, train: 0, test: 0 };
  let schemaOk = true, finiteOk = true, labelOk = true;
  for (const r of rows) {
    counts[r.split] = (counts[r.split] || 0) + 1;
    if (typeof r.y !== 'string' || !CLASS_IDS.includes(r.y)) labelOk = false;
    if (!finiteVector(r.x, 21)) finiteOk = false;
    if (!r.meta || typeof r.meta.seed !== 'number' || typeof r.meta.hr !== 'number' ||
        r.meta.cls_index === undefined) schemaOk = false;
  }
  eq(counts.calib, 240, 'calib 240 条（每类 40）');
  eq(counts.train, 2160, 'train 2160 条（每类 360）');
  eq(counts.test, 480, 'test 480 条（每类 80）');
  truthy(labelOk, '所有标签都属于 6 个类别');
  truthy(finiteOk, '所有 x 为 21 维有限数值');
  truthy(schemaOk, '所有 meta 含 seed/hr/cls_index');

  const test = rows.filter(r => r.split === 'test');
  eq(test.length, 480, 'test 划分 480 条');

  /* NSR 样本的预测一致率 */
  const nsr = test.filter(r => r.y === 'NSR').slice(0, 40);
  let nsrHit = 0;
  for (const r of nsr) if (C.Model.predict(r.x).top.id === 'NSR') nsrHit++;
  const nsrRate = nsrHit / nsr.length;
  truthy(nsr.length >= 20, 'NSR 样本数 ≥ 20（实际 ' + nsr.length + '）');
  truthy(nsrRate >= 0.85, 'NSR 被预测为 NSR 的比例 ≥ 0.85', `实际 ${fmt(nsrRate, 4)}（${nsrHit}/${nsr.length}）`);

  /* 全 test 集混淆矩阵与 Python 报告逐格一致 */
  if (fs.existsSync(METRICS)) {
    const met = JSON.parse(fs.readFileSync(METRICS, 'utf8'));
    const conf = CLASS_IDS.map(() => CLASS_IDS.map(() => 0));
    for (const r of test) {
      const pred = C.Model.predict(r.x).top.id;
      conf[CLASS_IDS.indexOf(r.y)][CLASS_IDS.indexOf(pred)]++;
    }
    eq(JSON.stringify(conf), JSON.stringify(met.test.confusion),
      'JS 全 test 集混淆矩阵与 metrics.json 完全一致');
    eq(JSON.stringify(C.Model.classes), JSON.stringify(met.classes), 'metrics.json 类别顺序与模型一致');

    /* 规则层：JS 与 Python 报告一致 */
    const ruleConf = CLASS_IDS.map(() => CLASS_IDS.map(() => 0));
    for (const r of test) {
      const rid = C.Features.ruleLabel(r.x).id;
      ruleConf[CLASS_IDS.indexOf(r.y)][CLASS_IDS.indexOf(rid)]++;
    }
    eq(JSON.stringify(ruleConf), JSON.stringify(met.rules.confusion),
      'JS 规则层混淆矩阵与 metrics.json 完全一致');
    const ruleAcc = ruleConf.reduce((s, row, i) => s + row[i], 0) / test.length;
    close(ruleAcc, met.rules.accuracy, 1e-6, 'JS 规则层准确率与 metrics.json 一致');
  } else {
    ok(false, 'model/metrics.json 存在', '先运行 training/train.py');
  }
} else {
  ok(false, 'training/dataset.jsonl 存在', '先运行 node tools/gen-dataset.js');
}

/* ---------------- 8. 单特征替换解释 ---------------- */
section('单特征替换解释');
{
  const sim = C.simulate(C.sampleClass('PVC', 404));
  const det = C.detectRPeaks(sim.signal, sim.fs);
  const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
  const ex = C.Model.explain(fe.vector);
  eq(ex.length, 21, 'explain 返回 21 项');
  let sorted = true;
  for (let i = 1; i < ex.length; i++) if (Math.abs(ex[i].delta) > Math.abs(ex[i - 1].delta) + 1e-12) sorted = false;
  truthy(sorted, 'explain 按 |delta| 降序');
  truthy(ex.every(e => typeof e.name === 'string' && typeof e.label === 'string' &&
    typeof e.delta === 'number' && isFinite(e.delta) && typeof e.value === 'number'),
    'explain 各项字段完整且 delta 有限');
  const names = new Set(ex.map(e => e.name));
  eq(names.size, 21, 'explain 覆盖 21 个不同特征名');
  truthy(NAMES.every(n => names.has(n)), 'explain 特征名与 Features.NAMES 一致');

  const ex2 = C.Model.explain(fe.vector);
  let same = true;
  for (let i = 0; i < 21; i++) if (ex[i].name !== ex2[i].name || ex[i].delta !== ex2[i].delta) same = false;
  truthy(same, 'explain 同输入两次调用结果完全一致');

  const limited = C.Model.explain(fe.vector, { top: 5 });
  eq(limited.length, 5, 'explain({top:5}) 返回 5 项');
}

/* ---------------- 9. weights.json 与 weights.js 等价 ---------------- */
section('weights.json 等价性');
{
  const p = path.join(ROOT, 'model', 'weights.json');
  if (fs.existsSync(p)) {
    const json = JSON.parse(fs.readFileSync(p, 'utf8'));
    const orig = C.MODEL;
    const probe = [];
    const sim = C.simulate(C.sampleClass('AF', 405));
    const det = C.detectRPeaks(sim.signal, sim.fs);
    probe.push(C.Features.extract(sim.signal, sim.fs, det.peaks).vector);
    const before = probe.map(v => C.Model.predict(v));
    C.MODEL = json;
    eq(C.Model.ready, true, '装载 weights.json 后模型就绪');
    eq(JSON.stringify(C.Model.classes), JSON.stringify(CLASS_IDS), 'weights.json 类别顺序一致');
    let maxDiff = 0;
    probe.forEach((v, i) => {
      const r = C.Model.predict(v);
      for (let k = 0; k < 6; k++) maxDiff = Math.max(maxDiff, Math.abs(r.probs[k].p - before[i].probs[k].p));
    });
    truthy(maxDiff < 1e-12, 'weights.json 与 weights.js 预测概率一致', `最大差 ${maxDiff.toExponential(2)}`);
    C.MODEL = orig;
    truthy(C.Model.ready, '恢复 weights.js 后模型仍就绪');
  } else {
    ok(false, 'model/weights.json 存在', '先运行 training/train.py');
  }
}

/* ---------------- 汇总 ---------------- */
if (sectionName) console.log(`  ${String(sectionPassed).padStart(2)} 通过  ${sectionName}`);
console.log('');
if (failures.length) {
  console.log(`FAIL ${failures.length} / ${passed + failures.length}`);
  for (const f of failures) {
    console.log(`  ✗ [${f.section}] ${f.msg}`);
    if (f.detail) console.log(`      ${f.detail}`);
  }
  process.exitCode = 1;
} else {
  console.log(`PASS ${passed} / ${passed}  全部断言通过`);
}

/* probe.js — 流水线自检：模拟 → 检测 → 特征 → 规则判读（开发期诊断脚本） */
'use strict';
const path = require('path');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(__dirname, '..', 'js', 'core', f + '.js')));
const C = globalThis.CardioCore;

const classes = C.CLASSES.map(c => c.id);
const NPER = Number(process.argv[2] || 6);
const rows = [];
const agg = { tp: 0, fp: 0, fn: 0 };

for (const cls of classes) {
  for (let i = 0; i < NPER; i++) {
    const o = C.sampleClass(cls, i);
    const sim = C.simulate(o);
    const r = C.detectRPeaks(sim.signal, sim.fs);
    const m = C.matchPeaks(r.peaks, sim.truth.rPeaks, sim.fs, 0.10);
    const fe = C.Features.extract(sim.signal, sim.fs, r.peaks);
    const rule = C.Features.ruleLabel(fe.vector, fe.detail);
    agg.tp += m.tp; agg.fp += m.fp; agg.fn += m.fn;
    const f = {};
    fe.names.forEach((n, k) => { f[n] = fe.vector[k]; });
    rows.push({ cls, i, f, se: m.sensitivity, rule: rule.id });
  }
}

/* 检测性能 */
const se = agg.tp / (agg.tp + agg.fn), ppv = agg.tp / (agg.tp + agg.fp);
console.log('detection  se=%s  ppv=%s  f1=%s   (tp=%d fp=%d fn=%d, n=%d 条)',
  se.toFixed(4), ppv.toFixed(4), (2 * se * ppv / (se + ppv)).toFixed(4), agg.tp, agg.fp, agg.fn, rows.length);

/* 每类特征中位数，便于观察可分性 */
const keys = ['hr_bpm', 'rr_cv', 'pnn50', 'rr_entropy', 'prec_ratio', 'qrs_width', 'qrs_width_max',
  'wide_ratio', 'beat_corr', 'p_present', 'pr_jitter', 'qrs_amp'];
const med = a => { const b = [...a].sort((x, y) => x - y); const h = b.length >> 1; return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2; };
console.log('\n每类中位数');
console.log('cls      ' + keys.map(k => k.padStart(11)).join(''));
for (const cls of classes) {
  const sub = rows.filter(r => r.cls === cls);
  console.log(cls.padEnd(9) + keys.map(k => med(sub.map(r => r.f[k])).toFixed(1).padStart(11)).join(''));
}

/* 规则混淆 */
const conf = {};
rows.forEach(r => { const k = r.cls + '->' + r.rule; conf[k] = (conf[k] || 0) + 1; });
console.log('\n规则层混淆');
for (const cls of classes) {
  const line = classes.map(c => (conf[cls + '->' + c] || 0).toString().padStart(4)).join('');
  console.log(cls.padEnd(9) + line);
}
let ok = 0;
rows.forEach(r => { if (r.cls === r.rule) ok++; });
console.log('规则层准确率 %s (%d/%d)', (ok / rows.length).toFixed(3), ok, rows.length);

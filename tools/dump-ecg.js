/* dump-ecg.js —— 导出论文插图与实验所需的程序运行数据
 * 1) 一条 NSR 记录的预处理各级波形与 R 峰
 * 2) 心房颤动与室性早搏的单特征替换敏感度 top-10（图 6-3）
 * 3) 噪声水平扫描下的 R 峰检测性能
 */
'use strict';
const fs = require('fs');
const path = require('path');
const REPO = path.join(__dirname, '..');
['util', 'ecg', 'dsp', 'features', 'model'].forEach(f =>
  require(path.join(REPO, 'js', 'core', f + '.js')));
require(path.join(REPO, 'model', 'weights.js'));
const C = globalThis.CardioCore;
const out = {};

/* ---------- 1. 预处理各级 ---------- */
const rec = C.preset('p-nsr');
const sim = C.simulate(rec);
const det = C.detectRPeaks(sim.signal, sim.fs);
const stride = 2;                       // 250 Hz → 125 Hz 采样点用于绘图
const pick = (arr, n) => {
  const o = [];
  for (let i = 0; i < n; i += stride) o.push(Math.round(arr[i] * 10000) / 10000);
  return o;
};
const N = Math.min(sim.signal.length, 2500);
out.pipeline = {
  fs: sim.fs, stride: stride, n: Math.ceil(N / stride),
  raw: pick(sim.signal, N),
  baseline: pick(det.stages.baseline, N),
  bandpass: pick(det.stages.bandpass, N),
  integrated: pick(det.stages.integrated, N),
  peaks: det.peaks.filter(p => p < N).map(p => Math.round(p / stride)),
  truth: sim.truth.rPeaks.filter(p => p < N).map(p => Math.round(p / stride))
};

/* ---------- 2. 遮挡敏感度 ---------- */
out.explain = {};
for (const pid of ['p-af', 'p-pvc', 'p-pac', 'p-nsr']) {
  const r = C.preset(pid);
  const s = C.simulate(r);
  const d = C.detectRPeaks(s.signal, s.fs);
  const fe = C.Features.extract(s.signal, s.fs, d.peaks);
  const pr = C.Model.predict(fe.vector);
  const ex = C.Model.explain(fe.vector);
  const rule = C.Features.ruleLabel(fe.vector);
  out.explain[pid] = {
    truth: s.truth.rhythm,
    pred: pr.top.id, p: pr.top.p,
    rule: rule.id,
    vector: fe.vector,
    names: fe.names,
    top: ex.slice(0, 10).map(e => ({ name: e.name, label: e.label, delta: +e.delta.toFixed(3), value: e.value }))
  };
}

/* ---------- 3. 噪声扫描 ---------- */
const levels = [0, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.18];
const classes = ['NSR', 'STACHY', 'SBRADY', 'PAC', 'PVC', 'AF'];
const sweep = [];
for (const lv of levels) {
  let tp = 0, fp = 0, fn = 0, nRec = 0;
  for (const cls of classes) {
    for (let i = 0; i < 4; i++) {
      const o = C.sampleClass(cls, 300 + i);
      o.noise = lv;
      const s = C.simulate(o);
      const d = C.detectRPeaks(s.signal, s.fs);
      const m = C.matchPeaks(d.peaks, s.truth.rPeaks, s.fs, 0.10);
      tp += m.tp; fp += m.fp; fn += m.fn; nRec++;
    }
  }
  const se = tp + fn ? tp / (tp + fn) : 0;
  const ppv = tp + fp ? tp / (tp + fp) : 0;
  sweep.push({
    noise: lv, records: nRec,
    sensitivity: +se.toFixed(4), ppv: +ppv.toFixed(4),
    f1: +(2 * se * ppv / (se + ppv)).toFixed(4)
  });
}
out.noiseSweep = sweep;

fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'data', 'ecg-analysis.json'), JSON.stringify(out));
console.log('pipeline pts', out.pipeline.n, 'peaks', out.pipeline.peaks.length);
console.log('explain keys', Object.keys(out.explain).join(','));
for (const k of Object.keys(out.explain)) {
  const e = out.explain[k];
  console.log(k, 'truth', e.truth, 'pred', e.pred, e.p.toFixed(4), 'rule', e.rule, '| top:',
    e.top.slice(0, 4).map(t => t.name + '=' + t.delta).join(' '));
}
console.table(out.noiseSweep);

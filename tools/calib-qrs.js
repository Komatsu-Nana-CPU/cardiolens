/* calib-qrs.js — 以模拟器给出的 QRS 真值宽度标定宽度估计器
 * 真值来自 ecg.js 的 MORPH[*].qrs（N 82 ms / A 84 ms / V 148 ms）。
 */
'use strict';
const path = require('path');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(__dirname, '..', 'js', 'core', f + '.js')));
const C = globalThis.CardioCore;

const kinds = ['NSR', 'STACHY', 'SBRADY', 'PVC', 'PAC', 'AF'];
const NPER = 6;
const cache = [];
for (const k of kinds) {
  for (let i = 0; i < NPER; i++) {
    const o = C.sampleClass(k, i + 40);
    const sim = C.simulate(o);
    const det = C.detectRPeaks(sim.signal, sim.fs);
    const smooth = C.bandpass(C.removeBaseline(sim.signal, sim.fs), sim.fs, 0.6, 22);
    const truth = sim.beats.map(b => ({ t: b.t, qrs: C.MORPH[b.type].qrs * 1000, type: b.type }));
    cache.push({ sim, det, smooth, truth });
  }
}

function evaluate(opts) {
  let err = 0, n = 0, bias = 0;
  const byType = {};
  for (const rec of cache) {
    const { sim, det, smooth, truth } = rec;
    for (let i = 0; i < det.peaks.length; i++) {
      const p = det.peaks[i];
      if (p < 0.4 * sim.fs || p > smooth.length - 0.5 * sim.fs) continue;
      let best = null, bd = 0.12 * sim.fs;
      for (const t of truth) {
        const d = Math.abs(t.t * sim.fs - p);
        if (d < bd) { bd = d; best = t; }
      }
      if (!best) continue;
      const m = C.Features.beatMetrics(smooth, sim.fs, p, det.peaks[i + 1] || 0, opts);
      const e = m.widthMs - best.qrs;
      err += Math.abs(e); bias += e; n++;
      const k = best.type;
      byType[k] = byType[k] || { n: 0, err: 0, bias: 0 };
      byType[k].n++; byType[k].err += Math.abs(e); byType[k].bias += e;
    }
  }
  return { mae: err / n, bias: bias / n, n, byType };
}

const rows = [];
for (const q of [[0.02, 0.98], [0.05, 0.95], [0.08, 0.92], [0.10, 0.90], [0.15, 0.85]]) {
  const r = evaluate({ method: 'energy', qlo: q[0], qhi: q[1] });
  rows.push({
    method: 'energy', q: q.join('/'), mae: +r.mae.toFixed(1), bias: +r.bias.toFixed(1),
    N: +(r.byType.N ? r.byType.N.err / r.byType.N.n : 0).toFixed(1),
    V: +(r.byType.V ? r.byType.V.err / r.byType.V.n : 0).toFixed(1),
    n: r.n
  });
}
for (const sf of [0.10, 0.16]) {
  const r = evaluate({ method: 'slope', slopeFrac: sf, runMs: 4 });
  rows.push({
    method: 'slope', q: 'sf=' + sf, mae: +r.mae.toFixed(1), bias: +r.bias.toFixed(1),
    N: +(r.byType.N ? r.byType.N.err / r.byType.N.n : 0).toFixed(1),
    V: +(r.byType.V ? r.byType.V.err / r.byType.V.n : 0).toFixed(1),
    n: r.n
  });
}
rows.sort((a, b) => a.mae - b.mae);
console.table(rows);

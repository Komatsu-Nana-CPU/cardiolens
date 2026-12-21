/* debug-peaks.js — 对比真值峰与检测峰（开发期诊断） */
'use strict';
const path = require('path');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(__dirname, '..', 'js', 'core', f + '.js')));
const C = globalThis.CardioCore;

const cls = process.argv[2] || 'PVC';
const idx = Number(process.argv[3] || 0);
const o = C.sampleClass(cls, idx);
const sim = C.simulate(o);
const r = C.detectRPeaks(sim.signal, sim.fs);
const toSec = a => a.map(v => +(v / sim.fs).toFixed(3));
console.log('class', cls, 'kind', o.kind, 'hr', o.hr.toFixed(1), 'noise', o.noise.toFixed(3), 'wander', o.wander.toFixed(3));
console.log('truth  ', toSec(sim.truth.rPeaks).join(' '));
console.log('detect ', toSec(r.peaks).join(' '));
console.log('types  ', sim.beats.map(b => b.type).join(' '));
const bp = r.stages.bandpass;
const mwi = r.stages.integrated;
console.log('detect |bp| mV', r.peaks.map(p => Math.abs(bp[p]).toFixed(2)).join(' '));
console.log('detect mwi   ', r.peaks.map(p => (mwi[p] * 1000).toFixed(1)).join(' '));
console.log('match', JSON.stringify(C.matchPeaks(r.peaks, sim.truth.rPeaks, sim.fs, 0.10)));

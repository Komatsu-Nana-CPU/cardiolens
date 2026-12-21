/* ------------------------------------------------------------------
 * bench.js — 单条 10 s 记录的逐级耗时基准
 *
 * 记录取自 test 划分（index 400–405，6 类 × 6 条），每项重复 5 次取中位数，
 * 再在 36 条记录上汇总中位数 / 均值 / p95。前 5 轮全部计为预热，不计入。
 *
 * 用法：node tools/bench.js [--records 6] [--repeats 5] [--json]
 * ------------------------------------------------------------------ */
'use strict';

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT = path.join(__dirname, '..');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(ROOT, 'js', 'core', f + '.js')));
require(path.join(ROOT, 'model', 'weights.js'));
require(path.join(ROOT, 'js', 'core', 'model.js'));
const C = globalThis.CardioCore;

function arg(name, dflt) {
  const k = process.argv.indexOf('--' + name);
  return k > 0 && process.argv[k + 1] ? Number(process.argv[k + 1]) : dflt;
}
const NREC = Math.max(1, arg('records', 6));      // 每类几条
const REPEAT = Math.max(1, arg('repeats', 5));
const JSON_OUT = process.argv.includes('--json');

const CLASS_IDS = C.CLASSES.map(c => c.id);

function median(a) {
  const b = a.slice().sort((x, y) => x - y), h = b.length >> 1;
  return b.length % 2 ? b[h] : 0.5 * (b[h - 1] + b[h]);
}
function pct(a, q) {
  const b = a.slice().sort((x, y) => x - y);
  return b[Math.min(b.length - 1, Math.max(0, Math.round((b.length - 1) * q)))];
}
function mean(a) { return a.reduce((x, y) => x + y, 0) / a.length; }

/* ---------- 预生成记录（不计时） ---------- */
const records = [];
for (const cls of CLASS_IDS) {
  for (let k = 0; k < NREC; k++) {
    const index = 400 + k;
    const opts = C.sampleClass(cls, index);
    const sim = C.simulate(opts);
    const det = C.detectRPeaks(sim.signal, sim.fs);
    const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
    records.push({
      cls, index, opts, sim, peaks: det.peaks,
      signal: sim.signal, fs: sim.fs, vec: fe.vector
    });
  }
}

/* ---------- 计时 ---------- */
function timeIt(fn, repeat) {
  const xs = [];
  for (let i = 0; i < repeat; i++) {
    const t0 = performance.now();
    fn();
    xs.push(performance.now() - t0);
  }
  return median(xs);
}

const stages = [
  {
    name: 'simulate', label: '模拟（10 s, 250 Hz）',
    run: r => { const s = C.simulate(C.sampleClass(r.cls, r.index)); return s.signal.length; }
  },
  {
    name: 'detect', label: 'R 峰检测',
    run: r => C.detectRPeaks(r.signal, r.fs).peaks.length
  },
  {
    name: 'features', label: '特征提取（21 维）',
    run: r => C.Features.extract(r.signal, r.fs, r.peaks).vector.length
  },
  {
    name: 'predict', label: '模型推理',
    run: r => C.Model.predict(r.vec).probs.length
  },
  {
    name: 'explain', label: '单特征替换解释（21 次前向）',
    run: r => C.Model.explain(r.vec).length
  },
  {
    name: 'pipeline', label: '完整管线（模拟→检测→特征→推理）',
    run: r => {
      const sim = C.simulate(C.sampleClass(r.cls, r.index));
      const det = C.detectRPeaks(sim.signal, sim.fs);
      const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
      return C.Model.predict(fe.vector).top.id;
    }
  }
];

/* 预热：全部阶段跑 5 轮完整记录 */
for (let w = 0; w < 5; w++) for (const st of stages) for (const r of records) st.run(r);

const result = {};
for (const st of stages) {
  const perRecord = records.map(r => timeIt(() => st.run(r), REPEAT));
  result[st.name] = {
    label: st.label,
    medianMs: median(perRecord),
    meanMs: mean(perRecord),
    p95Ms: pct(perRecord, 0.95),
    minMs: Math.min(...perRecord),
    maxMs: Math.max(...perRecord),
    n: perRecord.length * REPEAT
  };
}

/* ---------- 输出 ---------- */
const rows = Object.keys(result).map(k => Object.assign({ stage: k }, result[k]));
const pad = (s, n) => String(s).padEnd(n);
const num = (v, n) => v.toFixed(n === undefined ? 3 : n).padStart(10);

if (!JSON_OUT) {
  console.log(`CardioLens bench — ${CLASS_IDS.length} 类 × ${NREC} 条 = ${records.length} 条记录，` +
    `每项 ${REPEAT} 次取中位数，信号 2500 点 @ 250 Hz`);
  console.log('');
  console.log(pad('stage', 12) + pad('median ms', 12) + pad('mean ms', 10) +
    pad('p95 ms', 10) + 'ops/s');
  for (const r of rows) {
    console.log(pad(r.stage, 12) + num(r.medianMs).padStart(12) +
      num(r.meanMs) + num(r.p95Ms) + String(Math.round(1000 / r.medianMs)).padStart(8));
  }
  console.log('');
  console.log('Markdown');
  console.log('| 阶段 | 中位数 (ms) | 均值 (ms) | p95 (ms) | 吞吐 (次/秒) |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const r of rows) {
    console.log(`| ${r.label} | ${r.medianMs.toFixed(2)} | ${r.meanMs.toFixed(2)} | ` +
      `${r.p95Ms.toFixed(2)} | ${Math.round(1000 / r.medianMs)} |`);
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  records: records.length,
  repeats: REPEAT,
  signalPoints: 2500,
  fs: 250,
  node: process.version,
  stages: rows
};

if (JSON_OUT) console.log(JSON.stringify(summary, null, 1));

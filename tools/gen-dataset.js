/* ------------------------------------------------------------------
 * gen-dataset.js — 数据集生成
 *
 * 对 6 个类别各取 index 0..(per-1)，由 CardioCore.sampleClass(cls, index)
 * 生成可复现的模拟参数，再走一遍完整的浏览器侧管线
 * （simulate → detectRPeaks → Features.extract），把 21 维特征写成 JSONL。
 *
 * 划分按 index 固定，三类互不重叠：
 *   calib 0–39（每类 40 条，只用于规则阈值/归一化参考，不参与训练评估）
 *   train 40–399
 *   test  400–479
 *
 * 质量门限：检出 R 峰 < 4 个、RR 个数 < 3、形态窗内无有效心搏、特征非有限，
 * 任一命中即丢弃并计数。丢弃率与检测/QRS 质量统计写入 summary.json。
 *
 * 注意：全部数据由模拟器生成，不是真实患者记录。
 * ------------------------------------------------------------------ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
['util', 'ecg', 'dsp', 'features'].forEach(f =>
  require(path.join(ROOT, 'js', 'core', f + '.js')));
const C = globalThis.CardioCore;

const CLASS_IDS = C.CLASSES.map(c => c.id);
const NAMES = C.Features.NAMES.slice();
const FS = 250;
const DURATION = 10;
const PER_CLASS = 480;
const SPLITS = [
  { name: 'calib', lo: 0, hi: 39 },
  { name: 'train', lo: 40, hi: 399 },
  { name: 'test', lo: 400, hi: 479 }
];

/* ---------- 命令行参数 ---------- */
function arg(name, dflt) {
  const k = process.argv.indexOf('--' + name);
  return k > 0 && process.argv[k + 1] ? process.argv[k + 1] : dflt;
}
const PER = Math.max(1, Math.min(PER_CLASS, Number(arg('per', PER_CLASS)) || PER_CLASS));
const OUT_DIR = path.resolve(ROOT, arg('out', 'training'));
const QUIET = process.argv.includes('--quiet');

function splitOf(index) {
  for (const s of SPLITS) if (index >= s.lo && index <= s.hi) return s.name;
  return 'train';
}

/* ---------- 统计小工具 ---------- */
function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function std(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
}
function median(a) {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y), h = b.length >> 1;
  return b.length % 2 ? b[h] : 0.5 * (b[h - 1] + b[h]);
}
function pct(a, q) {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  return b[Math.min(b.length - 1, Math.max(0, Math.round((b.length - 1) * q)))];
}
function r(v, d) { const p = Math.pow(10, d); return Math.round(v * p) / p; }

/* ---------- 生成 ---------- */
const rows = [];
const dropped = [];
const droppedByReason = Object.create(null);
const droppedByClass = Object.create(null);
const perClass = Object.create(null);
const splitCounts = { calib: 0, train: 0, test: 0 };
const detect = {
  tp: 0, fp: 0, fn: 0, errs: [], nRecords: 0, nBeats: 0,
  fnEnd: 0, fnStart: 0, fnInterior: 0,
  fpLeadIn: 0, fpTail: 0, fpInterior: 0,
  interiorTp: 0, interiorFp: 0, interiorFn: 0,
  byClass: Object.create(null)
};
const qrs = Object.create(null);

CLASS_IDS.forEach(id => {
  perClass[id] = { feat: [], calibFeat: [], n: 0 };
  detect.byClass[id] = {
    tp: 0, fp: 0, fn: 0, errs: [], nRecords: 0,
    recordsWithFP: 0, fnEnd: 0, fnStart: 0, fnInterior: 0,
    fpLeadIn: 0, fpTail: 0, fpInterior: 0,
    interiorTp: 0, interiorFp: 0, interiorFn: 0
  };
});

/* 与 matchPeaks 同序的贪心配对，额外返回漏检/多检的位置 */
function matchDetail(detected, truth, fs, tolSec) {
  const tol = Math.round(tolSec * fs);
  const usedT = new Array(truth.length).fill(false);
  const usedD = new Array(detected.length).fill(false);
  const errs = [];
  for (let i = 0; i < detected.length; i++) {
    let best = -1, bd = tol + 1;
    for (let j = 0; j < truth.length; j++) {
      if (usedT[j]) continue;
      const d = Math.abs(detected[i] - truth[j]);
      if (d <= tol && d < bd) { bd = d; best = j; }
    }
    if (best >= 0) { usedT[best] = true; usedD[i] = true; errs.push(bd / fs * 1000); }
  }
  return {
    errs, usedT, usedD,
    tp: errs.length,
    fp: detected.length - errs.length,
    fn: truth.length - errs.length
  };
}

/* 记录首尾各留 200 ms 余量；边界心搏的 QRS 会被截断，单独统计 */
const EDGE_LO = 0.2, EDGE_HI = DURATION - 0.2;

const t0 = Date.now();
for (const cls of CLASS_IDS) {
  for (let index = 0; index < PER; index++) {
    const opts = C.sampleClass(cls, index);
    const sim = C.simulate(opts);
    const det = C.detectRPeaks(sim.signal, sim.fs);
    const match = C.matchPeaks(det.peaks, sim.truth.rPeaks, sim.fs, 0.10);
    const detail = matchDetail(det.peaks, sim.truth.rPeaks, sim.fs, 0.10);
    if (detail.tp !== match.tp || detail.fp !== match.fp || detail.fn !== match.fn) {
      throw new Error('内部配对与 matchPeaks 结果不一致');
    }
    const rrCount = det.peaks.length - 1;
    const fe = C.Features.extract(sim.signal, sim.fs, det.peaks);
    const vec = fe.vector;

    let reason = null;
    if (det.peaks.length < 4) reason = 'few_peaks';
    else if (rrCount < 3) reason = 'few_rr';
    else if (!vec.every(Number.isFinite)) reason = 'nonfinite';
    else if (!fe.detail.counts.beats) reason = 'no_beat_window';

    if (reason) {
      dropped.push({ y: cls, index, reason });
      droppedByReason[reason] = (droppedByReason[reason] || 0) + 1;
      droppedByClass[cls] = (droppedByClass[cls] || 0) + 1;
      continue;
    }

    const split = splitOf(index);
    rows.push({
      y: cls,
      x: vec,
      split: split,
      meta: { seed: opts.seed, hr: r(opts.hr, 3), cls_index: index }
    });
    splitCounts[split]++;
    perClass[cls].n++;
    perClass[cls].feat.push(vec);
    if (split === 'calib') perClass[cls].calibFeat.push(vec);

    /* 检测性能（只统计保留记录，与最终数据集口径一致） */
    const a = detect.byClass[cls];
    const truthSec = sim.truth.rPeaks.map(p => p / sim.fs);
    const detSec = det.peaks.map(p => p / sim.fs);
    const firstTruth = truthSec.length ? truthSec[0] : Infinity;
    const lastTruth = truthSec.length ? truthSec[truthSec.length - 1] : -Infinity;

    detect.tp += detail.tp; detect.fp += detail.fp; detect.fn += detail.fn;
    detect.nRecords++;
    detect.nBeats += sim.truth.rPeaks.length;
    a.tp += detail.tp; a.fp += detail.fp; a.fn += detail.fn;
    a.nRecords++;
    if (detail.fp > 0) a.recordsWithFP++;
    for (const e of detail.errs) { detect.errs.push(e); a.errs.push(e); }

    for (let j = 0; j < sim.truth.rPeaks.length; j++) {
      if (detail.usedT[j]) continue;
      const t = truthSec[j];
      if (t > DURATION - 0.1) { detect.fnEnd++; a.fnEnd++; }
      else if (t < EDGE_LO) { detect.fnStart++; a.fnStart++; }
      else { detect.fnInterior++; a.fnInterior++; }
    }
    for (let j = 0; j < det.peaks.length; j++) {
      if (detail.usedD[j]) continue;
      const t = detSec[j];
      if (t < firstTruth) { detect.fpLeadIn++; a.fpLeadIn++; }
      else if (t > lastTruth) { detect.fpTail++; a.fpTail++; }
      else { detect.fpInterior++; a.fpInterior++; }
    }
    for (let j = 0; j < sim.truth.rPeaks.length; j++) {
      if (!detail.usedT[j] || truthSec[j] < EDGE_LO || truthSec[j] > EDGE_HI) continue;
      detect.interiorTp++; a.interiorTp++;
    }
    for (let j = 0; j < sim.truth.rPeaks.length; j++) {
      if (detail.usedT[j] || truthSec[j] < EDGE_LO || truthSec[j] > EDGE_HI) continue;
      detect.interiorFn++; a.interiorFn++;
    }
    for (let j = 0; j < det.peaks.length; j++) {
      if (detail.usedD[j] || detSec[j] < EDGE_LO || detSec[j] > EDGE_HI) continue;
      detect.interiorFp++; a.interiorFp++;
    }

    /* QRS 宽度与真值（MORPH[type].qrs）逐搏对照 */
    const truth = sim.beats.map(b => ({ t: b.t, qrs: C.MORPH[b.type].qrs * 1000, type: b.type }));
    for (const bd of fe.detail.beats) {
      let best = null, bdMs = 0.15 * 1000;
      for (const tr of truth) {
        const d = Math.abs(tr.t - bd.tSec) * 1000;
        if (d < bdMs) { bdMs = d; best = tr; }
      }
      if (!best) continue;
      const q = qrs[best.type] || (qrs[best.type] = { n: 0, err: 0, bias: 0, est: [], truth: best.qrs });
      const e = bd.widthMs - best.qrs;
      q.n++; q.err += Math.abs(e); q.bias += e; q.est.push(bd.widthMs);
    }
  }
  if (!QUIET) {
    const p = perClass[cls];
    console.log(`${cls.padEnd(7)} kept ${String(p.n).padStart(3)}/${PER}` +
      `  dropped ${droppedByClass[cls] || 0}`);
  }
}

if (!rows.length) throw new Error('没有任何记录通过质量门限，数据集为空');

/* ---------- 输出 JSONL ---------- */
fs.mkdirSync(OUT_DIR, { recursive: true });
const jsonlPath = path.join(OUT_DIR, 'dataset.jsonl');
const lines = rows.map(row => JSON.stringify(row));
fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');

/* ---------- 汇总 ---------- */
const se = detect.tp / Math.max(1, detect.tp + detect.fn);
const ppv = detect.tp / Math.max(1, detect.tp + detect.fp);
const f1 = 2 * se * ppv / Math.max(1e-12, se + ppv);
const intSe = detect.interiorTp / Math.max(1, detect.interiorTp + detect.interiorFn);
const intPpv = detect.interiorTp / Math.max(1, detect.interiorTp + detect.interiorFp);
const intF1 = 2 * intSe * intPpv / Math.max(1e-12, intSe + intPpv);

const detectionOut = {
  tp: detect.tp, fp: detect.fp, fn: detect.fn,
  sensitivity: r(se, 6),
  ppv: r(ppv, 6),
  f1: r(f1, 6),
  meanErrMs: r(mean(detect.errs), 3),
  maxErrMs: r(Math.max(...detect.errs), 3),
  nRecords: detect.nRecords,
  nTrueBeats: detect.nBeats,
  tolSec: 0.10,
  errors: {
    fnEnd: detect.fnEnd, fnStart: detect.fnStart, fnInterior: detect.fnInterior,
    fpLeadIn: detect.fpLeadIn, fpTail: detect.fpTail, fpInterior: detect.fpInterior
  },
  interior: {
    note: '剔除记录首尾各 200 ms 内的真值与检出（边界 QRS 被截断）',
    tp: detect.interiorTp, fp: detect.interiorFp, fn: detect.interiorFn,
    sensitivity: r(intSe, 6), ppv: r(intPpv, 6), f1: r(intF1, 6)
  },
  byClass: {}
};
for (const cls of CLASS_IDS) {
  const a = detect.byClass[cls];
  const s = a.tp / Math.max(1, a.tp + a.fn);
  const p = a.tp / Math.max(1, a.tp + a.fp);
  const is = a.interiorTp / Math.max(1, a.interiorTp + a.interiorFn);
  const ip = a.interiorTp / Math.max(1, a.interiorTp + a.interiorFp);
  detectionOut.byClass[cls] = {
    nRecords: a.nRecords, tp: a.tp, fp: a.fp, fn: a.fn,
    sensitivity: r(s, 6), ppv: r(p, 6), f1: r(2 * s * p / Math.max(1e-12, s + p), 6),
    meanErrMs: r(mean(a.errs), 3),
    recordsWithFP: a.recordsWithFP,
    fnEnd: a.fnEnd, fnStart: a.fnStart, fnInterior: a.fnInterior,
    fpLeadIn: a.fpLeadIn, fpTail: a.fpTail, fpInterior: a.fpInterior,
    interiorSensitivity: r(is, 6), interiorPpv: r(ip, 6)
  };
}

const totalQrsN = Object.values(qrs).reduce((s, q) => s + q.n, 0);
const totalQrsErr = Object.values(qrs).reduce((s, q) => s + q.err, 0);
const totalQrsBias = Object.values(qrs).reduce((s, q) => s + q.bias, 0);

const perClassOut = {};
for (const cls of CLASS_IDS) {
  const feat = perClass[cls].feat;
  perClassOut[cls] = {
    n: feat.length,
    nTrain: rows.filter(r => r.y === cls && r.split === 'train').length,
    nTest: rows.filter(r => r.y === cls && r.split === 'test').length,
    nCalib: perClass[cls].calibFeat.length,
    dropped: droppedByClass[cls] || 0,
    mean: NAMES.map((_, k) => r(mean(feat.map(v => v[k])), 5)),
    std: NAMES.map((_, k) => r(std(feat.map(v => v[k])), 5)),
    calibMean: NAMES.map((_, k) => r(mean(perClass[cls].calibFeat.map(v => v[k])), 5)),
    calibStd: NAMES.map((_, k) => r(std(perClass[cls].calibFeat.map(v => v[k])), 5))
  };
}

const labelDist = { all: {}, calib: {}, train: {}, test: {} };
for (const cls of CLASS_IDS) {
  labelDist.all[cls] = rows.filter(r => r.y === cls).length;
  labelDist.calib[cls] = rows.filter(r => r.y === cls && r.split === 'calib').length;
  labelDist.train[cls] = rows.filter(r => r.y === cls && r.split === 'train').length;
  labelDist.test[cls] = rows.filter(r => r.y === cls && r.split === 'test').length;
}

const qrsOut = {
  maeMs: r(totalQrsErr / Math.max(1, totalQrsN), 3),
  biasMs: r(totalQrsBias / Math.max(1, totalQrsN), 3),
  n: totalQrsN,
  byType: {}
};
for (const type of Object.keys(qrs).sort()) {
  const q = qrs[type];
  qrsOut.byType[type] = {
    n: q.n,
    truthMs: q.truth,
    estMeanMs: r(mean(q.est), 3),
    estSdMs: r(std(q.est), 3),
    estMedMs: r(median(q.est), 3),
    maeMs: r(q.err / q.n, 3),
    biasMs: r(q.bias / q.n, 3),
    p95AbsErrMs: r(pct(q.est.map((v, i) => Math.abs(v - q.truth)), 0.95), 3)
  };
}

const summary = {
  generatedAt: new Date().toISOString(),
  note: '全部记录由 js/core/ecg.js 模拟器生成，不是真实患者记录。',
  fs: FS,
  durationSec: DURATION,
  perClassRequested: PER,
  classes: CLASS_IDS,
  features: NAMES,
  splitRule: {
    calib: 'index 0-39（仅用于阈值/归一化参考，不参与训练评估）',
    train: 'index 40-399',
    test: 'index 400-479'
  },
  n: {
    total: rows.length,
    calib: splitCounts.calib,
    train: splitCounts.train,
    test: splitCounts.test,
    dropped: dropped.length,
    dropRate: r(dropped.length / (dropped.length + rows.length), 6)
  },
  quality: {
    droppedByReason,
    droppedByClass,
    rule: '检出 R 峰 ≥ 4、RR 个数 ≥ 3、形态窗内至少 1 个有效心搏、21 维特征全部有限'
  },
  detection: detectionOut,
  qrs: qrsOut,
  perClass: perClassOut,
  labelDist
};

const summaryPath = path.join(OUT_DIR, 'summary.json');
fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');

/* ---------- 控制台报告 ---------- */
const ms = Date.now() - t0;
console.log('');
console.log(`dataset   ${rows.length} 条  (calib ${splitCounts.calib} / train ${splitCounts.train} / test ${splitCounts.test})`);
console.log(`dropped   ${dropped.length} 条 (${(summary.n.dropRate * 100).toFixed(2)}%)  ` +
  JSON.stringify(droppedByReason));
console.log(`detection se=${se.toFixed(4)} ppv=${ppv.toFixed(4)} ` +
  `f1=${f1.toFixed(4)} meanErr=${detectionOut.meanErrMs.toFixed(1)}ms maxErr=${detectionOut.maxErrMs.toFixed(1)}ms ` +
  `(tp=${detect.tp} fp=${detect.fp} fn=${detect.fn})`);
console.log(`  fn: 末端 ${detect.fnEnd} / 起始 ${detect.fnStart} / 内部 ${detect.fnInterior};  ` +
  `fp: 首搏前 ${detect.fpLeadIn} / 末搏后 ${detect.fpTail} / 搏间 ${detect.fpInterior}`);
console.log(`  interior se=${intSe.toFixed(4)} ppv=${intPpv.toFixed(4)} f1=${intF1.toFixed(4)}`);
for (const cls of CLASS_IDS) {
  const b = detectionOut.byClass[cls];
  console.log(`  ${cls.padEnd(7)} se=${b.sensitivity.toFixed(4)} ppv=${b.ppv.toFixed(4)} ` +
    `f1=${b.f1.toFixed(4)}  FP记录 ${b.recordsWithFP}/${b.nRecords}  ` +
    `(首搏前 ${b.fpLeadIn})  interior se=${b.interiorSensitivity.toFixed(4)}`);
}
console.log(`qrs       mae=${qrsOut.maeMs.toFixed(2)}ms bias=${qrsOut.biasMs.toFixed(2)}ms n=${qrsOut.n} ` +
  Object.keys(qrsOut.byType).map(t => `${t}:${qrsOut.byType[t].maeMs.toFixed(1)}`).join(' '));
console.log(`elapsed   ${(ms / 1000).toFixed(1)}s`);
console.log(`-> ${path.relative(ROOT, jsonlPath)}`);
console.log(`-> ${path.relative(ROOT, summaryPath)}`);

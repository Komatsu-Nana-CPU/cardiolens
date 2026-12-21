/* ------------------------------------------------------------------
 * features.js — 逐搏形态测量与节律特征提取
 *
 * 输出 21 维定长特征向量，顺序固定。训练、浏览器推理、界面展示、论文表格
 * 共用这一份定义（FEATURE_NAMES 是唯一字段清单）。
 *
 *  0–10  节律层：心率、RR 离散度、相邻差、熵、提前/长间歇占比、自相关
 *  11–20 形态层：QRS 宽度族、逐搏一致性、P 波存在性与 PR 间期抖动、幅度
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CardioCore = root.CardioCore || {};
  var U = NS;

  var NAMES = [
    'hr_bpm', 'rr_cv', 'rmssd', 'pnn50', 'rr_range', 'rmssd_sdnn', 'rr_entropy',
    'hrv_tri', 'prec_ratio', 'pause_ratio', 'rr_ac1',
    'qrs_width', 'qrs_width_max', 'qrs_width_cv', 'beat_corr',
    'p_present', 'pr_jitter', 'p_amp', 't_amp', 'qrs_amp', 'wide_ratio'
  ];

  var LABELS = {
    hr_bpm: '平均心率', rr_cv: 'RR 变异系数', rmssd: 'RMSSD', pnn50: 'pNN50',
    rr_range: 'RR 极差', rmssd_sdnn: 'RMSSD/SDNN', rr_entropy: 'RR 分布熵',
    hrv_tri: 'HRV 三角指数', prec_ratio: '提前搏动占比', pause_ratio: '长间歇占比',
    rr_ac1: 'RR 一阶自相关', qrs_width: 'QRS 宽度中位数', qrs_width_max: 'QRS 最大宽度',
    qrs_width_cv: 'QRS 宽度变异', beat_corr: '逐搏形态相关', p_present: 'P 波检出率',
    pr_jitter: 'PR 间期抖动', p_amp: 'P 波幅度', t_amp: 'T 波幅度',
    qrs_amp: 'QRS 幅度', wide_ratio: '宽 QRS 占比'
  };

  var UNITS = {
    hr_bpm: 'bpm', rr_cv: '%', rmssd: 'ms', pnn50: '%', rr_range: 's', rmssd_sdnn: '',
    rr_entropy: '', hrv_tri: '', prec_ratio: '%', pause_ratio: '%', rr_ac1: '',
    qrs_width: 'ms', qrs_width_max: 'ms', qrs_width_cv: '', beat_corr: '',
    p_present: '%', pr_jitter: 'ms', p_amp: 'mV', t_amp: 'mV', qrs_amp: 'mV', wide_ratio: '%'
  };

  var RANGES = {
    hr_bpm: [30, 200], rr_cv: [0, 40], rmssd: [0, 200], pnn50: [0, 100],
    rr_range: [0, 1.6], rmssd_sdnn: [0, 3], rr_entropy: [0, 1], hrv_tri: [0, 20],
    prec_ratio: [0, 100], pause_ratio: [0, 100], rr_ac1: [-1, 1],
    qrs_width: [40, 220], qrs_width_max: [40, 240], qrs_width_cv: [0, 1],
    beat_corr: [-1, 1], p_present: [0, 100], pr_jitter: [0, 300],
    p_amp: [0, 0.5], t_amp: [-0.8, 0.8], qrs_amp: [0, 3], wide_ratio: [0, 100]
  };

  /* ---------------- 单搏形态 ---------------- */
  function beatMetrics(sig, fs, rIdx, nextR, opts) {
    var i, n = sig.length;
    var o = opts || {};
    var slopeFrac = o.slopeFrac || 0.07;
    var runMs = o.runMs || 8;

    /* 等电位基线：整段心搏窗的中位数，剔除 QRS 区间。
       不能用 [R−200, R−140] ms —— P 波中心恰在 R−190 ms，
       那段里已经是 P 波本身，会把基线抬高、P 波幅度系统性低估。 */
    var baseArr = [];
    var w0 = Math.max(0, rIdx - Math.round(0.40 * fs));
    var w1 = Math.min(n - 1, rIdx + Math.round(0.50 * fs));
    var qA = rIdx - Math.round(0.06 * fs), qB = rIdx + Math.round(0.10 * fs);
    for (i = w0; i <= w1; i++) {
      if (i >= qA && i <= qB) continue;
      baseArr.push(sig[i]);
    }
    var base = baseArr.length ? U.median(baseArr) : 0;

    /* QRS 极大偏转 */
    var q0 = Math.max(0, rIdx - Math.round(0.09 * fs));
    var q1 = Math.min(n - 2, rIdx + Math.round(0.12 * fs));
    var amp = 0, ampIdx = rIdx;
    for (i = q0; i <= q1; i++) {
      var v = Math.abs(sig[i] - base);
      if (v > amp) { amp = v; ampIdx = i; }
    }

    /* QRS 宽度：找"边界处斜率骤降"。
       幅值等值线法对形态太敏感——窄而高的波用 8% 峰值线量出来，
       反而比宽大畸形的 PVC 更宽。斜率的相对阈值与幅度、极性无关，
       对宽 QRS 与窄 QRS 同时成立。 */
    var wq0 = Math.max(1, rIdx - Math.round(0.13 * fs));
    var wq1 = Math.min(n - 2, rIdx + Math.round(0.13 * fs));
    var maxSlope = 0;
    for (i = wq0; i <= wq1; i++) {
      var s0 = Math.abs(sig[i + 1] - sig[i - 1]) * fs * 0.5;
      if (s0 > maxSlope) maxSlope = s0;
    }
    var slopeThr = slopeFrac * maxSlope;
    var runNeed = Math.max(2, Math.round(runMs / 1000 * fs));

    function edge(dir) {
      var k = ampIdx, run = 0;
      for (; k > wq0 && k < wq1; k += dir) {
        var s = Math.abs(sig[k + 1] - sig[k - 1]) * fs * 0.5;
        if (s < slopeThr) {
          run++;
          if (run >= runNeed) return k - dir * (run - 1);
        } else if (run) run = 0;
      }
      return k;
    }
    var lo = edge(-1), hi = edge(1);

    /* 能量分位法：把 |dx/dt|² 看作 QRS 期间的能量分布，取累计能量的
       5% 与 95% 分位作为起止点。它是"分布的宽度"，对窄波与宽波同时成立，
       不会像单调斜率阈值那样在宽大畸形搏动上系统性低估。 */
    if ((o.method || 'energy') === 'energy') {
      var qlo = o.qlo || 0.02, qhi = o.qhi || 0.98;
      var ea = Math.max(1, rIdx - Math.round(0.15 * fs));
      var eb = Math.min(n - 2, rIdx + Math.round(0.15 * fs));
      var es = [], tot = 0, k, en;
      for (k = ea; k <= eb; k++) {
        en = Math.abs(sig[k + 1] - sig[k - 1]) * fs * 0.5;
        en = en * en;
        es.push(en); tot += en;
      }
      if (tot > 1e-9) {
        var acc = 0, tlo = ea, thi = eb, gotLo = false;
        for (k = 0; k < es.length; k++) {
          acc += es[k];
          if (!gotLo && acc >= qlo * tot) { tlo = ea + k; gotLo = true; }
          if (acc >= qhi * tot) { thi = ea + k; break; }
        }
        lo = tlo; hi = thi;
      }
    }
    var widthMs = U.clamp((hi - lo) / fs * 1000, 30, 220);

    /* P 波：R 前 340–100 ms 的平滑正峰，要求是局部极大且幅度合理 */
    var p0 = Math.max(0, rIdx - Math.round(0.34 * fs));
    var p1 = Math.max(0, rIdx - Math.round(0.10 * fs));
    var pAmp = 0, pIdx = -1;
    for (i = p0 + 1; i < p1 - 1; i++) {
      var pv = sig[i] - base;
      if (pv > pAmp && sig[i] >= sig[i - 1] && sig[i] >= sig[i + 1]) { pAmp = pv; pIdx = i; }
    }
    var pOk = pIdx > 0 && pAmp > 0.030 && pAmp < 0.62 * amp;

    /* T 波：R 后 120–460 ms 的带符号极值；若下一搏已进入该区间则截断 */
    var t0 = Math.min(n - 1, rIdx + Math.round(0.12 * fs));
    var t1 = Math.min(n - 1, rIdx + Math.round(0.46 * fs));
    if (nextR && nextR > rIdx) t1 = Math.min(t1, nextR - Math.round(0.08 * fs));
    var tAmp = 0;
    for (i = t0; i <= t1; i++) {
      var tv = sig[i] - base;
      if (Math.abs(tv) > Math.abs(tAmp)) tAmp = tv;
    }

    return {
      rIdx: rIdx, base: base, amp: amp, widthMs: widthMs,
      pAmp: pOk ? pAmp : 0, pOk: pOk, pIdx: pIdx, tAmp: tAmp
    };
  }

  /* ---------------- RR 序列统计 ---------------- */
  function rrEntropy(rr) {
    if (rr.length < 3) return 0;
    var lo = 0.28, hi = 1.80, nb = 10;
    var hist = new Array(nb).fill(0);
    for (var i = 0; i < rr.length; i++) {
      hist[U.clamp(Math.floor((rr[i] - lo) / (hi - lo) * nb), 0, nb - 1)]++;
    }
    var p, H = 0;
    for (i = 0; i < nb; i++) {
      if (!hist[i]) continue;
      p = hist[i] / rr.length;
      H -= p * Math.log2(p);
    }
    return H / Math.log2(nb);
  }

  function hrvTriangle(rr) {
    if (rr.length < 4) return rr.length;
    var nb = Math.ceil((2.0 - 0.25) * 128);
    var hist = new Array(nb).fill(0);
    for (var i = 0; i < rr.length; i++) {
      var k = Math.floor((rr[i] - 0.25) * 128);
      if (k >= 0 && k < nb) hist[k]++;
    }
    var mx = 1;
    for (i = 0; i < nb; i++) if (hist[i] > mx) mx = hist[i];
    return rr.length / mx;
  }

  function ac1(a) {
    if (a.length < 4) return 0;
    var m = U.mean(a), num = 0, den = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - m;
      den += d * d;
      if (i > 0) num += d * (a[i - 1] - m);
    }
    return den < 1e-12 ? 0 : num / den;
  }

  /* ---------------- 主入口 ---------------- */
  function extract(raw, fs, peaks) {
    var filtered = NS.removeBaseline(raw, fs);
    var smooth = NS.bandpass(filtered, fs, 0.6, 22);

    var beats = [], i;
    for (i = 0; i < peaks.length; i++) {
      if (peaks[i] < Math.round(0.35 * fs) || peaks[i] > raw.length - Math.round(0.50 * fs)) continue;
      beats.push(beatMetrics(smooth, fs, peaks[i], peaks[i + 1] || 0));
    }

    var rr = [];
    for (i = 1; i < peaks.length; i++) rr.push((peaks[i] - peaks[i - 1]) / fs);

    var rrMean = rr.length ? U.mean(rr) : 0;
    var rrSd = rr.length > 1 ? U.std(rr, 1) : 0;
    var diffs = [];
    for (i = 1; i < rr.length; i++) diffs.push(rr[i] - rr[i - 1]);
    var rmssd = diffs.length ? Math.sqrt(U.mean(diffs.map(function (d) { return d * d; }))) : 0;
    var nn50 = diffs.filter(function (d) { return Math.abs(d) > 0.05; }).length;
    var med = U.median(rr);
    var prem = rr.filter(function (v) { return v < 0.85 * med; }).length;
    var pause = rr.filter(function (v) { return v > 1.15 * med; }).length;

    var widths = beats.map(function (b) { return b.widthMs; });
    var pBeats = beats.filter(function (b) { return b.pOk; });
    var prs = pBeats.map(function (b) { return (b.rIdx - b.pIdx) / fs * 1000; });
    var prJitter = prs.length >= 3 ? U.std(prs, 1) : 260;
    var wideN = widths.filter(function (w) { return w > 120; }).length;

    /* 逐搏形态相关：相邻心搏 [−120, +320] ms 段 */
    var corrs = [];
    var W0 = Math.round(0.12 * fs), W1 = Math.round(0.32 * fs);
    for (i = 1; i < peaks.length; i++) {
      var c0 = peaks[i - 1] - W0, d1 = peaks[i] + W1;
      if (c0 < 0 || d1 >= smooth.length) continue;
      var A = [], B = [];
      for (var j = 0; j < W0 + W1; j++) { A.push(smooth[c0 + j]); B.push(smooth[peaks[i] - W0 + j]); }
      corrs.push(U.corr(A, B));
    }

    var hr = med > 0 ? 60 / med : 0;
    var wMed = widths.length ? U.median(widths) : 0;

    var vector = [
      hr,
      rrMean > 0 ? rrSd / rrMean * 100 : 0,
      rmssd * 1000,
      rr.length ? nn50 / rr.length * 100 : 0,
      rr.length ? Math.max.apply(null, rr) - Math.min.apply(null, rr) : 0,
      rrSd > 1e-6 ? rmssd / rrSd : 0,
      rrEntropy(rr),
      hrvTriangle(rr),
      rr.length ? prem / rr.length * 100 : 0,
      rr.length ? pause / rr.length * 100 : 0,
      ac1(rr),
      wMed,
      widths.length ? Math.max.apply(null, widths) : 0,
      widths.length > 1 && wMed > 0 ? U.std(widths, 1) / wMed : 0,
      corrs.length ? U.median(corrs) : 1,
      beats.length ? pBeats.length / beats.length * 100 : 0,
      prJitter,
      pBeats.length ? U.median(pBeats.map(function (b) { return b.pAmp; })) : 0,
      beats.length ? U.median(beats.map(function (b) { return b.tAmp; })) : 0,
      beats.length ? U.median(beats.map(function (b) { return b.amp; })) : 0,
      widths.length ? wideN / widths.length * 100 : 0
    ];
    for (i = 0; i < vector.length; i++) {
      if (!isFinite(vector[i])) vector[i] = 0;
      vector[i] = U.round(vector[i], 5);
    }

    var beatDetail = beats.map(function (b, k) {
      var rrSec = k > 0 ? (b.rIdx - beats[k - 1].rIdx) / fs : 0;
      var wide = b.widthMs > 120;
      var premature = k > 0 && rrSec > 0 && rrSec < 0.86 * med;
      return {
        i: k, tSec: b.rIdx / fs, rIdx: b.rIdx, rrSec: U.round(rrSec, 3),
        widthMs: U.round(b.widthMs, 1), ampMv: U.round(b.amp, 3),
        pOk: b.pOk, pAmp: U.round(b.pAmp, 3), tAmp: U.round(b.tAmp, 3),
        prMs: b.pOk ? U.round((b.rIdx - b.pIdx) / fs * 1000, 1) : null,
        wide: wide, premature: premature,
        type: wide ? '宽 QRS' : (premature ? '提前' : '正常')
      };
    });

    return {
      names: NAMES.slice(),
      vector: vector,
      detail: {
        rr: rr, hr: hr, medRR: med, beats: beatDetail,
        hrv: {
          sdnn: rrSd * 1000, rmssd: rmssd * 1000,
          pnn50: rr.length ? nn50 / rr.length * 100 : 0,
          tri: hrvTriangle(rr), entropy: rrEntropy(rr)
        },
        counts: {
          beats: beats.length, rr: rr.length, wide: wideN,
          noP: beats.length - pBeats.length
        },
        signals: { filtered: filtered, smooth: smooth }
      }
    };
  }

  /* ---------------- 规则层 ---------------- */
  /* 纯阈值规则，作为模型层的可解释对照。阈值取自临床通用界值
     （心率 100 / 60 bpm、QRS 120 ms）与标定集上的分位数，未在测试集上调参。 */
  function ruleLabel(vec) {
    var f = {};
    NAMES.forEach(function (n, i) { f[n] = vec[i]; });
    var reasons = [], id = 'NSR';

    if (f.pr_jitter > 55 || (f.p_present < 55 && f.pnn50 > 55)) {
      id = 'AF';
      reasons.push('PR 间期抖动 ' + f.pr_jitter.toFixed(0) + ' ms，P 波检出率 ' + f.p_present.toFixed(0) + '%');
      reasons.push('相邻 RR 差 pNN50 ' + f.pnn50.toFixed(0) + '%，RR 变异 ' + f.rr_cv.toFixed(1) + '%');
    } else if (f.wide_ratio > 12 || f.qrs_width_max > 135) {
      id = 'PVC';
      reasons.push('宽 QRS 占比 ' + f.wide_ratio.toFixed(0) + '%，最宽 ' + f.qrs_width_max.toFixed(0) + ' ms');
      reasons.push('逐搏形态相关 ' + f.beat_corr.toFixed(2) + '，提示存在形态异常的异位搏动');
    } else if (f.hr_bpm > 100) {
      id = 'STACHY';
      reasons.push('平均心率 ' + f.hr_bpm.toFixed(0) + ' bpm，高于 100 bpm');
      reasons.push('P 波检出率 ' + f.p_present.toFixed(0) + '%，形态一致度 ' + f.beat_corr.toFixed(2));
    } else if (f.hr_bpm > 0 && f.hr_bpm < 60) {
      id = 'SBRADY';
      reasons.push('平均心率 ' + f.hr_bpm.toFixed(0) + ' bpm，低于 60 bpm');
      reasons.push('RR 变异 ' + f.rr_cv.toFixed(1) + '%，形态一致度 ' + f.beat_corr.toFixed(2));
    } else if (f.prec_ratio > 12) {
      id = 'PAC';
      reasons.push('提前搏动 ' + f.prec_ratio.toFixed(0) + '%，QRS 最宽 ' + f.qrs_width_max.toFixed(0) + ' ms 属窄波');
      reasons.push('P 波检出率 ' + f.p_present.toFixed(0) + '%，异位起搏点位于心房');
    } else {
      reasons.push('心率 ' + f.hr_bpm.toFixed(0) + ' bpm，RR 变异 ' + f.rr_cv.toFixed(1) + '%');
      reasons.push('P 波检出率 ' + f.p_present.toFixed(0) + '%，形态一致度 ' + f.beat_corr.toFixed(2));
    }
    return { id: id, reasons: reasons };
  }

  NS.Features = {
    NAMES: NAMES, LABELS: LABELS, UNITS: UNITS, RANGES: RANGES,
    extract: extract, ruleLabel: ruleLabel, beatMetrics: beatMetrics
  };
  NS.FEATURE_NAMES = NAMES;
  NS.extractFeatures = extract;
})(typeof globalThis !== 'undefined' ? globalThis : this);

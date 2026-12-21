/* ------------------------------------------------------------------
 * dsp.js — 心电预处理与 R 波检测
 *
 * 处理链（Pan-Tompkins 经典流程的工程化变体）：
 *   去基线漂移 → 50 Hz 陷波 → 5–15 Hz 带通 → 差分 → 平方 → 150 ms 移动窗积分
 *   → 自适应双阈值峰值判别 → 漏检回搜 → 在带通信号上精定位
 *
 * 滤波器统一采用 RBJ 双二次（biquad）结构，二阶节直接展开为差分方程，
 * 避免在浏览器里做矩阵运算。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CardioCore = root.CardioCore || {};
  var U = NS;

  /* ---------- 二阶节 ---------- */
  function coeffs(type, fs, f0, Q) {
    var w0 = 2 * Math.PI * f0 / fs;
    var cw = Math.cos(w0), sw = Math.sin(w0);
    var alpha = sw / (2 * Q);
    var b0, b1, b2, a0, a1, a2;
    if (type === 'lp') {
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    } else if (type === 'hp') {
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    } else { /* notch */
      b0 = 1; b1 = -2 * cw; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    }
    return {
      b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
      a1: a1 / a0, a2: a2 / a0
    };
  }

  function biquad(x, c) {
    var n = x.length, y = new Float32Array(n);
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < n; i++) {
      var xi = x[i];
      var yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = xi;
      y2 = y1; y1 = yi;
      y[i] = yi;
    }
    return y;
  }

  function cascade(x, list) {
    var y = x;
    for (var i = 0; i < list.length; i++) y = biquad(y, list[i]);
    return y;
  }

  /* ---------- 预处理 ---------- */
  function removeBaseline(x, fs) {
    /* 两级 0.5 Hz 高通级联 ≈ 四阶，对 0.2–0.4 Hz 的呼吸漂移衰减 > 30 dB */
    var c = coeffs('hp', fs, 0.5, 0.7071);
    return cascade(x, [c, c]);
  }

  function notch(x, fs, f0, Q) {
    return biquad(x, coeffs('notch', fs, f0 || 50, Q || 28));
  }

  function bandpass(x, fs, lo, hi) {
    return cascade(x, [coeffs('hp', fs, lo, 0.7071), coeffs('lp', fs, hi, 0.7071)]);
  }

  function derivative(x) {
    var n = x.length, y = new Float32Array(n);
    for (var i = 2; i < n - 2; i++) {
      y[i] = (2 * x[i + 2] + x[i + 1] - x[i - 1] - 2 * x[i - 2]) / 8;
    }
    return y;
  }

  function square(x) {
    var n = x.length, y = new Float32Array(n);
    for (var i = 0; i < n; i++) y[i] = x[i] * x[i];
    return y;
  }

  function movingWindowIntegrate(x, fs, winSec) {
    var n = x.length, w = Math.max(1, Math.round((winSec || 0.15) * fs));
    var y = new Float32Array(n), acc = 0;
    for (var i = 0; i < n; i++) {
      acc += x[i];
      if (i >= w) acc -= x[i - w];
      y[i] = acc / w;
    }
    return y;
  }

  /* ---------- 峰值检测 ---------- */
  function localMaxima(a, minGap) {
    var out = [], i;
    for (i = 1; i < a.length - 1; i++) {
      if (a[i] > a[i - 1] && a[i] >= a[i + 1]) {
        if (out.length && i - out[out.length - 1] < minGap) {
          if (a[i] > a[out[out.length - 1]]) out[out.length - 1] = i;
        } else out.push(i);
      }
    }
    return out;
  }

  function maxAbsAround(x, c, half) {
    var lo = Math.max(1, c - half), hi = Math.min(x.length - 2, c + half);
    var best = c, bv = -1;
    for (var i = lo; i <= hi; i++) {
      var v = Math.abs(x[i]);
      if (v > bv) { bv = v; best = i; }
    }
    return { idx: best, val: bv };
  }

  /**
   * detectRPeaks
   * @param {Float32Array} raw 原始信号（mV）
   * @param {number} fs 采样率
   * @param {object} [opts] { useNotch, band:[lo,hi], refractory, searchBack }
   * @returns {{peaks:number[], stages:object, stats:object}}
   */
  function detectRPeaks(raw, fs, opts) {
    var o = opts || {};
    var t0 = Date.now();
    var lo = (o.band || [5, 15])[0], hi = (o.band || [5, 15])[1];

    var x1 = removeBaseline(raw, fs);
    var x2 = o.useNotch === false ? x1 : notch(x1, fs, 50, 28);
    var bp = bandpass(x2, fs, lo, hi);
    var dv = derivative(bp);
    var sq = square(dv);
    var mwi = movingWindowIntegrate(sq, fs, 0.15);

    /* 自适应阈值（Pan-Tompkins 双阈值） */
    var initN = Math.min(mwi.length, Math.round(2 * fs));
    var mx = 0, i;
    for (i = 0; i < initN; i++) if (mwi[i] > mx) mx = mwi[i];
    if (mx <= 0) { for (i = 0; i < mwi.length; i++) if (mwi[i] > mx) mx = mwi[i]; }

    var SPKI = 0.25 * mx, NPKI = 0.5 * SPKI;
    var th1 = NPKI + 0.25 * (SPKI - NPKI);
    var refr = Math.round((o.refractory || 0.20) * fs);
    var cands = localMaxima(mwi, Math.max(1, Math.round(0.08 * fs)));
    var peaks = [];
    var slopeHalf = Math.round(0.05 * fs);

    for (var k = 0; k < cands.length; k++) {
      var c = cands[k], amp = mwi[c];
      if (amp < th1) { NPKI = 0.125 * amp + 0.875 * NPKI; th1 = NPKI + 0.25 * (SPKI - NPKI); continue; }
      if (peaks.length) {
        var gap = c - peaks[peaks.length - 1];
        if (gap < refr) continue;
        /* T 波误判抑制：RR < 360 ms 时比较局部最大斜率 */
        if (gap < 0.36 * fs) {
          var sNew = maxAbsAround(bp, c, slopeHalf).val;
          var sOld = maxAbsAround(bp, peaks[peaks.length - 1], slopeHalf).val;
          if (sNew < 0.5 * sOld) { NPKI = 0.125 * amp + 0.875 * NPKI; th1 = NPKI + 0.25 * (SPKI - NPKI); continue; }
        }
      }
      peaks.push(c);
      SPKI = 0.125 * amp + 0.875 * SPKI;
      th1 = NPKI + 0.25 * (SPKI - NPKI);
    }

    /* 漏检回搜：RR 超过 1.66 倍中位数时，用半阈值在间隙内重找 */
    if (peaks.length >= 2 && o.searchBack !== false) {
      var rr0 = [];
      for (i = 1; i < peaks.length; i++) rr0.push(peaks[i] - peaks[i - 1]);
      var medRR = U.median(rr0);
      var th2 = 0.5 * th1;
      var merged = [peaks[0]];
      for (i = 1; i < peaks.length; i++) {
        var prev = merged[merged.length - 1], d = peaks[i] - prev;
        if (d > 1.66 * medRR) {
          var best = -1, bv = th2;
          var from = prev + refr, to = peaks[i] - refr;
          for (var j = from; j <= to && j < mwi.length; j++) {
            if (mwi[j] > bv) { bv = mwi[j]; best = j; }
          }
          if (best > 0) merged.push(maxAbsAround(mwi, best, Math.round(0.06 * fs)).idx);
        }
        merged.push(peaks[i]);
      }
      peaks = merged;
    }

    /* 积分窗会带来约半个窗宽的滞后，故在基线已去除的原始通道上，
       以 [−180, +60] ms 的窗口回找 R 波极值点；带通通道的极值点会偏到 S 波上去 */
    var back = Math.round(0.18 * fs), fwd = Math.round(0.06 * fs);
    var refined = peaks.map(function (p) {
      var lo = Math.max(1, p - back), hi = Math.min(x1.length - 2, p + fwd);
      var best = p, bv = -1;
      for (var j = lo; j <= hi; j++) {
        var v = Math.abs(x1[j]);
        if (v > bv) { bv = v; best = j; }
      }
      return best;
    });
    refined = refined.filter(function (v, idx, arr) { return idx === 0 || v > arr[idx - 1]; });

    return {
      peaks: refined,
      stages: { baseline: x1, filtered: x2, bandpass: bp, derivative: dv, squared: sq, integrated: mwi },
      stats: {
        count: refined.length, elapsedMs: Date.now() - t0,
        band: [lo, hi], spki: SPKI, npki: NPKI, threshold: th1
      }
    };
  }

  function rrFromPeaks(peaks, fs) {
    var rr = [];
    for (var i = 1; i < peaks.length; i++) rr.push((peaks[i] - peaks[i - 1]) / fs);
    return rr;
  }

  /* 与真值配对，用于检测性能评测 */
  function matchPeaks(detected, truth, fs, tolSec) {
    var tol = Math.round((tolSec || 0.10) * fs);
    var used = new Array(truth.length), tp = 0, errs = [];
    for (var i = 0; i < detected.length; i++) {
      var best = -1, bd = tol + 1;
      for (var j = 0; j < truth.length; j++) {
        if (used[j]) continue;
        var d = Math.abs(detected[i] - truth[j]);
        if (d <= tol && d < bd) { bd = d; best = j; }
      }
      if (best >= 0) { used[best] = true; tp++; errs.push(bd / fs * 1000); }
    }
    var fp = detected.length - tp, fn = truth.length - tp;
    var se = tp + fn ? tp / (tp + fn) : 0;
    var ppv = tp + fp ? tp / (tp + fp) : 0;
    return {
      tp: tp, fp: fp, fn: fn,
      sensitivity: se, ppv: ppv,
      f1: (se + ppv) ? 2 * se * ppv / (se + ppv) : 0,
      meanErrMs: errs.length ? U.mean(errs) : 0,
      maxErrMs: errs.length ? Math.max.apply(null, errs) : 0
    };
  }

  NS.coeffs = coeffs;
  NS.biquad = biquad;
  NS.removeBaseline = removeBaseline;
  NS.notch = notch;
  NS.bandpass = bandpass;
  NS.derivative = derivative;
  NS.square = square;
  NS.movingWindowIntegrate = movingWindowIntegrate;
  NS.detectRPeaks = detectRPeaks;
  NS.rrFromPeaks = rrFromPeaks;
  NS.matchPeaks = matchPeaks;
  NS.localMaxima = localMaxima;
})(typeof globalThis !== 'undefined' ? globalThis : this);

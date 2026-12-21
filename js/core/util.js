/* util.js — 数值小工具（dsp / features / ui 共用） */
(function (root) {
  'use strict';
  var NS = root.CardioCore = root.CardioCore || {};

  function mean(a) {
    if (!a.length) return 0;
    var s = 0; for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function std(a, ddof) {
    var n = a.length; if (n < 2) return 0;
    var m = mean(a), s = 0;
    for (var i = 0; i < n; i++) { var d = a[i] - m; s += d * d; }
    return Math.sqrt(s / (n - (ddof || 0)));
  }
  function median(a) {
    var n = a.length; if (!n) return 0;
    var b = Array.prototype.slice.call(a).sort(function (x, y) { return x - y; });
    var h = n >> 1;
    return n % 2 ? b[h] : 0.5 * (b[h - 1] + b[h]);
  }
  function quantile(a, q) {
    var n = a.length; if (!n) return 0;
    var b = Array.prototype.slice.call(a).sort(function (x, y) { return x - y; });
    var pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return b[lo] + (b[hi] - b[lo]) * (pos - lo);
  }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function mad(a) {
    var m = median(a);
    return median(a.map(function (v) { return Math.abs(v - m); }));
  }
  function corr(a, b) {
    var n = Math.min(a.length, b.length); if (n < 3) return 0;
    var ma = 0, mb = 0, i;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    var num = 0, da = 0, db = 0;
    for (i = 0; i < n; i++) {
      var x = a[i] - ma, y = b[i] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    var den = Math.sqrt(da * db);
    return den < 1e-12 ? 0 : num / den;
  }
  function round(v, d) {
    var p = Math.pow(10, d || 0);
    return Math.round(v * p) / p;
  }

  NS.mean = mean; NS.std = std; NS.median = median; NS.quantile = quantile;
  NS.clamp = clamp; NS.mad = mad; NS.corr = corr; NS.round = round;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ------------------------------------------------------------------
 * miniCharts.js — RR 序列、RR 直方图、Poincaré 散点
 *
 * 三个图共用同一套坐标规范：10px mono 刻度、1px 发丝轴、点/线只用
 * accent 与 ink 阶。数据不足时给出明确的空状态文字，不留白画布。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var D = NS.dom;

  function mount(canvases, options) {
    var els = canvases || {};
    var opts = options || {};
    var last = { rr: [], focusIndex: -1 };
    var raf = 0;

    function drawAll() {
      drawRR(els.rr, last);
      drawHist(els.hist, last);
      drawPoincare(els.poincare, last);
    }

    function schedule() {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        drawAll();
      });
    }

    function render(data) {
      last = {
        rr: (data && Array.isArray(data.rr)) ? data.rr : [],
        focusIndex: data && typeof data.focusIndex === 'number' ? data.focusIndex : -1
      };
      drawAll();
    }

    if (root.ResizeObserver) {
      var ro = new ResizeObserver(schedule);
      if (els.rr) ro.observe(els.rr);
      if (els.hist) ro.observe(els.hist);
      if (els.poincare) ro.observe(els.poincare);
    }
    root.addEventListener('resize', schedule);

    return { render: render, redraw: drawAll };
  }

  /* ---------------- RR 序列 ---------------- */
  function drawRR(canvas, data) {
    if (!canvas) return;
    var f = D.fitCanvas(canvas);
    var ctx = f.ctx, w = f.w, h = f.h;
    var C = D.palette();
    var rr = data.rr;
    var m = { l: 32, r: 9, t: 20, b: 20 };
    var pw = w - m.l - m.r;
    var ph = h - m.t - m.b;

    labels(ctx, C, w, 'RR / s', '序号');
    if (!rr.length) { empty(ctx, C, w, h, '无 RR 间期'); return; }

    var mn = Math.min.apply(null, rr);
    var mx = Math.max.apply(null, rr);
    var span = mx - mn;
    var pad = Math.max(0.03, span * 0.18);
    var lo = Math.max(0, mn - pad);
    var hi = mx + pad;
    if (hi - lo < 0.08) { lo = Math.max(0, lo - 0.04); hi += 0.04; }
    var mean = meanOf(rr);
    var mid = (lo + hi) / 2;

    function x(i) { return m.l + (rr.length === 1 ? pw / 2 : i / (rr.length - 1) * pw); }
    function y(v) { return m.t + (hi - v) / (hi - lo) * ph; }

    /* 横向网格 */
    var ticks = [lo, mid, hi];
    for (var t = 0; t < ticks.length; t++) {
      D.crispLine(ctx, m.l, y(ticks[t]), w - m.r, y(ticks[t]), 'rgba(210,203,187,.42)', f.dpr);
      ctx.font = D.font(10);
      ctx.fillStyle = C.ink4;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(ticks[t].toFixed(2), m.l - 5, y(ticks[t]));
    }
    D.crispLine(ctx, m.l, m.t, m.l, m.t + ph, C.line2, f.dpr);
    D.crispLine(ctx, m.l, m.t + ph, w - m.r, m.t + ph, C.line2, f.dpr);

    /* 均值虚线 */
    if (mean >= lo && mean <= hi) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      D.crispLine(ctx, m.l, y(mean), w - m.r, y(mean), D.rgba(C.ink3, .65), f.dpr);
      ctx.restore();
    }

    /* 折线 */
    ctx.save();
    ctx.beginPath();
    for (var i = 0; i < rr.length; i++) {
      var px = x(i), py = y(D.clamp(rr[i], lo, hi));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    /* 采样点 */
    var rad = rr.length > 24 ? 1.3 : 1.7;
    for (var p = 0; p < rr.length; p++) {
      ctx.beginPath();
      ctx.arc(x(p), y(D.clamp(rr[p], lo, hi)), rad, 0, Math.PI * 2);
      ctx.fillStyle = C.paper2;
      ctx.fill();
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    /* 当前搏动对应的 RR 点 */
    var fi = data.focusIndex - 1;
    if (fi >= 0 && fi < rr.length) {
      ctx.beginPath();
      ctx.arc(x(fi), y(D.clamp(rr[fi], lo, hi)), 3.2, 0, Math.PI * 2);
      ctx.fillStyle = C.accent;
      ctx.fill();
      ctx.strokeStyle = C.paper2;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    /* x 刻度 */
    ctx.font = D.font(10);
    ctx.fillStyle = C.ink4;
    ctx.textBaseline = 'top';
    var xs = rr.length > 1 ? [0, Math.floor((rr.length - 1) / 2), rr.length - 1] : [0];
    for (var k = 0; k < xs.length; k++) {
      var idx = xs[k];
      ctx.textAlign = idx === 0 ? 'left' : (idx === rr.length - 1 ? 'right' : 'center');
      ctx.fillText(String(idx + 1), x(idx), m.t + ph + 5);
    }
  }

  /* ---------------- RR 直方图 ---------------- */
  function drawHist(canvas, data) {
    if (!canvas) return;
    var f = D.fitCanvas(canvas);
    var ctx = f.ctx, w = f.w, h = f.h;
    var C = D.palette();
    var rr = data.rr;
    var m = { l: 27, r: 9, t: 20, b: 20 };
    var pw = w - m.l - m.r;
    var ph = h - m.t - m.b;

    labels(ctx, C, w, '频数', 'RR / s');
    if (!rr.length) { empty(ctx, C, w, h, '无 RR 间期'); return; }

    var lo = 0.3, hi = 1.8, bins = 20;
    var counts = new Array(bins);
    for (var i = 0; i < bins; i++) counts[i] = 0;
    for (var k = 0; k < rr.length; k++) {
      var bi = Math.floor((rr[k] - lo) / (hi - lo) * bins);
      if (bi < 0) bi = 0;
      if (bi >= bins) bi = bins - 1;
      counts[bi]++;
    }
    var maxC = 1;
    for (var c = 0; c < bins; c++) if (counts[c] > maxC) maxC = counts[c];

    function x(i) { return m.l + i / bins * pw; }
    function y(v) { return m.t + (1 - v / maxC) * ph; }

    /* 网格与 y 刻度 */
    var yTicks = maxC <= 2 ? [0, maxC] : [0, Math.round(maxC / 2), maxC];
    for (var t = 0; t < yTicks.length; t++) {
      D.crispLine(ctx, m.l, y(yTicks[t]), w - m.r, y(yTicks[t]), 'rgba(210,203,187,.42)', f.dpr);
      ctx.font = D.font(10);
      ctx.fillStyle = C.ink4;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(yTicks[t]), m.l - 5, y(yTicks[t]));
    }
    D.crispLine(ctx, m.l, m.t, m.l, m.t + ph, C.line2, f.dpr);
    D.crispLine(ctx, m.l, m.t + ph, w - m.r, m.t + ph, C.line2, f.dpr);

    /* 柱 */
    var bw = pw / bins;
    for (var b = 0; b < bins; b++) {
      if (!counts[b]) continue;
      var bx = x(b) + 1;
      var by = y(counts[b]);
      var bh = (m.t + ph) - by;
      if (bh < 1) bh = 1;
      ctx.fillStyle = D.rgba(C.accent, .82);
      ctx.fillRect(bx, by, Math.max(1, bw - 2), bh);
      ctx.fillStyle = D.rgba(C.accent, .95);
      ctx.fillRect(bx, by, Math.max(1, bw - 2), 1);
    }

    /* 均值线 */
    var mean = meanOf(rr);
    if (mean >= lo && mean <= hi) {
      var mx = m.l + (mean - lo) / (hi - lo) * pw;
      ctx.save();
      ctx.setLineDash([2, 3]);
      D.crispLine(ctx, mx, m.t, mx, m.t + ph, D.rgba(C.ink3, .8), f.dpr);
      ctx.restore();
    }

    /* x 刻度 */
    ctx.font = D.font(10);
    ctx.fillStyle = C.ink4;
    ctx.textBaseline = 'top';
    var xt = [0.3, 1.05, 1.8];
    for (var q = 0; q < xt.length; q++) {
      ctx.textAlign = q === 0 ? 'left' : (q === xt.length - 1 ? 'right' : 'center');
      ctx.fillText(xt[q].toFixed(1), m.l + (xt[q] - lo) / (hi - lo) * pw, m.t + ph + 5);
    }
  }

  /* ---------------- Poincaré ---------------- */
  function drawPoincare(canvas, data) {
    if (!canvas) return;
    var f = D.fitCanvas(canvas);
    var ctx = f.ctx, w = f.w, h = f.h;
    var C = D.palette();
    var rr = data.rr;
    var m = { l: 33, r: 9, t: 20, b: 20 };
    var pw = w - m.l - m.r;
    var ph = h - m.t - m.b;

    labels(ctx, C, w, 'RRₙ₊₁ / s', 'RRₙ / s');
    if (rr.length < 2) { empty(ctx, C, w, h, '至少需要 2 个 RR 间期'); return; }

    var lo = Math.min.apply(null, rr);
    var hi = Math.max.apply(null, rr);
    var span = Math.max(0.12, hi - lo);
    lo = Math.max(0, Math.min(lo, hi - span) - span * 0.12);
    hi = hi + span * 0.12;
    lo = Math.max(0.1, lo);

    function x(v) { return m.l + (v - lo) / (hi - lo) * pw; }
    function y(v) { return m.t + (hi - v) / (hi - lo) * ph; }

    /* 轴与刻度 */
    D.crispLine(ctx, m.l, m.t, m.l, m.t + ph, C.line2, f.dpr);
    D.crispLine(ctx, m.l, m.t + ph, w - m.r, m.t + ph, C.line2, f.dpr);
    ctx.font = D.font(10);
    ctx.fillStyle = C.ink4;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(lo.toFixed(2), m.l - 5, y(lo));
    ctx.fillText(hi.toFixed(2), m.l - 5, y(hi));
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(lo.toFixed(2), m.l, m.t + ph + 5);
    ctx.textAlign = 'right';
    ctx.fillText(hi.toFixed(2), w - m.r, m.t + ph + 5);

    /* y = x 等值线 */
    ctx.save();
    ctx.setLineDash([2, 3]);
    D.crispLine(ctx, x(lo), y(lo), x(hi), y(hi), D.rgba(C.ink3, .55), f.dpr);
    ctx.restore();

    /* 散点 */
    for (var i = 0; i < rr.length - 1; i++) {
      var px = x(D.clamp(rr[i], lo, hi));
      var py = y(D.clamp(rr[i + 1], lo, hi));
      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = D.rgba(C.accent, .72);
      ctx.fill();
    }

    var fi = data.focusIndex - 1;
    if (fi >= 0 && fi < rr.length - 1) {
      ctx.beginPath();
      ctx.arc(x(D.clamp(rr[fi], lo, hi)), y(D.clamp(rr[fi + 1], lo, hi)), 3.4, 0, Math.PI * 2);
      ctx.fillStyle = C.accent;
      ctx.fill();
      ctx.strokeStyle = C.paper2;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /* ---------------- 共用 ---------------- */
  function labels(ctx, C, w, left, right) {
    ctx.save();
    ctx.font = D.font(10);
    ctx.fillStyle = C.ink4;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(left, 2, 4);
    ctx.textAlign = 'right';
    ctx.fillText(right, w - 3, 4);
    ctx.restore();
  }

  function empty(ctx, C, w, h, text) {
    ctx.save();
    ctx.font = D.font(10);
    ctx.fillStyle = C.ink4;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2);
    ctx.restore();
  }

  function meanOf(a) {
    if (!a.length) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  NS.MiniCharts = { mount: mount };
})(window);

/* ------------------------------------------------------------------
 * waveform.js — 波形舞台（Canvas 2D）
 *
 * 画什么：ECG 纸网格、原始信号描迹、R 峰编号、宽 QRS 底色块、
 *         选中/悬停搏动、P/QRS/T 标尺、鼠标游标与电压气泡、缩放平移。
 * 不画什么：任何装饰性插图、渐变、发光。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var D = NS.dom;

  var PAD = { l: 44, r: 14, t: 44, b: 24 };
  var Y_MIN = -1.8;
  var Y_MAX = 1.8;

  function mount(canvas, callbacks) {
    var cb = callbacks || {};
    var stage = canvas.closest ? canvas.closest('.stage') : null;
    var tip = stage ? stage.querySelector('.wave-tip') : null;
    var state = {
      signal: null, smooth: null, fs: 250, duration: 10,
      beats: [], windowSec: 10, offsetSec: 0,
      showR: true, showCalipers: false,
      focusIndex: -1, hoverIndex: -1
    };
    var cursor = { visible: false, mx: 0, my: 0 };
    var drag = null;
    var lastGeo = null;

    function update(patch) {
      if (patch) {
        for (var k in patch) {
          if (Object.prototype.hasOwnProperty.call(patch, k)) state[k] = patch[k];
        }
      }
      if (stage) {
        var zoomed = state.windowSec < state.duration - 1e-6;
        stage.classList.toggle('is-zoomed', zoomed);
      }
      draw();
    }

    function geometry(w, h) {
      var plotW = Math.max(1, w - PAD.l - PAD.r);
      var plotH = Math.max(1, h - PAD.t - PAD.b);
      var win = Math.max(0.5, Math.min(state.windowSec || state.duration, state.duration));
      var maxOff = Math.max(0, state.duration - win);
      var off = D.clamp(state.offsetSec || 0, 0, maxOff);
      return {
        w: w, h: h, plotW: plotW, plotH: plotH,
        win: win, off: off, maxOff: maxOff,
        left: PAD.l, right: PAD.l + plotW,
        top: PAD.t, bottom: PAD.t + plotH,
        x: function (t) { return PAD.l + (t - off) / win * plotW; },
        y: function (v) { return PAD.t + (Y_MAX - v) / (Y_MAX - Y_MIN) * plotH; },
        t: function (x) { return off + (x - PAD.l) / plotW * win; }
      };
    }

    function draw() {
      var f = D.fitCanvas(canvas);
      var ctx = f.ctx, w = f.w, h = f.h, dpr = f.dpr;
      var C = D.palette();
      var g = geometry(w, h);
      lastGeo = g;

      ctx.clearRect(0, 0, w, h);
      drawGrid(ctx, g, C, dpr);
      drawSpines(ctx, g, C, dpr);

      if (!state.signal) {
        drawAxisText(ctx, g, C, dpr);
        hideTip();
        return;
      }

      drawWideBands(ctx, g, C);
      drawFocusBands(ctx, g, C, dpr);
      drawTrace(ctx, g, C, dpr);
      if (state.showCalipers) drawCalipers(ctx, g, C, dpr);
      if (state.showR) drawRMarkers(ctx, g, C, dpr);
      drawCursor(ctx, g, C, dpr);
      drawAxisText(ctx, g, C, dpr);
      syncTip(g);
    }

    /* ---------------- 网格与坐标 ---------------- */
    function drawGrid(ctx, g, C, dpr) {
      var pxPerSec = g.plotW / g.win;
      var fineV = pxPerSec > 240 ? 0.04 : 0.2;
      var majorV = fineV < 0.1 ? 0.2 : 1.0;
      var k, k0, k1, x;

      k0 = Math.ceil((g.off - 1e-9) / fineV);
      k1 = Math.floor((g.off + g.win + 1e-9) / fineV);
      for (k = k0; k <= k1; k++) {
        var t = k * fineV;
        if (Math.abs(t / majorV - Math.round(t / majorV)) < 1e-6) continue;
        x = g.x(t);
        D.crispLine(ctx, x, g.top, x, g.bottom, 'rgba(210,203,187,.30)', dpr);
      }
      k0 = Math.ceil((g.off - 1e-9) / majorV);
      k1 = Math.floor((g.off + g.win + 1e-9) / majorV);
      for (k = k0; k <= k1; k++) {
        x = g.x(k * majorV);
        D.crispLine(ctx, x, g.top, x, g.bottom, 'rgba(210,203,187,.62)', dpr);
      }

      /* 0.5 mV 细线，整 mV 深线 */
      for (var v = -1.5; v <= 1.51; v += 0.5) {
        var y = g.y(v);
        if (Math.abs(v - Math.round(v)) < 1e-6) continue;
        D.crispLine(ctx, g.left, y, g.right, y, 'rgba(210,203,187,.30)', dpr);
      }
      for (var mv = -1; mv <= 1; mv++) {
        var yy = g.y(mv);
        D.crispLine(ctx, g.left, yy, g.right, yy, 'rgba(210,203,187,.62)', dpr);
      }
      /* 等电位线略深，但不喧宾夺主 */
      D.crispLine(ctx, g.left, g.y(0), g.right, g.y(0), 'rgba(27,26,23,.14)', dpr);
    }

    function drawSpines(ctx, g, C, dpr) {
      D.crispLine(ctx, g.left, g.top, g.left, g.bottom, C.line2, dpr);
      D.crispLine(ctx, g.left, g.bottom, g.right, g.bottom, C.line2, dpr);

      ctx.save();
      ctx.font = D.font(10);
      ctx.textBaseline = 'middle';
      var labels = [-1, 0, 1];
      for (var i = 0; i < labels.length; i++) {
        var v = labels[i], y = g.y(v);
        D.crispLine(ctx, g.left - 4, y, g.left, y, C.line2, dpr);
        ctx.fillStyle = v === 0 ? C.ink3 : C.ink4;
        ctx.textAlign = 'right';
        ctx.fillText(String(v), g.left - 8, y);
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = C.ink4;
      ctx.fillText('mV', 4, 16);
      ctx.restore();
    }

    function drawAxisText(ctx, g, C, dpr) {
      var step = g.win <= 2.5 ? 0.5 : 1;
      var t0 = Math.ceil((g.off - 1e-9) / step) * step;
      var t1 = g.off + g.win + 1e-9;
      ctx.save();
      ctx.font = D.font(10);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'center';
      for (var t = t0; t <= t1; t += step) {
        var x = g.x(t);
        if (x < g.left - 1 || x > g.right + 1) continue;
        D.crispLine(ctx, x, g.bottom, x, g.bottom + 3, C.line2, dpr);
        var txt = (Math.abs(t - Math.round(t)) < 1e-6) ? String(Math.round(t)) : t.toFixed(1);
        ctx.fillStyle = C.ink4;
        ctx.textAlign = (x > g.right - 18) ? 'right' : (x < g.left + 12 ? 'left' : 'center');
        ctx.fillText(txt, x, g.bottom + 6);
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = C.ink4;
      ctx.fillText('时间 / s', 4, g.bottom + 6);
      ctx.restore();
    }

    /* ---------------- 异常搏动与选中态 ---------------- */
    function drawWideBands(ctx, g, C) {
      var beats = state.beats || [];
      for (var i = 0; i < beats.length; i++) {
        var b = beats[i];
        if (!b || !b.wide && !(b.widthMs > 120)) continue;
        var half = (b.widthMs || 0) / 2000;
        var x1 = Math.max(g.left, g.x(b.tSec - half));
        var x2 = Math.min(g.right, g.x(b.tSec + half));
        if (x2 <= x1) continue;
        ctx.fillStyle = D.rgba(C.bad, 0.18);
        ctx.fillRect(x1, g.top, x2 - x1, g.plotH);
        ctx.fillStyle = D.rgba(C.bad, 0.45);
        ctx.fillRect(x1, g.top, x2 - x1, 1);
      }
    }

    function drawFocusBands(ctx, g, C, dpr) {
      var beats = state.beats || [];
      if (state.hoverIndex >= 0 && beats[state.hoverIndex] && state.hoverIndex !== state.focusIndex) {
        band(ctx, g, beats[state.hoverIndex], D.rgba(C.ink, 0.035), null, dpr);
      }
      if (state.focusIndex >= 0 && beats[state.focusIndex]) {
        band(ctx, g, beats[state.focusIndex], D.rgba(C.accent, 0.055), D.rgba(C.accent, 0.22), dpr);
      }
    }

    function band(ctx, g, b, fill, line, dpr) {
      var half = 0.18;
      var x1 = Math.max(g.left, g.x(b.tSec - half));
      var x2 = Math.min(g.right, g.x(b.tSec + half));
      if (x2 > x1) {
        ctx.fillStyle = fill;
        ctx.fillRect(x1, g.top, x2 - x1, g.plotH);
      }
      if (line) {
        var xr = g.x(b.tSec);
        if (xr >= g.left && xr <= g.right) {
          D.crispLine(ctx, xr, g.top, xr, g.bottom, line, dpr);
        }
      }
    }

    /* ---------------- 描迹 ---------------- */
    function drawTrace(ctx, g, C, dpr) {
      var sig = state.signal;
      var fs = state.fs || 250;
      var n = sig.length;
      var i0 = Math.max(0, Math.floor(g.off * fs) - 1);
      var i1 = Math.min(n - 1, Math.ceil((g.off + g.win) * fs) + 1);
      if (i1 <= i0) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(g.left, g.top, g.plotW, g.plotH);
      ctx.clip();
      ctx.beginPath();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.25;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      var cols = Math.max(1, Math.floor(g.plotW));
      var samplesPerCol = (i1 - i0) / cols;
      var first = true;

      if (samplesPerCol > 1.6) {
        for (var c = 0; c <= cols; c++) {
          var a = i0 + Math.floor(c / cols * (i1 - i0));
          var b = i0 + Math.floor((c + 1) / cols * (i1 - i0));
          if (b <= a) b = a + 1;
          if (b > i1 + 1) b = i1 + 1;
          var mn = Infinity, mx = -Infinity;
          for (var j = a; j < b && j <= i1; j++) {
            var v = sig[j];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
          }
          if (!isFinite(mn)) continue;
          var X = g.left + Math.min(c, g.plotW);
          var yT = g.y(D.clamp(mx, Y_MIN, Y_MAX));
          var yB = g.y(D.clamp(mn, Y_MIN, Y_MAX));
          if (first) { ctx.moveTo(X, yT); first = false; }
          else ctx.lineTo(X, yT);
          ctx.lineTo(X, yB);
        }
      } else {
        for (var i = i0; i <= i1; i++) {
          var X2 = g.x(i / fs);
          var Y2 = g.y(D.clamp(sig[i], Y_MIN, Y_MAX));
          if (first) { ctx.moveTo(X2, Y2); first = false; }
          else ctx.lineTo(X2, Y2);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    /* ---------------- P/QRS/T 标尺 ---------------- */
    function drawCalipers(ctx, g, C, dpr) {
      var b = (state.beats || [])[state.focusIndex];
      if (!b) return;
      var sig = state.smooth && state.smooth.length ? state.smooth : state.signal;
      var fs = state.fs || 250;
      if (!sig) return;

      var tP = (b.pOk && b.prMs != null) ? b.tSec - b.prMs / 1000 : null;
      var q0 = b.tSec - (b.widthMs || 0) / 2000;
      var q1 = b.tSec + (b.widthMs || 0) / 2000;
      var ti = tApexIndex(sig, fs, b.rIdx);
      var tT = ti >= 0 ? ti / fs : b.tSec + 0.30;

      var rail = g.bottom - 12;
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = D.rgba(C.accent, 0.22);
      ctx.lineWidth = 1 / dpr;
      var marks = [];
      if (tP != null) marks.push(tP);
      marks.push(q0, q1, tT);
      for (var m = 0; m < marks.length; m++) {
        var xm = g.x(marks[m]);
        if (xm < g.left || xm > g.right) continue;
        ctx.beginPath();
        ctx.moveTo(xm, g.top + 3);
        ctx.lineTo(xm, rail - 4);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      var xStart = g.x(tP != null ? tP : q0);
      var xEnd = g.x(tT);
      xStart = D.clamp(xStart, g.left + 1, g.right - 1);
      xEnd = D.clamp(xEnd, g.left + 1, g.right - 1);
      if (xEnd <= xStart) xEnd = xStart + 1;
      D.crispLine(ctx, xStart, rail, xEnd, rail, D.rgba(C.accent, 0.5), dpr);

      function tick(t, h) {
        var x = g.x(t);
        if (x < g.left || x > g.right) return;
        D.crispLine(ctx, x, rail - h, x, rail + 1, D.rgba(C.accent, 0.8), dpr);
      }
      if (tP != null) tick(tP, 4);
      tick(tT, 4);
      D.crispLine(ctx, g.x(q0), rail - 4, g.x(q0), rail + 1, C.accent, dpr);
      D.crispLine(ctx, g.x(q1), rail - 4, g.x(q1), rail + 1, C.accent, dpr);

      ctx.font = D.font(10);
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = C.accent;
      if (tP != null) {
        ctx.textAlign = 'center';
        ctx.fillText('P', g.x(tP), rail - 6);
      }
      ctx.textAlign = 'center';
      ctx.fillText('QRS', (g.x(q0) + g.x(q1)) / 2, rail - 6);
      ctx.textAlign = 'center';
      ctx.fillText('T', g.x(tT), rail - 6);
      ctx.restore();
    }

    function tApexIndex(sig, fs, rIdx) {
      if (rIdx == null) return -1;
      var i0 = Math.max(0, rIdx + Math.round(0.12 * fs));
      var i1 = Math.min(sig.length - 1, rIdx + Math.round(0.46 * fs));
      var best = -1, bv = -1;
      for (var i = i0; i <= i1; i++) {
        var v = Math.abs(sig[i]);
        if (v > bv) { bv = v; best = i; }
      }
      return best;
    }

    /* ---------------- R 峰标记 ---------------- */
    function drawRMarkers(ctx, g, C, dpr) {
      var beats = state.beats || [];
      ctx.save();
      ctx.font = D.font(10);
      ctx.textBaseline = 'alphabetic';
      for (var i = 0; i < beats.length; i++) {
        var b = beats[i];
        var x = g.x(b.tSec);
        if (x < g.left - 2 || x > g.right + 2) continue;
        var isFocus = i === state.focusIndex;
        var isHover = i === state.hoverIndex;
        var color = isFocus ? C.accent : (isHover ? C.ink2 : C.ink4);
        D.crispLine(ctx, x, g.top - 4, x, g.top, color, dpr);
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), x, g.top - 8);

        if (isFocus || isHover) {
          var ri = b.rIdx;
          if (ri != null && ri >= 0 && ri < state.signal.length) {
            var y = g.y(D.clamp(state.signal[ri], Y_MIN, Y_MAX));
            ctx.beginPath();
            ctx.arc(x, y, isFocus ? 2.6 : 2, 0, Math.PI * 2);
            ctx.fillStyle = C.paper2;
            ctx.fill();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    /* ---------------- 游标 ---------------- */
    function drawCursor(ctx, g, C, dpr) {
      if (!cursor.visible || !state.signal) return;
      if (cursor.mx < g.left || cursor.mx > g.right ||
          cursor.my < g.top || cursor.my > g.bottom) return;
      var t = D.clamp(g.t(cursor.mx), 0, state.duration);
      var idx = Math.round(t * state.fs);
      idx = D.clamp(idx, 0, state.signal.length - 1);
      var x = g.x(idx / state.fs);
      var y = g.y(D.clamp(state.signal[idx], Y_MIN, Y_MAX));

      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(27,26,23,.38)';
      ctx.lineWidth = 1 / dpr;
      ctx.beginPath();
      ctx.moveTo(x, g.top);
      ctx.lineTo(x, g.bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(x, y, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = C.paper2;
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }

    function syncTip(g) {
      if (!tip) return;
      if (!cursor.visible || !state.signal ||
          cursor.mx < g.left || cursor.mx > g.right ||
          cursor.my < g.top || cursor.my > g.bottom) {
        hideTip();
        return;
      }
      var t = D.clamp(g.t(cursor.mx), 0, state.duration);
      var idx = D.clamp(Math.round(t * state.fs), 0, state.signal.length - 1);
      var v = state.signal[idx];
      var x = g.x(idx / state.fs);
      tip.textContent = 't=' + t.toFixed(2) + ' s / ' + v.toFixed(2) + ' mV';
      var left = x;
      var top = cursor.my - 12;
      var tf = 'translate(-50%,-100%)';
      if (left < 92) { tf = 'translate(0,-100%)'; left += 10; }
      else if (left > g.w - 92) { tf = 'translate(-100%,-100%)'; left -= 10; }
      if (top < g.top - 8) {
        tf = tf.replace('-100%', '0');
        top = cursor.my + 16;
      }
      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
      tip.style.transform = tf;
      tip.classList.add('is-on');
    }

    function hideTip() {
      if (tip) tip.classList.remove('is-on');
    }

    /* ---------------- 指针交互 ---------------- */
    function localPoint(e) {
      var rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function currentGeometry() {
      var rect = canvas.getBoundingClientRect();
      var w = Math.max(1, Math.round(rect.width || canvas.clientWidth || 240));
      var h = Math.max(1, Math.round(rect.height || canvas.clientHeight || 300));
      return geometry(w, h);
    }

    function onMove(e) {
      var p = localPoint(e);
      if (drag && drag.active) {
        cursor.visible = false;
        hideTip();
        var dx = e.clientX - drag.startX;
        if (Math.abs(dx) > 2) drag.moved = true;
        if (drag.moved && drag.canPan) {
          var off = drag.startOffset - dx / drag.geo.plotW * state.windowSec;
          off = D.clamp(off, 0, Math.max(0, state.duration - state.windowSec));
          if (typeof cb.onPan === 'function') cb.onPan(off);
        }
        return;
      }
      cursor.visible = true;
      cursor.mx = p.x;
      cursor.my = p.y;
      draw();
    }

    function onDown(e) {
      if (e.button !== 0) return;
      var p = localPoint(e);
      var g = currentGeometry();
      if (p.x < g.left || p.x > g.right || p.y < g.top || p.y > g.bottom) return;
      drag = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startOffset: state.offsetSec,
        moved: false,
        canPan: state.windowSec < state.duration - 1e-6,
        geo: g
      };
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 旧浏览器忽略 */ }
      if (drag.canPan && stage) stage.classList.add('is-dragging');
    }

    function onUp(e) {
      if (!drag) return;
      var wasClick = !drag.moved;
      try { canvas.releasePointerCapture(drag.pointerId); } catch (err) { /* ignore */ }
      drag = null;
      if (stage) stage.classList.remove('is-dragging');
      var p = localPoint(e);
      cursor.visible = true;
      cursor.mx = p.x;
      cursor.my = p.y;
      if (wasClick) selectNearest(p);
      draw();
    }

    function onCancel() {
      drag = null;
      if (stage) stage.classList.remove('is-dragging');
      draw();
    }

    function onLeave() {
      if (drag && drag.active) return;
      cursor.visible = false;
      hideTip();
      draw();
    }

    function selectNearest(p) {
      var g = currentGeometry();
      if (p.x < g.left || p.x > g.right || p.y < g.top || p.y > g.bottom) return;
      var t = g.t(p.x);
      var tol = Math.max(0.08, 8 / g.plotW * g.win);
      var beats = state.beats || [];
      var best = -1, bd = tol + 1;
      for (var i = 0; i < beats.length; i++) {
        var d = Math.abs(beats[i].tSec - t);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0 && typeof cb.onSelect === 'function') cb.onSelect(best);
    }

    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('pointerleave', onLeave);

    var resizeObserver = null;
    if (root.ResizeObserver) {
      resizeObserver = new ResizeObserver(function () { draw(); });
      resizeObserver.observe(canvas);
    }
    root.addEventListener('resize', draw);

    draw();

    return {
      update: update,
      redraw: draw
    };
  }

  NS.Waveform = { mount: mount };
})(window);

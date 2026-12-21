/* ------------------------------------------------------------------
 * dom.js — 无框架 DOM 小工具与 Canvas 适配
 *
 * 只提供四件事：建节点、清节点、格式化数字、按 devicePixelRatio 重置画布。
 * 不引入任何模板字符串注入，病例标题等文本一律走 textContent。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'dataset') {
          for (var d in v) {
            if (Object.prototype.hasOwnProperty.call(v, d)) node.dataset[d] = v[d];
          }
        } else if (k === 'style' && typeof v === 'object') {
          for (var s in v) {
            if (Object.prototype.hasOwnProperty.call(v, s)) node.style[s] = v[s];
          }
        } else if (k.slice(0, 2) === 'on' && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (v === true) {
          node.setAttribute(k, '');
        } else {
          node.setAttribute(k, v);
        }
      }
    }
    if (children !== null && children !== undefined) {
      var arr = Array.isArray(children) ? children : [children];
      for (var i = 0; i < arr.length; i++) {
        var c = arr[i];
        if (c === null || c === undefined || c === false) continue;
        node.appendChild(typeof c === 'string' || typeof c === 'number'
          ? document.createTextNode(String(c)) : c);
      }
    }
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function frag(children) {
    var f = document.createDocumentFragment();
    var arr = children || [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] !== null && arr[i] !== undefined) f.appendChild(arr[i]);
    }
    return f;
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function fixed(v, digits) {
    if (!isNum(v)) return '—';
    return Number(v).toFixed(digits === undefined ? 1 : digits);
  }

  function int(v) {
    if (!isNum(v)) return '—';
    return String(Math.round(v));
  }

  function signed(v, digits) {
    if (!isNum(v)) return '—';
    var d = digits === undefined ? 2 : digits;
    var s = Math.abs(Number(v)).toFixed(d);
    if (Math.abs(v) < Math.pow(10, -d) / 2) return '0.' + new Array(d + 1).join('0');
    return (v < 0 ? '−' : '+') + s;
  }

  function pad2(n) {
    n = Number(n) || 0;
    return n < 10 ? '0' + n : String(n);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  var paletteCache = null;
  function palette() {
    if (paletteCache) return paletteCache;
    var cs = getComputedStyle(document.documentElement);
    function v(name) { return (cs.getPropertyValue(name) || '').trim(); }
    paletteCache = {
      paper: v('--paper') || '#f6f3ec',
      paper2: v('--paper-2') || '#fbf8f2',
      paper3: v('--paper-3') || '#efebe1',
      ink: v('--ink') || '#1b1a17',
      ink2: v('--ink-2') || '#45433c',
      ink3: v('--ink-3') || '#5f5c53',
      ink4: v('--ink-4') || '#6b685f',
      line: v('--line') || '#e3ddd0',
      line2: v('--line-2') || '#d2cbbb',
      accent: v('--accent') || '#ab5330',
      accent2: v('--accent-2') || '#c1663f',
      accentSoft: v('--accent-soft') || '#f3e4db',
      ok: v('--ok') || '#2e6a56',
      warn: v('--warn') || '#a9761f',
      bad: v('--bad') || '#a33a2e',
      info: v('--info') || '#3a5c7a'
    };
    return paletteCache;
  }

  function hexRgb(hex) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
    if (h.length !== 6 || /[^0-9a-f]/i.test(h)) return [27, 26, 23];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function rgba(hex, a) {
    var c = hexRgb(hex);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }

  function font(size, mono) {
    if (mono === false) {
      return size + 'px "Inter", -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
    }
    return size + 'px "Cascadia Mono", "JetBrains Mono", Consolas, "SFMono-Regular", monospace';
  }

  /* 按 CSS 尺寸乘以 devicePixelRatio 重置后备缓冲区；返回值中的 w/h 为 CSS 像素。 */
  function fitCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width || canvas.clientWidth || 240));
    var h = Math.max(1, Math.round(rect.height || canvas.clientHeight || 140));
    var dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    var pw = Math.round(w * dpr);
    var ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h, dpr: dpr };
  }

  /* 1 设备像素的发丝线；用于网格与坐标轴。 */
  function crispLine(ctx, x1, y1, x2, y2, color, dpr) {
    var s = 1 / (dpr || 1);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = s;
    if (x1 === x2) {
      var x = (Math.round(x1 * dpr) + 0.5) / dpr;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
    } else {
      var y = (Math.round(y1 * dpr) + 0.5) / dpr;
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/markdown') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1200);
  }

  NS.dom = {
    el: el,
    clear: clear,
    frag: frag,
    fixed: fixed,
    int: int,
    signed: signed,
    pad2: pad2,
    clamp: clamp,
    palette: palette,
    rgba: rgba,
    font: font,
    fitCanvas: fitCanvas,
    crispLine: crispLine,
    download: download
  };
})(window);

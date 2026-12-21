/* ------------------------------------------------------------------
 * model.js — 浏览器端推理（纯前向，不依赖任何库）
 *
 * 依赖 model/weights.js 提供的 CardioCore.MODEL（可由 weights.json 替换）。
 * 前向公式与训练侧一致：z = (x − mean) / scale，逐层 out[j] = Σ_i W[j][i]·in[i] + b[j]。
 * 最后一层接 softmax；中间层按 weights.js 里声明的 act 执行。
 *
 * explain() 用单特征替换敏感度：把第 i 个特征替换成训练集均值后重跑前向，
 * 以原判定类别的 logit 变化量 Δlogit 作为该特征对当前判定的贡献。
 * 不用概率差是因为本模型在原数据上高度自信，softmax 接近饱和：多数替换的
 * |Δp| 极小，少数记录会骤降，分布两极化，Δp 无法在特征之间稳定排序。
 *
 * 全部训练数据由模拟器生成，这里的输出不构成任何临床结论。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CardioCore = root.CardioCore || {};

  var FALLBACK_LABELS = {
    NSR: '窦性心律', STACHY: '窦性心动过速', SBRADY: '窦性心动过缓',
    PAC: '房性早搏', PVC: '室性早搏', AF: '心房颤动'
  };

  /* 解析并校验 MODEL；维度自洽才算就绪。校验后转成 Float64Array 加速前向。 */
  var cache = { src: null, cfg: null };

  function numArray(a, len) {
    if (!Array.isArray(a) || a.length !== len) return null;
    var out = new Float64Array(len);
    for (var i = 0; i < len; i++) {
      var v = a[i];
      if (typeof v !== 'number' || !isFinite(v)) return null;
      out[i] = v;
    }
    return out;
  }

  function resolve() {
    var M = NS.MODEL;
    if (!M || typeof M !== 'object') return null;
    if (cache.src === M) return cache.cfg;

    var cfg = null;
    var classes = M.classes;
    var features = M.features;
    var layersIn = M.layers;
    if (Array.isArray(classes) && Array.isArray(features) && Array.isArray(layersIn) &&
        classes.length > 1 && features.length > 0 && layersIn.length > 0) {
      var d = features.length;
      var mean = numArray(M.mean, d);
      var scale = numArray(M.scale, d);
      if (mean && scale) {
        var okScale = true;
        for (var s = 0; s < d; s++) if (!(scale[s] > 0)) { okScale = false; break; }
        if (okScale) {
          var layers = [];
          var prev = d, ok = true;
          for (var li = 0; li < layersIn.length && ok; li++) {
            var L = layersIn[li];
            if (!L || !Array.isArray(L.W) || !Array.isArray(L.b)) { ok = false; break; }
            var nOut = L.W.length;
            if (!nOut || nOut !== L.b.length || L.W.length !== nOut) { ok = false; break; }
            var b = numArray(L.b, nOut);
            if (!b) { ok = false; break; }
            var W = new Array(nOut);
            for (var j = 0; j < nOut; j++) {
              var row = numArray(L.W[j], prev);
              if (!row) { ok = false; break; }
              W[j] = row;
            }
            if (!ok) break;
            var act = L.act || 'relu';
            if (act !== 'relu' && act !== 'softmax' && act !== 'linear') { ok = false; break; }
            layers.push({ W: W, b: b, act: act });
            prev = nOut;
          }
          if (ok && prev === classes.length) {
            cfg = {
              classes: classes.slice(),
              features: features.slice(),
              mean: mean,
              scale: scale,
              layers: layers,
              inDim: d,
              outDim: prev
            };
          }
        }
      }
    }
    cache.src = M;
    cache.cfg = cfg;
    return cfg;
  }

  function labelOf(id) {
    var map = NS.CLASS_MAP;
    if (map && map[id] && map[id].label) return map[id].label;
    return FALLBACK_LABELS[id] || id;
  }

  function softmax(z) {
    var i, n = z.length, mx = -Infinity;
    for (i = 0; i < n; i++) if (z[i] > mx) mx = z[i];
    var sum = 0, out = new Array(n);
    for (i = 0; i < n; i++) { out[i] = Math.exp(z[i] - mx); sum += out[i]; }
    for (i = 0; i < n; i++) out[i] /= sum;
    return out;
  }

  function checkVector(v) {
    var d = resolve().inDim;
    if (!v || typeof v.length !== 'number' || v.length !== d) {
      throw new TypeError('Model.predict: 需要长度 ' + d + ' 的特征向量');
    }
    for (var i = 0; i < d; i++) {
      if (typeof v[i] !== 'number' || !isFinite(v[i])) {
        throw new TypeError('Model.predict: 第 ' + i + ' 个特征不是有限数值');
      }
    }
  }

  /* 标准化 + 前向，返回原始 logits 与概率 */
  function forward(vec, cfg) {
    var d = cfg.inDim, i, j, k, z;
    var h = new Float64Array(d);
    for (i = 0; i < d; i++) h[i] = (vec[i] - cfg.mean[i]) / cfg.scale[i];
    for (var li = 0; li < cfg.layers.length; li++) {
      var L = cfg.layers[li], nOut = L.b.length;
      z = new Float64Array(nOut);
      for (j = 0; j < nOut; j++) {
        var w = L.W[j], acc = L.b[j];
        for (i = 0; i < h.length; i++) acc += w[i] * h[i];
        z[j] = acc;
      }
      if (li === cfg.layers.length - 1) {
        h = cfg.outDim > 1 ? softmax(z) : [1];
      } else if (L.act === 'relu') {
        h = new Float64Array(nOut);
        for (j = 0; j < nOut; j++) h[j] = z[j] > 0 ? z[j] : 0;
      } else {
        h = z;
      }
    }
    return h;
  }

  /* 只返回最后一层的原始 logits（未过 softmax），供单特征替换敏感度使用 */
  function forwardLogits(vec, cfg) {
    var d = cfg.inDim, i, j;
    var h = new Float64Array(d);
    for (i = 0; i < d; i++) h[i] = (vec[i] - cfg.mean[i]) / cfg.scale[i];
    var z = null;
    for (var li = 0; li < cfg.layers.length; li++) {
      var L = cfg.layers[li], nOut = L.b.length;
      z = new Float64Array(nOut);
      for (j = 0; j < nOut; j++) {
        var w = L.W[j], acc = L.b[j];
        for (i = 0; i < h.length; i++) acc += w[i] * h[i];
        z[j] = acc;
      }
      if (li === cfg.layers.length - 1) break;
      if (L.act === 'relu') {
        h = new Float64Array(nOut);
        for (j = 0; j < nOut; j++) h[j] = z[j] > 0 ? z[j] : 0;
      } else {
        h = z;
      }
    }
    return z;
  }

  var Model = {
    predict: function (vector21) {
      var cfg = resolve();
      if (!cfg) throw new Error('CardioCore.Model: 模型未就绪（MODEL 缺失或维度不自洽）');
      checkVector(vector21);
      var p = forward(vector21, cfg);
      var list = [];
      for (var i = 0; i < cfg.outDim; i++) {
        list.push({ id: cfg.classes[i], label: labelOf(cfg.classes[i]), p: p[i] });
      }
      list.sort(function (a, b) { return b.p - a.p; });
      return {
        probs: list,
        top: { id: list[0].id, label: list[0].label, p: list[0].p },
        margin: list[0].p - list[1].p
      };
    },

    /**
     * 单特征替换敏感度解释（在 logit 空间度量）
     *
     * 本模型在模拟数据上高度自信，softmax 接近饱和：多数单特征替换造成的
     * |Δp| 极小，少数记录会骤降，概率差呈两极化分布，特征之间无法稳定排序。
     * logit 是 softmax 之前的线性输出，不受饱和影响，替换前后的差值可以
     * 直接反映"该特征值对当前判定的贡献有多大、方向如何"。
     *
     * @param {number[]} vector21
     * @param {object} [opts] { top: 只返回前 k 项（默认全部） }
     * @returns {Array<{name,label,delta,value,space}>} 按 |delta| 降序，
     *          delta 为目标类别 logit 的变化量，正值表示该特征支持当前判定
     */
    explain: function (vector21, opts) {
      var cfg = resolve();
      if (!cfg) throw new Error('CardioCore.Model: 模型未就绪（MODEL 缺失或维度自洽）');
      checkVector(vector21);
      var z0 = forwardLogits(vector21, cfg);
      var targetIdx = 0;
      for (var t = 1; t < z0.length; t++) if (z0[t] > z0[targetIdx]) targetIdx = t;
      var out = [];
      for (var i = 0; i < cfg.inDim; i++) {
        var probe = Array.prototype.slice.call(vector21);
        probe[i] = cfg.mean[i];
        var zi = forwardLogits(probe, cfg);
        out.push({
          name: cfg.features[i],
          label: (NS.Features && NS.Features.LABELS && NS.Features.LABELS[cfg.features[i]]) ||
                 cfg.features[i],
          delta: z0[targetIdx] - zi[targetIdx],
          value: vector21[i],
          space: 'logit'
        });
      }
      out.sort(function (a, b) { return Math.abs(b.delta) - Math.abs(a.delta); });
      if (opts && opts.top > 0) return out.slice(0, opts.top);
      return out;
    }
  };

  Object.defineProperty(Model, 'ready', {
    enumerable: true,
    get: function () { return resolve() !== null; }
  });
  Object.defineProperty(Model, 'classes', {
    enumerable: true,
    get: function () { var cfg = resolve(); return cfg ? cfg.classes.slice() : []; }
  });

  NS.Model = Model;
})(typeof globalThis !== 'undefined' ? globalThis : this);

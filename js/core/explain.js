/* ------------------------------------------------------------------
 * explain.js — 把模型预测、规则判读与单特征替换敏感度整理成界面可直接消费的结构
 *
 * 这一层不训练、不推理，只做四件事：
 *   1. 探测 CardioCore.Model 是否可用，不可用时给出明确的降级状态；
 *   2. 把 21 项 explain 结果与特征值、单位、中文标签对齐，取 |Δp| 前 6；
 *   3. 补齐 6 个类别的概率行，避免因为权重文件缺类导致表格塌陷；
 *   4. 给出模型层 / 规则层是否一致的判断，供检查器显示冲突提示。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var Core = root.CardioCore || {};

  /* 检查器只有 94px 宽的标签列，这里把长名压到能读的最短形式。 */
  var SHORT = {
    hr_bpm: '心率',
    rr_cv: 'RR 变异系数',
    rmssd: 'RMSSD',
    pnn50: 'pNN50',
    rr_range: 'RR 极差',
    rmssd_sdnn: 'RMSSD/SDNN',
    rr_entropy: 'RR 熵',
    hrv_tri: '三角指数',
    prec_ratio: '提前搏动占比',
    pause_ratio: '长间歇占比',
    rr_ac1: 'RR 自相关',
    qrs_width: 'QRS 宽度',
    qrs_width_max: 'QRS 最大宽度',
    qrs_width_cv: 'QRS 宽度变异',
    beat_corr: '形态相关',
    p_present: 'P 波检出率',
    pr_jitter: 'PR 间期抖动',
    p_amp: 'P 波幅度',
    t_amp: 'T 波幅度',
    qrs_amp: 'QRS 幅度',
    wide_ratio: '宽 QRS 占比'
  };

  function featuresApi() {
    return (Core && Core.Features) || null;
  }

  function shortLabel(name) {
    if (SHORT[name]) return SHORT[name];
    var F = featuresApi();
    return (F && F.LABELS && F.LABELS[name]) || name || '—';
  }

  function featureValue(vector, name) {
    var F = featuresApi();
    if (!F || !vector || !F.NAMES) return null;
    var i = F.NAMES.indexOf(name);
    if (i < 0 || i >= vector.length) return null;
    var v = vector[i];
    return (typeof v === 'number' && isFinite(v)) ? v : null;
  }

  function classObject(id) {
    var map = (Core && Core.CLASS_MAP) || {};
    return map[id] || null;
  }

  function number(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function normalizeProbs(prediction) {
    var list = (prediction && Array.isArray(prediction.probs)) ? prediction.probs : [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var p = list[i] || {};
      var id = p.id;
      if (!id || seen[id]) continue;
      seen[id] = true;
      var cls = classObject(id) || {};
      out.push({
        id: id,
        label: cls.label || p.label || id,
        short: cls.short || id,
        tone: cls.tone || 'neutral',
        p: number(p.p),
        missing: false
      });
    }
    var classes = (Core && Core.CLASSES) || [];
    for (var k = 0; k < classes.length; k++) {
      if (seen[classes[k].id]) continue;
      out.push({
        id: classes[k].id,
        label: classes[k].label,
        short: classes[k].short,
        tone: classes[k].tone,
        p: 0,
        missing: true
      });
    }
    return out;
  }

  /**
   * @param {number[]} vector 21 维特征
   * @param {{id:string,reasons:string[]}} rule ruleLabel 的返回值
   * @returns {object} 供 inspector 使用的完整判读上下文
   */
  function build(vector, rule) {
    var F = featuresApi();
    var labels = (F && F.LABELS) || {};
    var units = (F && F.UNITS) || {};
    var modelApi = Core && Core.Model;
    var modelLoaded = !!(modelApi && modelApi.ready === true);
    var canPredict = !!(modelLoaded && typeof modelApi.predict === 'function');

    var prediction = null;
    var explainRaw = [];
    var missing = null;
    var inferError = null;

    if (!modelLoaded) {
      missing = '模型权重未加载，当前仅显示规则判读';
    } else if (!canPredict) {
      missing = '模型接口不可用，当前仅显示规则判读';
    } else {
      try {
        prediction = modelApi.predict(vector);
      } catch (e) {
        inferError = e && e.message ? e.message : String(e);
        missing = '模型推理失败：' + inferError;
      }
      try {
        var ex = modelApi.explain(vector);
        if (Array.isArray(ex)) explainRaw = ex;
      } catch (e2) {
        if (!missing) missing = '单特征替换敏感度计算失败：' + (e2 && e2.message ? e2.message : String(e2));
      }
    }

    var probs = normalizeProbs(prediction);
    var rawTop = prediction && prediction.top ? prediction.top : (prediction ? probs[0] : null);
    var modelTop = null;
    if (prediction && rawTop && rawTop.id) {
      var topCls = classObject(rawTop.id) || {};
      modelTop = {
        id: rawTop.id,
        label: topCls.label || rawTop.label || rawTop.id,
        short: topCls.short || rawTop.id,
        tone: topCls.tone || 'neutral',
        p: number(rawTop.p)
      };
      /* 若 top 与 probs 首项不一致，以 probs 中的概率为准。 */
      for (var pi = 0; pi < probs.length; pi++) {
        if (probs[pi].id === modelTop.id) {
          modelTop.p = probs[pi].p;
          break;
        }
      }
    }

    var ruleClass = classObject(rule && rule.id) || {};
    var ruleInfo = {
      id: (rule && rule.id) || 'NSR',
      label: ruleClass.label || (rule && rule.id) || '—',
      short: ruleClass.short || (rule && rule.id) || '—',
      tone: ruleClass.tone || 'neutral',
      reasons: (rule && Array.isArray(rule.reasons)) ? rule.reasons.slice(0, 3) : []
    };

    var items = [];
    for (var i = 0; i < explainRaw.length; i++) {
      var it = explainRaw[i] || {};
      var name = it.name || '';
      if (!name) continue;
      var delta = Number(it.delta);
      if (!isFinite(delta)) delta = 0;
      var value = featureValue(vector, name);
      items.push({
        name: name,
        label: labels[name] || it.label || name,
        short: shortLabel(name),
        unit: units[name] || '',
        value: value,
        delta: delta
      });
    }
    items.sort(function (a, b) { return Math.abs(b.delta) - Math.abs(a.delta); });

    var maxAbs = 0;
    for (var m = 0; m < items.length; m++) {
      if (Math.abs(items[m].delta) > maxAbs) maxAbs = Math.abs(items[m].delta);
    }

    var agree = !!(modelTop && modelTop.id === ruleInfo.id);
    var final = modelTop ? {
      id: modelTop.id, label: modelTop.label, short: modelTop.short,
      p: modelTop.p, source: 'model'
    } : {
      id: ruleInfo.id, label: ruleInfo.label, short: ruleInfo.short,
      p: null, source: 'rule'
    };

    return {
      ready: !!(prediction && modelTop),
      modelLoaded: modelLoaded,
      missing: missing,
      error: inferError,
      prediction: prediction,
      probs: probs,
      modelTop: modelTop,
      top: final,
      rule: ruleInfo,
      agree: agree,
      mismatch: !!(modelTop && !agree),
      items: items,
      top6: items.slice(0, 6),
      maxAbs: maxAbs,
      mode: modelTop ? '模型 · MLP' : '规则降级'
    };
  }

  NS.Explain = {
    build: build,
    shortLabel: shortLabel,
    featureValue: featureValue,
    SHORT_LABELS: SHORT
  };
})(window);

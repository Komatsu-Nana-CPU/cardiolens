/* ------------------------------------------------------------------
 * inspector.js — 右侧检查器的四个区块
 *   判读结论 / 模型输出概率分布 / 关键特征 / 单特征替换敏感度
 * 所有数值都来自当前分析结果；模型未加载时明确降级，不伪造概率。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var D = NS.dom;

  var KPI = [
    { label: '心率', name: 'hr_bpm', unit: 'bpm', digits: 0 },
    { label: 'RR 变异系数', name: 'rr_cv', unit: '%', digits: 1 },
    { label: 'P 波检出率', name: 'p_present', unit: '%', digits: 0 },
    { label: 'QRS 中位宽度', name: 'qrs_width', unit: 'ms', digits: 0 },
    { label: '宽 QRS 占比', name: 'wide_ratio', unit: '%', digits: 0 },
    { label: 'PR 间期抖动', name: 'pr_jitter', unit: 'ms', digits: 0 }
  ];

  function mount(container) {
    function render(ctx) {
      D.clear(container);
      if (!ctx || !ctx.analysis || !ctx.analysis.features) {
        container.appendChild(D.el('p', { class: 'notice' }, '尚无分析结果。'));
        return;
      }
      var a = ctx.analysis;
      var f = a.features;
      var d = f.detail;
      var ex = ctx.explain;
      var focus = typeof ctx.focusIndex === 'number' ? ctx.focusIndex : -1;

      container.appendChild(conclusion(ex, d, focus));
      container.appendChild(probability(ex));
      container.appendChild(features(ex, f.vector, d));
      container.appendChild(sensitivity(ex));
      container.appendChild(D.el('div', { class: 'insp-foot' }, [
        D.el('div', null, '规则阈值：HR 60 / 100 bpm，QRS 120 ms。'),
        D.el('div', null, '判读结果仅用于课程演示，不构成医学建议。')
      ]));
    }

    return { render: render };
  }

  /* ---------------- 1. 判读结论 ---------------- */
  function conclusion(ex, detail, focus) {
    var final = ex.top || { label: '—', short: '—' };
    var hasModel = !!(ex.modelTop);
    var p = hasModel ? ex.modelTop.p : null;

    var metaText = hasModel
      ? '模型输出置信度 ' + p.toFixed(2) + ' · 模型层 / 规则层 / 集成'
      : '模型输出置信度 — · 规则层（模型未加载）';

    var meter = D.el('div', {
      class: 'conf-meter',
      role: 'img',
      'aria-label': hasModel ? ('模型输出置信度 ' + Math.round(p * 100) + '%') : '置信度不可用'
    });
    for (var i = 0; i < 6; i++) {
      var frac = hasModel ? D.clamp(p * 6 - i, 0, 1) : 0;
      meter.appendChild(D.el('i', null,
        D.el('b', { style: { width: (frac * 100).toFixed(1) + '%' } })));
    }

    var consistency = !hasModel ? '规则降级' : (ex.agree ? '一致' : '分歧');
    var consistencyClass = !hasModel ? '' : (ex.agree ? 'is-ok' : 'is-warn');

    var prov = D.el('div', { class: 'prov' }, [
      provItem('模型层', hasModel ? p.toFixed(2) : '—', ''),
      provItem('规则层', ex.rule.short || ex.rule.id, ''),
      provItem('集成', consistency, consistencyClass)
    ]);

    var head = D.el('div', { class: 'concl-head' }, [
      D.el('h2', { class: 'concl-class' }, final.label || '—'),
      D.el('span', { class: 'concl-tag' }, final.short || '—')
    ]);

    return D.el('section', { class: 'insp-section', 'aria-label': '判读结论' }, [
      D.el('div', { class: 'hr-label' }, '判读结论'),
      head,
      D.el('div', { class: 'concl-meta' }, metaText),
      meter,
      prov,
      beatFocus(detail, focus)
    ]);
  }

  function provItem(k, v, cls) {
    return D.el('div', { class: 'prov__item' }, [
      D.el('span', { class: 'prov__k' }, k),
      D.el('span', { class: 'prov__v' + (cls ? ' ' + cls : '') }, v)
    ]);
  }

  function beatFocus(detail, focus) {
    var beats = (detail && detail.beats) || [];
    var b = beats[focus];
    if (!b) {
      var msg = beats.length ? '点击波形 R 峰或逐搏表，查看该搏形态。' : '未检出可评估的 R 峰。';
      return D.el('div', { class: 'beat-focus is-idle' }, msg);
    }
    var verdict = b.wide ? '宽 QRS' : (b.premature ? '提前' : '正常');
    var badge = b.wide ? 'badge--bad' : (b.premature ? 'badge--warn' : 'badge--neutral');
    var parts = [
      D.el('span', { class: 'beat-focus__idx' }, '#' + D.pad2(focus + 1)),
      D.el('span', null, 't=' + D.fixed(b.tSec, 2) + ' s'),
      D.el('span', null, 'RR ' + (focus === 0 ? '—' : D.fixed(b.rrSec, 3) + ' s')),
      D.el('span', null, 'QRS ' + D.fixed(b.widthMs, 0) + ' ms'),
      D.el('span', null, 'P ' + (b.pOk ? '有' : '无')),
      D.el('span', { class: 'badge ' + badge }, verdict)
    ];
    return D.el('div', { class: 'beat-focus' }, parts);
  }

  /* ---------------- 2. 概率分布 ---------------- */
  function probability(ex) {
    var children = [D.el('div', { class: 'hr-label' }, '概率分布（模型输出）')];

    if (ex.missing) {
      children.push(D.el('div', { class: 'notice' }, ex.missing));
    }

    var list = D.el('div', { class: 'prob-list' });
    var probs = ex.probs || [];
    for (var i = 0; i < probs.length; i++) {
      var row = probs[i];
      var isTop = !!(ex.ready && ex.modelTop && row.id === ex.modelTop.id);
      var isRule = !ex.modelTop && row.id === ex.rule.id;
      var pct = ex.ready ? (row.p * 100) : null;
      var name = D.el('span', { class: 'prob-row__name' }, [
        D.el('span', null, row.label),
        D.el('span', { class: 'prob-row__short' }, row.short)
      ]);
      var track = D.el('span', { class: 'prob-track' },
        D.el('i', { style: { width: pct == null ? '0%' : D.clamp(pct, 0, 100).toFixed(1) + '%' } }));
      /* 概率接近 0 时统一显示为 <0.1%，避免一排 0.0% 看起来像没算出来 */
      var valTxt;
      if (pct == null) valTxt = '—';
      else if (pct > 0 && pct < 0.1) valTxt = '<0.1%';
      else valTxt = pct.toFixed(1) + '%';
      var val = D.el('span', { class: 'prob-row__val' }, valTxt);
      var rowNode = D.el('div', {
        class: 'prob-row' + (isTop ? ' is-top' : '') + (isRule ? ' is-rule' : ''),
        title: row.label + ' · ' + (pct == null ? '概率不可用' : pct.toFixed(1) + '%')
      }, [name, track, val]);
      list.appendChild(rowNode);
    }
    children.push(list);

    var ruleBadge;
    var note;
    if (!ex.modelTop) {
      ruleBadge = D.el('span', { class: 'badge badge--neutral' },
        '规则层 · ' + ex.rule.label);
      note = '当前结论来自规则层（模型未加载）。';
      children.push(D.el('div', { class: 'rule-line' }, [
        ruleBadge,
        D.el('div', { class: 'rule-line__note' }, note)
      ]));
    } else if (ex.mismatch) {
      ruleBadge = D.el('span', { class: 'badge badge--warn' },
        '规则层 · ' + ex.rule.label);
      note = '规则层判读为 ' + ex.rule.label + '，与模型不一致';
      children.push(D.el('div', { class: 'rule-line is-mismatch' }, [
        ruleBadge,
        D.el('div', { class: 'rule-line__note' }, note)
      ]));
    } else {
      ruleBadge = D.el('span', { class: 'badge badge--ok' },
        '规则层 · ' + ex.rule.label);
      children.push(D.el('div', { class: 'rule-line' }, [
        ruleBadge,
        D.el('div', { class: 'rule-line__note' }, '与模型结论一致。')
      ]));
    }

    return D.el('section', { class: 'insp-section', 'aria-label': '概率分布' }, children);
  }

  /* ---------------- 3. 关键特征 ---------------- */
  function features(ex, vector, detail) {
    var hasBeats = !!(detail && detail.beats && detail.beats.length);
    var pPresent = CLApp.Explain.featureValue(vector, 'p_present');
    var grid = D.el('div', { class: 'kpi-grid kpi-grid--2' });

    for (var i = 0; i < KPI.length; i++) {
      var cfg = KPI[i];
      var value = CLApp.Explain.featureValue(vector, cfg.name);
      var unavailable = !hasBeats || (cfg.name === 'pr_jitter' && (pPresent == null || pPresent < 1));
      var text = unavailable ? '—' : D.fixed(value, cfg.digits);
      var valueNode = D.el('div', {
        class: 'kpi__value' + (unavailable ? ' is-na' : ''),
        title: unavailable ? '当前记录无法估计该指标' : (cfg.label + ' ' + text + ' ' + cfg.unit)
      }, [
        D.el('span', null, text),
        D.el('span', { class: 'kpi__unit' }, cfg.unit)
      ]);
      grid.appendChild(D.el('div', { class: 'kpi' }, [
        D.el('span', { class: 'kpi__label' }, cfg.label),
        valueNode
      ]));
    }

    return D.el('section', { class: 'insp-section', 'aria-label': '关键特征' }, [
      D.el('div', { class: 'hr-label' }, '关键特征'),
      grid
    ]);
  }

  /* ---------------- 4. 单特征替换敏感度 ---------------- */
  function sensitivity(ex) {
    var children = [D.el('div', { class: 'hr-label' }, '单特征替换敏感度')];
    var items = ex.top6 || [];

    if (items.length) {
      children.push(D.el('div', { class: 'insp-block-note' }, [
        D.el('span', null, 'top-6 · Δlogit'),
        D.el('span', null, '模型输出类别')
      ]));
      var list = D.el('div', { class: 'sens-list' });
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var frac = ex.maxAbs > 1e-12 ? Math.abs(it.delta) / ex.maxAbs * 46 : 0;
        var left = it.delta >= 0 ? 50 : 50 - frac;
        var bar = D.el('i', {
          class: it.delta < 0 ? 'is-neg' : '',
          style: { left: left.toFixed(1) + '%', width: Math.max(0.8, frac).toFixed(1) + '%' }
        });
        var valTxt = 'Δlogit ' + D.signed(it.delta, 2);
        list.appendChild(D.el('div', {
          class: 'sens-row',
          title: it.label + ' = ' + (it.value == null ? '—' : D.fixed(it.value, 2) + ' ' + it.unit) +
            ' · ' + valTxt
        }, [
          D.el('span', { class: 'sens-name' }, it.short),
          D.el('span', { class: 'sens-track' }, bar),
          D.el('span', { class: 'sens-delta' }, D.signed(it.delta, 3))
        ]));
      }
      children.push(list);
    } else if (!ex.modelTop) {
      children.push(D.el('div', { class: 'notice' }, '模型权重未加载，单特征替换敏感度不可用。'));
    } else {
      children.push(D.el('div', { class: 'notice' }, ex.missing || '单特征替换敏感度不可用。'));
    }

    children.push(D.el('p', { class: 'sens-note' },
      '把该特征替换为训练集均值后，模型输出当前类别 logit 的变化量；正值表示支持当前判定。'));

    children.push(D.el('div', { class: 'reasons-head' }, '规则层依据'));
    var reasons = (ex.rule.reasons && ex.rule.reasons.length) ? ex.rule.reasons : ['规则层未返回依据。'];
    var ol = D.el('ol', { class: 'reasons' });
    for (var r = 0; r < reasons.length; r++) {
      ol.appendChild(D.el('li', null, reasons[r]));
    }
    children.push(ol);

    return D.el('section', { class: 'insp-section', 'aria-label': '单特征替换敏感度' }, children);
  }

  NS.Inspector = { mount: mount };
})(window);

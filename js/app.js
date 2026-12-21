/* ------------------------------------------------------------------
 * app.js — 启动、状态、分析流水线、事件编排与报告导出
 *
 * 一次分析 = simulate → detectRPeaks → Features.extract → ruleLabel
 *            → Model.predict / explain（可选）→ 界面渲染
 * 所有计算同步完成；切换病例与重新分析走 40ms 防抖，避免连续点击时排队。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var C = root.CardioCore;
  var D = NS.dom;

  var state = {
    cases: [],
    currentId: null,
    analysis: null,
    explain: null,
    view: { windowSec: 10, offsetSec: 0 },
    showR: true,
    showCalipers: false,
    focusIndex: -1,
    hoverIndex: -1,
    generated: 0,
    pending: 0
  };

  var UI = {};
  var analysisTimer = null;
  var toastTimer = null;
  var booted = false;

  /* ---------------- 启动 ---------------- */
  function boot() {
    if (booted) return;
    booted = true;
    cacheDom();
    if (!C || !C.simulate || !C.Features || !C.detectRPeaks) {
      fatal('核心脚本未加载', '未能找到 CardioCore。请确认 js/core/ 下的脚本与 index.html 位于同一目录。');
      return;
    }
    buildCases();
    mountComponents();
    bindEvents();
    updateCaseOptions();
    renderCaseList();
    selectCase(state.cases[0].id, true);
  }

  function cacheDom() {
    var ids = [
      'caseSelect', 'caseCount', 'recordDuration', 'timing', 'exportBtn', 'aboutBtn',
      'leftList', 'stage', 'stageEmpty', 'legendR', 'waveCanvas', 'waveTip',
      'viewRange', 'panHint', 'zoomOut', 'zoomIn', 'reanalyzeBtn', 'mainScroll',
      'recordSource', 'recordTitle', 'recordId', 'recordNote',
      'statPeaks', 'statHR', 'beatTable', 'tableMeta', 'beatFoot',
      'rrChart', 'histChart', 'poincareChart', 'rrMeta', 'histMeta', 'poincareMeta',
      'hrvSdnn', 'hrvRmssd', 'hrvPnn50', 'hrvTri', 'hrvEntropy', 'hrvHr',
      'inspector', 'inspectorMode', 'aboutDialog', 'aboutClose', 'toast'
    ];
    for (var i = 0; i < ids.length; i++) UI[ids[i]] = document.getElementById(ids[i]);
    UI.zoomButtons = Array.prototype.slice.call(document.querySelectorAll('[data-window]'));
    UI.toggleButtons = Array.prototype.slice.call(document.querySelectorAll('[data-toggle]'));
  }

  function buildCases() {
    var presets = C.PRESETS || [];
    state.cases = [];
    for (var i = 0; i < presets.length; i++) {
      var c = presets[i];
      state.cases.push({
        id: c.id,
        kind: c.kind,
        title: c.title,
        hr: c.hr,
        hrv: c.hrv,
        noise: c.noise,
        wander: c.wander,
        seed: c.seed,
        note: c.note,
        lineNoise: c.lineNoise || 0,
        ectopicEvery: c.ectopicEvery || 4,
        duration: 10,
        source: 'preset'
      });
    }
  }

  function mountComponents() {
    UI.left = NS.LeftList.mount(UI.leftList, {
      onSelect: function (id) { selectCase(id, false); },
      onGenerate: generateCase
    });
    UI.wave = NS.Waveform.mount(UI.waveCanvas, {
      onSelect: function (i) { selectBeat(i); },
      onPan: function (off) { onPan(off); }
    });
    UI.table = NS.BeatTable.mount(UI.beatTable, {
      onSelect: function (i) { selectBeat(i); },
      onHover: function (i) { setHover(i); }
    });
    UI.charts = NS.MiniCharts.mount({
      rr: UI.rrChart,
      hist: UI.histChart,
      poincare: UI.poincareChart
    });
    UI.inspector = NS.Inspector.mount(UI.inspector);
  }

  function bindEvents() {
    UI.caseSelect.addEventListener('change', function () {
      selectCase(UI.caseSelect.value, false);
    });
    UI.exportBtn.addEventListener('click', exportReport);

    UI.aboutBtn.addEventListener('click', function () {
      if (UI.aboutDialog && typeof UI.aboutDialog.showModal === 'function') {
        UI.aboutDialog.showModal();
      } else if (UI.aboutDialog) {
        UI.aboutDialog.setAttribute('open', '');
      }
    });
    UI.aboutClose.addEventListener('click', closeAbout);
    if (UI.aboutDialog) {
      UI.aboutDialog.addEventListener('click', function (e) {
        if (e.target === UI.aboutDialog) closeAbout();
      });
    }

    for (var i = 0; i < UI.toggleButtons.length; i++) {
      UI.toggleButtons[i].addEventListener('click', function (e) {
        var btn = e.currentTarget;
        var key = btn.getAttribute('data-toggle');
        if (key === 'r') state.showR = !state.showR;
        if (key === 'cal') state.showCalipers = !state.showCalipers;
        btn.setAttribute('aria-pressed', btn.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        renderWave();
        updateLegend();
      });
    }

    UI.zoomButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setWindow(Number(btn.getAttribute('data-window')));
      });
    });
    UI.zoomIn.addEventListener('click', function () { stepZoom(1); });
    UI.zoomOut.addEventListener('click', function () { stepZoom(-1); });

    UI.reanalyzeBtn.addEventListener('click', function () {
      if (state.analysis) {
        /* 保留当前检查对象，重跑一次完整流水线 */
        scheduleAnalysis({ resetFocus: false, delay: 0, keepFocus: true });
      }
    });
  }

  function closeAbout() {
    if (!UI.aboutDialog) return;
    if (typeof UI.aboutDialog.close === 'function') UI.aboutDialog.close();
    else UI.aboutDialog.removeAttribute('open');
  }

  /* ---------------- 病例切换与生成 ---------------- */
  function selectCase(id, immediate) {
    var c = findCase(id);
    if (!c) return;
    if (state.currentId === id && state.analysis) {
      UI.caseSelect.value = id;
      return;
    }
    state.currentId = id;
    state.view.windowSec = 10;
    state.view.offsetSec = 0;
    state.focusIndex = -1;
    state.hoverIndex = -1;
    UI.caseSelect.value = id;
    if (UI.mainScroll) UI.mainScroll.scrollTop = 0;
    renderCaseList();
    scheduleAnalysis({ resetFocus: true, delay: immediate ? 0 : 40 });
  }

  function generateCase(opts) {
    if (!opts) return;
    state.generated++;
    var n = state.generated;
    var cls = (C.CLASS_MAP && C.CLASS_MAP[opts.kind]) || { label: opts.kind };
    var seed = (Date.now() + n * 7919) % 2147483647;
    var hr = Math.round(opts.hr);
    /* 与 ecg.js 的默认行为保持一致：默认 72 bpm 时，心动过速/过缓会使用类别典型心率。 */
    if (opts.kind === 'STACHY' && hr === 72) hr = 148;
    if (opts.kind === 'SBRADY' && hr === 72) hr = 45;
    var c = {
      id: 'g-' + D.pad2(n),
      kind: opts.kind,
      title: '生成记录 ' + D.pad2(n),
      hr: hr,
      hrv: 0.035,
      noise: Number(opts.noise),
      wander: 0.05,
      seed: seed,
      note: '自定义参数 · 模拟类型 ' + cls.label + ' · HR ' + hr +
        ' bpm · 噪声 ' + Number(opts.noise).toFixed(3) + ' mV',
      lineNoise: 0,
      ectopicEvery: opts.kind === 'PAC' ? 5 : 4,
      duration: 10,
      source: 'generated'
    };
    state.cases.push(c);
    updateCaseOptions();
    selectCase(c.id, true);
    showToast('已生成 ' + c.title + ' · ' + cls.label);
  }

  function findCase(id) {
    for (var i = 0; i < state.cases.length; i++) {
      if (state.cases[i].id === id) return state.cases[i];
    }
    return null;
  }

  function currentCase() { return findCase(state.currentId); }

  function updateCaseOptions() {
    D.clear(UI.caseSelect);
    var presetGroup = D.el('optgroup', { label: '演示病例' });
    var genGroup = D.el('optgroup', { label: '生成记录' });
    var hasGen = false;
    for (var i = 0; i < state.cases.length; i++) {
      var c = state.cases[i];
      var opt = D.el('option', { value: c.id }, c.title);
      if (c.source === 'generated') { genGroup.appendChild(opt); hasGen = true; }
      else presetGroup.appendChild(opt);
    }
    UI.caseSelect.appendChild(presetGroup);
    if (hasGen) UI.caseSelect.appendChild(genGroup);
    UI.caseSelect.value = state.currentId || '';
    UI.caseCount.textContent = String(state.cases.length);
  }

  function renderCaseList() {
    if (!UI.left) return;
    UI.left.render({ cases: state.cases, currentId: state.currentId });
  }

  /* ---------------- 分析 ---------------- */
  function scheduleAnalysis(opts) {
    if (!state.currentId) return;
    state.pending++;
    var token = state.pending;
    if (analysisTimer) clearTimeout(analysisTimer);
    if (UI.exportBtn) UI.exportBtn.disabled = true;
    var delay = opts && typeof opts.delay === 'number' ? opts.delay : 40;
    var resetFocus = opts ? !!opts.resetFocus : false;
    analysisTimer = setTimeout(function () {
      if (token !== state.pending) return;
      runAnalysis(resetFocus);
    }, delay);
  }

  function buildSimOptions(c) {
    return {
      kind: c.kind,
      duration: c.duration || 10,
      fs: 250,
      hr: c.hr,
      hrv: c.hrv,
      noise: c.noise,
      wander: c.wander,
      lineNoise: c.lineNoise || 0,
      ectopicEvery: c.ectopicEvery || 4,
      seed: c.seed,
      phase: 0.55,
      clean: false
    };
  }

  function runAnalysis(resetFocus) {
    var c = currentCase();
    if (!c) return;
    var t0 = performance.now();
    var sim, det, feat, rule, ex;
    try {
      sim = C.simulate(buildSimOptions(c));
      var t1 = performance.now();
      det = C.detectRPeaks(sim.signal, sim.fs);
      var t2 = performance.now();
      feat = C.Features.extract(sim.signal, sim.fs, det.peaks);
      var t3 = performance.now();
      rule = C.Features.ruleLabel(feat.vector);
      ex = NS.Explain.build(feat.vector, rule);
      var t4 = performance.now();
      state.analysis = {
        sim: sim,
        det: det,
        features: feat,
        rule: rule,
        explain: ex,
        timings: {
          detect: t2 - t1,
          features: t3 - t2,
          infer: t4 - t3,
          total: t4 - t0
        }
      };
      state.explain = ex;
    } catch (err) {
      console.error(err);
      fatal('分析失败', err && err.message ? err.message : String(err));
      return;
    }

    var beats = feat.detail.beats || [];
    if (resetFocus || state.focusIndex < 0 || state.focusIndex >= beats.length) {
      state.focusIndex = pickFocus(feat);
    }
    state.hoverIndex = -1;
    state.view.offsetSec = clampOffset(state.view.offsetSec, sim.duration, state.view.windowSec);
    renderAll();
  }

  function pickFocus(feat) {
    var beats = feat.detail.beats || [];
    for (var i = 0; i < beats.length; i++) {
      if (beats[i].wide || beats[i].premature) return i;
    }
    return beats.length ? 0 : -1;
  }

  function clampOffset(off, duration, win) {
    var max = Math.max(0, duration - win);
    return D.clamp(off, 0, max);
  }

  /* ---------------- 渲染 ---------------- */
  function renderAll() {
    var a = state.analysis;
    if (!a) return;
    var c = currentCase();
    var f = a.features;
    var d = f.detail;
    var ex = a.explain;

    UI.recordTitle.textContent = c.title;
    UI.recordId.textContent = c.id;
    UI.recordNote.textContent = c.note || '参数化生成的 10 秒单导联记录';
    UI.recordSource.textContent = c.source === 'generated' ? '本次生成' : '预设病例';
    UI.recordDuration.textContent = a.sim.duration.toFixed(1) + ' s';
    UI.statPeaks.textContent = String(a.det.peaks.length);
    UI.statHR.textContent = d.hr > 0 ? String(Math.round(d.hr)) : '—';
    document.title = c.title + ' · CardioLens';

    renderTiming(a.timings, !!ex.modelTop);
    renderInspectorMode(ex);

    UI.stageEmpty.hidden = true;
    if (a.det.peaks.length === 0) {
      showStageEmpty('未检出 R 峰。可降低噪声后重新生成记录，或点击「重新分析」。');
    } else if (!d.beats.length) {
      showStageEmpty('R 峰均位于记录边缘，未能提取逐搏形态。');
    }

    UI.table.render({ beats: d.beats, focusIndex: state.focusIndex });
    renderTableMeta(d);
    renderBeatFoot(a);

    UI.charts.render({ rr: d.rr, focusIndex: state.focusIndex });
    renderChartMeta(d);

    renderHrv(d);
    renderWave();
    renderInspector();
    updateLegend();
    updateZoomUi();
    UI.exportBtn.disabled = false;
  }

  function renderTableMeta(d) {
    D.clear(UI.tableMeta);
    if (!d.beats.length) {
      UI.tableMeta.appendChild(D.el('span', null, '无逐搏数据'));
      return;
    }
    UI.tableMeta.appendChild(D.el('span', null, d.beats.length + ' 搏'));
    var wide = d.counts && typeof d.counts.wide === 'number'
      ? d.counts.wide
      : d.beats.filter(function (b) { return b.wide; }).length;
    if (wide) UI.tableMeta.appendChild(D.el('span', null, '宽 QRS ' + wide));
    var prem = d.beats.filter(function (b) { return b.premature; }).length;
    if (prem) UI.tableMeta.appendChild(D.el('span', null, '提前 ' + prem));
  }

  function renderBeatFoot(a) {
    var beats = a.features.detail.beats.length;
    var peaks = a.det.peaks.length;
    if (!beats) {
      UI.beatFoot.textContent = '未检出可评估的 R 峰，逐搏测量不可用。';
      return;
    }
    var note = '悬停行与波形联动；点击行可选中该搏，放大后自动居中。';
    if (peaks !== beats) {
      note = '检出 ' + peaks + ' 个 R 峰，其中 ' + (peaks - beats) +
        ' 个位于记录边缘，仅计入检出、不进入逐搏形态统计。' + note;
    }
    UI.beatFoot.textContent = note;
  }

  function renderChartMeta(d) {
    if (d.rr.length) {
      var mean = C.mean ? C.mean(d.rr) : d.medRR;
      UI.rrMeta.textContent = d.rr.length + ' 个 · μ ' + D.fixed(mean, 2) + ' s';
      UI.histMeta.textContent = '20 箱 · 0.3–1.8 s';
      UI.poincareMeta.textContent = Math.max(0, d.rr.length - 1) + ' 点 · y = x';
    } else {
      UI.rrMeta.textContent = '无 RR 间期';
      UI.histMeta.textContent = '无 RR 间期';
      UI.poincareMeta.textContent = '无 RR 间期';
    }
  }

  function renderHrv(d) {
    var h = d.hrv || {};
    var has = d.rr && d.rr.length > 0;
    setHrvCell(UI.hrvSdnn, has ? h.sdnn : null, 'ms', 0);
    setHrvCell(UI.hrvRmssd, has ? h.rmssd : null, 'ms', 0);
    setHrvCell(UI.hrvPnn50, has ? h.pnn50 : null, '%', 1);
    setHrvCell(UI.hrvTri, has ? h.tri : null, '', 1);
    setHrvCell(UI.hrvEntropy, has ? h.entropy : null, '', 2);
    setHrvCell(UI.hrvHr, has ? d.hr : null, 'bpm', 0);
  }

  function setHrvCell(cell, value, unit, digits) {
    if (!cell) return;
    D.clear(cell);
    if (value == null || !isFinite(value)) {
      cell.appendChild(D.el('span', { class: 'hrv-na' }, '—'));
      return;
    }
    cell.appendChild(D.el('span', null, D.fixed(value, digits)));
    if (unit) cell.appendChild(D.el('span', { class: 'hrv-unit' }, unit));
  }

  function renderTiming(t, hasModel) {
    D.clear(UI.timing);
    var parts = [
      ['检测 ', fmtMs(t.detect), ' ms'],
      ['特征 ', fmtMs(t.features), ' ms'],
      ['推理 ', hasModel ? fmtMs(t.infer) : '—', hasModel ? ' ms' : '']
    ];
    for (var i = 0; i < parts.length; i++) {
      if (i) UI.timing.appendChild(document.createTextNode(' · '));
      UI.timing.appendChild(document.createTextNode(parts[i][0]));
      UI.timing.appendChild(D.el('b', null, parts[i][1]));
      if (parts[i][2]) UI.timing.appendChild(document.createTextNode(parts[i][2]));
    }
  }

  function fmtMs(v) {
    if (!isFinite(v)) return '—';
    if (v < 1) return '<1';
    return String(Math.round(v));
  }

  function renderInspectorMode(ex) {
    UI.inspectorMode.textContent = ex.modelTop ? '模型 · MLP' : '规则降级';
    UI.inspectorMode.classList.toggle('is-warn', !ex.modelTop);
  }

  function renderInspector() {
    UI.inspector.render({
      analysis: state.analysis,
      explain: state.analysis.explain,
      focusIndex: state.focusIndex
    });
  }

  function renderWave() {
    var a = state.analysis;
    if (!a) return;
    var d = a.features.detail;
    UI.wave.update({
      signal: a.sim.signal,
      smooth: d.signals ? d.signals.smooth : null,
      fs: a.sim.fs,
      duration: a.sim.duration,
      beats: d.beats,
      windowSec: state.view.windowSec,
      offsetSec: state.view.offsetSec,
      showR: state.showR,
      showCalipers: state.showCalipers,
      focusIndex: state.focusIndex,
      hoverIndex: state.hoverIndex
    });
    UI.waveCanvas.setAttribute('aria-label',
      a.sim.duration.toFixed(1) + ' 秒单导联心电波形，检出 ' + a.det.peaks.length +
      ' 个 R 峰，当前窗口 ' + state.view.offsetSec.toFixed(1) + ' 至 ' +
      (state.view.offsetSec + state.view.windowSec).toFixed(1) + ' 秒');
  }

  function updateLegend() {
    if (UI.legendR) UI.legendR.hidden = !state.showR;
  }

  function updateZoomUi() {
    var win = state.view.windowSec;
    var off = state.view.offsetSec;
    for (var i = 0; i < UI.zoomButtons.length; i++) {
      var v = Number(UI.zoomButtons[i].getAttribute('data-window'));
      UI.zoomButtons[i].setAttribute('aria-pressed', Math.abs(v - win) < 1e-6 ? 'true' : 'false');
    }
    UI.zoomOut.disabled = win >= 10 - 1e-6;
    UI.zoomIn.disabled = win <= 2 + 1e-6;
    UI.viewRange.textContent = off.toFixed(1) + '–' + (off + win).toFixed(1) + ' s';
    UI.panHint.hidden = win >= 10 - 1e-6;
  }

  function showStageEmpty(text) {
    UI.stageEmpty.textContent = text;
    UI.stageEmpty.hidden = false;
  }

  function renderSelection() {
    var a = state.analysis;
    if (!a) return;
    renderWave();
    UI.table.render({ beats: a.features.detail.beats, focusIndex: state.focusIndex });
    UI.charts.render({ rr: a.features.detail.rr, focusIndex: state.focusIndex });
    renderInspector();
    updateZoomUi();
  }

  /* ---------------- 交互 ---------------- */
  function setHover(i) {
    if (!state.analysis) return;
    if (state.hoverIndex === i) return;
    state.hoverIndex = i;
    UI.wave.update({ hoverIndex: i });
  }

  function selectBeat(i) {
    var a = state.analysis;
    if (!a) return;
    var beats = a.features.detail.beats;
    if (!beats[i]) return;
    state.focusIndex = i;
    if (state.view.windowSec < a.sim.duration - 1e-6) {
      var b = beats[i];
      var rel = (b.tSec - state.view.offsetSec) / state.view.windowSec;
      if (rel < 0.18 || rel > 0.82) {
        state.view.offsetSec = clampOffset(
          b.tSec - state.view.windowSec / 2,
          a.sim.duration,
          state.view.windowSec);
      }
    }
    renderSelection();
  }

  function setWindow(win) {
    if (!state.analysis) return;
    var duration = state.analysis.sim.duration;
    win = D.clamp(win, 2, duration);
    var center = state.view.offsetSec + state.view.windowSec / 2;
    var beats = state.analysis.features.detail.beats;
    if (beats[state.focusIndex]) center = beats[state.focusIndex].tSec;
    state.view.windowSec = win;
    if (win >= duration - 1e-6) state.view.offsetSec = 0;
    else state.view.offsetSec = clampOffset(center - win / 2, duration, win);
    updateZoomUi();
    renderWave();
  }

  function stepZoom(dir) {
    var levels = [2, 5, 10];
    var win = state.view.windowSec;
    var idx = 2;
    for (var i = 0; i < levels.length; i++) {
      if (Math.abs(levels[i] - win) < 1e-6) { idx = i; break; }
    }
    /* dir = +1 放大（窗口变小），-1 缩小（窗口变大） */
    idx = D.clamp(idx - dir, 0, levels.length - 1);
    setWindow(levels[idx]);
  }

  function onPan(off) {
    if (!state.analysis) return;
    state.view.offsetSec = clampOffset(off, state.analysis.sim.duration, state.view.windowSec);
    UI.viewRange.textContent = state.view.offsetSec.toFixed(1) + '–' +
      (state.view.offsetSec + state.view.windowSec).toFixed(1) + ' s';
    UI.wave.update({ offsetSec: state.view.offsetSec });
  }

  /* ---------------- 报告 ---------------- */
  function exportReport() {
    if (!state.analysis) return;
    var text = buildReport();
    var stamp = timeStamp().replace(/[: ]/g, '-');
    var id = (currentCase().id || 'record').replace(/[^a-z0-9-]/gi, '');
    D.download('cardiolens-' + id + '-' + stamp + '.md', text, 'text/markdown');
    showToast('报告已导出（Markdown）');
  }

  function buildReport() {
    var a = state.analysis;
    var c = currentCase();
    var d = a.features.detail;
    var ex = a.explain;
    var L = [];
    var modelReady = !!ex.modelTop;

    L.push('# CardioLens 判读报告');
    L.push('');
    L.push('> 本记录由参数化模拟器生成，非真实患者数据。本报告仅用于课程演示，不构成医学诊断建议。');
    L.push('');
    L.push('- 生成时间：' + timeStamp());
    L.push('- 记录：' + c.title + '（' + c.id + '）');
    L.push('- 说明：' + (c.note || '—'));
    L.push('- 采样：' + a.sim.fs + ' Hz · ' + a.sim.duration.toFixed(1) + ' s · 单导联模拟记录');
    L.push('- 参数：kind=' + c.kind + ' · HR=' + c.hr + ' bpm · HRV=' + c.hrv +
      ' · noise=' + Number(c.noise).toFixed(3) + ' mV · wander=' + Number(c.wander).toFixed(3) +
      ' mV · seed=' + c.seed);
    L.push('');
    L.push('## 判读结论');
    L.push('');
    if (modelReady) {
      L.push('- 结论：**' + ex.top.label + '（' + ex.top.short + '）**');
      L.push('- 模型输出置信度：' + ex.top.p.toFixed(3) + '（模型层）');
      L.push('- 规则层：' + ex.rule.label + '（' + ex.rule.short + '），' +
        (ex.agree ? '与模型一致' : '与模型不一致'));
    } else {
      L.push('- 结论：**' + ex.rule.label + '（' + ex.rule.short + '）** 规则层判读');
      L.push('- 模型层：未加载或不可用');
      L.push('- 状态：' + (ex.missing || '仅规则判读'));
    }
    L.push('- 检出 R 峰：' + a.det.peaks.length + ' 个；可评估搏动：' + d.beats.length + ' 个');
    L.push('');
    L.push('## 概率分布（模型输出）');
    L.push('');
    if (modelReady) {
      L.push('| 类别 | 缩写 | 概率 |');
      L.push('| --- | --- | ---: |');
      for (var i = 0; i < ex.probs.length; i++) {
        L.push('| ' + ex.probs[i].label + ' | ' + ex.probs[i].short + ' | ' +
          (ex.probs[i].p * 100).toFixed(1) + '% |');
      }
    } else {
      L.push('模型权重未加载，当前仅显示规则判读。');
    }
    L.push('');
    L.push('## HRV 指标');
    L.push('');
    L.push('| 指标 | 值 | 单位 |');
    L.push('| --- | ---: | --- |');
    L.push('| SDNN | ' + (d.rr.length ? D.fixed(d.hrv.sdnn, 0) : '—') + ' | ms |');
    L.push('| RMSSD | ' + (d.rr.length ? D.fixed(d.hrv.rmssd, 0) : '—') + ' | ms |');
    L.push('| pNN50 | ' + (d.rr.length ? D.fixed(d.hrv.pnn50, 1) : '—') + ' | % |');
    L.push('| 三角指数 | ' + (d.rr.length ? D.fixed(d.hrv.tri, 1) : '—') + ' | — |');
    L.push('| RR 熵 | ' + (d.rr.length ? D.fixed(d.hrv.entropy, 2) : '—') + ' | — |');
    L.push('| 平均心率 | ' + (d.hr > 0 ? D.fixed(d.hr, 0) : '—') + ' | bpm |');
    L.push('');
    L.push('## 单特征替换敏感度 top-5');
    L.push('');
    if (ex.items && ex.items.length) {
      L.push('| 特征 | 当前值 | Δlogit |');
      L.push('| --- | ---: | ---: |');
      var top = ex.items.slice(0, 5);
      for (var k = 0; k < top.length; k++) {
        var it = top[k];
        L.push('| ' + it.label + ' | ' +
          (it.value == null ? '—' : D.fixed(it.value, 2) + (it.unit ? ' ' + it.unit : '')) +
          ' | ' + D.signed(it.delta, 2) + ' |');
      }
      L.push('');
      L.push('把单个特征替换为训练集均值后，模型输出当前类别 logit 的变化量；正值表示该特征支持当前判定。');
    } else {
      L.push('模型权重未加载，单特征替换敏感度不可用。');
    }
    L.push('');
    L.push('## 规则层依据');
    L.push('');
    var reasons = ex.rule.reasons || [];
    for (var r = 0; r < reasons.length; r++) L.push('- ' + reasons[r]);
    if (!reasons.length) L.push('- 规则层未返回依据。');
    L.push('');
    L.push('## 分析耗时');
    L.push('');
    L.push('- 检测：' + fmtMs(a.timings.detect) + ' ms');
    L.push('- 特征：' + fmtMs(a.timings.features) + ' ms');
    L.push('- 推理与敏感度：' + (modelReady ? fmtMs(a.timings.infer) + ' ms' : '—'));
    L.push('');
    L.push('## 数据与免责声明');
    L.push('');
    L.push('本记录由 CardioLens 参数化心电模拟器生成（可复现随机种子），不是真实患者数据，' +
      '不可用于诊断、分诊或任何临床决策。模型在模拟数据上训练，未做外部临床验证。');
    L.push('');
    return L.join('\n');
  }

  function timeStamp() {
    var d = new Date();
    return d.getFullYear() + '-' + D.pad2(d.getMonth() + 1) + '-' + D.pad2(d.getDate()) +
      ' ' + D.pad2(d.getHours()) + ':' + D.pad2(d.getMinutes());
  }

  /* ---------------- 提示与致命错误 ---------------- */
  function showToast(text) {
    if (!UI.toast) return;
    UI.toast.textContent = text;
    UI.toast.classList.add('is-on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      UI.toast.classList.remove('is-on');
    }, 2200);
  }

  function fatal(title, detail) {
    if (UI.stageEmpty) {
      UI.stageEmpty.hidden = false;
      UI.stageEmpty.textContent = title + '。' + (detail || '');
    }
    if (UI.timing) {
      D.clear(UI.timing);
      UI.timing.textContent = title;
    }
    if (UI.exportBtn) UI.exportBtn.disabled = true;
    if (UI.inspector) {
      D.clear(UI.inspector);
      UI.inspector.appendChild(D.el('div', { class: 'notice' },
        title + '。' + (detail || '') + ' 请检查 js/core/ 与 assets/ 下的文件是否完整。'));
    }
    showToast(title);
  }

  /* ---------------- 启动入口 ---------------- */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  NS.app = {
    state: state,
    boot: boot
  };
})(window);

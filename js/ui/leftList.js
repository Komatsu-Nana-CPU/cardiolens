/* ------------------------------------------------------------------
 * leftList.js — 病例列表与参数化记录生成器
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var D = NS.dom;

  var CHEV = '<svg viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M1 1l4 4 4-4"></path></svg>';

  function mount(container, callbacks) {
    var cb = callbacks || {};
    D.clear(container);
    container.classList.add('left-list');

    var list = D.el('div', {
      class: 'case-list scroll',
      role: 'listbox',
      'aria-label': '病例列表'
    });
    var gen = buildGenerator(cb);
    var foot = D.el('div', { class: 'left-foot' }, [
      D.el('span', null, '模拟数据，非真实患者记录'),
      D.el('span', { class: 'mono' }, '250 Hz')
    ]);

    container.appendChild(list);
    container.appendChild(gen.node);
    container.appendChild(foot);

    function render(state) {
      var cases = state.cases || [];
      D.clear(list);
      for (var i = 0; i < cases.length; i++) {
        list.appendChild(caseItem(cases[i], i, state.currentId, cb.onSelect));
      }
      var selected = list.querySelector('[aria-selected="true"]');
      if (selected && selected.scrollIntoView) {
        selected.scrollIntoView({ block: 'nearest' });
      }
    }

    return { render: render };
  }

  function caseItem(c, i, currentId, onSelect) {
    var selected = c.id === currentId;
    var cls = (root.CardioCore && root.CardioCore.CLASS_MAP && root.CardioCore.CLASS_MAP[c.kind]) || {};
    var item = D.el('button', {
      type: 'button',
      class: 'item case-item',
      role: 'option',
      'aria-selected': selected ? 'true' : 'false',
      title: c.note || c.title || '',
      dataset: { id: c.id }
    }, [
      D.el('span', { class: 'case-item__idx' }, D.pad2(i + 1)),
      D.el('span', { class: 'item__main' }, [
        D.el('span', { class: 'item__name' }, c.title || c.id),
        D.el('span', { class: 'item__meta' },
          'HR ' + Math.round(c.hr) + ' · ' + (c.duration || 10).toFixed(1) + ' s')
      ]),
      D.el('span', {
        class: 'case-item__tag',
        dataset: { tone: cls.tone || 'neutral' }
      }, cls.short || c.kind || '—')
    ]);
    item.addEventListener('click', function () {
      if (typeof onSelect === 'function') onSelect(c.id);
    });
    return item;
  }

  function makeField(labelText, id, unit, value, min, max, step, digits) {
    var out = D.el('output', {
      class: 'gen__out',
      'for': id,
      text: formatValue(value, digits) + ' ' + unit
    });
    var input = D.el('input', {
      type: 'range',
      id: id,
      class: 'gen__range',
      min: min,
      max: max,
      step: step,
      value: value
    });
    input.addEventListener('input', function () {
      out.textContent = formatValue(Number(input.value), digits) + ' ' + unit;
    });
    var field = D.el('div', { class: 'field' }, [
      D.el('label', { class: 'field__label', 'for': id }, [
        D.el('span', null, labelText),
        out
      ]),
      input
    ]);
    return { node: field, input: input, out: out };
  }

  function formatValue(v, digits) {
    return Number(v).toFixed(digits);
  }

  function buildGenerator(cb) {
    var details = D.el('details', { class: 'gen', open: true });
    var summary = D.el('summary', null, [
      D.el('span', null, '生成记录'),
      D.el('span', { class: 'gen__chev', html: CHEV })
    ]);

    var hr = makeField('心率', 'genHr', 'bpm', 72, 40, 180, 1, 0);
    var noise = makeField('噪声', 'genNoise', 'mV', 0.012, 0, 0.06, 0.002, 3);

    var rhythmSelect = D.el('select', {
      class: 'select', id: 'genRhythm', 'aria-label': '生成记录的节律类别'
    });
    var classes = (root.CardioCore && root.CardioCore.CLASSES) || [];
    rhythmSelect.appendChild(D.el('option', { value: 'NSR' }, '窦性心律'));
    for (var i = 0; i < classes.length; i++) {
      if (classes[i].id === 'NSR') continue;
      rhythmSelect.appendChild(D.el('option', { value: classes[i].id }, classes[i].label));
    }
    rhythmSelect.value = 'NSR';

    /* 与模拟器默认行为一致：默认 72 bpm 时，心动过速/过缓自动落到类别典型心率。 */
    rhythmSelect.addEventListener('change', function () {
      var v = Number(hr.input.value);
      if (v !== 72) return;
      if (rhythmSelect.value === 'STACHY') {
        hr.input.value = '148';
        hr.out.textContent = '148 bpm';
      } else if (rhythmSelect.value === 'SBRADY') {
        hr.input.value = '45';
        hr.out.textContent = '45 bpm';
      }
    });

    var rhythm = D.el('div', { class: 'field' }, [
      D.el('label', { class: 'field__label', 'for': 'genRhythm' }, [
        D.el('span', null, '节律')
      ]),
      rhythmSelect
    ]);

    var button = D.el('button', {
      class: 'btn btn--solid gen__btn', type: 'button'
    }, '生成');

    button.addEventListener('click', function () {
      if (typeof cb.onGenerate !== 'function') return;
      cb.onGenerate({
        kind: rhythmSelect.value,
        hr: Number(hr.input.value),
        noise: Number(noise.input.value)
      });
    });

    var body = D.el('div', { class: 'gen__body' }, [
      hr.node,
      noise.node,
      rhythm,
      button,
      D.el('p', { class: 'gen__note' },
        '参数送入模拟器，使用新的随机种子生成 10 s 记录。生成结果只存在于当前会话。')
    ]);

    details.appendChild(summary);
    details.appendChild(body);
    return { node: details };
  }

  NS.LeftList = { mount: mount };
})(window);

/* ------------------------------------------------------------------
 * beatTable.js — 逐搏测量表
 * 悬停行通知波形高亮；点击行把该搏设为检查对象。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CLApp = root.CLApp || {};
  var D = NS.dom;

  var COLS = [
    { key: 'i', label: '#', cls: '' },
    { key: 't', label: '时刻 (s)', cls: 'num' },
    { key: 'rr', label: 'RR (s)', cls: 'num' },
    { key: 'qrs', label: 'QRS (ms)', cls: 'num' },
    { key: 'amp', label: '幅度 (mV)', cls: 'num' },
    { key: 'p', label: 'P 波', cls: '' },
    { key: 'tamp', label: 'T (mV)', cls: 'num' },
    { key: 'verdict', label: '判定', cls: '' }
  ];

  function mount(container, callbacks) {
    var cb = callbacks || {};
    D.clear(container);

    var tbody = D.el('tbody');
    var table = D.el('table', { class: 'table' }, [
      D.el('caption', { class: 'sr-only' }, '逐搏测量表'),
      D.el('thead', null,
        D.el('tr', null, COLS.map(function (c) {
          return D.el('th', { class: c.cls, scope: 'col' }, c.label);
        }))
      ),
      tbody
    ]);
    container.appendChild(table);

    function select(row) {
      var i = Number(row.getAttribute('data-i'));
      if (isFinite(i) && typeof cb.onSelect === 'function') cb.onSelect(i);
    }

    function render(state) {
      var beats = (state && state.beats) || [];
      var focus = state && typeof state.focusIndex === 'number' ? state.focusIndex : -1;
      D.clear(tbody);

      if (!beats.length) {
        tbody.appendChild(D.el('tr', { class: 'empty-row' },
          D.el('td', { colspan: String(COLS.length) },
            '未检出 R 峰，逐搏测量不可用。')));
        return;
      }

      for (var i = 0; i < beats.length; i++) {
        var b = beats[i];
        var isWide = !!b.wide;
        var isPrem = !!b.premature && !isWide;
        var badge = isWide ? 'badge--bad' : (isPrem ? 'badge--warn' : 'badge--neutral');
        var verdict = isWide ? '宽 QRS' : (b.premature ? '提前' : '正常');

        var pCell = D.el('td', null,
          D.el('span', {
            class: 'p-mark' + (b.pOk ? ' is-on' : ''),
            title: b.pOk && b.prMs != null ? ('PR ' + D.fixed(b.prMs, 0) + ' ms') : '未见明确 P 波'
          }, b.pOk ? '有' : '无')
        );

        var row = D.el('tr', {
          class: 'beat-row' + (i === focus ? ' is-focus' : ''),
          tabindex: '0',
          dataset: { i: String(i) },
          'aria-selected': i === focus ? 'true' : 'false'
        }, [
          D.el('td', { class: 'cell-idx' }, D.pad2(i + 1)),
          D.el('td', { class: 'num' }, D.fixed(b.tSec, 2)),
          D.el('td', { class: 'num' + (b.premature ? ' cell-prem' : '') },
            i === 0 ? '—' : D.fixed(b.rrSec, 3)),
          D.el('td', { class: 'num' + (isWide ? ' cell-wide' : '') }, D.fixed(b.widthMs, 0)),
          D.el('td', { class: 'num' }, D.fixed(b.ampMv, 2)),
          pCell,
          D.el('td', { class: 'num' }, D.signed(b.tAmp, 2)),
          D.el('td', null, D.el('span', { class: 'badge ' + badge }, verdict))
        ]);

        row.addEventListener('click', function (e) {
          select(e.currentTarget);
        });
        row.addEventListener('mouseenter', function (e) {
          var idx = Number(e.currentTarget.getAttribute('data-i'));
          if (typeof cb.onHover === 'function') cb.onHover(idx);
        });
        row.addEventListener('mouseleave', function () {
          if (typeof cb.onHover === 'function') cb.onHover(-1);
        });
        row.addEventListener('focus', function (e) {
          var idx = Number(e.currentTarget.getAttribute('data-i'));
          if (typeof cb.onHover === 'function') cb.onHover(idx);
        });
        row.addEventListener('blur', function () {
          if (typeof cb.onHover === 'function') cb.onHover(-1);
        });
        row.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            select(e.currentTarget);
          }
        });

        tbody.appendChild(row);
      }
    }

    return { render: render };
  }

  NS.BeatTable = { mount: mount };
})(window);

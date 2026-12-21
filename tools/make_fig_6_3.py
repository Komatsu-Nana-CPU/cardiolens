#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Generate Figure 6-3: single-feature replacement sensitivity (logit space).

The input data comes from ``data/ecg-analysis.json``, which is produced by
``node tools/dump-ecg.js`` from the model and simulator in this repository.
Run from the repository root:

    node tools/dump-ecg.js
    python tools/make_fig_6_3.py

The figure is written to ``docs/figures/fig-6-3.png``.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from figkit import Fig, CLAY, GRAY, INK, INK2, LIGHT


def main():
    data_path = os.path.join(ROOT, 'data', 'ecg-analysis.json')
    if not os.path.exists(data_path):
        raise SystemExit('data/ecg-analysis.json not found; run node tools/dump-ecg.js first')
    with open(data_path, encoding='utf-8') as f:
        d = json.load(f)
    ex = d['explain']
    f = Fig(560, 300)
    panels = [('p-af', '心房颤动', 0), ('p-pvc', '室性早搏', 1)]
    for pid, title, idx in panels:
        top = ex[pid]['top'][:8]
        base_y = 30 + idx * 128
        f.text(14, base_y, title + ' · 单特征替换敏感度 top-8', 9.5, INK, anchor='la')
        mx = max(abs(t['delta']) for t in top) or 1
        for i, t in enumerate(top):
            y = base_y + 18 + i * 13
            f.text(14, y + 5, t['label'], 8.4, INK2, anchor='lm')
            w = abs(t['delta']) / mx * 150
            x0 = 250
            if t['delta'] >= 0:
                f.rect(x0, y, w, 7, fill=CLAY, outline=None)
            else:
                f.rect(x0 - w, y, w, 7, fill=GRAY, outline=None)
            f.text(414, y + 3.5,
                   ('+' if t['delta'] > 0 else '') + '%.2f' % t['delta'],
                   8, INK2, anchor='lm')
        f.line([(250, base_y + 16), (250, base_y + 18 + len(top) * 13)], LIGHT, 0.8)
    out_dir = os.path.join(ROOT, 'docs', 'figures')
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, 'fig-6-3.png')
    f.save(out_path)
    print('fig-6-3 ok ->', os.path.relpath(out_path, ROOT))


if __name__ == '__main__':
    main()

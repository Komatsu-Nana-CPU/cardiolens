#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""baselines.py —— 对比模型与特征组消融实验

在同一个数据集、同一套划分上，比较几种分类器与特征子集：
    1. 分类器对比：逻辑回归、随机森林、RBF-SVM、多层感知机（当前方案）
    2. 特征组消融：仅节律特征、仅形态特征、全部 21 维
输出 model/baselines.json，供论文第 6 章引用。
"""
import json
import os
import sys

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, confusion_matrix
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(HERE)
DATA = os.path.join(PROJ, 'training', 'dataset.jsonl')

SEED = 20261214
RHYTHM_END = 11          # 前 11 维为节律特征，其余 10 维为形态特征


def load():
    xs, ys, splits = [], [], []
    with open(DATA, encoding='utf-8') as f:
        for line in f:
            r = json.loads(line)
            xs.append(r['x'])
            ys.append(r['y'])
            splits.append(r['split'])
    X = np.asarray(xs, dtype=float)
    y = np.asarray(ys)
    sp = np.asarray(splits)
    return X, y, sp


def evaluate(model, Xtr, ytr, Xte, yte, classes):
    model.fit(Xtr, ytr)
    pred = model.predict(Xte)
    return {
        'accuracy': round(float(accuracy_score(yte, pred)), 4),
        'macroF1': round(float(f1_score(yte, pred, average='macro')), 4),
        'confusion': confusion_matrix(yte, pred).tolist()
    }


def main():
    X, y_raw, sp = load()
    classes = ['NSR', 'STACHY', 'SBRADY', 'PAC', 'PVC', 'AF']
    # 与 train.py 保持完全一致的整数编码（类别顺序也是同一个），
    # 否则 random_state 的随机落点会因标签排列不同而改变训练轨迹。
    y = np.asarray([classes.index(v) for v in y_raw])
    tr, te = sp == 'train', sp == 'test'
    Xtr, ytr, Xte, yte = X[tr], y[tr], X[te], y[te]

    models = {
        'logreg': ('逻辑回归', Pipeline([('s', StandardScaler()),
                                        ('m', LogisticRegression(max_iter=3000, C=1.0))])),
        'rf': ('随机森林（200 棵树）', RandomForestClassifier(
            n_estimators=200, random_state=SEED, n_jobs=1)),
        'svm': ('RBF-SVM', Pipeline([('s', StandardScaler()),
                                     ('m', SVC(C=3.0, gamma='scale'))])),
        'mlp': ('多层感知机（当前方案）', Pipeline([('s', StandardScaler()),
                                               ('m', MLPClassifier(
                                                   hidden_layer_sizes=(32, 16),
                                                   activation='relu', solver='adam',
                                                   alpha=1e-3, learning_rate_init=1e-3,
                                                   max_iter=1200, random_state=SEED))]))
    }

    classifiers = {}
    for key, (name, model) in models.items():
        res = evaluate(model, Xtr, ytr, Xte, yte, classes)
        res['name'] = name
        classifiers[key] = res
        print('%-28s acc=%.4f macroF1=%.4f' % (name, res['accuracy'], res['macroF1']))

    # 特征组消融：只用节律、只用形态、全部
    mlp = lambda: Pipeline([('s', StandardScaler()),
                            ('m', MLPClassifier(hidden_layer_sizes=(32, 16),
                                                activation='relu', solver='adam',
                                                alpha=1e-3, learning_rate_init=1e-3,
                                                max_iter=1200, random_state=SEED))])
    subsets = {
        'rhythm_only': ('仅节律特征（11 维）', list(range(0, RHYTHM_END))),
        'morph_only': ('仅形态特征（10 维）', list(range(RHYTHM_END, X.shape[1]))),
        'all': ('全部特征（21 维）', list(range(X.shape[1])))
    }
    ablation = {}
    for key, (name, idx) in subsets.items():
        res = evaluate(mlp(), Xtr[:, idx], ytr, Xte[:, idx], yte, classes)
        res['name'] = name
        res['dims'] = len(idx)
        ablation[key] = res
        print('%-24s dims=%2d acc=%.4f macroF1=%.4f' %
              (name, len(idx), res['accuracy'], res['macroF1']))

    out = {
        'n': {'train': int(tr.sum()), 'test': int(te.sum())},
        'seed': SEED,
        'classes': classes,
        'featureGroups': {'rhythm': [i for i in range(RHYTHM_END)],
                          'morphology': [i for i in range(RHYTHM_END, X.shape[1])]},
        'classifiers': classifiers,
        'ablation': ablation
    }
    path = os.path.join(PROJ, 'model', 'baselines.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print('saved', path)


if __name__ == '__main__':
    main()

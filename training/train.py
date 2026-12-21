# -*- coding: utf-8 -*-
"""train.py — CardioLens 模型训练、评估与权重导出

输入：training/dataset.jsonl（由 tools/gen-dataset.js 生成的 21 维特征）
输出：model/weights.js、model/weights.json、model/metrics.json

只使用 scikit-learn / numpy，不做任何网络访问。

三类评估：
  1) train 上 5 折分层交叉验证（accuracy、macro-F1 均值±标准差）
  2) train 全量训练 → test 评估（混淆矩阵、每类 P/R/F1）
  3) 规则层（Features.ruleLabel 的 Python 逐行移植）在 test 上的表现，
     以及 margin 门控集成（模型 top1-top2 ≥ 0.15 采信模型，否则采信规则）

数据全部由模拟器生成，不是真实患者记录。
"""

import hashlib
import json
import os
import sys
import time
import warnings

# 固定 BLAS 线程数，保证同一台机器上重复训练得到同一个模型
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import numpy as np
from sklearn.exceptions import ConvergenceWarning
from sklearn.metrics import (accuracy_score, confusion_matrix, f1_score,
                             precision_recall_fscore_support)
from sklearn.model_selection import StratifiedKFold, cross_validate
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATASET = os.path.join(ROOT, "training", "dataset.jsonl")
SUMMARY = os.path.join(ROOT, "training", "summary.json")
MODEL_DIR = os.path.join(ROOT, "model")

CLASSES = ["NSR", "STACHY", "SBRADY", "PAC", "PVC", "AF"]
FEATURES = [
    "hr_bpm", "rr_cv", "rmssd", "pnn50", "rr_range", "rmssd_sdnn", "rr_entropy",
    "hrv_tri", "prec_ratio", "pause_ratio", "rr_ac1",
    "qrs_width", "qrs_width_max", "qrs_width_cv", "beat_corr",
    "p_present", "pr_jitter", "p_amp", "t_amp", "qrs_amp", "wide_ratio",
]
SEED = 20261214
MARGIN = 0.15
N_FOLDS = 5
MLP_PARAMS = dict(
    hidden_layer_sizes=(32, 16),
    activation="relu",
    solver="adam",
    alpha=1e-3,
    learning_rate_init=1e-3,
    max_iter=1200,
    early_stopping=False,
    random_state=SEED,
)


def eprint(*a):
    print(*a, file=sys.stderr)


# ---------------------------------------------------------------- 数据
def load_dataset(path=DATASET):
    rows = []
    with open(path, "r", encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            y = rec["y"]
            x = rec["x"]
            split = rec["split"]
            if y not in CLASSES:
                raise ValueError("未知类别 %r（第 %d 行）" % (y, lineno))
            if len(x) != len(FEATURES):
                raise ValueError("特征维度 %d != 21（第 %d 行）" % (len(x), lineno))
            if split not in ("calib", "train", "test"):
                raise ValueError("未知划分 %r（第 %d 行）" % (split, lineno))
            rows.append((y, [float(v) for v in x], split))
    return rows


def to_arrays(rows, split):
    sel = [r for r in rows if r[2] == split]
    if not sel:
        raise ValueError("划分 %s 没有记录" % split)
    X = np.asarray([r[1] for r in sel], dtype=np.float64)
    y = np.asarray([CLASSES.index(r[0]) for r in sel], dtype=np.int64)
    return X, y


# ---------------------------------------------------------------- 规则层
def rule_label(vec):
    """与 js/core/features.js 的 Features.ruleLabel 逐行等价（阈值完全一致）。

    判定顺序：房颤 → 室早 → 窦速 → 窦缓 → 房早 → 窦性。
    已用 dataset.jsonl 全部 2880 条记录与 JS 版本对拍，逐条一致。
    """
    f = dict(zip(FEATURES, vec))
    if f["pr_jitter"] > 55 or (f["p_present"] < 55 and f["pnn50"] > 55):
        return "AF"
    if f["wide_ratio"] > 12 or f["qrs_width_max"] > 135:
        return "PVC"
    if f["hr_bpm"] > 100:
        return "STACHY"
    if 0 < f["hr_bpm"] < 60:
        return "SBRADY"
    if f["prec_ratio"] > 12:
        return "PAC"
    return "NSR"


# ---------------------------------------------------------------- 指标
def per_class_table(y_true, y_pred):
    p, r, f1, sup = precision_recall_fscore_support(
        y_true, y_pred, labels=list(range(len(CLASSES))), zero_division=0)
    return {
        CLASSES[i]: {
            "precision": round(float(p[i]), 6),
            "recall": round(float(r[i]), 6),
            "f1": round(float(f1[i]), 6),
            "support": int(sup[i]),
        }
        for i in range(len(CLASSES))
    }


def eval_block(y_true, y_pred):
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 6),
        "macroF1": round(float(f1_score(y_true, y_pred, average="macro",
                                        labels=list(range(len(CLASSES))),
                                        zero_division=0)), 6),
        "perClass": per_class_table(y_true, y_pred),
        "confusion": confusion_matrix(y_true, y_pred,
                                      labels=list(range(len(CLASSES)))).astype(int).tolist(),
    }


def softmax(z):
    z = z - np.max(z, axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


# ---------------------------------------------------------------- 权重导出
def sig6(v):
    """6 位有效数字（保留符号，去掉 JSON 里的 -0.0）"""
    v = float("%.6g" % float(v))
    return 0.0 if v == 0 else v


def js_number(v):
    s = "%.6g" % float(v)
    if s in ("-0", "-0.0"):
        s = "0"
    return s


def js_array(a, indent):
    pad = " " * indent
    return "[" + ", ".join(js_number(v) for v in a) + "]"


def write_weights_js(path, payload):
    lines = []
    lines.append("/* 自动生成，请勿手改 —— training/train.py 导出")
    lines.append(" * 来源：scikit-learn MLPClassifier(32,16) 的 coefs_/intercepts_（已转置为 out×in）")
    lines.append(" * 全部数据由模拟器生成，不是真实患者记录。")
    lines.append(" */")
    lines.append("(function (root) {")
    lines.append("  'use strict';")
    lines.append("  var NS = root.CardioCore = root.CardioCore || {};")
    lines.append("  NS.MODEL = {")
    lines.append('    classes: ' + json.dumps(payload["classes"]) + ",")
    lines.append('    features: ' + json.dumps(payload["features"], ensure_ascii=False) + ",")
    lines.append('    mean: [' + ", ".join(js_number(v) for v in payload["mean"]) + "],")
    lines.append('    scale: [' + ", ".join(js_number(v) for v in payload["scale"]) + "],")
    lines.append("    layers: [")
    for li, layer in enumerate(payload["layers"]):
        w = layer["W"]
        lines.append("      {")
        lines.append('        act: "%s",' % layer["act"])
        lines.append("        b: [" + ", ".join(js_number(v) for v in layer["b"]) + "],")
        lines.append("        W: [")
        for row in w:
            lines.append("          [" + ", ".join(js_number(v) for v in row) + "],")
        lines.append("        ]")
        lines.append("      }" + ("," if li < len(payload["layers"]) - 1 else ""))
    lines.append("    ],")
    lines.append("    meta: " + json.dumps(payload["meta"], ensure_ascii=False, indent=6).replace("\n", "\n    "))
    lines.append("  };")
    lines.append("})(typeof globalThis !== 'undefined' ? globalThis : this);")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")


# ---------------------------------------------------------------- 主流程
def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    t_start = time.time()
    rows = load_dataset()
    dataset_sha = sha256_file(DATASET)
    with open(SUMMARY, "r", encoding="utf-8") as fh:
        summary = json.load(fh)
    if summary["features"] != FEATURES:
        raise SystemExit("summary.json 的特征顺序与 train.py 不一致")
    if summary["classes"] != CLASSES:
        raise SystemExit("summary.json 的类别顺序与 train.py 不一致")

    X_train, y_train = to_arrays(rows, "train")
    X_test, y_test = to_arrays(rows, "test")
    X_calib, y_calib = to_arrays(rows, "calib")
    print("数据：train %d / test %d / calib %d（calib 不参与训练与评估）"
          % (len(y_train), len(y_test), len(y_calib)))
    print("类别顺序：%s" % ", ".join(CLASSES))

    # ---- 预处理：StandardScaler 只用 train 拟合
    scaler = StandardScaler().fit(X_train)
    Z_train = scaler.transform(X_train)
    Z_test = scaler.transform(X_test)

    # ---- 评估一：train 上 5 折分层交叉验证
    print("\n[1/4] 5 折分层交叉验证 ...")
    cv = StratifiedKFold(n_splits=N_FOLDS, shuffle=True, random_state=SEED)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always", ConvergenceWarning)
        cv_res = cross_validate(
            MLPClassifier(**MLP_PARAMS), Z_train, y_train, cv=cv,
            scoring=["accuracy", "f1_macro"], n_jobs=1, error_score="raise")
    cv_acc = np.asarray(cv_res["test_accuracy"], dtype=float)
    cv_f1 = np.asarray(cv_res["test_f1_macro"], dtype=float)
    cv_block = {
        "folds": N_FOLDS,
        "shuffle": True,
        "seed": SEED,
        "accuracy": {
            "mean": round(float(cv_acc.mean()), 6),
            "std": round(float(cv_acc.std(ddof=1)), 6),
        },
        "macroF1": {
            "mean": round(float(cv_f1.mean()), 6),
            "std": round(float(cv_f1.std(ddof=1)), 6),
        },
        "perFold": [
            {"accuracy": round(float(a), 6), "macroF1": round(float(b), 6)}
            for a, b in zip(cv_acc, cv_f1)
        ],
    }
    print("    CV accuracy = %.4f ± %.4f" % (cv_acc.mean(), cv_acc.std(ddof=1)))
    print("    CV macro-F1 = %.4f ± %.4f" % (cv_f1.mean(), cv_f1.std(ddof=1)))

    # ---- 评估二：train 全量训练 → test
    print("\n[2/4] train 全量训练，test 评估 ...")
    model = MLPClassifier(**MLP_PARAMS)
    with warnings.catch_warnings(record=True) as caught_fit:
        warnings.simplefilter("always", ConvergenceWarning)
        model.fit(Z_train, y_train)
    n_iter = int(getattr(model, "n_iter_", -1))
    final_loss = float(getattr(model, "loss_", float("nan")))
    if n_iter >= MLP_PARAMS["max_iter"]:
        eprint("警告：MLP 达到 max_iter=%d 未收敛（loss=%.6f）" % (n_iter, final_loss))
    proba_test = model.predict_proba(Z_test)
    pred_test = proba_test.argmax(axis=1)
    test_block = eval_block(y_test, pred_test)
    test_block["n"] = int(len(y_test))
    test_block["nIter"] = n_iter
    test_block["finalLoss"] = round(final_loss, 6)
    print("    test accuracy = %.4f   macro-F1 = %.4f"
          % (test_block["accuracy"], test_block["macroF1"]))

    # ---- 评估三：规则层 + 集成
    print("\n[3/4] 规则层与集成 ...")
    rule_pred = np.asarray([CLASSES.index(rule_label(v)) for v in X_test], dtype=np.int64)
    rules_block = eval_block(y_test, rule_pred)
    rules_block["n"] = int(len(y_test))

    top2 = np.partition(proba_test, -2, axis=1)[:, -2:]
    margins = top2.max(axis=1) - top2.min(axis=1)
    use_model = margins >= MARGIN
    ens_pred = np.where(use_model, pred_test, rule_pred)
    ens_block = eval_block(y_test, ens_pred)
    ens_block["n"] = int(len(y_test))
    ens_block["margin"] = MARGIN
    ens_block["modelShare"] = round(float(use_model.mean()), 6)
    ens_block["nModel"] = int(use_model.sum())
    ens_block["nRules"] = int((~use_model).sum())
    ens_block["accuracyGainVsModel"] = round(ens_block["accuracy"] - test_block["accuracy"], 6)
    ens_block["macroF1GainVsModel"] = round(ens_block["macroF1"] - test_block["macroF1"], 6)
    ens_block["modelRuleAgreement"] = round(float((pred_test == rule_pred).mean()), 6)
    # margin 分布与门限敏感性：说明 0.15 这个门限在测试集上是否真的起作用
    ens_block["marginStats"] = {
        "min": round(float(margins.min()), 6),
        "p05": round(float(np.percentile(margins, 5)), 6),
        "median": round(float(np.median(margins)), 6),
        "max": round(float(margins.max()), 6),
        "nBelow": int((~use_model).sum()),
    }
    sweep = []
    for m in (0.15, 0.30, 0.50, 0.70, 0.90):
        pick = margins >= m
        pred = np.where(pick, pred_test, rule_pred)
        sweep.append({
            "margin": m,
            "modelShare": round(float(pick.mean()), 6),
            "accuracy": round(float(accuracy_score(y_test, pred)), 6),
            "macroF1": round(float(f1_score(y_test, pred, average="macro",
                                             labels=list(range(len(CLASSES))),
                                             zero_division=0)), 6),
        })
    ens_block["marginSweep"] = sweep
    ens_block["fallbackCases"] = [
        {
            "true": CLASSES[int(y_test[i])],
            "model": CLASSES[int(pred_test[i])],
            "rules": CLASSES[int(rule_pred[i])],
            "ensemble": CLASSES[int(ens_pred[i])],
            "margin": round(float(margins[i]), 6),
        }
        for i in np.where(~use_model)[0]
    ]
    print("    rules    accuracy = %.4f   macro-F1 = %.4f"
          % (rules_block["accuracy"], rules_block["macroF1"]))
    print("    ensemble accuracy = %.4f   macro-F1 = %.4f   (模型采信 %d/%d, 一致率 %.3f)"
          % (ens_block["accuracy"], ens_block["macroF1"], ens_block["nModel"],
             ens_block["n"], ens_block["modelRuleAgreement"]))

    # ---- 权重导出
    print("\n[4/4] 导出权重 ...")
    layers = []
    for k, (W, b) in enumerate(zip(model.coefs_, model.intercepts_)):
        W = np.asarray(W, dtype=float)          # (n_in, n_out)
        if k < len(model.coefs_) - 1:
            act = "relu"
        else:
            act = "softmax"
        layers.append({
            "W": [[sig6(v) for v in row] for row in W.T],   # -> (n_out, n_in)
            "b": [sig6(v) for v in np.asarray(b, dtype=float)],
            "act": act,
        })
    trained_at = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    trained_at = trained_at[:-2] + ":" + trained_at[-2:]
    payload = {
        "classes": CLASSES,
        "features": FEATURES,
        "mean": [sig6(v) for v in scaler.mean_],
        "scale": [sig6(v) for v in scaler.scale_],
        "layers": layers,
        "meta": {
            "trainedAt": trained_at,
            "nTrain": int(len(y_train)),
            "seed": SEED,
            "accuracy": test_block["accuracy"],
            "macroF1": test_block["macroF1"],
            "hiddenLayers": list(MLP_PARAMS["hidden_layer_sizes"]),
            "alpha": MLP_PARAMS["alpha"],
            "learningRateInit": MLP_PARAMS["learning_rate_init"],
            "maxIter": MLP_PARAMS["max_iter"],
            "nIter": n_iter,
            "sklearnVersion": __import__("sklearn").__version__,
            "note": "全部训练数据由 js/core/ecg.js 模拟器生成，不是真实患者记录。",
        },
    }
    os.makedirs(MODEL_DIR, exist_ok=True)
    with open(os.path.join(MODEL_DIR, "weights.json"), "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    write_weights_js(os.path.join(MODEL_DIR, "weights.js"), payload)

    # ---- metrics.json
    metrics = {
        "trainedAt": trained_at,
        "sklearnVersion": __import__("sklearn").__version__,
        "numpyVersion": np.__version__,
        "seed": SEED,
        "n": {"train": int(len(y_train)), "test": int(len(y_test)),
              "calib": int(len(y_calib))},
        "classes": CLASSES,
        "features": FEATURES,
        "model": {
            "type": "MLPClassifier",
            "hiddenLayerSizes": list(MLP_PARAMS["hidden_layer_sizes"]),
            "activation": MLP_PARAMS["activation"],
            "solver": MLP_PARAMS["solver"],
            "alpha": MLP_PARAMS["alpha"],
            "learningRateInit": MLP_PARAMS["learning_rate_init"],
            "maxIter": MLP_PARAMS["max_iter"],
            "nIter": n_iter,
            "finalLoss": round(final_loss, 6),
            "scaler": "StandardScaler（只用 train 拟合）",
            "parameterCount": int(sum(w.size for w in model.coefs_) +
                                  sum(b.size for b in model.intercepts_)),
            "blasThreads": 1,
        },
        "cv": cv_block,
        "test": test_block,
        "rules": rules_block,
        "ensemble": ens_block,
        "dataset": {
            "source": "js/core/ecg.js 参数化心电模拟器（非真实患者记录）",
            "total": int(summary["n"]["total"]),
            "dropped": int(summary["n"]["dropped"]),
            "dropRate": summary["n"]["dropRate"],
            "sha256": dataset_sha,
            "detection": summary["detection"],
            "qrs": summary["qrs"],
            "labelDist": summary["labelDist"],
        },
    }
    with open(os.path.join(MODEL_DIR, "metrics.json"), "w", encoding="utf-8") as fh:
        json.dump(metrics, fh, ensure_ascii=False, indent=1)
        fh.write("\n")

    print("\n%s" % ("-" * 78))
    print("%-12s %10s %10s" % ("方案", "accuracy", "macro-F1"))
    for name, blk in (("规则层", rules_block), ("模型层", test_block), ("集成", ens_block)):
        print("%-12s %10.4f %10.4f" % (name, blk["accuracy"], blk["macroF1"]))
    print("-" * 78)
    print("权重：model/weights.js  model/weights.json")
    print("指标：model/metrics.json")
    print("耗时：%.1fs" % (time.time() - t_start))


if __name__ == "__main__":
    main()

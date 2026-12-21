/* ------------------------------------------------------------------
 * ecg.js — 参数化单导联心电信号模拟器
 *
 * 设计要点
 *  · 每个心搏由 P/Q/R/S/T 五个高斯核叠加而成，波形参数按心搏类型取值；
 *  · 节律层（rhythm）先排布心搏时刻表，波形层（render）再逐搏叠加；
 *  · 伪差层（artifact）加入基线漂移、呼吸性窦性心律不齐、肌电噪声与工频干扰；
 *  · 全部随机源来自可播种 PRNG，同一种子必然复现同一条曲线。
 *
 * 该模拟器同时服务于两个用途：界面演示的预设病例，以及离线实验数据集的批量生成。
 * 它是"可复现的模拟数据"，不是真实患者记录。
 * ------------------------------------------------------------------ */
(function (root) {
  'use strict';
  var NS = root.CardioCore = root.CardioCore || {};

  var CLASSES = [
    { id: 'NSR',    label: '窦性心律',     short: 'NSR',    tone: 'ok' },
    { id: 'STACHY', label: '窦性心动过速', short: 'S-TACHY', tone: 'warn' },
    { id: 'SBRADY', label: '窦性心动过缓', short: 'S-BRADY', tone: 'warn' },
    { id: 'PAC',    label: '房性早搏',     short: 'PAC',    tone: 'warn' },
    { id: 'PVC',    label: '室性早搏',     short: 'PVC',    tone: 'bad' },
    { id: 'AF',     label: '心房颤动',     short: 'AF',     tone: 'bad' }
  ];

  /* 心搏形态参数（单位 mV / 秒）。
     p/q/r/s/t: [幅值, 相对 R 的中心偏移, 高斯宽度] */
  var MORPH = {
    N: {
      p: [0.115, -0.190, 0.030], q: [-0.095, -0.032, 0.011],
      r: [1.100, 0.000, 0.016],  s: [-0.230, 0.034, 0.014],
      t: [0.320, 0.300, 0.070],  qrs: 0.082
    },
    A: { /* 房性早搏：P 形态异位且提前，QRS 基本正常 */
      p: [0.085, -0.135, 0.024], q: [-0.080, -0.030, 0.011],
      r: [1.040, 0.000, 0.016],  s: [-0.210, 0.032, 0.014],
      t: [0.250, 0.280, 0.065],  qrs: 0.084
    },
    V: { /* 室性早搏：QRS 宽大畸形，无 P 波，T 波与主波方向相反 */
      p: null,                    q: [0.150, 0.020, 0.020],
      r: [-1.450, 0.000, 0.028],  s: [0.420, 0.062, 0.026],
      t: [-0.480, 0.360, 0.095],  qrs: 0.148
    },
    F: { /* 房颤：无 P 波，QRS 同正常 */
      p: null,                    q: [-0.095, -0.032, 0.011],
      r: [1.080, 0.000, 0.016],   s: [-0.225, 0.034, 0.014],
      t: [0.300, 0.295, 0.070],   qrs: 0.082
    }
  };

  /* ---------------- 随机数 ---------------- */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    var u = 1 - rng(), v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /* ---------------- 节律层 ---------------- */
  /* 返回 [{t, type, rr}]，t 为 R 波中心（秒），type ∈ N/A/V/F */
  function rhythmPlan(kind, o, rng) {
    var beats = [];
    var hr = o.hr, t = o.phase || 0.55, i = 0;
    var base = 60 / hr;
    var guard = 0;
    while (t < o.duration + 0.8 && guard++ < 4000) {
      var rr, type = 'N';
      if (kind === 'AF') {
        /* afSpread 控制 RR 的不规则程度：0.68 为典型"绝对不齐"，
           0.40 则接近规整化房颤，用于覆盖临床上确实存在的边界表现 */
        var sp = o.afSpread || 0.68;
        rr = base * (1 - sp / 2 + sp * rng());
        type = 'F';
      } else if (kind === 'PVC') {
        var k = o.ectopicEvery || 4;
        if (i > 0 && i % k === 0) {
          rr = base * (0.52 + 0.10 * rng());
          type = 'V';
        } else if (i > 0 && beats[beats.length - 1].type === 'V') {
          rr = base * 1.55;                 /* 代偿间歇 */
        } else {
          rr = base * (1 + o.hrv * Math.sin(2 * Math.PI * i / 6.2)) * (1 + 0.02 * gauss(rng));
        }
      } else if (kind === 'PAC') {
        var ke = o.ectopicEvery || 4;
        if (i > 0 && i % ke === 0) {
          rr = base * (0.62 + 0.08 * rng());
          type = 'A';
        } else if (i > 0 && beats[beats.length - 1].type === 'A') {
          rr = base * 1.18;                 /* 非代偿间歇 */
        } else {
          rr = base * (1 + o.hrv * Math.sin(2 * Math.PI * i / 6.2)) * (1 + 0.02 * gauss(rng));
        }
      } else {
        rr = base * (1 + o.hrv * Math.sin(2 * Math.PI * i / 6.2)) * (1 + 0.025 * gauss(rng));
      }
      t += rr;
      beats.push({ t: t, type: type, rr: rr, index: i });
      i++;
    }
    return { beats: beats, base: base };
  }

  /* ---------------- 波形层 ---------------- */
  function addGauss(x, fs, t0, amp, sigma) {
    if (!amp) return;
    var n = x.length;
    var lo = Math.max(0, Math.floor((t0 - 3.2 * sigma) * fs));
    var hi = Math.min(n - 1, Math.ceil((t0 + 3.2 * sigma) * fs));
    var inv = 1 / (2 * sigma * sigma);
    var c = 0;
    for (var i = lo; i <= hi; i++) {
      var dt = i / fs - t0;
      /* 高斯尾在 3.2σ 处截断，加一个余弦窗保证连续 */
      var w = 0.5 * (1 + Math.cos(Math.PI * Math.min(1, Math.abs(dt) / (3.2 * sigma))));
      c += 0;
      x[i] += amp * Math.exp(-dt * dt * inv) * (w * 0.86 + 0.14);
    }
  }

  function renderBeat(x, fs, beat, morphShift) {
    var m = MORPH[beat.type] || MORPH.N;
    var jitter = morphShift || 0;
    function put(deg, scale) {
      if (!deg) return;
      addGauss(x, fs, beat.t + deg[1] + jitter, deg[0] * scale, deg[2]);
    }
    put(m.p, 1); put(m.q, 1); put(m.r, 1); put(m.s, 1); put(m.t, 1);
  }

  /* ---------------- 伪差层 ---------------- */
  function addArtifacts(x, fs, o, rng) {
    var n = x.length, i, t;
    /* 呼吸性基线漂移：0.18–0.35 Hz 正弦 + 缓慢趋势 */
    var f1 = 0.18 + 0.16 * rng(), p1 = rng() * 6.283;
    var amp1 = o.wander;
    for (i = 0; i < n; i++) {
      t = i / fs;
      x[i] += amp1 * Math.sin(6.283 * f1 * t + p1);
      x[i] += amp1 * 0.35 * Math.sin(6.283 * 0.05 * t + 1.1);
    }
    /* 房颤的 f 波：3–8 Hz 不规则起伏。粗大的 f 波会被 P 波检测器误认，
       幅度因此作为逐例参数，用来覆盖"粗颤"与"细颤"两种表现。 */
    if (o.fWaves) {
      var fa = [4.6 + rng(), 6.2 + rng() * 0.8, 7.4 + rng()];
      var famp = o.fAmp || 0.030;
      for (i = 0; i < n; i++) {
        t = i / fs;
        x[i] += famp * Math.sin(6.283 * fa[0] * t) +
                famp * 0.8 * Math.sin(6.283 * fa[1] * t + 0.8) +
                famp * 0.6 * Math.sin(6.283 * fa[2] * t + 2.0);
      }
    }
    /* 肌电噪声 */
    if (o.noise > 0) {
      for (i = 0; i < n; i++) x[i] += o.noise * gauss(rng);
    }
    /* 50 Hz 工频干扰 */
    if (o.lineNoise > 0) {
      for (i = 0; i < n; i++) x[i] += o.lineNoise * Math.sin(6.283 * 50 * i / fs + 0.4);
    }
    return x;
  }

  /* ---------------- 对外的模拟入口 ---------------- */
  function simulate(opts) {
    var o = {
      kind: 'NSR',
      duration: 10,
      fs: 250,
      hr: 72,
      hrv: 0.03,
      noise: 0.012,
      wander: 0.055,
      lineNoise: 0.0,
      ectopicEvery: 4,
      seed: 20261214,
      phase: 0.55,
      clean: false
    };
    for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];

    if (o.kind === 'STACHY') o.hr = o.hr === 72 ? 148 : o.hr;
    if (o.kind === 'SBRADY') o.hr = o.hr === 72 ? 45 : o.hr;
    if (o.kind === 'AF') { o.fWaves = true; o.hrv = 0; }

    var rng = mulberry32(o.seed);
    var plan = rhythmPlan(o.kind, o, rng);
    var n = Math.round(o.duration * o.fs);
    var x = new Float32Array(n);

    for (var b = 0; b < plan.beats.length; b++) {
      var bt = plan.beats[b];
      if (bt.t < -0.6 || bt.t > o.duration + 0.6) continue;
      /* 逐搏施加 5% 形态扰动，避免所有心搏完全同形 */
      renderBeat(x, o.fs, bt, 0.006 * gauss(rng));
    }
    if (!o.clean) addArtifacts(x, o.fs, o, rng);

    var beats = plan.beats.filter(function (b) { return b.t >= 0 && b.t <= o.duration; });
    return {
      signal: x,
      fs: o.fs,
      duration: o.duration,
      beats: beats.map(function (b) {
        return { t: b.t, type: b.type, index: b.index, rr: b.rr };
      }),
      truth: {
        rPeaks: beats.map(function (b) { return Math.round(b.t * o.fs); }),
        rhythm: o.kind,
        hrTrue: 60 / plan.base
      },
      meta: {
        kind: o.kind, hr: o.hr, hrv: o.hrv, noise: o.noise,
        wander: o.wander, fs: o.fs, duration: o.duration, seed: o.seed
      }
    };
  }

  /* 内置演示病例 */
  var PRESETS = [
    { id: 'p-nsr',   kind: 'NSR',    title: '窦性心律 · 静息',     hr: 71,  hrv: 0.035, noise: 0.010, wander: 0.050, seed: 101, note: '各间期规整，P 波清晰' },
    { id: 'p-rsa',   kind: 'NSR',    title: '窦性心律 · 呼吸性不齐', hr: 68,  hrv: 0.14,  noise: 0.014, wander: 0.075, seed: 202, note: 'RR 随呼吸周期波动' },
    { id: 'p-tachy', kind: 'STACHY', title: '窦性心动过速',         hr: 152, hrv: 0.02,  noise: 0.012, wander: 0.040, seed: 303, note: '心率 > 100 bpm，P 波与 T 波靠近' },
    { id: 'p-brady', kind: 'SBRADY', title: '窦性心动过缓',         hr: 44,  hrv: 0.03,  noise: 0.011, wander: 0.055, seed: 404, note: '心率 < 60 bpm，间期延长' },
    { id: 'p-af',    kind: 'AF',     title: '心房颤动',             hr: 96,  hrv: 0,     noise: 0.016, wander: 0.060, seed: 505, note: 'P 波消失，RR 绝对不齐' },
    { id: 'p-pvc',   kind: 'PVC',    title: '频发室性早搏',         hr: 76,  hrv: 0.03,  noise: 0.013, wander: 0.050, ectopicEvery: 4, seed: 606, note: '宽大畸形 QRS，代偿间歇' },
    { id: 'p-pac',   kind: 'PAC',    title: '房性早搏',             hr: 79,  hrv: 0.03,  noise: 0.012, wander: 0.050, ectopicEvery: 5, seed: 707, note: '提前出现的异位 P 波' },
    { id: 'p-noise', kind: 'NSR',    title: '窦性心律 · 运动伪差',   hr: 88,  hrv: 0.06,  noise: 0.045, wander: 0.190, lineNoise: 0.035, seed: 808, note: '强基线漂移与肌电干扰，考察稳健性' }
  ];

  function preset(id) {
    for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
    return null;
  }

  /* 数据集批量生成：同一类别下随机化入组参数，扩大类内多样性。
     参数区间按临床可见的表现范围设定，并刻意保留类别之间的重叠：窦性心律
     允许明显的呼吸性心律不齐，房颤允许粗大 f 波与较规整的 RR，早搏类允许
     10 秒内仅出现 1–2 次异位搏动。若不做这种扩展，六类样本在特征空间里
     几乎线性可分，得到的准确率没有参考价值。 */
  function sampleClass(classId, index) {
    var seed = 7000 + index * 37 + classId.length * 11;
    var rng = mulberry32(seed);
    var o = {
      kind: classId, seed: seed, duration: 10, fs: 250,
      hrv: 0.02 + 0.18 * rng(),
      noise: 0.008 + 0.042 * rng(),
      wander: 0.035 + 0.150 * rng(),
      lineNoise: rng() < 0.25 ? 0.02 : 0,
      ectopicEvery: 3 + Math.floor(rng() * 7),
      afSpread: 0.40 + 0.28 * rng(),
      fAmp: 0.020 + 0.035 * rng()
    };
    if (classId === 'NSR')    o.hr = 62 + 28 * rng();
    if (classId === 'STACHY') o.hr = 118 + 42 * rng();
    if (classId === 'SBRADY') o.hr = 38 + 14 * rng();
    if (classId === 'PAC')    o.hr = 62 + 26 * rng();
    if (classId === 'PVC')    o.hr = 62 + 30 * rng();
    if (classId === 'AF')     o.hr = 78 + 46 * rng();
    return o;
  }

  NS.CLASSES = CLASSES;
  NS.PRESETS = PRESETS;
  NS.MORPH = MORPH;
  NS.CLASS_MAP = CLASSES.reduce(function (m, c) { m[c.id] = c; return m; }, {});
  NS.mulberry32 = mulberry32;
  NS.gauss = gauss;
  NS.simulate = simulate;
  NS.preset = preset;
  NS.sampleClass = sampleClass;
})(typeof globalThis !== 'undefined' ? globalThis : this);

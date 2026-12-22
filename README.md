# CardioLens

> **在线体验：** [https://komatsu-nana-cpu.github.io/cardiolens/](https://komatsu-nana-cpu.github.io/cardiolens/)
>
> 无需下载、安装依赖或配置环境，直接通过浏览器即可使用。

CardioLens 是一个完全离线运行的可解释心电节律判读工作台：单页应用，零第三方依赖，信号模拟、R 峰检测、特征提取、模型推理与单特征替换敏感度计算全部在浏览器内完成。适合院内网、隔离机房与课堂演示环境，记录不出本机。

界面截图见 `docs/screenshots/`，均在工作台 1440 × 1000 视口、2 倍设备像素比下截取。

### 窦性心律

![窦性心律病例](docs/screenshots/case-nsr.png)

### 心房颤动

![心房颤动病例](docs/screenshots/case-af.png)

P 波消失、RR 间期绝对不齐；检查器右侧的概率分布为模型输出，单特征替换敏感度按 logit 空间计算，排在前位的是 PR 间期抖动与 pNN50。

### 室性早搏

![室性早搏病例](docs/screenshots/case-pvc.png)

## 界面

界面是一张三栏临床工作台：

- 左栏：8 例参数化演示病例，以及可调心率、噪声与节律的记录生成器。
- 中栏：300 px 高的单导联波形舞台、逐搏测量表、RR 序列 / RR 直方图 / Poincaré 散点、HRV 指标。
- 右栏：判读结论、六类概率分布（模型输出）、六项关键特征、top-6 单特征替换敏感度与规则层依据。

页面使用原生 DOM、Canvas 2D 与手写 CSS，不加载网络字体、图标库或图表库。字体回退到系统自带的 Georgia、Consolas、宋体与雅黑。

## 功能

| 模块 | 说明 |
| --- | --- |
| 波形舞台 | 0.2 s / 1 mV 心电纸网格，1.25 px 描迹，R 峰编号，宽 QRS 底色，鼠标电压游标 |
| 显示窗口 | 2 s / 5 s / 10 s 三档，支持 − / + 步进与拖拽平移 |
| 标尺 | 单击 R 峰或逐搏表行，显示该搏的 P、QRS、T 测量标尺 |
| 逐搏表 | 时刻、RR、QRS 宽度、幅度、P 波、T 波与自动判定；行悬停与波形高亮联动 |
| 节律图 | RR 序列折线、20 箱 RR 直方图、Poincaré 散点，均带均值或等值参考线 |
| HRV | SDNN、RMSSD、pNN50、三角指数、RR 熵、平均心率 |
| 判读 | 6 类 MLP 概率 + 纯阈值规则层对照，不一致时显式提示 |
| 解释 | 21 维特征的单特征替换敏感度（模型输出，logit 空间 Δlogit），按绝对值取前 6 展示，正负贡献分色 |
| 记录生成 | 心率 40–180 bpm、噪声 0–0.06 mV、6 类节律，按新种子生成 10 s 记录 |
| 报告 | 导出 Markdown，包含病例参数、HRV、结论、概率与 top-5 敏感度 |
| 降级 | 模型权重缺失时保留规则判读，概率与敏感度区给出明确说明 |

## 快速开始

无需构建、无需安装依赖。

1. 直接双击 `index.html`。所有脚本均为经典 `<script src>`，波形数据由页面内的模拟器生成，不读取本地文件，因此 `file://` 下可用。
2. 或在项目目录启动一个静态服务器：

```bash
python -m http.server 8000
```

然后浏览本机 8000 端口。

首次打开即可看到一条模拟心电波形，不需要点任何“开始”按钮。

## 测试

```bash
node tests/run.js
```

当前为 118 条断言，覆盖：权重结构与导出等价性、模拟器确定性、R 峰检测、特征提取、QRS 宽度、模型推理、数据集与 JS/Python 一致性、单特征替换解释。测试读取仓库内的 `training/dataset.jsonl` 与 `model/metrics.json`，不需要重新训练。

## 复现论文实验与图 6-3

以下命令均在仓库根目录执行。Node.js 部分是零依赖的；Python 训练与绘图部分使用 `requirements.txt`：

```bash
node tools/occlusion-prob.js
node tools/dump-ecg.js
python tools/make_fig_6_3.py
```

- **概率空间单特征替换统计**：`tools/occlusion-prob.js` 读取 `training/dataset.jsonl` 中 480 条 `test` 记录与当前 `model/weights.js`，固定每条记录的原预测类别，逐维把特征替换为训练集均值并统计 |Δp|，输出 `docs/occlusion-probability.json`。论文 §6.6 的概率空间对照指向此脚本；它不负责画图 6-3。
- **logit 空间图 6-3**：先在仓库根目录运行 `node tools/dump-ecg.js`，用当前仓库的模型和模拟器计算 p-af、p-pvc 等预置病例的单特征替换 Δlogit，写入 `data/ecg-analysis.json`；再运行 `python tools/make_fig_6_3.py`，由 `tools/make_fig_6_3.py` 读取该数据并调用 `tools/figkit.py` 重画 `docs/figures/fig-6-3.png`。图 6-3 的实际绘图脚本与输入数据都在本仓库内。
- **依赖**：`pip install -r requirements.txt`。仓库内已保存模型权重、训练数据、`data/ecg-analysis.json` 与多份截图，因此上述复算命令不需要重新训练；若要重新生成数据或权重，可按 `docs/experiments.md` 第 10 节的顺序运行 `node tools/gen-dataset.js`、`python training/train.py` 与 `python training/baselines.py`。

![图 6-3 单特征替换敏感度（logit 空间）](docs/figures/fig-6-3.png)

## 算法管线

1. **预处理**：0.5 Hz 双二阶高通去基线漂移，50 Hz 陷波，5–15 Hz 带通；滤波器为手写 biquad 级联。
2. **R 波检测**：Pan-Tompkins 变体——差分、平方、150 ms 移动窗积分、自适应双阈值、漏检回搜，最后回到去基线信号上精定位 R 峰。
3. **21 维特征**：节律层（心率、RR 变异、RMSSD、pNN50、熵、提前/长间歇占比、自相关）与形态层（QRS 宽度族、逐搏相关、P 波检出率、PR 抖动、幅度、宽 QRS 占比）。
4. **模型层**：训练侧导出的小型 MLP（21 → 32 → 16 → 6，ReLU），浏览器端做纯前向与 softmax，输出 NSR / STACHY / SBRADY / PAC / PVC / AF 六类概率（界面上标注为模型输出）。
5. **规则层**：只用通用临床界值与标定集分位数做阈值判断，作为模型结论的可解释对照，不参与临床决策。
6. **单特征替换敏感度**：逐维把特征替换成训练集均值，重跑前向，记录原预测类别在 logit 空间的变化量 Δlogit（概率差在饱和模型上多数接近零、少数骤降，不适合排序），按绝对值排序。

## 目录结构

```
cardiolens/
├─ index.html                 页面骨架与脚本装载顺序
├─ assets/
│  ├─ style.css               共用设计基底（原样复制）
│  └─ app.css                 本项目版式、波形舞台与检查器样式
├─ js/
│  ├─ app.js                  启动、状态、防抖分析、事件、报告导出
│  ├─ core/
│  │  ├─ util.js              数值工具
│  │  ├─ ecg.js               参数化心电模拟器与 8 个预设病例
│  │  ├─ dsp.js               滤波、R 峰检测
│  │  ├─ features.js          逐搏测量、21 维特征、规则层
│  │  ├─ model.js             浏览器端 MLP 前向与单特征替换解释
│  │  └─ explain.js           模型 / 规则 / 敏感度的界面适配与降级
│  └─ ui/
│     ├─ dom.js               DOM 构造、数字格式、Canvas DPR 适配
│     ├─ leftList.js          病例列表与生成器
│     ├─ waveform.js          网格、描迹、标记、游标、缩放平移
│     ├─ beatTable.js         逐搏表
│     ├─ miniCharts.js        RR 折线 / 直方图 / Poincaré
│     └─ inspector.js         右栏四区块
├─ model/
│  ├─ weights.js              模型权重（供 index.html 直接加载）
│  ├─ weights.json            同一份权重的数据文件
│  └─ metrics.json            离线评测指标
├─ requirements.txt            Python 依赖（训练与图 6-3）
├─ training/                  训练脚本与模拟数据集
├─ tools/
│  ├─ occlusion-prob.js       # 概率空间单特征替换复算
│  ├─ dump-ecg.js             # 图 6-3 的 logit 解释数据、噪声扫描
│  ├─ make_fig_6_3.py         # 重画图 6-3
│  ├─ figkit.py               # 绘图辅助
│  └─ ...                     # 其它标定、检测与调试脚本
├─ data/
│  └─ ecg-analysis.json       # dump-ecg.js 的输出
├─ tests/                     核心管线测试
└─ docs/
   ├─ experiments.md
   ├─ occlusion-probability.json
   ├─ figures/fig-6-3.png
   └─ screenshots/
```

## 数据说明

**全部记录由参数化模拟器生成，不是真实患者数据。**

- 每个心搏由 P/QRS/T 高斯核叠加，节律层先排布心搏时刻表，再逐搏渲染波形。
- 基线漂移、呼吸性窦性心律不齐、肌电噪声、50 Hz 工频干扰均可配置。
- 随机源为可播种 PRNG；同一组参数与种子必然复现同一条曲线。
- 训练集、验证集与报告示例均来自同一模拟器，因此模型在演示病例上的表现不代表真实临床性能。
- 导出的 Markdown 报告首段与数据说明都会再次标注“参数化模拟、非真实患者数据”。

本项目不包含、不采集、也不上传任何患者信息。

## 性能

以下两组数字口径不同，分别列出。Node.js 实测用于比较算法阶段，浏览器实测反映界面内的真实耗时。

| 阶段 | Node.js 实测（预热后，中位数） | 浏览器界面实测（Chrome 159 headless，1366×768） |
| --- | --- | --- |
| R 峰检测 | 0.07 ms | 小于 1 至 3 ms |
| 21 维特征 | 0.19 ms | 小于 1 至 4 ms |
| 模型推理 | 0.003 ms | 顶栏“推理”包含规则层与 21 次单特征替换，小于 1 至 3 ms |
| 单特征替换解释（21 次前向） | 0.054 ms | 同上 |
| 完整管线 | 0.47 ms | 首例冷启动检测 2 ms / 特征 1–2 ms / 推理 1–3 ms；切换病例后回到毫秒级 |

Node.js 实测由 `node tools/bench.js` 得到（6 类 × 6 条，每项重复 5 次取中位数）。浏览器实测为在 Chrome 159 headless、1366×768 下打开页面后读取顶栏由 `performance.now()` 计算并显示的值；顶栏按整数毫秒显示，低于 1 ms 时显示“<1 ms”。浏览器数字来自一次单机抽查，未覆盖不同设备与浏览器版本。界面会在 10 s 记录上实时执行完整管线，无需加载提示。Canvas 按 devicePixelRatio 缩放，Retina 屏下描迹与文字保持清晰。

## 局限

- 单导联、六类别，不能替代 12 导联心电图与完整节律分析。
- 波形形态是简化模型，PVC、PAC、AF 的形态多样性远低于真实患者。
- 规则阈值取自通用界值与模拟标定集，未做临床验证。
- 训练数据全部来自模拟器，模型在真实记录上的泛化能力未知，且对模拟病例常给出接近饱和的概率（测试集 92.5% 的原预测类别概率不低于 0.99）。
- 不提供随访、用药、导联错接等临床上下文，也没有数据持久化；生成记录只存在于当前会话。
- 界面主要面向桌面浏览器，未针对触屏与窄屏做完整适配。

## 许可

MIT License，见 `LICENSE`。

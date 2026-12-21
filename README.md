# Cloud FAI Scout

> GitHub 仓库：https://github.com/RuthlessCreature/Profile-Compare （应用名 Cloud FAI Scout；点云比较 / FAI Scout App）

> 独立 Mac 小程序：用 golden sample 注册多产品点云，找出 FAI 未覆盖的重复局部偏差，并生成“候选测量项 / 建议管控尺寸 / 建议 MSOP”供工程师评审。

本项目与 TAOKAN 无代码依赖，数据、分析、UI、LLM 配置全部在本目录内。候选测量项不是已批准 FAI、不是测量结果、不会自动写入正式 MSOP / 控制计划 / Venus XML。

## 1. 它做什么

输入：

- Golden sample：data/golden/golden.ply（30,522 点，源自 613-13599 FAI3 区域的 CAD 派生点云截取）
- 50 个普通 sample：data/samples/sample01.ply … sample50.ply
- 现有测量项：data/existing_fai/FAI3.json（FAI3 = BL INNER PROFILE，Q29-Q33）

处理：

1. 将每个 sample 用 RANSAC 对应点 + inlier 刚体拟合注册到 golden 姿态（同拓扑/点数）；点数不同回退 ICP。
2. 计算每个点的法向残差，并用鲁棒低阶平面去除配准残余的全局 tilt/offset。
3. 统计每个 golden 点位的跨样本残差支持度，空间聚类得到系统候选测量项与单件异常簇。
4. 对每个系统候选：判断是否落在现有 FAI3 覆盖半径内；生成候选测量项、建议管控尺寸、5 点建议 MSOP、理由与风险。
5. 可选调用 Strata 大模型细化建议（OpenAI-compatible 接口，可配置）。
6. 在 3D 视图叠加 golden、当前 sample、残差热图、FAI3 点、候选区域和异常簇。

输出：

- UI 候选列表与候选详情
- data/analysis/analysis.json
- 可下载 Markdown / JSON 报告
- 所有候选均标记 proposed_for_review / 待评审

## 2. 启动

### 2.1 从源码运行（仓库内）

需要 Python 3.11+；首次：

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    ./run.command

- 默认原生 Mac 窗口（pywebview）
- 原生窗口不可用时自动回退系统浏览器
- 强制浏览器：./run-browser.command

### 2.2 预编译 Mac App

预编译 Mac App 不放进 git 仓库，已发布到 GitHub Releases：

    https://github.com/RuthlessCreature/Profile-Compare/releases/tag/v1.0.0
    https://github.com/RuthlessCreature/Profile-Compare/releases/download/v1.0.0/Cloud-FAI-Scout-macOS.zip

App 内置独立 Python 环境、数据、前端和分析代码，不依赖 TAOKAN 目录。首次打开如提示“未验证的开发者”，右键 → 打开即可。

## 3. Strata 大模型配置

默认：

    Base URL: http://127.0.0.1:8081
    Model:    qwen3.8-flash-next-iq2_xs
    Backend:  strata-native

右上角 Strata 设置可修改 Base URL / Model / Backend / API Key，并测试连接。

接口：

    GET  /health
    GET  /v1/models
    POST /v1/chat/completions

- Strata 可用：点击“让 Strata 生成建议”，AI 结果只更新候选建议字段，仍标待评审。
- Strata 不可用：自动保留本地规则候选建议，显示 Strata 未连接 · 本地规则；不会阻塞分析。
- 已用本地 mock Strata 验证完整链路，证据见 qa/evidence/ui-strata.png、qa/evidence/llm-propose-candidate.json。

LLM 只收到候选统计摘要与 FAI 信息，不接收原始点云；不允许输出已批准或正式公差。

## 4. 50 个假点云

生成脚本：tools/generate_dataset.py；ground truth：qa/ground_truth.json（只用于 QA，不参与 App 分析）。

Golden：data/golden/golden.ply（30,522 点，613-13599 FAI3 CAD 坐标截取）。

每个 sample：

- 刚体夹具姿态：X/Y tilt ±0.7°，Z yaw ±0.4°，平移 X/Y ±0.22 mm，Z ±0.10 mm
- 测量噪声：σ = 0.0035 mm
- 局部缺陷：沿 golden 法向的高斯凸起/凹陷
- 系统缺陷（FAI3 覆盖外）：

| 区域 | 位置 (CAD XY) | 类型 | 幅值 | 出现 |
|---|---|---|---|---:|
| SYS-A 上侧局部凹陷 | 25.36, -53.60 | dent | -0.20 mm | 28/50 (56%) |
| SYS-B 左侧局部凸起 | 23.51, -56.03 | bump | +0.17 mm | 27/50 (54%) |
| SYS-C 左下局部凹陷 | 24.20, -59.93 | dent | -0.22 mm | 25/50 (50%) |

- 单件缺陷：每个 sample 1–2 个随机位置/幅值/尺寸，共 66 个；避开 FAI3 附近和系统区域。
- FAI3 覆盖：BL INNER PROFILE Q29-Q33，覆盖半径 1.5 mm；三个系统区域距 FAI3 约 3.2–6.3 mm。

## 5. 检测参数

写入 data/analysis/analysis.json 的 detection.params：

    residual_threshold_mm      0.09
    support_threshold          0.40
    cluster_radius_mm          0.80
    occurrence_threshold_mm    0.12
    min_systematic_points      15
    single_sample_threshold_mm 0.10
    min_single_points          10
    FAI coverage radius        1.50 mm

候选 occurrence = 该候选区域内单件峰值残差 > 0.12 mm 的 sample 数；support = occurrence / total_samples。

## 6. QA 结果

qa/evaluate.py 对照隐藏 ground truth：

    配准（50 件）：
      mean angle error       0.049°
      max angle error        0.116°
      mean translation error 0.043 mm
      max translation error  0.105 mm

    系统候选：3/3 检出，0 个额外系统候选

    CAND-01 左侧局部凸起：28/50，SYS-B 27/50，中心误差 0.348 mm
    CAND-02 左下局部凹陷：27/50，SYS-C 25/50，中心误差 0.224 mm
    CAND-03 上侧局部凹陷：26/50，SYS-A 28/50，中心误差 0.254 mm

    单件异常召回：31/66（0.47）
      与系统候选区域重叠的单件缺陷会被归入系统候选，不重复作为单件候选。

完整数据：qa/evaluation.json。

## 7. 界面

- 左：Golden、50 个 sample、现有 FAI3（测量方式/点位/覆盖半径）。
- 中：3D 点云；偏差热图 / 仅样本 / Golden；阈值；只看超阈值；叠加 golden；FAI3 与候选标记；拖动旋转、滚轮缩放、右键平移；俯视/重置。
- 右：候选测量项列表；候选详情（统计、FAI 覆盖、建议管控、建议 MSOP 点位、AI 建议）；当前样本异常簇。
- 顶：数据集、Strata 连接状态、导入数据、Strata 设置、导出报告。

截图见 qa/evidence/。

## 8. 导入自己的数据

右上角导入数据：

1. Golden：替换 data/golden/golden.ply
2. Samples：多选 PLY，追加到 data/samples/ 和 index.json
3. 现有 FAI：上传 JSON（feature / method / points，每点 cad_x_mm / cad_y_mm）

上传后点击“重新分析”。点数不同时配准自动使用 ICP 回退；检测参数可在 app/analysis.py 调整。

## 9. 边界与声明

- 候选 ≠ FAI：所有候选都是 proposed_for_review；不自动写入正式 FAI、图纸、MSOP、控制计划或 Venus XML。
- fake cloud：当前 50 个 sample 与 golden 都是 CAD 派生开发点云，不是实测扫描数据。
- Z 映射：项目校准确认没有经过验证的 source Z → CAD Z 变换；候选点位 ALI_ABC XY 由校准反算，Z 保留 CAD 值，ali_abc_z_mm=null，需工程确认。
- 单件异常：只做提示，不单独成为系统候选测量项；是否升级为 FAI 需工程判断。
- Strata：只用于细化候选建议，不参与数据修改、不批准 FAI；未连接时使用本地规则。
- 独立：代码不 import TAOKAN；仅复用公开 Three.js vendor 库（见 web/vendor/THREE-LICENSE.txt）。

## 10. 目录

    app.py                     启动器（原生窗口 / 浏览器）
    app/analysis.py            配准、残差、缺陷聚类、候选/MSOP 建议
    app/llm.py                 Strata/OpenAI-compatible 适配
    app/server.py              FastAPI 本地 API + 静态前端
    web/                       前端（Three.js 3D、候选 UI）
    data/golden/golden.ply     Golden sample
    data/samples/              sample01..sample50 + index.json
    data/existing_fai/FAI3.json
    data/frame_transform.json  ALI_ABC -> CAD XY 校准
    data/analysis/             analysis.json + residuals.npy
    data/settings.json         Strata 配置
    tools/generate_dataset.py  50 个假点云生成器
    qa/ground_truth.json       隐藏 GT（仅 QA）
    qa/evaluate.py             QA 评估
    qa/evaluation.json         QA 结果
    qa/mock_strata.py          本地 mock Strata 测试服务
    qa/evidence/               截图与 LLM 链路证据
    dist/Cloud FAI Scout.app   独立 Mac App

## 11. 当前验证状态

- 50 samples 生成：完成
- 配准：50/50，平均角度误差 0.049°，平均平移误差 0.043 mm
- 系统候选：3/3，support 52%–56%，0 误报
- 单件异常：31/66 召回（部分与系统区域重叠被吸收）
- UI：Chrome/Edge 渲染与交互通过；3D 渲染、样本切换、候选切换、Strata 设置/调用、导出、导入
- 原生 Mac App：已实际启动并截图（qa/evidence/ui-native.png），窗口标题 Cloud FAI Scout；分发 zip：deliverables/Cloud-FAI-Scout-macOS.zip
- 上传接口：Golden / Samples / FAI 上传已实际调用并恢复测试数据；报告导出已实际生成 Markdown
- Strata：本地 mock 完整链路通过；真实 Strata 默认地址 127.0.0.1:8081，当前环境未运行，App 自动回退本地规则
- 未做：真实扫描点云验证、正式 FAI 变更流程、MSOP 自动写入、Venus XML 生成（按设计不做）

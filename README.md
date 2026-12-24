## 0. 三窗口版（2026-12-24）

- 界面左上角显式展示 **V-GENERATION** 品牌 logo；三个窗口共用同一视觉系统。
- 打开 Cloud FAI Scout.app 会同时弹出三个原生 Mac 窗口（3 屏时左→右各占一屏：**Cloud FAI Scout / i追溯 / 缺陷分析**；少于 3 屏时自动错位叠放）：
  1. **Cloud FAI Scout · 点云候选测量项**：原有的点云 / 残差 / 候选测量项工作台；
  2. **i追溯 · 缺陷追溯**：/trace，单样本异常 → 异常簇 → 候选 → FAI 覆盖判断 → 新增测量项的证据链；含可旋转点云、候选命中带、样本切换；
  3. **缺陷分析 · 缺陷分析**：/analyze，支持度 / 异常簇构成 / 残差分布 / 空间分布 / 命中矩阵 / 配准质量 / 分析结论。
- 技术实现：launcher 启动本地 API，再拉起 3 个单窗口辅助进程（每个窗口原生定位到对应屏幕，避免 macOS 多窗口竞态）；--browser 可退回三个浏览器标签页。
- 截图：deliverables/screenshots/01_scout.png、02_trace.png、03_analyze.png；分发包：deliverables/Cloud-FAI-Scout-macOS.zip。
- 本次交付/下载的 App 内置 613-13599 FAI3 Cloud Sample Set（50 samples / 3 候选 / 90 异常簇）；源码目录 data/ 仍是 knob 100 samples 开发集；新页面全部按 /api/state 数据驱动。

# Cloud FAI Scout

> 点云比较 / 局部偏差候选测量项 App：把 golden sample 与多件点云配准，找出重复出现的局部偏差，并给出候选测量项、建议管控尺寸和建议 MSOP，供工程师评审。

GitHub 仓库：https://github.com/RuthlessCreature/Profile-Compare （应用名 Cloud FAI Scout）

本仓库是一套独立可运行的开发示例：数据、分析、UI、LLM 配置都在本目录内。候选测量项不是已批准 FAI、不是测量结果，不会自动写入正式 MSOP、控制计划或检测程序。

## 1. 数据集

当前数据集是一个**电位器旋钮（Potentiometer knob，A15x17-PK-AB-K-I）**的假点云示例，用于点云比较和候选测量项演示：

- 原始模型：data/source/knob.stp；采样网格：data/source/knob.stl
- Golden：data/golden/golden.ply，30,000 个点，按面积均匀采样自旋钮 CAD 网格
- 缺陷点云：data/samples/sample001.ply … sample100.ply，共 **100 个带缺陷的假点云**
  - 每件带小幅夹具位姿（旋转/平移）和 0.0035 mm 测量噪声
  - 3 类系统缺陷：上侧局部凹陷（56/100）、中部局部凸起（54/100）、下侧局部凹陷（50/100）
  - 133 个单件局部异常（每件 1–2 个），分布在系统缺陷区域之外
- 现有参考测量：data/existing_fai/REF-01.json，旋钮顶面外缘 5 点参考轮廓（示例基线），覆盖半径 1.5 mm；候选需落在其覆盖半径外才进入“可能新增测量项”
- 所有数据都是 CAD 派生/合成的开发数据，不是实测扫描数据，也不对应任何真实产线或客户项目

数据重新生成：

    python3 tools/generate_dataset.py

生成脚本会重写 golden、100 个 sample、data/existing_fai/REF-01.json、data/dataset.json、data/frame_transform.json 和 qa/ground_truth.json。

## 2. 启动

### 2.1 从源码运行

需要 Python 3.11+；首次：

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    ./run.command

- 默认原生 Mac 窗口（pywebview）
- 原生窗口不可用时自动回退系统浏览器
- 强制浏览器：./run-browser.command

### 2.2 预编译 Mac App

预编译 Mac App 不放进 git 仓库，发布在 GitHub Releases：

    https://github.com/RuthlessCreature/Profile-Compare/releases/latest

App 内置独立 Python 环境、数据、前端和分析代码，不依赖外部仓库。

首次打开（下载的 App 会被 macOS 隔离）：

1. 解压后把 Cloud FAI Scout.app 拖到“应用程序”（或直接右键 → 打开）
2. 若提示“未验证的开发者”：右键 App → 打开；或系统设置 → 隐私与安全性 → 仍要打开
3. 若提示已损坏/无法验证，可在终端去掉隔离标记后打开：

       xattr -dr com.apple.quarantine "/Applications/Cloud FAI Scout.app"
       open "/Applications/Cloud FAI Scout.app"

不建议在“下载”文件夹里直接双击刚解压的 App：macOS 会把隔离应用放到只读随机路径运行（App Translocation），内置 Python 扩展会加载失败。先拖到“应用程序”再打开最稳。

## 3. 分析流程

1. 每个 sample 用对应点 RANSAC + inlier 刚体拟合注册到 golden 姿态；点数不同时回退 ICP。
2. 计算每个点的法向残差，叠加成跨样本支持度图。
3. 空间聚类得到系统候选区域；落在现有参考测量覆盖半径外的区域才作为候选。
4. 对每个候选生成：出现率/支持度、峰值与均值残差、5 点建议 MSOP、建议管控尺寸、理由与风险。
5. 单件异常单独列出；与系统候选重叠的归入系统候选。
6. 可选调用 Strata 大模型细化建议（OpenAI-compatible 接口，可配置）。
7. 在 3D 视图叠加 golden、当前 sample、残差热图、REF-01 参考点、候选区域和异常簇。

## 4. Strata 大模型配置

默认：

    Base URL: http://127.0.0.1:8081
    Model:    qwen3.8-flash-next-iq2_xs
    Backend:  strata-native

右上角 Strata 设置可修改 Base URL / Model / Backend / API Key，并测试连接；未连接时自动使用本地规则。

## 5. 当前验证状态

- 100 个 sample 全部注册成功（对应点 RANSAC + inlier 刚体拟合）
- 配准误差：平均角度误差 0.0009°，最大 0.0018°；平均平移误差 0.0003 mm，最大 0.0006 mm
- 系统候选：3/3 命中，0 误报；出现率与真值一致（56/54/50）
- 单件异常：133/133 召回（与系统候选重叠的异常按设计归入候选）
- QA：qa/evaluate.py 通过（pass=true），结果在 qa/evaluation.json
- 候选不是已批准 FAI，不写入正式 MSOP、控制计划或检测程序

## 6. 边界与声明

- 所有 golden/sample 都是假点云（CAD 派生 + 合成位姿 + 合成缺陷），只用于开发和演示。
- 未做真实扫描点云验证、正式 FAI 变更流程、MSOP 自动写入。
- REF-01 是示例参考特征，不是某个真实项目的测量项；覆盖半径和判定阈值可按工程需要调整。
- 分析参数在 app/analysis.py 顶部；单件异常与系统候选的阈值可按数据调整。

## 7. 目录

    app.py                     启动器（原生窗口 / 浏览器）
    app/analysis.py            配准、残差、缺陷聚类、候选/MSOP 建议
    app/llm.py                 Strata / OpenAI-compatible 适配
    app/server.py              FastAPI 本地 API + 静态前端
    web/                       前端（Three.js 3D、候选 UI）
    data/source/knob.stp       原始 STEP 模型
    data/source/knob.stl       采样网格
    data/golden/golden.ply     Golden 点云（30,000 点）
    data/samples/              sample001..sample100 + index.json（100 个缺陷点云）
    data/existing_fai/REF-01.json  现有参考测量（顶面 5 点）
    data/frame_transform.json  坐标系说明
    data/analysis/             analysis.json + residuals.npy + golden 缓存
    data/dataset.json          数据集元信息
    tools/generate_dataset.py  假点云与 100 个缺陷点云生成器
    qa/ground_truth.json       隐藏 GT（仅 QA，不被 App 读取）
    qa/evaluate.py             QA 评估脚本
    qa/evaluation.json         QA 结果
    qa/mock_strata.py          本地 mock Strata 测试服务

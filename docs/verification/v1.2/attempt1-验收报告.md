# 安修卫士 v1.2 独立验收报告

- 版本：**1.2.0**
- 仓库：`D:\auto-repair-guard\source\auto-repair-safety`（分支 `feat/v1.2-extended-detection`，HEAD `942541e`）
- 验收人：qa-engineer（T5，attempt 1）
- 验收日期：2026-12-23
- 验收状态：**未通过（1 项高优先级阻塞发现 F1）**
- 说明：T1–T4、T6 的实现均已交付；本轮 T5 只新增独立验收测试与验收记录，未修改 `src/vision`、`src/main`、`src/renderer`、`src/shared` 功能代码，未提交 git、未 push。

## 0. 结论摘要

| 验收项 | 结果 | 摘要 |
|---|---|---|
| 1. 源码与构建（typecheck / test / vision:check / build） | **通过** | typecheck 0 错；25 文件 / 310 项测试通过；vision:check 断言全过；构建成功 |
| 2. 实机（规则/参数/档位禁用/场景事件/真实检测/标注导出/ffmpeg 校验） | **未通过** | 实机 55 项检查 53 项通过；其中 2 项失败均指向 **F1：标注视频录制时长严重短于实际录制、转码耗时 23–50 秒（一次 >130 秒）**；其余检查（7 规则、参数、lite 禁用、场景事件、H.264/640×360/无音轨、抽帧标注、取消/失败反馈等）通过 |
| 3. 打包（dist:win、产物、SHA256、packaged smoke） | **通过** | NSIS 安装包与便携版均生成、版本 1.2.0；SHA256/大小已核对；ci-finalize 通过；packaged smoke PASS |
| 4. UI 回归（1440×900 / 390×844、无溢出、无 console/pageerror、导出错误/取消、无麦克风、离线） | **通过** | 1440×900 内容宽度实测 1441（Electron 取整），无横向溢出；390×844 无溢出；0 console error / 0 pageerror；0 出站 http(s) 请求；无 getUserMedia/getDisplayMedia 调用；MP4 无音轨 |
| 5. Skill 安装验证 | **通过** | `C:\Users\17900\.agents\skills\lucian-uxui\SKILL.md` 存在（5,833 字节）；`lucian-uxui 1.2.0`，480 elements，catalog `b3be7826ba` |
| 6. 失败记录与最小修复建议 | **通过** | 见第 4 节 F1；失败命令、输出、证据、受影响文件与修复建议齐全 |

**验收判定**：核心功能（7 条扩展规则、场景事件、真实检测、标注导出、取消/错误反馈、打包）均已实现且大部分通过独立验证；但标注视频导出在持续监测（默认 `analysisFps=3`、7 条扩展规则开启）下**录制时长不可靠、转码极慢**，违反“导出 MP4 时长正确”的验收口径，故本次独立验收**不通过**，需修复 F1 后复验。

---

## 1. 环境与隔离

- 系统：Windows 11（10.0.26200），12th Gen Intel i7-12700H（14 核 / 20 逻辑核），15.8 GB 内存。
- 工具链：Node `v22.24.0`、npm `10.9.9`（`.tools\node22`）；Electron `45.8.2`（`node_modules/electron/dist`，经 npmmirror 下载，SHA 校验由 `@electron/get` 完成）；`ffmpeg-static` 6.1.1（SHA256 `04E13079…`，82,797,568 字节）。
- 仓库克隆：`D:\auto-repair-guard\source\auto-repair-safety`；初始 commit `942541e`（上游 v1.1 归档），T1–T6 改动位于工作区，**未 commit、未 push**。
- 数据隔离：
  - Electron 实机验收：`AR_DATA_DIR=D:\auto-repair-guard\.test-data\t5-electron-data`，并显式传 `--user-data-dir=D:\auto-repair-guard\.test-data\t5-verify\electron-user-data`；未启动已安装应用（未运行 `D:\auto-repair-guard\安修卫士.exe`）。
  - T5 实机脚本所有数据（config/events/snapshots/clips/audit）、保存对话框目标（`t5-verify\exports`）与 Playwright profile 均在 `.test-data` 下。
  - 真实用户数据（`C:\Users\17900\AppData\Roaming\AutoRepairGuard`）只读校验：`config.json`（982 B，SHA256 `44358316…`）、`events.json`（11,851 B，SHA256 `537EE630…`）、`clips` 2 个、`snapshots` 20 个、`exports` 0 个——验收前后一致（见第 5.2 节关于 Chromium profile 的说明）。
- 仓库内未纳入 git 的新增验收产物：`tests/qa-v12-acceptance.test.ts`、`docs/verification/v1.2验收报告.md`、`docs/verification/v1.2/**`（截图、日志、证据）。

## 2. 命令与结果

以下命令均在 Node 22.24.0 下执行（npm 脚本经 `node ...\npm\bin\npm-cli.js` 调用，等价 `npm run …`）；完整日志在 `.test-data\t5-verify\logs\`。

| # | 命令 | 退出码 | 结果 / 证据 |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | 0 error（最终源码 + 新增验收测试） |
| 2 | `npm test` | 0 | **25 文件 / 310 项全部通过**（含新增 `tests/qa-v12-acceptance.test.ts` 8 项；原 24 文件/302 项无回归） |
| 3 | `npm run vision:check` | 0 | COCO 3 人+车辆类；PPE 5 类；POSE 3 人/17 点；断言 PASS；端到端约 0.96 s |
| 4 | `npm run build` | 0 | vite 渲染层 + esbuild 主进程/worker 通过；`main.cjs 297,483 B`、`vision-worker.cjs 116,451 B`、`preload.cjs 3,699 B` |
| 5 | `node scripts/smoke-electron.mjs`（dev，隔离 profile） | 0 | **PASS**；真实 ONNX 检测 persons=3；0 page error（`v1.2/smoke-dev-report.txt`） |
| 6 | `node scripts/smoke-electron.mjs --packaged` | 0 | **PASS**；从 `release/win-unpacked/安修卫士.exe` 启动，models/worker 正常（`v1.2/smoke-packaged-report.txt`） |
| 7 | `npm run dist:win` | 0 | 生成 NSIS 安装包、便携版；详见第 3.3 节与 `v1.2/t5-artifacts.txt` |
| 8 | `node scripts/ci-finalize-artifacts.mjs` | 0 | `Artifact verification PASSED`；生成 `release/SHA256SUMS.txt`（2 条）；3 条非阻断 note（onnxruntime 非 win32 负载未剔除） |
| 9 | 独立 Electron 实机验收 `verify.mjs` | 1 | **55 项检查：53 PASS / 2 FAIL**（失败项均属于 F1）；见 `v1.2/t5-ui-checks.txt`、`logs\verify.log` |
| 10 | 录制稳定性复现 `manual-stability.mjs`（`ITERATIONS=4`，`analysisFps=3`） | 失败项 | 手动录制 2.5 s：MP4 1.35 / 1.82 / 1.70 s（3/3 短于墙钟），另 1 次转码 >130 s 未完成；转码 36–50 s（`v1.2/t5-stability-fps3.log`、`v1.2/t5-ffmpeg-bench.txt`） |
| 11 | 录制稳定性对照 `manual-stability.mjs`（`ITERATIONS=2`，`ANALYSIS_FPS=1`） | 未达标 | MP4 3.00 / 2.38 s（录制 2.74/2.90 s），转码仍 23.0 / 24.8 s |
| 12 | 独立 ffmpeg CLI 对同一 WebM、相同参数转码 | 0 | 3.00 s WebM → **85 ms**；2.38 s WebM → **102 ms**（对照第 10/11 项的 23–50 s） |
| 13 | 新增独立验收测试 `vitest run tests/qa-v12-acceptance.test.ts` | 0 | 8/8 通过；覆盖发布一致性、导出通道接线、规则元数据/矩阵、旧配置归一化、sceneBoxes、导出输入校验、录制画布/命名、场景事件证据 |
| 14 | Skill 检查 `node <skill>/scripts/lucian-uxui.mjs info` | 0 | `lucian-uxui 1.2.0`，`elements: 480 (catalog b3be7826ba, lang=en)` |
| 15 | 真实用户数据只读校验（SHA256/计数） | 0 | `config.json`/`events.json`/`clips`/`snapshots`/`exports` 全部与基线一致 |

> 说明：第 9 项脚本在全部 UI 检查结束后，因验证脚本自身的基线快照 JSON 带 BOM 而抛出 `SyntaxError`（不影响前面 55 项检查结果，也不涉及应用代码）；脚本已改为读取时去 BOM。另：首轮验收在与 `dist:win` 打包并发时自动停止导出卡在转码（>120 s），该现象与 F1 一致，未计入独立结论；第 9 项使用的是无并发打包的第二轮实机。

## 3. 通过项证据

### 3.1 源码、测试与构建

- **typecheck**：`tsc --noEmit -p tsconfig.json` → 0 error。
- **测试**：25 文件 / 310 项全部通过（28.5 s）。原有 24 文件 / 302 项（含 T1–T6、T4 新增 renderer 27 项）全部保持通过，无回归；新增独立验收测试 8 项。
- **测试覆盖对应计划路径**：
  - 扩展规则共享契约与默认值/夹取：`tests/defaults.test.ts`（11 项）。
  - 护目镜/手套/口罩启发式、火焰/烟雾、车辆接近、人数超限、场景计时/冷却/schedule/档位：`tests/extended-rules.test.ts`（28 项）、`tests/vision-heuristics.test.ts`（16 项）。
  - 场景框：`tests/scene-boxes.test.ts`（11 项）。
  - 标注导出校验/转码/取消/超时/错误/清理：`tests/annotated-export.test.ts`（13 项）。
  - worker 协议与 `enabledExtendedRules`/reset：`tests/vision-inference.test.ts`（15 项）、`tests/vision-client.test.ts`（5 项）。
  - 场景事件 `trackId` 省略与存储/备份：`tests/store.test.ts`（13 项）、`tests/storage.test.ts`（9 项）。
  - 前端标签/证据/sceneBoxes 合并/录制画布：renderer 单测 27 项（overlayModel 13、annotationRenderer 8、annotationRecorder 6）。
  - 独立交叉检查：`tests/qa-v12-acceptance.test.ts`（8 项，本轮新增）。
- **vision:check**：COCO 3 人；PPE person/hat/vest；POSE 3 人、17 关键点；断言全部 PASS。
- **构建**：vite 2282 modules；`dist-electron` 三个 bundle 生成；仅有 chunk >500 KB 的非阻断告警。

### 3.2 实机 Electron（独立验收）

设备：Electron 45.8.2；本地视频由 `tests/fixtures/sample-ppe.jpg` 生成（6.00 s、1280×720、VP8，ffmpeg-static），经应用内“本地视频”入口加载；配置：7 条扩展规则全部开启、`occupancy.limit=1`、`vehicle.proximity=0.08`、`analysisFps=3`、`standard` 档。

通过项（53 项，摘要）：

1. **应用与隔离**：版本 1.2.0；`dataDir` 为独立 `t5-electron-data`；新配置默认 7 条扩展规则关闭、`limit=4`、`proximity=0.06`；`config.version=2`、16 条规则。
2. **规则页**：基础 9 条 + 扩展 7 条；7 条中文标签正确；初始全部关闭；人数上限/车辆阈值默认 4/6%（保存后回读 1/0.08）；引擎标签含“启发式/模型检测/计数/几何规则”，7 个“实验性”徽标；分组标题“扩展检测（实验性）”，说明含“默认关闭/误报/人工复核”。
3. **档位禁用**：`lite` 档护目镜/手套/口罩禁用、`is-unsupported` 且显示“当前档位不可用”；`occupancy` 仍可用；切回 `standard` 恢复。截图 `v1.2/02-rules-lite-1440.png`。
4. **真实检测**：4 次 `detect` 均 `ok`，末帧 3 人（960×641）；`PersonAnalysis.goggles/gloves/mask` 存在，样例图产生 `missing` 证据（#3/#1 三项均 missing；#2 gloves=ok）。截图 `v1.2/06-live-local-video-1440.png`。
5. **场景事件**：`occupancy` 事件产生且不带 `trackId`（`trackId` 键缺失）；标题“作业人数超限”，`meta={count:3,limit:1,trackIds:[1,2,3]}`；实时画面出现“人数超限 当前 3 人 · 上限 1 人”及“火焰/烟雾 候选分数”场景提示与逐帧场景框（本轮烟雾 0.91、1 个框）。
6. **实时标签**：3 人标签含“未戴护目镜/未戴手套/未戴口罩”；`sceneBoxes` 结构合法（kind/label/score/box）；直接 `detect` 的 4 帧未产生 sceneBoxes（启发式需要时序；实时监控中正常产生，已记录为观察项）。
7. **标注导出（形式与内容）**：
   - 手动停止与自动停止均成功生成 MP4；H.264（High）/yuv420p/640×360/16:9、**无音轨**；自动停止样本 3.79 s、835,606 B（`v1.2/annotated-auto-frame-1s.png` 可看到 HUD、人员框、标签、场景框）。
   - 取消保存：提示“已取消保存标注视频”并回到待机；无 `.annotated-*.part` 残留。
   - 失败反馈（保存路径指向目录注入）：提示“导出标注视频失败：保存路径是目录，无法覆盖”，回到待机，目标目录内无半成品。
   - 审计：`audit.jsonl` 写入 `annotated_video_exported`。
   - 无麦克风/音频：录制期间 `getUserMedia/getDisplayMedia` 调用 0 次；`canvas.captureStream(0)` 仅 1 条视频轨、0 条音频轨；MP4 无 Audio 流。
   - 抽帧：自动导出 1 s 帧与冷启动对照样本帧均确认 HUD/人员框/标签存在（`v1.2/annotated-auto-frame-1s.png`、`v1.2/annotated-manual-frame-1s.png`）。
8. **事件中心**：场景事件行无 `#undefined`/`undefined`；详情显示“规则引擎：计数/几何规则 · 场景级”“当前人数 3 人”“人数上限 1 人”“画面人员 #1 #2 #3”；媒体说明“作业人数超限 · 场景级事件”；类型筛选 17 项含 7 条新规则。截图 `v1.2/09-events-scene-detail-1440.png`。
9. **系统设置**：关于/边界文本覆盖检测能力、启发式边界、实验性默认关闭、标注导出无音频、录制画布上限 640×360（文本 1,806 字符）。截图 `v1.2/11-settings-about-1440.png`。
10. **响应式与离线**：1440×900（内容宽度实测 1441 CSS px，`scrollWidth ≤ innerWidth+1`）与 390×844（`innerWidth=390`，无横向溢出）均通过：规则/实时/事件/设置/总览；`console error = 0`、`pageerror = 0`；渲染层 http(s) 出站请求 0 条。截图 `v1.2/01..11`。

失败项（2 项，均属 F1）：

- “手动录制约 2.5 s → 导出时长与录制一致”失败：`duration=0.25s`（45,095 B）；同时 UI 计时显示“标记录制中 00:02”。
- “可从导出视频抽帧（标注画面已编码）”失败：因文件仅 0.25 s，无法在 1 s 处抽帧（同一根因）。

### 3.3 Windows 打包

| 产物 | 大小 | SHA256 | 版本信息 |
|---|---|---|---|
| `release/AutoRepairGuard-Setup-1.2.0.exe`（NSIS） | 250,977,765 B（239.4 MB） | `FADABDD06049D8B1D8AB099EED07601A4228E6432A19C3125139BDDB746FB2F2` | File/ProductVersion 1.2.0，ProductName 安修卫士 |
| `release/AutoRepairGuard-1.2.0-portable.exe` | 222,316,543 B（212.0 MB） | `F7ABD9F25608D3383DF2B56037CBF080B0301BA5D3011AB9FC0053A94E5F1E51` | File/ProductVersion 1.2.0，ProductName 安修卫士 |
| `release/win-unpacked/安修卫士.exe` | 250,959,360 B | `47DC083F40F6180B4880C9CA6EF71FC87B1CFDB39B0061B7AB6470121CD0503A` | File/ProductVersion 1.2.0，ProductName 安修卫士 |

- `npm run dist:win` exit 0；`ci-finalize-artifacts.mjs` 校验打包内 main/preload/worker、onnxruntime win32-x64、ffmpeg、三个 ONNX 模型（逐字节一致）、资源内加载探针均通过，并写 `release/SHA256SUMS.txt`（与上表一致）。
- packaged smoke：从 `release/win-unpacked/安修卫士.exe` 启动成功，真实检测 3 人、0 page error。
- 打包非阻断 note：`onnxruntime-node` 仍包含 linux/darwin/win32-arm64 预编译负载（`electron-builder.yml` 的排除规则未生效），产物偏大；属上游配置既有问题，不影响本版本功能与安装。
- 本轮未执行安装器安装/卸载流程（避免触碰已安装应用与用户数据）；见第 5 节。

### 3.4 Skill 安装验证

- `C:\Users\17900\.agents\skills\lucian-uxui\SKILL.md`：存在，5,833 字节，frontmatter `name: lucian-uxui` 与 description 可读。
- 目录包含 `SKILL.md`、`scripts/`、`references/`；CLI `info` 输出 `lucian-uxui 1.2.0`、`elements: 480 (catalog b3be7826ba, lang=en)`、数据源与缓存路径可读。

## 4. 阻塞发现 F1：标注视频录制时长不可靠、转码严重受推理抢占

**严重级别：高（阻塞本次验收）**

### 4.1 现象与证据

在**与验收相同的配置**（7 条扩展规则全部开启、`occupancy.limit=1`、`analysisFps=3`、`standard`；本地视频 `sample-ppe-6s.webm`；启动监控后手动录制 2.5 s 停止）下，无并发打包、无其他后台重负载时重复 4 次：

| 迭代 | 录制墙钟 | UI 计时（停止前） | 导出 MP4 时长 | 主进程转码耗时 | WebM |
|---|---|---|---|---|---|
| 1 | 2,831 ms | 00:02 | **未生成（>130,151 ms 超时）** | >130 s | 抓取时无最终分片 |
| 2 | 2,690 ms | 00:02 | **1.35 s**（102,209 B） | 50,451 ms | 228,478 B / 15 帧 / 媒体时长约 1.30 s |
| 3 | 2,809 ms | 00:02 | **1.82 s**（126,208 B） | 36,350 ms | 272,400 B |
| 4 | 2,798 ms | 00:02 | **1.70 s**（128,744 B） | 37,634 ms | 258,134 B |

- 独立 ffmpeg CLI 对同一批 WebM、相同参数（`libx264/veryfast/crf23/yuv420p/+faststart/-an`）转码：**85 ms / 102 ms**；应用内却为 **23–50 s（一次 >130 s）**。
- `analysisFps=1` 对照：MP4 3.00 s / 2.38 s（录制 2.74 / 2.90 s），转码仍 23.0 / 24.8 s——降低分析帧率能缓解录制丢帧，但无法解决转码被饿死。
- 资源占用：Electron 主进程（含 ONNX Runtime worker 线程）22:38:25 启动，至 22:43:57（332 s）累计 CPU **6,130.56 s ≈ 18.5 个逻辑核持续占用**（机器 20 逻辑核）。
- 失败的 0.25 s 样本：`v1.2/annotated-manual-0.25s-failure.mp4`（2.5 s 录制、45,095 B；来自第 9 项 UI 验收的第 2 轮）。
- 同一配置下自动停止样本 3.79 s / 835,606 B 通过；首轮手动导出也曾得到 2.97 s / 623,352 B 并成功抽帧——说明该问题具有负载相关性/波动性，**不能以单次通过判定达标**。

### 4.2 根因分析

1. `src/vision/engine.ts:378` 创建 `ort.InferenceSession` 时只设置 `executionProviders` 与 `graphOptimizationLevel: 'all'`，**未限制 `intraOpNumThreads` / `interOpNumThreads`**。ONNX Runtime 默认按可用核数建线程池；三个模型、`analysisFps=3` 连续推理时，主进程（worker 线程共享进程 CPU）把 20 个逻辑核占满。
2. 标注录制使用 `src/renderer/hooks/useAnnotationRecorder.ts:355` 的 100 ms `setInterval` + `canvas.captureStream(0)` + `requestFrame()` 手动推帧。主线程定时器被推理抢占/延迟时，MediaRecorder 收到的帧时间戳跨度随之缩短 → 导出视频比实际录制短（2.7–2.8 s → 1.35–1.82 s），而不是按墙钟补齐。
3. 主进程转码子进程与推理竞争 CPU，输入/调度被严重延迟；同一 WebM 独立转码仅 0.1 s。`src/renderer/hooks/useMonitor.ts:470` 的推理节拍（`analysisFps`）是持续负载来源。
4. T4 采用 640×360 画布缓解 MediaRecorder 丢帧（对 960×540+ 有效），但未解决推理占满 CPU 导致的**主线程定时器抖动 + 转码饥饿**；T4 报告中的单次 2.1 s/4.1 s 导出不能代表持续监测下的稳定性。

### 4.3 影响

- 用户手动录制 2.5 s 得到的标注视频可能只有 0.25–1.8 s，动作/标注被压缩甚至几乎无内容；1 s 处抽帧会失败。
- 导出转码从 0.1 s 级退化到 23–50 s（极端 >130 s），UI 长时间停在“正在生成 MP4…”，易被误认为卡死；10 分钟超时才会报错。
- 直接影响 v1.2 新增的“标注视频导出”可用性与验收口径中的“正确时长”。

### 4.4 最小修复建议（供 T2/T4 或后续修复参考）

1. **限制 ONNX Runtime 线程（优先，小改动）**：在 `src/vision/engine.ts` 的会话选项中加入如 `intraOpNumThreads: Math.min(4, os.cpus().length)`、`interOpNumThreads: 1`（或做成可配置）。给渲染、MediaRecorder、ffmpeg 留出 CPU；3 fps 检测在 4 线程下通常仍可用。
2. **录制/导出期间降载**：`useAnnotationRecorder` 开始录制时通知主进程临时把 `analysisFps` 降到 1（或暂停检测循环），导出结束后恢复；或在 main 的导出进行中让 detect 队列让路。
3. **让录制时长跟随墙钟**：
   - 使用 `captureStream(10)` 自动捕获（或自动捕获+手动 `requestFrame` 兜底），即使绘制定时器延迟，媒体轨道仍有连续时间戳；
   - 或在停止时用 `Date.now()-startedAt` 与 MediaRecorder 输出时长比对，偏差 >20% 时提示/重试，避免悄然产出短片段。
4. **回归测试**：增加“持续监控 + 多次手动录制/自动停止”的实机回归（例如 3 次 2.5 s 录制，要求 MP4 时长在 2.0–3.2 s、应用内转码 <5 s），纳入 T5 复验脚本。
5. 修复后复验建议：`manual-stability.mjs`（`ITERATIONS=4`，默认 fps）应满足：每次录制 2.5 s → MP4 时长 ≥2.0 s；应用内转码 ≤5 s；并复跑 UI 验收的 55 项。

## 5. 其它观察、风险与未验证项

### 5.1 非阻塞观察

- **sceneBoxes 的时序依赖**：直接 `detect` 4 帧（间隔约 2 s）未产生 sceneBoxes；实时监控中产生 1–2 个（火焰/烟雾）框并显示提示。`sceneBoxes` 结构校验通过。车辆场景框未在本轮样例中触发（样例无人车同框），T6 纯函数单测已覆盖 4 种车辆标签。
- **自动停止导出一致性**：自动停止样本 3.79 s 通过；首轮在与 `dist:win` 并发的场景中自动导出卡在“正在生成 MP4…”>120 s，与 F1 同源，不计入独立结论。
- **640×360 上限**：T4 的设计裁定；960×540 及以上录制画布本轮未再验证。F1 说明即使 640×360，在 CPU 被推理占满时仍会丢帧。
- **`smoke-electron.mjs` 的 Chromium profile 隔离**：脚本只设置 `AR_DATA_DIR`，未传 `--user-data-dir`；本轮第一次 dev smoke 因此把 Electron 的 Chromium profile 文件（Session Storage/Preferences/DIPS 等，mtime 22:16:11）写入了 `%APPDATA%\AutoRepairGuard`。应用用户数据（config/events/snapshots/clips/audit）因 `AR_DATA_DIR` 未受影响，且后续运行已通过 `SMOKE_ELECTRON_ARGS=--user-data-dir=…` 隔离。建议脚本默认隔离 Chromium profile 并在文档注明（本轮未改仓库脚本）。
- **打包体积**：`ci-finalize-artifacts` 报告 onnxruntime-node 的 linux/darwin/win32-arm64 预编译负载仍被打包（约 230 MB 冗余）；建议另开任务核对 `electron-builder.yml` 的 `files` 排除规则（上游既有）。
- **首轮 UI 脚本收尾错误**：验证脚本的基线快照 JSON 带 BOM，收尾 `JSON.parse` 报 `Unexpected token '﻿'`；这是验证脚本缺陷，与应用无关，已改为去 BOM；不影响 55 项检查的执行结果与 F1 证据。
- **一次性失败**：第 9 项的第 2 轮 UI 验收是 53 PASS / 2 FAIL；失败均指向 F1。首轮（与打包并发）有 3 项脚本口径问题（窗口内容宽度 1441、扩展说明文案口径、事件 trackId 映射）已修正后不计入。
- **文档状态**：仓库 `README.md` 与 `docs/功能扩展-v1.2.md` 当前把 v1.2 描述为“实现完成/当前版本”并链接本报告；本报告结论为**未通过**。T5 未修改上述两份文档（不在 T5 验收写入范围）；建议在 F1 修复复验后同步更新状态，或由负责人明确记录风险接受决定。

### 5.2 真实用户数据

- 只读校验结果：`config.json`、`events.json`、`clips`（2）、`snapshots`（20）、`exports`（0）与验收基线完全一致；未启动已安装应用，未修改用户数据。
- Chromium profile 文件：第一次 dev smoke（按任务要求直接运行 `scripts/smoke-electron.mjs`，脚本未传 `--user-data-dir`）写入了 `%APPDATA%\AutoRepairGuard` 下的 Session Storage/Preferences/DIPS/DevToolsActivePort 等缓存文件（时间戳 22:16:11）；应用数据目录不受影响。这是仓库 smoke 脚本的隔离缺口，不是本轮验收的数据使用；后续运行已隔离。

### 5.3 未验证 / 未覆盖

- 真实网络摄像头、RTSP 流、现场光照/遮挡/反光条件下的检测准确率与误报率（仅用样例图 + 合成 6 s 视频；T4 同）。
- 真实车辆/火焰/烟雾准确率（样例未含车辆同框；火焰/烟雾在本机产生候选提示，未评估误报）。
- 低端机器（≤4 核）与不同 CPU/GPU 配置；硬件编码/不同 ONNX 线程配置；F1 修复后的性能。
- NSIS 安装、卸载、中文向导、快捷方式创建；代码签名与 SmartScreen 提示（产物未签名）。
- 浏览器演示（mock）模式本轮未复跑（T4 记录 6/6 PASS；T5 只做了真实 Electron 验收）。
- 导出失败路径的系统级注入（磁盘满、FFmpeg 缺失/被杀等）仅由单元测试覆盖；本轮 UI 仅验证“保存路径为目录”的失败反馈。
- 超时/取消的中途 abort 在 UI 上未复测（单元测试覆盖）。
- 7 条新规则默认关闭、`lite` 禁用等 UI 行为已验证；但 `behavior` 档位切换后的实机检测未单独验证（共享矩阵/引擎单测覆盖）。
- 自动停止/手动录制在 F1 修复后的时长一致性（本轮失败）。

## 6. 复验清单（修复 F1 后）

1. `npm run typecheck`、`npm test`、`npm run vision:check`、`npm run build` 全部通过；测试数不少于 310。
2. 复跑 `manual-stability.mjs`（默认 `analysisFps=3`、7 条扩展规则开 + limit=1）：至少 4 次 2.5 s 手动录制，MP4 时长均在 2.0–3.2 s；应用内转码 ≤5 s；若仅降低 `analysisFps` 才能通过，应在 UI/文档中明确“导出时降帧”的行为或自动降载。
3. 复跑独立 UI 验收：55 项全部通过（尤其手动录制时长、1 s 抽帧、自动停止导出）。
4. 复跑 `node scripts/smoke-electron.mjs`（dev，加隔离 `--user-data-dir`）与 `--packaged`。
5. 重新生成 `npm run dist:win` 产物并更新 SHA256/大小；必要时重建后 packaged smoke。
6. 更新本报告状态与 README/`docs/功能扩展-v1.2.md` 的验证链接说明。

## 7. 证据文件

- 本报告：`docs/verification/v1.2验收报告.md`
- 截图与产物（`docs/verification/v1.2/`）：
  - 规则页：`01-rules-1440.png`、`02-rules-lite-1440.png`、`03-rules-saved-dirty-1440.png`、`04-rules-saved-1440.png`、`05-rules-390.png`
  - 实时/录制：`06-live-local-video-1440.png`、`07-live-recording-1440.png`、`08-live-390.png`
  - 事件/设置：`09-events-scene-detail-1440.png`、`10-events-390.png`、`11-settings-about-1440.png`
  - 导出抽帧：`annotated-auto-frame-1s.png`（自动停止 3.79 s）、`annotated-manual-frame-1s.png`（fps=1 对照 3.00 s）
  - 失败/对照样本：`annotated-manual-0.25s-failure.mp4`、`annotated-manual-2.38s-fps1.mp4`、`annotated-manual-3.00s-fps1.mp4`
  - 文本：`t5-ui-checks.txt`（55 项 PASS/FAIL 明细）、`t5-stability-fps3.log`、`t5-stability-fps1.log`、`t5-ffmpeg-bench.txt`、`t5-artifacts.txt`、`smoke-dev-report.txt`、`smoke-packaged-report.txt`
- 原始日志/脚本（工作区外，供复现）：`D:\auto-repair-guard\.test-data\t5-verify\`
  - `verify.mjs`（独立 UI 验收，55 项）、`manual-stability.mjs`（F1 复现）、`auto-repro.mjs`（自动停止/隔离复现）、`logs\verify.log`、`logs\run1-harness\`、`logs\run2-short-manual\`、`logs\stability\`（WebM）、`exports\`、`screenshots\`
- 打包产物：`source/auto-repair-safety/release/`（未纳入 git；`release/SHA256SUMS.txt` 为本次生成）

## 8. 独立验收新增内容声明

- 新增 `source/auto-repair-safety/tests/qa-v12-acceptance.test.ts`（8 项），仅用于独立交叉验收；未改任何功能源码。
- 新增 `source/auto-repair-safety/docs/verification/v1.2验收报告.md` 与 `source/auto-repair-safety/docs/verification/v1.2/**`（本报告与证据）。
- 未提交 git、未 push；HEAD 仍为 `942541e`。
- 验收脚本、临时数据、截图原始件位于 `D:\auto-repair-guard\.test-data\t5-verify\`，不在仓库内。

---

**最终结论：v1.2 本次独立验收未通过。** 除 F1 外，其余验收项均通过；F1 为标注视频导出在持续推理负载下的录制时长与转码性能问题，建议按第 4.4 节修复（优先限制 ONNX Runtime 线程数）后复验，再发布。

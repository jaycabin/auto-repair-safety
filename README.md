# 安修卫士 · AutoRepair Guard

[![Build Windows EXE](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-windows.yml/badge.svg)](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-windows.yml)

> 汽修/检测场地人员安全智能检测与提醒系统 — Windows 桌面应用（Electron）
>
> 仓库：[github.com/jaycabin/auto-repair-safety](https://github.com/jaycabin/auto-repair-safety)
>
> **当前版本：v1.0.0 MVP** · 2026-12-22 页面重构 + Lucian 动效（[页面重构](docs/页面重构.md) · [Lucian动效补充](docs/Lucian动效补充.md)）：总览 / 实时画面 / 事件中心 / 规则与区域 / 系统设置五页职责分离，Taste Skill 2.6 视觉 + Lucian #009/#426 动效 · 最终 Windows 构建：[run #51038727067](https://github.com/jaycabin/auto-repair-safety/actions/runs/51038727067)（全部步骤成功） · [Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 仍为初版界面构建

安修卫士在单台 Windows 电脑上本地读取摄像头/视频画面，实时检测人员是否佩戴安全帽、反光背心，识别疑似跌倒、作业区使用手机、闯入禁区等状态，并发出屏幕 + 声音提醒、留存事件快照。系统默认完全离线，不上传视频，不做人脸识别。

2026-12-22 使用 [Taste Skill 2.6](https://github.com/Leonxlnx/taste-skill) 完成浅色“日光安全值班台”视觉，并按“每页只做一件事”重构页面：**总览**只做值班大屏，**实时画面**只负责完整画面与实时框线，告警处理集中到**事件中心**，配置在**规则与区域**和**系统设置**。功能、检测逻辑与数据契约保持不变。结构、动效与验证见[页面重构](docs/页面重构.md)，第一轮视觉记录见[页面重设计](docs/页面重设计.md)。随后全局安装 [Lucian UX/UI Prompt 1.2.0](https://github.com/Seokwoooo/lucian-uxui)，把 #009 Rolling label button 移植为实时画面的开始/停止监测按钮、#426 Stats 移植为总览 KPI 的逐位里程表；安装、适配与验证见[Lucian动效补充](docs/Lucian动效补充.md)。

> ⚠️ **演示基线声明**：当前 v1.0 使用公开预训练模型，**没有使用汽修现场数据训练或验证**。检测结果仅用于安全提示和演示，不应用于处罚、事故责任认定或替代现场安全管理。查看[最终总方案](docs/最终总方案.md)了解范围、验收口径和风险边界。

---

## 界面预览

以下为当前页面在**演示模式**（合成画面 + 模拟检测，不连接真实摄像头/模型）下的实际截图；真实 Electron 环境走本地 ONNX 模型推理并标注“本机离线”。

| 总览（首页大屏） | 实时画面 |
|---|---|
| ![总览](docs/screenshots/desk-overview.png) | ![实时画面](docs/screenshots/desk-live.png) |

| 事件中心 | 规则与区域 |
|---|---|
| ![事件中心](docs/screenshots/desk-events.png) | ![规则与区域](docs/screenshots/desk-rules.png) |

| 规则与区域 · 区域视图 | 系统设置 |
|---|---|
| ![区域](docs/screenshots/desk-zones.png) | ![系统设置](docs/screenshots/desk-settings.png) |

- 总览静默态与实时画面待机（可看到新的开始监测按钮）：[总览静默](docs/screenshots/desk-overview-idle.png) · [实时画面待机](docs/screenshots/desk-live-idle.png)
- 手机宽度截图：[总览](docs/screenshots/desk-mobile-overview.png) · [实时画面](docs/screenshots/desk-mobile-live.png) · [事件中心](docs/screenshots/desk-mobile-events.png)
- 页面职责、精简项、动效与验证记录见[页面重构](docs/页面重构.md)、[Lucian动效补充](docs/Lucian动效补充.md)；上一版视觉与构建记录见[页面重设计](docs/页面重设计.md)。

## 功能一览

- **视频源**：本机 USB 摄像头、本地视频文件、RTSP 网络摄像头（内置 FFmpeg 拉流）
- **人员检测与跟踪**：COCO 人员检测 + IoU 跟踪，短时人员编号
- **PPE**：安全帽 / 未佩戴安全帽、反光背心 / 未穿反光背心；头部/躯干不可见时显示“无法判定”，不误报
- **姿态/行为**：站立、行走、坐姿、蹲姿、弯腰、躺地；**疑似跌倒**；作业区使用手机
- **区域规则**：多边形禁区闯入；多边形“车下作业区”默认抑制跌倒告警（避免把正常车下躺姿误报为跌倒）
- **总览**：当前待处理告警、今日数字（今日告警 / 待处理 / 今日已确认 / 今日误报）、最近告警与按规则分布；未监控时显示待机大屏；只读，不直接处理告警
- **实时画面**：整屏画面 + 人员框、精简标签、区域叠加、可选骨架；来源切换、启停、区域编辑；“更多”中收纳摄像头名称、演示告警与运行状态
- **提醒与处理**：顶栏待处理数、总览当前告警盘、实时画面告警条统一跳转事件中心；提示音 + 中文语音（可关闭）；确认时长、冷却去重、灵敏度可调；无全站告警横幅
- **事件中心**：快照、人工确认/误报标记、复核备注、恢复待处理、CSV 导出、清空
- **本地存储**：配置与事件保存在 `%APPDATA%/AutoRepairGuard`（可通过 `AR_DATA_DIR` 覆盖），不依赖数据库和云服务
- **隐私**：默认不联网、不录音、不做人脸识别；只保存事件触发帧，不保留连续录像

---

## 下载与安装

产物由 GitHub Actions 在 `windows-latest` 上构建（公开仓库：[jaycabin/auto-repair-safety](https://github.com/jaycabin/auto-repair-safety)）：

| 文件 | 说明 |
|---|---|
| `release/AutoRepairGuard-Setup-1.0.0.exe` | NSIS 安装版，推荐 |
| `release/AutoRepairGuard-1.0.0-portable.exe` | 便携版，解压即用（首次启动稍慢） |
| `release/SHA256SUMS.txt` | 校验和 |
| `release/vc_redist.x64.exe` | Microsoft Visual C++ 2015–2022 x64 运行库（仅在检测组件加载失败时安装） |

- 支持系统：**Windows 10 / 11 x64**；需要可用的 CPU 做本地 ONNX 推理；建议 8GB 以上内存。
- 运行前提：ONNX Runtime 原生组件依赖 **Microsoft Visual C++ 2015–2022 x64 运行库**（`VCRUNTIME140.dll` / `MSVCP140.dll`）。多数已安装常见软件的电脑已有；若启动后提示“本地检测组件加载失败”，请运行随附的 `release/vc_redist.x64.exe` 后重启应用。
- 构建产物下载：推荐直接使用 [v1.0.0 Release](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0)（公开直链，含安装版、便携版、校验和、VC++ 运行库与使用说明）；也可在 Actions 运行页下载 artifact `AutoRepairGuard-Windows-x64`（下载 artifact 时 GitHub 可能要求登录）。
- 本构建**未做代码签名**，首次运行 Windows SmartScreen 可能提示“未知发布者”；请核对 SHA256 后运行。正式对外分发前建议采购代码签名证书。
- 用 GitHub Actions 的构建记录和产物链接见 [docs/BUILD.md](docs/BUILD.md)。
- **界面说明**：最终重构 + Lucian 动效版 exe 在 Actions run [#51038727067](https://github.com/jaycabin/auto-repair-safety/actions/runs/51038727067) 的 artifact `AutoRepairGuard-Windows-x64` 中（不自动覆盖 Release）；[Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 仍是初版界面构建。按“先不用发产物”的要求，本轮不下载、不发送也不替换发布资产。

### 首次启动

1. 安装并启动“安修卫士”，默认进入“总览”。
2. 前往“实时画面”选择视频源：
   - **本机摄像头**：授权摄像头权限后选择设备并开启；
   - **本地视频**：选择一段 MP4/WebM 等格式的视频（适合无摄像头演示）；
   - **RTSP**：输入 `rtsp://用户名:密码@IP:554/...`，点击连接（需要网络可达）。
3. 点击右上角“开始监测”。画面出现人员框、精简状态标签与区域覆盖层；完整检测明细在事件快照与详情中查看。
4. 可选：在实时画面点击“编辑区域”，选择“禁区”或“车下作业区”，依次点击添加多边形顶点，完成后保存；区域启停与删除在“规则与区域 → 区域”中。
5. 在“规则与区域”开关规则、调整确认/冷却时长；“高级检测参数”里调整灵敏度与分析帧率；在“系统设置”中开关声音/语音与骨架叠加。
6. 在“事件中心”查看快照、确认或标记误报、写复核备注、导出 CSV。总览当前告警、实时画面顶部告警条、顶栏“N 待处理”都能直接跳到对应事件；总览只读。
7. “总览”显示当前告警、今日数字、最近告警与按规则分布；实时监控在切换页面时保持运行。

> 提醒声在监控电脑的扬声器上播放；如果电脑放在办公室、需要让车间人员听到，请外接有源音箱或接入现场广播。系统不提供联网/短信/企微推送（v1.0 范围外）。

---

## 检测项与当前限制

| 规则 | 判定方式 | 默认确认 / 冷却 |
|---|---|---|
| 安全帽 | 头部可见：hat → 已佩戴；nohat → 未佩戴；无证据且头部可见 → 缺失；不可见 → 无法判定 | 2s / 60s |
| 反光背心 | 躯干可见：vest → 已穿；novest → 未穿；无证据且躯干可见 → 缺失；不可见 → 无法判定 | 2s / 60s |
| 疑似跌倒 | 姿态关键点判定躺地，且不在车下作业区 | 1.2s / 30s |
| 使用手机 | COCO `cell phone` 检测框落入人员范围并持续 | 2s / 60s |
| 禁区闯入 | 人员脚点（脚踝中点/框底中点）进入禁区多边形 | 0.8s / 60s |

**已知限制（务必阅读）**

- 公开模型未在汽修车间验证：反光背心样式、车下作业、夜间红外/逆光、遮挡、远距离、多人重叠都可能降低准确率或产生误报；
- 手套、护目镜、口罩、劳保鞋、吸烟、奔跑、攀爬、离岗/睡岗等**不在 v1.0 范围内**；
- 姿态为启发式规则，“坐/蹲”等细分状态仅供参考；跌倒输出“疑似”，必须人工确认；
- 系统不做人员身份识别，同一区域所有人员按相同规则提醒；如顾客会进入作业区，建议加物理隔离或二期引入工牌/人工确认；
- 本期单路实时监测（多路并发/多摄像头切换为 v1.1）；RTSP 依赖相机编码格式和网络，实际以现场为准；
- 模型与 FFmpeg 的许可证需在商业分发前确认（见下）。

---

## 系统架构

```text
摄像头/视频文件/RTSP
        │  (渲染进程采集 / 主进程 FFmpeg 拉流)
        ▼
Electron 主进程 ── worker_threads ── ONNX Runtime (CPU)
  │                  ├─ coco-yolo11n.onnx  (person / cell phone)
  │                  ├─ pose-yolo11n.onnx  (17 关键点)
  │                  └─ ppe-yolo11n.onnx   (hat / nohat / vest / novest)
  ├─ 跟踪 + 规则引擎（安全帽/背心/跌倒/手机/区域）
  ├─ 事件存储（JSON + 快照）
  └─ RTSP: ffmpeg-static → JPEG 帧 → IPC → 渲染进程
        │  contextBridge（安全 preload API）
        ▼
React 渲染进程：总览 / 实时画面 / 事件中心 / 规则与区域 / 系统设置
```

- 视频帧在渲染进程按分析帧率抽帧为 640 宽 JPEG，经 IPC 送到主进程；主进程解码、推理、跟踪和规则判定，返回人员状态和事件；渲染进程负责显示和声音。
- 事件触发时保存 1 张原始帧快照；不存连续录像。
- 关键安全设置：`contextIsolation: true`、`nodeIntegration: false`、CSP、本地资源。

---

## 开发与运行

环境要求：Node.js 22+（开发时可用 24），npm；Windows 打包在 GitHub Actions 上完成。

```bash
npm install                          # Electron 45 在首次运行/构建时按需下载对应平台的二进制
npm run dev                          # Vite + 浏览器 mock 模式：http://127.0.0.1:5173
npm run typecheck                    # TypeScript 检查
npm test                             # Vitest：规则、存储、YOLO 后处理、ONNX 样例推理
npm run build                        # 构建 dist/（渲染端）和 dist-electron/（主进程/预加载/视觉 worker）
npm start                            # 需要 Electron 二进制；启动桌面应用
npm run dist:win                     # 在 Windows 上构建 NSIS + portable 安装包
```

- 浏览器 `npm run dev` 会进入**演示模式**（mock 检测/事件），仅用于界面开发和展示；真实检测必须通过 Electron 启动。
- 本地模型位置：`models/`；视觉 worker 通过 `AR_MODELS_DIR` 或打包后的 `resources/models` 读取。
- 测试用样例：`tests/fixtures/sample-ppe.jpg`（不随 exe 分发）。

### GitHub Actions 构建

工作流：[`.github/workflows/build-windows.yml`](.github/workflows/build-windows.yml)（Actions 页面名称：**Build Windows EXE**）

- 触发：push 到 `main`、手动 `workflow_dispatch`；
- 步骤：Node 22 + `npm ci` → `npm run typecheck` → `npm test` → `npm run build` → electron-builder NSIS/portable → 校验产物/生成 SHA256SUMS → `actions/upload-artifact`；
- Windows 冒烟测试（Playwright Electron）如环境允许会运行；细节见 [docs/BUILD.md](docs/BUILD.md)；
- 最终运行方法：GitHub 仓库 → Actions → **Build Windows EXE** → 查看最近 run（[#51038727067](https://github.com/jaycabin/auto-repair-safety/actions/runs/51038727067)）→ 下载 artifacts 或查看步骤日志。
- 仓库已设为公开：原私有仓库的 GitHub Actions 被账号账单/额度拦截，公开仓库使用标准 runner 可正常构建；代码与模型均来自公开来源、未包含敏感数据或凭证。

### 初版构建验证结果（Release v1.0.0）

- Actions 全步骤成功：typecheck、61 项测试、renderer/main 构建、NSIS+portable 打包、产物校验、dev 与 packaged Electron 冒烟。
- 打包后的 `安修卫士.exe` 在 Windows runner 上成功启动；样例图经打包后的 ONNX 模型检出 **3 名人员**，推理约 **291 ms**、IPC 往返约 **564 ms**，无控制台错误。
- 证据：[验收报告](docs/验收报告.md) · [初版 packaged 冒烟报告](docs/verification/smoke-report-packaged.txt) · [初版打包版截图](docs/screenshots/06-packaged-electron.png)

### 页面重设计构建验证（Actions run #51014259116）

- 2026-12-22 推送提交 `aee2a55` 后，Actions 全步骤成功：typecheck、61 项测试、renderer/main 构建、NSIS+portable 打包、产物校验、artifact 上传，以及 **dev 与 packaged 两种 Electron 冒烟**（含真实 ONNX 检测链路）。
- 打包后的 `安修卫士.exe` 成功启动新界面：`persons=3`，推理约 **309 ms**、IPC 往返约 **582 ms**；无渲染异常、无控制台错误。证据：[重设计 packaged 冒烟报告](docs/verification/redesign-smoke-report-packaged.txt) · [实际打包版截图（新界面）](docs/screenshots/redesign-packaged-electron.png)。
- 本地验证：typecheck、61 项测试、完整构建通过；Playwright 实测交互与键盘流程、390/820/1024/1440 四档无横向溢出；Taste Skill `look.mjs` 在 1440/390 对四个页面均无 findings。详见[页面重设计](docs/页面重设计.md)。
- 重设计版 exe 位于该 run 的 artifact `AutoRepairGuard-Windows-x64`；[Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 仍为初版界面构建，按“先不用发产物”未自动替换或发送。
- **未验证**：安装向导在干净 Windows 上执行、物理 USB 摄像头/真实 RTSP 相机在 Windows 上的端到端画面、现场准确率；见验收报告第 4–5 节。

### 页面重构 + Lucian 动效构建验证（Actions run #51038727067）

- 2026-12-22 最终提交 `9893ba2` 的 Actions 全部步骤成功：typecheck、61 项测试、renderer/Electron 构建、Windows 打包（NSIS + portable）、产物校验、**dev 与 packaged Electron 双冒烟**（含真实 ONNX 检测链路）及 artifact 上传。页面重构 run [#51031925994](https://github.com/jaycabin/auto-repair-safety/actions/runs/51031925994)、Lucian 首次接入 run [#51036214831](https://github.com/jaycabin/auto-repair-safety/actions/runs/51036214831) 也均成功；最终 run 包含全部改动与后续修复。
- **Packaged 冒烟 PASS**：`安修卫士.exe` 成功启动；窗口标题 `值班总览 · 安修卫士`，正文含总览/实时画面/事件中心/规则与区域/系统设置；真实 ONNX 链路检出 `persons=3`，推理约 **312 ms**、IPC 往返约 **644 ms**；无 page/console 错误。**Dev 冒烟 PASS**：`persons=3`，推理约 **286 ms**、IPC 约 **614 ms**。
- 证据：[packaged 冒烟报告](docs/verification/lucian-smoke-report-packaged.txt) · [dev 冒烟报告](docs/verification/lucian-smoke-report-dev.txt) · [packaged 实际启动截图](docs/screenshots/desk-packaged-electron.png)。
- 本地验证：完整构建与 61 项测试通过；Playwright 回归 + 键盘连续启停、375/390/820/1024/1440/1920 响应式、KPI 里程表悬停重播、`prefers-reduced-motion` 降级均通过；`look.mjs` 在 1440/390 对五个页面全部 **No findings**。悬停移出重影与启动失焦两个问题已修复，细节见[Lucian动效补充](docs/Lucian动效补充.md)。
- 动效版 exe 位于该 run 的 artifact `AutoRepairGuard-Windows-x64`；[Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 仍为初版界面构建，按“先不用发产物”未自动替换或发送。
- **未验证**：安装向导在全新 Windows 上执行、物理 USB 摄像头/真实 RTSP 相机在 Windows 上的端到端画面、现场准确率；见验收报告第 4–5 节。

---

## 数据与隐私

- 默认仅本地处理：检测推理、事件与快照全部在本机完成；
- 不采集人脸身份、不录音、不做考勤/绩效用途；
- 作业区视频采集应张贴告知并取得员工/管理方知情同意；
- 快照与事件默认长期保存，可在事件中心“清空事件”；如需自动留存期限可在后续版本增加；
- 数据目录可通过环境变量 `AR_DATA_DIR` 重定向；模型来源与许可证见[models/README.md](models/README.md)和[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## v1.0 范围之外

多路并发监控与多摄像头切换、手套/护目镜/口罩/劳保鞋、吸烟/奔跑/攀爬/睡岗、跨镜追踪、人脸/身份识别、企业微信/钉钉/飞书/短信推送、排班/时段规则、用户权限、自动更新、连续录像/NVR、现场数据训练与准确率验收。

后续路线（v1.1+）：

1. 现场数据采集与模型微调，建立少误报、可验收的现场版本；
2. 多路并发与多摄像头管理、断线自动重连、开机自启/无人值守；
3. 扩展 PPE 与行为；支持可选的 webhook 通知；
4. 代码签名、自动更新、运营报表；
5. 在获得商业授权或替换为宽松许可模型后，完成许可证清理。

---

## 模型与许可

详见 [models/README.md](models/README.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。要点：

- Ultralytics YOLO11（COCO / pose 权重及代码）为 **AGPL-3.0**；商业分发前需评估商业授权或替换模型；
- PPE 权重来自 `wesjos/Yolo-hard-hat-safety-vest`（模型卡 Apache-2.0，但基座为 YOLO11，需复核上游许可）；
- RTSP 使用 `ffmpeg-static`（**GPL-3.0-or-later**）；如不能接受 GPL，可移除 RTSP 功能或替换为系统 FFmpeg；
- 界面西文字体 **Public Sans** 采用 SIL OFL 1.1（许可随字体文件保存在 `src/renderer/assets/fonts/PublicSans-OFL.txt`）；
- 本项目 v1.0 仅作技术验证；许可证合规需在正式交付前由责任方确认。

---

## 相关文档

- [最终总方案（v1.0 定稿）](docs/最终总方案.md)
- [验收报告（v1.0.0，初版界面构建）](docs/验收报告.md)
- [页面重构：每页只做一件事（2026-12-22）](docs/页面重构.md)
- [Lucian UX/UI 动效补充（#009 / #426）](docs/Lucian动效补充.md)
- [页面重设计（Taste Skill 第一轮，2026-12-22）](docs/页面重设计.md)
- [初版设计方案与数据冷启动附录](docs/汽修场地人员安全检测与提醒系统-设计方案.md)
- [构建与发布说明](docs/BUILD.md)
- [模型来源与许可](models/README.md)

---

**安修卫士 AutoRepair Guard** · 2026

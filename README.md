# 安修卫士 · AutoRepair Guard

[![Build Windows EXE](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-windows.yml/badge.svg)](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-windows.yml)
[![Build Linux (Ubuntu)](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-linux.yml/badge.svg)](https://github.com/jaycabin/auto-repair-safety/actions/workflows/build-linux.yml)

> 汽修/检测场地人员安全智能检测与提醒系统 — Windows / Ubuntu 桌面应用（Electron）
>
> 仓库：[github.com/jaycabin/auto-repair-safety](https://github.com/jaycabin/auto-repair-safety)
>
> **当前版本：v1.2.1 · Ubuntu 移植** · 2026-12-24（[Ubuntu移植说明](docs/Ubuntu移植说明.md) · [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)）：新增 Ubuntu 22.04/24.04 x64 与 Ubuntu 20.04/22.04 ARM64（Jetson）的 `.deb` 与 AppImage 构建、XDG 开机自启、`desktopName` 桌面身份、数据目录 0700/0600 隐私权限、speech-dispatcher 语音/媒体/IME/PIN 适配；**v1.2.1 产物（Windows + Ubuntu x64 + Ubuntu ARM64）已发布至 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)**（公开直链，9 个附件；2026-12-25 已刷新/新增最新 CI 构建，哈希见 `SHA256SUMS*.txt`）；Ubuntu ARM64 构建 + 20.04/22.04 验证：[run #51711981776](https://github.com/jaycabin/auto-repair-safety/actions/runs/51711981776)；Ubuntu 22.04 x64 构建 + 22.04 桌面式 deb/AppImage 双击式验证：[run #51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346)；24.04 安装包冒烟/实机截图：[run #51576140843](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140843)；Windows v1.2.1 回归构建：[run #51576140926](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140926)，最新重建：[run #51701595352](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595352)（均全部步骤成功；27 文件 / 329 项测试）。
>
> **v1.2.0 功能扩展** · 2026-12-23（[功能扩展-v1.2](docs/功能扩展-v1.2.md) · [v1.2 验收报告](docs/verification/v1.2验收报告.md)）：新增护目镜、防护手套、口罩、人数超限、车辆接近人员、火焰、烟雾 7 条默认关闭的扩展规则、场景级事件、场景框与标注视频导出；T5 独立验收通过（25 文件 / 321 项测试、61/61 实机检查、3× 录制复验与 Windows 打包）。
>
> **v1.0.0 + v1.1 功能扩展** · 2026-12-22（[功能规划](docs/功能规划-v1.1.md) · [v1.1 验收报告](docs/v1.1验收报告.md) · [Lucian动效补充](docs/Lucian动效补充.md)）：1–13 项功能全部落地，新增「报表」页：提醒策略、事件批量/撤销/快捷键、留存与备份、无人值守与画面健康、事件前后短视频、多工位切换与轮巡、时段规则、误报样本库、区域编辑升级、PIN 与操作审计、行为规则与模型档位、Webhook 通知 · 最终 Windows 构建：[run #51079780772](https://github.com/jaycabin/auto-repair-safety/actions/runs/51079780772)（全部步骤成功） · [Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 仍为初版界面构建

安修卫士在单台 Windows 或 Ubuntu 电脑上本地读取摄像头/视频画面，实时检测人员是否佩戴安全帽、反光背心，识别疑似跌倒、作业区使用手机、闯入禁区等状态，并发出屏幕 + 声音提醒、留存事件快照。系统默认完全离线，不上传视频，不做人脸识别。v1.2 新增护目镜、防护手套、口罩、人数超限、车辆接近人员、火焰、烟雾检测与标注视频导出；v1.2.1 支持 Ubuntu 22.04/24.04 x64 与 Ubuntu 20.04/22.04 ARM64（Jetson）；x64 与 ARM64 均已安装并实机/容器验证。

2026-12-22 使用 [Taste Skill 2.6](https://github.com/Leonxlnx/taste-skill) 完成浅色“日光安全值班台”视觉，并按“每页只做一件事”重构页面：**总览**只做值班大屏，**实时画面**只负责完整画面与实时框线，告警处理集中到**事件中心**，配置在**规则与区域**和**系统设置**。功能、检测逻辑与数据契约保持不变。结构、动效与验证见[页面重构](docs/页面重构.md)，第一轮视觉记录见[页面重设计](docs/页面重设计.md)。随后全局安装 [Lucian UX/UI Prompt 1.2.0](https://github.com/Seokwoooo/lucian-uxui)，把 #009 Rolling label button 移植为实时画面的开始/停止监测按钮、#426 Stats 移植为总览 KPI 的逐位里程表；安装、适配与验证见[Lucian动效补充](docs/Lucian动效补充.md)。

> ⚠️ **演示基线声明**：当前使用公开预训练模型，**没有使用汽修现场数据训练或验证**。检测结果仅用于安全提示和演示，不应用于处罚、事故责任认定或替代现场安全管理。查看[最终总方案](docs/最终总方案.md)了解范围、验收口径和风险边界。

## Ubuntu 22.04 / 24.04 实机验证与截图（v1.2.1）

**Ubuntu 22.04（桌面启动方式，run [#51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346)）**：安装 deb 后按桌面入口参数 `--ozone-platform=x11` 启动（**不加 `--no-sandbox`**）**PASS**；AppImage **直接走 FUSE、不设 `APPIMAGE_EXTRACT_AND_RUN`、launch args 为 `[]`**（等同文件管理器双击）**PASS**；真实 ONNX `persons=3`，2 条真实“闯入禁区”事件，**14 张** 1439×899 实机截图，page/console/main 错误均为 0。记录与截图见 [docs/verification/ubuntu-22.04/](docs/verification/ubuntu-22.04/) 与 [docs/screenshots/ubuntu-22.04/](docs/screenshots/ubuntu-22.04/)。

**Ubuntu 24.04（run [#51576140843](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140843) 与 #51701595346）**：同一份 deb / AppImage 在 24.04 安装/解包后启动，自动化采用 `--no-sandbox` 与 `APPIMAGE_EXTRACT_AND_RUN=1` 适配合成 CI 环境；冒烟均 **PASS**，同样产生 2 条“闯入禁区”事件、14 张 1439×899 截图、0 错误。记录与截图见 [docs/verification/ubuntu-24.04/](docs/verification/ubuntu-24.04/) 与 [docs/screenshots/ubuntu-24.04/](docs/screenshots/ubuntu-24.04/)。

| 规则与区域（含 7 条扩展检测） | 扩展检测（实验性） |
|---|---|
| ![Ubuntu 22.04 规则](docs/screenshots/ubuntu-22.04/06-rules.png) | ![Ubuntu 22.04 扩展规则](docs/screenshots/ubuntu-22.04/14-rules-extended.png) |

| 事件中心（真实禁区事件） | 报表 |
|---|---|
| ![Ubuntu 22.04 事件中心](docs/screenshots/ubuntu-22.04/05-events.png) | ![Ubuntu 22.04 报表](docs/screenshots/ubuntu-22.04/10-reports.png) |

| 系统设置 | 区域编辑 |
|---|---|
| ![Ubuntu 22.04 设置](docs/screenshots/ubuntu-22.04/08-settings.png) | ![Ubuntu 22.04 区域编辑](docs/screenshots/ubuntu-22.04/11-zone-editor.png) |

更多 22.04 截图：实时画面、More 面板、总览待机/监控、时段编辑、区域页、完整设置长图、工位管理；24.04 截图另在 `docs/screenshots/ubuntu-24.04/`。实机冒烟报告与截图采集报告分别在 `docs/verification/ubuntu-22.04/`、`docs/verification/ubuntu-24.04/`。

**ARM64（aarch64 / Jetson 架构）**：Ubuntu 22.04 ARM64 同样完成了真实 ONNX、deb 桌面参数启动、AppImage 普通 FUSE 双击启动和 14 张实机截图，截图见 `docs/screenshots/ubuntu-22.04-arm64/`，报告见 `docs/verification/ubuntu-22.04-arm64/`；Ubuntu 20.04 ARM64 容器验证报告见 `docs/verification/ubuntu-20.04-arm64/`。构建、安装与限制详见 [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)。

## v1.2 扩展检测与标注视频导出（2026-12-23）

- **新增扩展规则**：护目镜、防护手套、口罩、人数超限、车辆接近人员、火焰、烟雾。7 条规则均**默认关闭**，可在「规则与区域 → 扩展检测（实验性）」逐条启用；`occupancy` 提供人数上限参数，`vehicle` 提供接近阈值参数。
- **检测边界**：护目镜/手套/口罩基于姿态关键点与局部肤色/非肤色覆盖，火焰/烟雾基于低分辨率暖色/闪烁与低饱和/漂移启发式；车辆接近使用 COCO 车辆框 + 跟踪与间距规则，人数超限使用人员轨迹计数。启发式不等同于专用模型，不宣称准确率，需现场复核。
- **场景级事件与场景框**：`occupancy`、`fire`、`smoke` 为场景级事件（不绑定人员编号）；`vehicle` 保留人员编号与车辆/间距/速度元数据；`DetectResult.sceneBoxes` 逐帧透传车辆与火焰/烟雾框，实时叠加层与标注导出共用。
- **标注视频导出**：实时摄像头/RTSP 或本地视频监测时可录制带人员框、场景框、区域与可选骨架的 WebM，主进程通过现有 FFmpeg 转为 H.264 MP4；当前导出上限 640×360、10fps，不采集麦克风音频，不新增依赖。
- **稳定性修复**：ONNX 推理线程限制为 intra=4 / inter=1（自适应，至少留 1 核）；录制改用 `captureStream(10)` 自动捕获并增加时长异常校验，防止持续监控下保存截短视频。T5 第一轮 F1 失败记录与修复后复验见验收报告。
- **验证**：25 文件 / 321 项测试通过；T5 独立验收 61/61 实机检查通过；3× 持续监控 2.5s 录制得到 2.50–2.60s MP4、应用内转码 316–321ms。详见[功能扩展-v1.2](docs/功能扩展-v1.2.md)与[v1.2 验收报告](docs/verification/v1.2验收报告.md)。

## v1.1 功能扩展（2026-12-22）

1–13 项全部纳入并完成，详见[功能规划-v1.1](docs/功能规划-v1.1.md)与[v1.1 验收报告](docs/v1.1验收报告.md)：

- **提醒策略**：系统音色、语速、音量、仅高优先级语音、未处理告警重复提醒、免打扰时段（跨午夜）。
- **事件高效复核**：搜索/日期/摄像头/规则/状态筛选；批量确认/误报；5 秒撤销；J/K、C/F、`/`、`?` 快捷键；按当前筛选导出；快照/短视频标签；加入误报样本。
- **留存与备份**：按天/容量自动清理、立即清理、占用统计、备份导出/导入（配置、事件、快照、片段；不含 PIN/审计）。
- **无人值守**：开机自启、关闭到托盘、置顶、全屏启动、全局 `Ctrl+Shift+M` 静音；RTSP 断线自动重连；黑屏/遮挡/冻结画面健康提示。
- **报表**：新增“报表”页（今日/本周/自定义），KPI、按日趋势、按规则、按工位、CSV 与打印。
- **事件前后短视频**：每事件事件前 3 秒 + 后 3 秒 VP9 WebM（ffmpeg 编码），懒加载播放；仅事件触发时保留，不连续录像。
- **多工位/多摄像头**：最多 4 个工位，各自规则、区域、来源；工位切换与 10–300 秒轮巡；不含同时多路并发推理。
- **分时段/班次规则**：规则与区域可用“全天/白班/夜班”或自定义周几+时间窗（支持跨午夜），时段外不触发。
- **误报样本闭环**：事件入库到本机样本库（快照/片段/元数据），可统计、导出、清空。
- **区域编辑升级**：矩形拖动框选、顶点拖动/方向键微调、5% 网格吸附、区域模板保存/应用/导入/导出。
- **管理锁定与操作记录**：6 位 PIN（scrypt 加盐哈希）、错误限速、锁定/解锁、关键写操作需解锁；操作记录（操作员/动作/时间/详情）。忘记 PIN 时可在本机删除 `security.json` 恢复。
- **更多检测能力与模型档位**：奔跑、睡岗、攀爬、疑似吸烟（启发式，默认关闭）；标准/轻量/行为三档模型切换；v1.1 未内置手套/护目镜/口罩/安全鞋专用模型（无合规且验证过的权重，不伪造准确率）；v1.2 以启发式基线补充护目镜、手套、口罩，详见上节。
- **通知集成**：企业微信/钉钉/飞书/通用 Webhook，可选开关、阈值、加签、测试、去重与审计；默认关闭时零出站请求。
- **交互与组件**：新增 Lucian #026/#178/#470/#433/#092/#047，以及事件/时段/工位/区域编辑/安全弹窗等交互；全部保持“标题/状态/数值/操作”的界面口径，隐私与披露收在设置页底部折叠区。

**v1.1 实机截图（打包 `安修卫士.exe`，本地视频 + 真实 ONNX 推理；采集记录 [run #51082299260](https://github.com/jaycabin/auto-repair-safety/actions/runs/51082299260)）**

| 事件中心（实机，2 条真实禁区事件） | 报表（实机） |
|---|---|
| ![事件中心 v1.1](docs/screenshots/v1.1-real/05-events.png) | ![报表 v1.1](docs/screenshots/v1.1-real/10-reports.png) |

| 规则与区域（实机，9 条规则） | 区域编辑（实机） |
|---|---|
| ![规则 v1.1](docs/screenshots/v1.1-real/06-rules.png) | ![区域编辑 v1.1](docs/screenshots/v1.1-real/11-zone-editor.png) |

| 系统设置（实机） | 工位管理（实机） |
|---|---|
| ![设置 v1.1](docs/screenshots/v1.1-real/08-settings.png) | ![工位管理 v1.1](docs/screenshots/v1.1-real/13-camera-manager.png) |

更多实机截图：`docs/screenshots/v1.1-real/`（总览待机/监控、实时画面、More 面板、站点页 9 条规则、时段编辑、区域页、完整设置长图）；完整报告 [v1.1 实机截图报告](docs/verification/v1.1-capture-report.txt)。演示/浏览器模式补充截图（批量撤销、通知、安全锁、移动端等）：`docs/screenshots/v1.1/`。

**范围说明**：v1.1 为多工位管理 + 切换 + 轮巡，不含同时 2–4 路并发推理与同屏多画面；行为规则、画面健康与 v1.2 扩展规则（护目镜/手套/口罩/人数/车辆/火焰/烟雾）均为启发式基线，未经现场数据校准，默认关闭需人工复核，不宣称准确率；不含扩展 PPE 专用模型、代码签名、自动更新、跨镜追踪、人脸识别与连续录像。Windows 打包成功并完成 packaged 冒烟；托盘/自启/快捷键、真实 RTSP 与真实短视频播放仍需在 Windows 现场确认（见[v1.1 验收报告](docs/v1.1验收报告.md)）。Ubuntu 移植的安装、自启、权限与限制见[Ubuntu移植说明](docs/Ubuntu移植说明.md)。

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

## 功能一览（v1.0 基础能力；v1.1 增量见上节）

- **视频源**：本机 USB 摄像头、本地视频文件、RTSP 网络摄像头（内置 FFmpeg 拉流）；v1.1 起每个工位可保存自己的来源
- **人员检测与跟踪**：COCO 人员检测 + IoU 跟踪，短时人员编号
- **PPE**：安全帽 / 未佩戴安全帽、反光背心 / 未穿反光背心；头部/躯干不可见时显示“无法判定”，不误报
- **姿态/行为**：站立、行走、坐姿、蹲姿、弯腰、躺地；**疑似跌倒**；作业区使用手机
- **区域规则**：多边形禁区闯入；多边形“车下作业区”默认抑制跌倒告警（避免把正常车下躺姿误报为跌倒）
- **总览**：当前待处理告警、今日数字（今日告警 / 待处理 / 今日已确认 / 今日误报）、最近告警与按规则分布；未监控时显示待机大屏；只读，不直接处理告警
- **实时画面**：整屏画面 + 人员框、精简标签、区域叠加、可选骨架；来源切换、启停、区域编辑；“更多”中收纳摄像头名称、演示告警与运行状态
- **提醒与处理**：顶栏待处理数、总览当前告警盘、实时画面告警条统一跳转事件中心；提示音 + 中文语音（可关闭）；确认时长、冷却去重、灵敏度可调；无全站告警横幅
- **事件中心**：快照、人工确认/误报标记、复核备注、恢复待处理、CSV 导出、清空；v1.1 增加检索/筛选、批量、撤销、快捷键、短视频与样本入口
- **本地存储**：配置、事件、快照、短视频、样本、安全哈希与审计保存在 `%APPDATA%/AutoRepairGuard`（可通过 `AR_DATA_DIR` 覆盖），不依赖数据库和云服务
- **隐私**：默认不联网、不录音、不做人脸识别；仅事件触发时保存快照与前后各约 3 秒的短片，不保留连续录像；仅当用户启用通知集成后才发送事件文本到所配置的 Webhook

---

## 下载与安装

产物由 GitHub Actions 在 `windows-latest` 上构建（公开仓库：[jaycabin/auto-repair-safety](https://github.com/jaycabin/auto-repair-safety)）：

| 文件 | 说明 |
|---|---|
| `release/AutoRepairGuard-Setup-1.2.1.exe` | NSIS 安装版，推荐（[Release v1.2.1 附件](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/AutoRepairGuard-Setup-1.2.1.exe)） |
| `release/AutoRepairGuard-1.2.1-portable.exe` | 便携版（[Release v1.2.1 附件](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/AutoRepairGuard-1.2.1-portable.exe)） |
| `release/SHA256SUMS.txt` | 校验和 |
| `release/vc_redist.x64.exe` | Microsoft Visual C++ 2015–2022 x64 运行库（仅在检测组件加载失败时安装） |

- 支持系统：**Windows 10 / 11 x64**；需要可用的 CPU 做本地 ONNX 推理；建议 8GB 以上内存。
- 运行前提：ONNX Runtime 原生组件依赖 **Microsoft Visual C++ 2015–2022 x64 运行库**（`VCRUNTIME140.dll` / `MSVCP140.dll`）。多数已安装常见软件的电脑已有；若启动后提示“本地检测组件加载失败”，请运行随附的 `release/vc_redist.x64.exe` 后重启应用。
- 构建产物下载：**Windows 与 Ubuntu 的 v1.2.1 产物都已发布到 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)**（公开直链，无需登录；含 `AutoRepairGuard-Setup-1.2.1.exe`、`AutoRepairGuard-1.2.1-portable.exe`、`auto-repair-guard-1.2.1-amd64.deb`、`auto-repair-guard-1.2.1-x86_64.AppImage`、`SHA256SUMS-windows.txt`、`SHA256SUMS.txt`）；对应 Actions artifact 仍保留（`AutoRepairGuard-Windows-x64` / `AutoRepairGuard-Linux-x64`）。旧版 [Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 保持原样。
- 本构建**未做代码签名**，首次运行 Windows SmartScreen 可能提示“未知发布者”；请核对 SHA256 后运行。正式对外分发前建议采购代码签名证书。
- 用 GitHub Actions 的构建记录和产物链接见 [docs/BUILD.md](docs/BUILD.md)。
- **界面说明**：v1.2.1 的 Windows 与 Ubuntu 产物均已发布到 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)（Windows 附件来自最新 run [#51701595352](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595352) 的 artifact `AutoRepairGuard-Windows-x64`；Ubuntu x64 附件来自 run [#51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346) 的 artifact `AutoRepairGuard-Linux-x64`；ARM64 附件来自 run [#51711981776](https://github.com/jaycabin/auto-repair-safety/actions/runs/51711981776) 的 artifact `AutoRepairGuard-Linux-arm64`；2026-12-25 已刷新旧附件并新增 ARM64）。[Release v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0) 保持原样；未发送产物到 QQ。

### Ubuntu 22.04 / 24.04 x64

Linux 产物由 Actions 在 `ubuntu-22.04` 构建，已在 **Ubuntu 22.04 桌面方式**（deb 无 `--no-sandbox`、AppImage 普通 FUSE 双击方式）与 **Ubuntu 24.04** 上安装实跑验证；**已发布到 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)**（公开直链，无需登录），同时保留 Actions artifact `AutoRepairGuard-Linux-x64`（[run #51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346)）。

Release 直链：[auto-repair-guard-1.2.1-amd64.deb](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-amd64.deb) · [auto-repair-guard-1.2.1-x86_64.AppImage](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-x86_64.AppImage) · [SHA256SUMS.txt](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/SHA256SUMS.txt)

| 文件 | 说明 |
|---|---|
| `auto-repair-guard-1.2.1-amd64.deb` | **推荐**：`sudo apt install ./auto-repair-guard-1.2.1-amd64.deb`，从“安修卫士”应用菜单或 `auto-repair-guard` 启动 |
| `auto-repair-guard-1.2.1-x86_64.AppImage` | 便携版；**22.04 实测可双击运行**（FUSE，无 extract-and-run/无 `--no-sandbox`）。若首次双击无反应：确认已 `chmod +x` 并 `sudo apt install -y libfuse2`（只需一次）；24.04 受限环境用 `APPIMAGE_EXTRACT_AND_RUN=1` |
| `SHA256SUMS.txt` | 两个 Linux 产物的 SHA-256 |

- 支持：Ubuntu 22.04/24.04 LTS x64；依赖与安装、AppImage 首次缺 `libfuse2`、Wayland/X11、开机自启路径、数据目录与已知限制见 [Ubuntu移植说明](docs/Ubuntu移植说明.md)。
- 未做代码签名；Linux 上无需 Windows 的 VC++ 运行库。Webhook 通知、ONNX 推理、短视频/标注视频转码与 Windows 使用同一代码路径。
- Ubuntu 22.04 / 24.04 实机验证结果、实机截图与构建记录见下方 **Ubuntu 构建与实机验证** 及 `docs/screenshots/ubuntu-22.04/`、`docs/screenshots/ubuntu-24.04/`。
- Ubuntu 20.04 **x64** 不在支持范围；Ubuntu 20.04 **ARM64（Jetson）** 见下方 ARM64 章节与 [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)。

### Ubuntu ARM64（aarch64 / Jetson）

[Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1) 同时提供 ARM64 版，面向 NVIDIA Jetson（Ubuntu 20.04 / 22.04）等 ARM64 机器。**x86_64/amd64 的 AppImage 或 deb 不能在 ARM64 上运行**（`Exec format error`），请认准文件名中的 `arm64`。

Release 直链：[auto-repair-guard-1.2.1-arm64.AppImage](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-arm64.AppImage) · [auto-repair-guard-1.2.1-arm64.deb](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-arm64.deb) · [SHA256SUMS-arm64.txt](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/SHA256SUMS-arm64.txt)

| 文件 | 说明 |
|---|---|
| `auto-repair-guard-1.2.1-arm64.AppImage` | 185,081,476 字节；**Ubuntu 22.04 ARM64 已按普通 FUSE 双击方式验证**，Ubuntu 20.04 ARM64 容器以解包方式验证。使用静态 AppImage 启动器（不再依赖 `libz.so`）；先 `sudo apt install -y libfuse2`、`chmod +x`，再双击 |
| `auto-repair-guard-1.2.1-arm64.deb` | 152,803,660 字节；`sudo apt install ./auto-repair-guard-1.2.1-arm64.deb`，20.04 / 22.04 ARM64 均验证通过 |
| `SHA256SUMS-arm64.txt` | ARM64 两个产物的 SHA-256 |

- 支持：Ubuntu 20.04 / 22.04 LTS ARM64（aarch64）；**未验证** Ubuntu 24.04 ARM64、armv7l 与 Windows ARM64。
- 首次双击 AppImage 需安装 `libfuse2`；若系统 locale 不是 UTF-8，请先设置 `LANG=en_US.UTF-8` 再启动（见 [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)）。
- ARM64 构建/验证：run [#51711981776](https://github.com/jaycabin/auto-repair-safety/actions/runs/51711981776)（`ubuntu-22.04-arm` 原生构建 + 22.04 ARM64 安装/双击验证 + 20.04 ARM64 容器验证）；详情、截图与限制见 [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)。

### 首次启动

1. 安装并启动“安修卫士”，默认进入“总览”。
2. 前往“实时画面”选择视频源：
   - **本机摄像头**：授权摄像头权限后选择设备并开启；
   - **本地视频**：选择一段 MP4/WebM 等格式的视频（适合无摄像头演示）；
   - **RTSP**：输入 `rtsp://用户名:密码@IP:554/...`，点击连接（需要网络可达）。
3. 点击右上角“开始监测”。画面出现人员框、精简状态标签与区域覆盖层；完整检测明细在事件快照与详情中查看。
4. 可选：在实时画面点击“编辑区域”，可选多边形/矩形，点击或拖动绘制；拖动顶点或方向键微调，可开关 5% 网格吸附；支持模板保存/应用与 JSON 导入导出；保存后区域立即生效。
5. 在“规则与区域”开关 9 条基础规则与 7 条扩展检测（护目镜/手套/口罩/人数/车辆/火焰/烟雾，均默认关闭）、为规则/区域设置生效时段（全天/白班/夜班/自定义），在“高级检测参数”调整灵敏度、分析帧率与模型档位（标准/轻量/行为）；区域启停与删除在“区域”页签。Ubuntu 上数据目录为 `~/.config/AutoRepairGuard/`，自启条目为 `~/.config/autostart/com.jaycabin.autorepairguard.desktop`，详见 [Ubuntu移植说明](docs/Ubuntu移植说明.md)。
6. 在“事件中心”检索、筛选、批量确认/误报、撤销（5 秒）、按当前筛选导出；查看快照/短视频、写复核备注、加入误报样本；支持 J/K、C/F、`/`、`?`、Esc。
7. 在“报表”按今日/本周/自定义查看 KPI、趋势、按规则/工位统计，导出 CSV 或打印。
8. 在“系统设置”调整提醒策略（音色/语速/音量/只播高优先级/重复提醒/免打扰）、值班与窗口（自启/托盘/置顶/全屏/静音快捷键/多工位轮巡及间隔）、留存与备份、样本库、通知集成（企业微信/钉钉/飞书/通用 Webhook，默认关闭）、管理 PIN 与操作记录。必要的许可、隐私与免责声明在页面底部折叠区。
9. “总览”只读显示当前告警、今日数字、最近告警与按规则分布；实时监控在切换页面时保持运行。

> 提醒声在监控电脑的扬声器上播放；v1.1 起可在“系统设置 → 通知集成”选配企业微信/钉钉/飞书/通用 Webhook 推送事件文本（默认关闭，不发送图片/视频）；仍不提供短信或云平台托管。

---

## 检测项与当前限制

| 规则 | 判定方式 | 默认确认 / 冷却 |
|---|---|---|
| 安全帽 | 头部可见：hat → 已佩戴；nohat → 未佩戴；无证据且头部可见 → 缺失；不可见 → 无法判定 | 2s / 60s |
| 反光背心 | 躯干可见：vest → 已穿；novest → 未穿；无证据且躯干可见 → 缺失；不可见 → 无法判定 | 2s / 60s |
| 疑似跌倒 | 姿态关键点判定躺地，且不在车下作业区 | 1.2s / 30s |
| 使用手机 | COCO `cell phone` 检测框落入人员范围并持续 | 2s / 60s |
| 禁区闯入 | 人员脚点（脚踝中点/框底中点）进入禁区多边形 | 0.8s / 60s |
| 作业区奔跑（v1.1，默认关） | 姿态行走 + EMA 位移速度 ≥ 0.5 归一化/秒，进入/保持确认计时 | 1s / 30s |
| 疑似睡岗（v1.1，默认关） | 坐/蹲/弯腰 + 低移动 + 无手机 + 非车下，持续确认 | 10s / 300s |
| 疑似攀爬（v1.1，默认关） | 双腕高于同侧肩、至少一腕高于头部参考 + 非躺/坐/蹲 + 非车下 | 1.2s / 60s |
| 疑似吸烟（v1.1，默认关） | 单腕持续靠近口鼻、肘角 ≤135° + 无手机 + 非躺 + 非车下（启发式） | 2s / 120s |

- v1.1 起规则与区域可按周几 + 起止时间窗生效（如白班/夜班）；检测模型可选标准/轻量/行为档位，非当前档位可用的规则会标注“当前档位不可用”。
- 画面健康（黑屏/镜头遮挡/画面冻结）与行为规则是启发式/轻量图像指标，受视角、光照、遮挡、帧率影响；冻结只在 USB/RTSP 实时源判断，本地视频不判。
- 同一事件会保留快照与前后各约 3 秒的 VP9 WebM 短片；标签未就绪时显示生成状态。

**已知限制（务必阅读）**

- 公开模型未在汽修车间验证：反光背心样式、车下作业、夜间红外/逆光、遮挡、远距离、多人重叠都可能降低准确率或产生误报；
- v1.1 奔跑/睡岗/攀爬/疑似吸烟与 v1.2 护目镜/手套/口罩/人数/车辆/火焰/烟雾均为保守启发式，**默认关闭**，无现场数据校准，需开启后实地观察并人工复核；护目镜/手套/口罩**无专用 PPE 模型**（v1.2 为姿态/覆盖启发式），安全鞋未实现；候选权重存在 AGPL 上游、数据许可不明、仅有正类等问题，不伪造准确率；
- 姿态为启发式规则，“坐/蹲”等细分状态仅供参考；跌倒输出“疑似”，必须人工确认；
- 系统不做人员身份识别，同一区域所有人员按相同规则提醒；如顾客会进入作业区，建议加物理隔离或二期引入工牌/人工确认；
- v1.1 支持最多 4 个工位、切换与轮巡，**不含同时多路并发推理与同屏多画面**；RTSP 依赖相机编码格式和网络，实际以现场为准；
- 通知集成仅在启用后出站发送事件文本（不发送图片/视频）；企业微信/钉钉/飞书机器人可能对消息格式和频率有限制；Webhook 密钥保存在本机配置，随备份文件导出（备份导入前请确认来源）；
- 管理 PIN 与审计保存在本机，不防拥有数据目录写权限的本机管理员；忘记 PIN 可删除本机 `security.json` 恢复（同时也清空 PIN 设置）；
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

### v1.2.1 Ubuntu 移植构建与实机验证（Linux run #51701595346；Ubuntu 24.04 #51576140843；Windows #51701595352 / #51576140926）

- **Linux 构建**（`ubuntu-22.04`）：npm ci → typecheck → 单测（27 文件 / 329 项）→ `vision:check` → renderer/Electron 构建 → `electron-builder --linux deb AppImage --x64` → 产物校验与 SHA256 → 上传 `AutoRepairGuard-Linux-x64`。全部成功；最新 run [#51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346) 的 build job、`verify-ubuntu-22-04`、`verify-ubuntu-24-04` 均成功（应用代码仍为 `e74f767`，该 run 只增加 22.04 验证与普通双击式 AppImage 冒烟能力）。
- **Ubuntu 22.04 实机验证**（run #51701595346 的 `verify-ubuntu-22-04` job）：下载同一 artifact → `apt install ./download/auto-repair-guard-1.2.1-amd64.deb` → Xvfb 1440×900 下以**桌面入口参数** `--ozone-platform=x11` 启动（**不加 `--no-sandbox`**）：真实 ONNX `persons=3`、四页导航、无 pageerror，**PASS**；**AppImage 按双击方式启动**——走 FUSE、**不设 `APPIMAGE_EXTRACT_AND_RUN`、launch args 为 `[]`**（不附加任何参数）：真实 ONNX `persons=3`、四页导航、无 pageerror，**PASS**；真实视频 + 种子区域产生 2 条“闯入禁区”事件，采集 **14 张** 1439×899 实机截图，全部必需截图检查通过，page/console/main 错误均为 0。注意 runner 初始没有 `libfuse2`，AppImage 首次需 `sudo apt install -y libfuse2` 一次。报告 `docs/verification/ubuntu-22.04/`，截图 `docs/screenshots/ubuntu-22.04/`。
- **Ubuntu 24.04 实机验证**（`ubuntu-24.04`，run #51576140843；run #51701595346 再次通过）：apt 安装 `auto-repair-guard-1.2.1-amd64.deb` → Xvfb 下启动安装后的 `/opt/安修卫士/auto-repair-guard` → 真实 ONNX 检测（`persons=3`，IPC 往返约 1.4s）→ 4 个页面导航 → 无 pageerror；**deb 冒烟 PASS**。AppImage 以 `APPIMAGE_EXTRACT_AND_RUN=1` 启动并完成同一组真实检测，**AppImage 冒烟 PASS**。全部成功。
- **Ubuntu 24.04 实机截图**：真实视频 + 种子区域产生 2 条“闯入禁区”事件；采集 **14 张** 1439×899 截图（总览待机/监控、实时、More、事件、规则、扩展检测、区域、时段编辑、报表、设置长图、区域编辑、工位管理）；全部必需截图检查通过，page/console/main 错误均为 0。截图 `docs/screenshots/ubuntu-24.04/`；报告 `docs/verification/ubuntu-24.04/`。
- **Windows 回归**（`windows-latest`；最新重建 run [#51701595352](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595352) 提交 `c9b5109`，原交付 run [#51576140926](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140926) 提交 `e74f767`）：typecheck、329 项测试、renderer/Electron 构建、dev 冒烟、NSIS + portable 打包、产物校验、packaged 冒烟均成功；artifact `AutoRepairGuard-Windows-x64` 含 `AutoRepairGuard-Setup-1.2.1.exe`（182.3 MB，SHA-256 `4e430de8…`）、`AutoRepairGuard-1.2.1-portable.exe`（165.8 MB，SHA-256 `5ccfa28b…`）、`SHA256SUMS.txt`。Linux 改动未破坏 Windows 构建。Release 的 Windows 附件已更新为最新重建产物。
- **v1.2.1 产物已发布**到 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)：共 **9 个附件**——Windows（Setup、portable、`SHA256SUMS-windows.txt`）、Ubuntu x64（amd64 deb、x86_64 AppImage、`SHA256SUMS.txt`）、Ubuntu ARM64（arm64 deb、arm64 AppImage、`SHA256SUMS-arm64.txt`），公开下载无需登录；2026-12-25 已把旧 6 个附件替换为最新 CI 构建并新增 ARM64（Linux 来自 run #51701595346，Windows 来自 run #51701595352，ARM64 来自 run #51711981776）；请以下载到的 `SHA256SUMS*.txt` 为准；本轮未发送 QQ。

### v1.2.1 Ubuntu ARM64（Jetson）构建与验证（Actions run #51711981776）

- **ARM64 构建**（`ubuntu-22.04-arm`，提交 `608637d`）：原生 `npm ci`（arm64 `ffmpeg-static` + arm64 `onnxruntime-node`）→ typecheck → 329 项单测 → `vision:check` → 构建 → `electron-builder --linux deb AppImage --arm64`。全部成功；`afterPack` 确认只保留 arm64 onnxruntime 载荷（清理 x64）。AppImage 使用静态启动器（`toolsets.appimage: "1.0.3"`），修复了 legacy ARM64 启动器在 20.04 上缺 `libz.so` 的问题。
- **Ubuntu 22.04 ARM64 验证**（`verify-ubuntu-22-04-arm64`）：安装 arm64 deb 后以桌面入口参数 `--ozone-platform=x11` 启动（不加 `--no-sandbox`）**PASS**，真实 ONNX `persons=3`；AppImage 直接走 FUSE、不设 `APPIMAGE_EXTRACT_AND_RUN`、参数 `[]`（等同双击）**PASS**，真实 ONNX `persons=3`；14 张 1439×899 截图、2 条真实事件、0 错误。报告 `docs/verification/ubuntu-22.04-arm64/`，截图 `docs/screenshots/ubuntu-22.04-arm64/`。
- **Ubuntu 20.04 ARM64 兼容验证**（`verify-ubuntu-20-04-arm64`）：在 `ubuntu:20.04` aarch64 容器（glibc 2.31）里以普通用户 `tester`、UTF-8 locale 运行；未安装 `zlib1g-dev`；AppImage（`APPIMAGE_EXTRACT_AND_RUN=1`，容器无 `/dev/fuse`）与 arm64 deb 均 **PASS**，真实 ONNX `persons=3`。报告 `docs/verification/ubuntu-20.04-arm64/`。容器验证使用 `--no-sandbox`（Docker/非特权环境），FUSE 普通双击路径已在 22.04 ARM64 验证。
- **回归验证**（同一提交 `608637d`）：x64 Linux run [#51712810260](https://github.com/jaycabin/auto-repair-safety/actions/runs/51712810260) 全部成功（构建 + 22.04/24.04 验证，新静态启动器在 x64 上同样通过）；Windows run [#51712813125](https://github.com/jaycabin/auto-repair-safety/actions/runs/51712813125) 全部成功。Release 的 x64/Windows 附件仍为前述已发布版本，未因本次回归重新替换。
- **限制**：未在真实 Jetson 硬件上验证；仅用 ONNX Runtime CPU（无 CUDA/TensorRT）；Jetson 的实际托盘/Wayland/物理摄像头/RTSP/打印未实测；20.04 仅做了容器验证（FUSE 挂载未在容器中测试）；UTF-8 locale 为 Electron preload 正常工作的前提。详见 [Ubuntu ARM64说明](docs/Ubuntu-ARM64说明.md)。

### v1.1 功能扩展构建验证（Actions run #51079780772）

- 触发提交：`0cdca58`（`cb77007` 实现 1–13 后的隐私/免责声明同步）；[Windows x64 build & package](https://github.com/jaycabin/auto-repair-safety/actions/runs/51079780772) **全部步骤成功**。
- 步骤：环境预检、Typecheck、Unit tests（15 文件 / 184 项）、Renderer + Electron 构建、非 packaged 冒烟、NSIS/便携版打包、产物校验与 SHA256、artifact 上传、**packaged 冒烟**均成功。
- 产物：artifact `AutoRepairGuard-Windows-x64`（约 451 MB）与 `electron-smoke-report`；未下载、未发送、未替换 Release。
- **实机截图**：[Capture Windows App Screenshots run #51082299260](https://github.com/jaycabin/auto-repair-safety/actions/runs/51082299260) **PASS**——静默安装 `AutoRepairGuard-Windows-x64` 后启动 `安修卫士.exe`，用本地视频 + 真实 ONNX 生成 2 条“闯入禁区”事件，采集 13 张 1440×900/长图截图（含报表、9 条规则、时段编辑、区域编辑、工位管理），全部检查通过、0 page/console/main 错误；报告 [v1.1-capture-report.txt](docs/verification/v1.1-capture-report.txt)，截图 `docs/screenshots/v1.1-real/`。
- 浏览器演示模式验收截图：`docs/screenshots/v1.1/`（设置、通知、安全锁、区域模板、批量/撤销、移动端等）。
- 详细范围/限制/证据：[v1.1 验收报告](docs/v1.1验收报告.md)、[功能规划](docs/功能规划-v1.1.md)。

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

- 默认仅本地处理：检测推理、事件、快照、事件前后短片与样本全部在本机完成；
- 不采集人脸身份、不录音、不做考勤/绩效用途；
- 作业区视频采集应张贴告知并取得员工/管理方知情同意；
- 默认不联网；仅在启用“通知集成”后，将事件标题、时间、工位与规则等文本发送到用户配置的 Webhook（不发送图片/视频）；配置中的 Webhook 地址/密钥保存在本机 `config.json`，会随备份文件导出，请妥善保管；
- 事件、快照、短片与样本默认长期保存，可在“系统设置 → 留存与备份”设置按天数/容量自动清理、立即清理、导出/导入备份（不含 PIN 与审计）；样本库可单独导出或清空；
- 管理 PIN 仅存加盐 scrypt 哈希；操作记录（操作员/动作/时间/详情）保存在本机 `audit.jsonl`；两者均不进入备份；
- 数据目录可通过环境变量 `AR_DATA_DIR` 重定向；模型来源与许可证见[models/README.md](models/README.md)和[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## v1.0 范围之内的后续项与仍未做

v1.1 已交付：企业微信/钉钉/飞书/通用 Webhook 通知、分时段/班次规则、PIN 管理锁定与操作记录、留存/备份、事件前后短视频、多工位切换与轮巡、报表、行为规则（奔跑/睡岗/攀爬/疑似吸烟）与模型档位、区域编辑升级、误报样本库。

仍不在当前范围：

- 同时 2–4 路并发推理/同屏多画面（当前为多工位切换 + 轮巡）；
- 手套/护目镜/口罩/安全鞋等扩展 PPE 检测（需先解决模型许可与现场数据验证）；
- 跨镜追踪、人脸/身份识别、连续录像/NVR、自动处罚、云端平台、短信推送；
- 代码签名、自动更新、Windows 服务化部署与长期现场准确率验收；
- 在获得商业授权或替换为宽松许可模型后，完成许可证清理。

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

- [Release v1.2.1（Windows + Ubuntu 安装包）](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)
- [Ubuntu 移植说明（v1.2.1）](docs/Ubuntu移植说明.md)
- [Ubuntu 22.04 实机截图](docs/screenshots/ubuntu-22.04/)
- [Ubuntu 22.04 冒烟与截图报告](docs/verification/ubuntu-22.04/)
- [Ubuntu ARM64（Jetson）说明](docs/Ubuntu-ARM64说明.md)
- [Ubuntu 22.04 ARM64 实机截图](docs/screenshots/ubuntu-22.04-arm64/)
- [Ubuntu 22.04 ARM64 验证报告](docs/verification/ubuntu-22.04-arm64/)
- [Ubuntu 20.04 ARM64 容器验证报告](docs/verification/ubuntu-20.04-arm64/)
- [Ubuntu 24.04 实机截图](docs/screenshots/ubuntu-24.04/)
- [Ubuntu 24.04 冒烟与截图报告](docs/verification/ubuntu-24.04/)
- [最终总方案（v1.0 定稿）](docs/最终总方案.md)
- [功能规划 v1.1（1–13 项，全部纳入）](docs/功能规划-v1.1.md)
- [v1.2 功能扩展：扩展检测、场景框与标注视频导出](docs/功能扩展-v1.2.md)
- [v1.2 验收报告](docs/verification/v1.2验收报告.md)
- [v1.1 功能扩展验收报告](docs/v1.1验收报告.md)
- [v1.1 实机截图（打包 exe）](docs/screenshots/v1.1-real/)
- [v1.1 实机截图采集报告](docs/verification/v1.1-capture-report.txt)
- [v1.1 浏览器演示截图](docs/screenshots/v1.1/)
- [验收报告（v1.0.0，初版界面构建）](docs/验收报告.md)
- [页面重构：每页只做一件事（2026-12-22）](docs/页面重构.md)
- [Lucian UX/UI 动效补充（#009/#426 + v1.1 元素）](docs/Lucian动效补充.md)
- [页面重设计（Taste Skill 第一轮，2026-12-22）](docs/页面重设计.md)
- [初版设计方案与数据冷启动附录](docs/汽修场地人员安全检测与提醒系统-设计方案.md)
- [构建与发布说明](docs/BUILD.md)
- [模型来源与许可](models/README.md)

---

**安修卫士 AutoRepair Guard** · 2026

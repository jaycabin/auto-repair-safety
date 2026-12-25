# Ubuntu 移植说明（v1.2.1）

- 日期：2026-12-24
- 版本：安修卫士 **v1.2.1**（含 v1.2 扩展检测、场景框、标注视频导出；Windows 与 Ubuntu 共用业务代码）
- 目标环境：**Ubuntu 22.04 LTS x64 / Ubuntu 24.04 LTS x64**（官方 Actions 构建在 `ubuntu-22.04` 上完成；**22.04 与 24.04 均已安装并实机运行验证**，见第 5 节）；**ARM64（aarch64 / Jetson）版本见 [Ubuntu ARM64说明](Ubuntu-ARM64说明.md)**（Ubuntu 20.04/22.04 ARM64 已验证）。Ubuntu 20.04 **x64** 不在支持范围，建议升级到 22.04/24.04。
- 构建/工作流：`.github/workflows/build-linux.yml`（x64）；`.github/workflows/build-linux-arm64.yml`（ARM64）；Windows 工作流保持 `.github/workflows/build-windows.yml`
- Linux 产物已发布到 **[Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)**（公开直链，无需登录）；Windows v1.2.1 安装包也已放入同一个 Release（`AutoRepairGuard-Setup-1.2.1.exe`、`AutoRepairGuard-1.2.1-portable.exe`、`SHA256SUMS-windows.txt`）；对应 Actions artifact 仍保留。不向 QQ 发送产物。

## 1. 安装与启动

Linux 产物已发布到 **[Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)**，可直接下载：
[auto-repair-guard-1.2.1-amd64.deb](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-amd64.deb) ·
[auto-repair-guard-1.2.1-x86_64.AppImage](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-x86_64.AppImage) ·
[SHA256SUMS.txt](https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/SHA256SUMS.txt)。
Actions artifact `AutoRepairGuard-Linux-x64`（run #51576140843）中保留同一组文件。

| 文件 | 说明 |
|---|---|
| `auto-repair-guard-1.2.1-amd64.deb` | **推荐**。`sudo apt install ./auto-repair-guard-1.2.1-amd64.deb`，随后从应用菜单「安修卫士」或终端 `auto-repair-guard` 启动。 |
| `auto-repair-guard-1.2.1-x86_64.AppImage` | 便携版。`chmod +x` 后直接运行。**22.04 上已按普通双击方式（FUSE、无 extract-and-run、无 `--no-sandbox`）验证通过**；若首次双击无反应，请先确认可执行权限并安装 FUSE 2：`sudo apt install -y libfuse2`（22.04 CI 初始镜像没有预装）。24.04 受 AppArmor/FUSE 限制时可改用 deb 或 `APPIMAGE_EXTRACT_AND_RUN=1`。 |
| `SHA256SUMS.txt` | 以上两个文件的 SHA-256 校验和（同目录）。 |

```bash
# 推荐：deb（22.04 / 24.04）
sudo apt install ./auto-repair-guard-1.2.1-amd64.deb
auto-repair-guard

# AppImage：Ubuntu 22.04 双击式运行已实测
chmod +x auto-repair-guard-1.2.1-x86_64.AppImage
sudo apt install -y libfuse2        # 若系统尚未安装 FUSE 2（只需一次）
./auto-repair-guard-1.2.1-x86_64.AppImage
# 然后可直接在文件管理器双击 AppImage
# 24.04 无 FUSE / 受限环境时：
APPIMAGE_EXTRACT_AND_RUN=1 ./auto-repair-guard-1.2.1-x86_64.AppImage
```

- 应用以普通用户运行；**不要用 root/sudo 启动**。
- deb 安装会创建 `/opt/安修卫士/auto-repair-guard`、`/usr/bin/auto-repair-guard`、应用菜单条目 `com.jaycabin.autorepairguard.desktop` 及 hicolor 图标。若应用菜单未刷新，可注销重登或运行 `update-desktop-database`。
- 安装/启动依赖由 deb 声明（含 GTK3、NSS、GBM、libasound、libcups、Noto CJK 字体等；`libayatana-appindicator3-1`、`speech-dispatcher` 为推荐项）。
- **未做代码签名**（与 Windows 相同）；下载后请用 `sha256sum -c SHA256SUMS.txt` 校验。
- 中文字体：deb 依赖 `fonts-noto-cjk`；AppImage 用户若缺少中文字体，请安装 `fonts-noto-cjk`。
- 首次打开若语音不可用，请安装 `speech-dispatcher` 及中文语音引擎；否则提示音仍可正常使用（见第 3 节）。

## 2. 数据目录与跨平台迁移

| 项目 | Ubuntu 位置 |
|---|---|
| 配置、事件、快照、短视频、样本、PIN、审计、标注导出缓存 | `~/.config/AutoRepairGuard/`（`app.getPath('userData')`；可用 `AR_DATA_DIR` 覆盖） |
| 开机自启条目 | `~/.config/autostart/com.jaycabin.autorepairguard.desktop`（或 `$XDG_CONFIG_HOME/autostart/` 下同名文件） |
| 桌面入口 | `/usr/share/applications/com.jaycabin.autorepairguard.desktop`（`desktopName` 与 `APP_ID` 一致） |
| 模型 | 打包在 `resources/models/*.onnx`；开发/排障可用 `AR_MODELS_DIR` 指向自备模型目录 |
| 日志 | 终端启动查看 stderr；`ELECTRON_ENABLE_LOGGING=1 auto-repair-guard` 可显示 Chromium 日志 |

**隐私与权限**：Linux 下主进程使用 `umask 077`，启动时把数据目录收紧为 0700、文件为 0600（不跟随符号链接），避免含 RTSP/Webhook 凭据的配置和现场快照被同机其他用户读取。Windows 仍依赖 `%APPDATA%` 用户 ACL，不改变其行为。

**从 Windows 迁移**：不会自动搬运 `%APPDATA%\AutoRepairGuard`。请在 Windows 端导出备份 JSON，在 Ubuntu 端导入（备份含配置、事件、快照、短视频，不含 PIN、审计与样本库；导入后需重设 PIN）。样本库需单独导出/导入，或按需重新采样。

## 3. Ubuntu 平台适配

| 能力 | Ubuntu 实现 |
|---|---|
| 开机自启 | Windows/macOS 用登录项；Linux 使用 **XDG Autostart**（`linuxDesktop.ts`）：`~/.config/autostart/com.jaycabin.autorepairguard.desktop`，`Exec` 指向 AppImage 稳定路径（`$APPIMAGE`）或安装后的 `process.execPath`，默认带 `--ozone-platform=x11`；若当前用 `--no-sandbox` 运行则自启也带上该参数。关闭开关时删除条目。仅打包版本写入，开发运行不写。 |
| 桌面身份 | `app.setDesktopName(APP_ID)` + `linux.syncDesktopName: true`，.desktop 名、Wayland app_id、X11 WM_CLASS 与 portal 身份一致。 |
| 窗口/托盘图标 | Linux 使用 PNG（`resources/tray-icon.png`，开发时 `build/icon.png`）；窗口图标与托盘共用；deb 安装多尺寸图标集。Linux 托盘尺寸 22px，不注册 Linux 上无效的 double-click。 |
| 关闭到托盘 | Electron `Tray`（StatusNotifier / AppIndicator；GNOME 需 AppIndicator 扩展）。托盘不可用时关闭窗口会直接退出；设置页会在相关开关打开时显示「托盘不可用，关闭窗口将直接退出」。 |
| 找回隐藏窗口 | 托盘菜单/单击；再次启动（单实例）会显示并聚焦主窗口（即使此前隐藏在托盘）。 |
| 全局静音快捷键 | 默认通过 `--ozone-platform=x11` 走 X11/XWayland 的 `globalShortcut`（`Ctrl+Shift+M`）；Wayland 原生会话下可能需要桌面门户/系统快捷键。注册失败不会崩溃；设置页显示「全局快捷键未注册（Wayland 会话）」或占用提示。 |
| 应用菜单/编辑 | 保持无窗口菜单栏；文本框内复制/粘贴、IME、中文输入与 PIN 输入已按 Ubuntu 修复（见提交 `0d6cd99`）。 |
| 语音播报 | 启用 `--enable-speech-dispatcher`，使用系统 speech-dispatcher；未检测到语音音色时设置页显示「未检测到可用语音」。Ubuntu 需要安装 `speech-dispatcher` 及中文语音引擎（deb 推荐安装）。提示音由 WebAudio 合成，不依赖语音。 |
| 视频源 | USB 摄像头（V4L2/PipeWire，通过 Chromium 权限请求）、本地视频文件、RTSP（内置 Linux x64 ffmpeg-static）。 |
| 推理与转码 | onnxruntime-node linux-x64（`libonnxruntime.so.1` + binding）；标注视频导出与事件短片使用 Linux x64 `ffmpeg-static`（VP9/WebM、H.264/MP4），不依赖系统 ffmpeg。 |
| 文件与打印 | Electron 原生 GTK 对话框；报表打印走 Chromium 打印流程，具体后端取决于系统打印服务。 |
| 通知集成 | 与 Windows 相同：默认关闭；启用后仅向用户配置的 Webhook 发送事件文本，不发送图片/视频。 |

**Wayland 说明**：.desktop 与 XDG 自启默认 `--ozone-platform=x11`（XWayland），以保留托盘、置顶与全局快捷键等 X11 能力。需要原生 Wayland 时可手动运行 `auto-repair-guard --ozone-platform=wayland`；托盘、全局快捷键、窗口置顶等行为取决于桌面版本与门户，未在真实 Wayland 会话逐项验证。

## 4. 构建

```bash
# 在 Ubuntu 22.04/24.04 x64 上
npm ci --no-audit --no-fund
npm run build
npx electron-builder --linux deb AppImage --x64 --publish never
# 产物：release/auto-repair-guard-1.2.1-amd64.deb
#       release/auto-repair-guard-1.2.1-x86_64.AppImage
#       release/SHA256SUMS.txt（由 CI 生成）
```

- `electron-builder.yml` 中 `linux.files` 同时打包 Linux 两个架构的 onnxruntime-node 原生库（排除 win32/darwin），`scripts/after-pack.cjs` 在打包后按目标架构裁剪（x64 包只保留 x64、arm64 包只保留 arm64）；`win.files` 只保留 Windows x64。asar 关闭以简化 worker 与原生模块加载。AppImage 使用静态启动器（`toolsets.appimage: "1.0.3"`），避免 legacy ARM64 启动器依赖 20.04 上不存在的 `libz.so`；ARM64 构建见 [Ubuntu ARM64说明](Ubuntu-ARM64说明.md)。
- CI（x64）：build job（`ubuntu-22.04`）负责 typecheck、单测、`vision:check`、构建、打包、校验与上传；`verify-ubuntu-24-04`（Xvfb/X11 + `--no-sandbox`）覆盖 deb / AppImage extract-and-run / 截图；`verify-ubuntu-22-04`（Xvfb/X11）覆盖 deb 桌面入口启动（不加 `--no-sandbox`）、AppImage 普通 FUSE 双击式启动（不设 extract-and-run、不附加参数）与 22.04 截图。上传 `linux-smoke-report*`、`app-screenshots-linux*`。ARM64 另见 `.github/workflows/build-linux-arm64.yml` 与 [Ubuntu ARM64说明](Ubuntu-ARM64说明.md)。
- 架构：x64（amd64）与 ARM64（aarch64）均支持；x64 在 Ubuntu 22.04/24.04 验证，ARM64 在 Ubuntu 20.04/22.04 验证（见 [Ubuntu ARM64说明](Ubuntu-ARM64说明.md)）。armv7l、Ubuntu 24.04 ARM64 与 RPM 未验证；Ubuntu 之外的发行版未验证。

## 5. 验证记录与限制

- 单元测试：`npm test` → **27 文件 / 329 项通过**（含 `linux-desktop.test.ts` 5 项、`file-permissions.test.ts` 等；Linux 与 Windows 共用测试）；`npx tsc --noEmit` 0 error；`npm run build` 通过。
- Linux 构建：`Build Linux (Ubuntu)` 历史 run #51570109586（分支 `feat/ubuntu-port-1.2.1`，提交 `0d6cd99`）全部成功；**最终交付 run [#51576140843](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140843)（提交 `e74f767`）**：Ubuntu 22.04 构建 job 全部成功（typecheck、27 文件/329 项测试、vision smoke、renderer/Electron 构建、deb/AppImage 打包、校验与 artifact 上传）——`auto-repair-guard-1.2.1-amd64.deb`（161 MB）、`auto-repair-guard-1.2.1-x86_64.AppImage`（199 MB）、`SHA256SUMS.txt`。**2026-12-25 更新**：Release 附件已替换为 run [#51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346)（提交 `c9b5109`）重新构建的 Linux 产物（新哈希见 Release 的 `SHA256SUMS.txt`）；应用源码不变，该 run 增加了 22.04 验证并实际验证了普通双击式 AppImage。
- **Ubuntu 22.04 实机验证（run [#51701595346](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595346)，`verify-ubuntu-22-04` job 全部成功）**：
  - 环境：GitHub `ubuntu-22.04`，Xvfb 1440×900；`/dev/fuse` 可用、unprivileged userns=yes；`libfuse2` 初始镜像**没有预装**，验证时显式安装（`apt-get install libfuse2`）；
  - 安装 `auto-repair-guard-1.2.1-amd64.deb` 后以桌面入口参数 `--ozone-platform=x11` 启动（**不加 `--no-sandbox`**）：真实 ONNX `persons=3`、四页导航、无 pageerror，**PASS**（检测 305ms / 往返 649ms）；
  - **AppImage 双击式启动**：直接启动 AppImage，走 FUSE，`APPIMAGE_EXTRACT_AND_RUN` 未设置、launch args 为 `[]`（未附加任何参数）→ 真实 ONNX `persons=3`、四页导航、无 pageerror，**PASS**（检测 315ms / 往返 981ms）；
  - 真实视频 + 种子区域产生 2 条“闯入禁区”事件，采集 **14 张** 1439×899 截图，全部必需截图与 0 错误检查通过；截图 `docs/screenshots/ubuntu-22.04/`，报告 `docs/verification/ubuntu-22.04/`。
- Ubuntu 24.04 安装包验证（run [#51576140843](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140843) 的 `verify-ubuntu-24-04` job；最新 run #51701595346 再次通过）：下载同一 artifact → `apt install ./download/auto-repair-guard-1.2.1-amd64.deb` → Xvfb 中启动 `/opt/安修卫士/auto-repair-guard`（自动化使用 `--no-sandbox`，**PASS**：真实 ONNX `persons=3`、四页导航、无 pageerror）→ AppImage 以 `APPIMAGE_EXTRACT_AND_RUN=1` 启动并完成同样真实检测（**PASS**）→ 真实视频 + 种子区域产生 2 条“闯入禁区”事件，采集 **14 张** 1439×899 实机截图，page/console/main 错误均为 0。截图 `docs/screenshots/ubuntu-24.04/`，报告 `docs/verification/ubuntu-24.04/`。
- Windows 回归（最新重建 run [#51701595352](https://github.com/jaycabin/auto-repair-safety/actions/runs/51701595352) 提交 `c9b5109`；原交付 run [#51576140926](https://github.com/jaycabin/auto-repair-safety/actions/runs/51576140926) 提交 `e74f767`）：typecheck、329 项测试、dev 打包冒烟与 packaged 冒烟、NSIS/portable 打包全部成功（`AutoRepairGuard-Setup-1.2.1.exe` 182.3 MB、`AutoRepairGuard-1.2.1-portable.exe` 165.8 MB）；Linux 移植未破坏 Windows 构建。Release 的 Windows 附件已更新为最新重建产物（2026-12-25，哈希见 `SHA256SUMS-windows.txt`）。
- 自动化验证环境：Xvfb 合成 X11；22.04 作业以桌面真实参数（deb 无 `--no-sandbox`、AppImage 无参数 FUSE）验证，24.04 作业以 `--no-sandbox`/extract-and-run 验证（24.04 AppArmor 限制）；均在隔离的 `AR_DATA_DIR`/XDG 目录中运行。
- 未验证/限制：
  - 真实物理 USB 摄像头、真实 IP 摄像机 RTSP、真实打印、不同缩放/多显示器与实体桌面托盘（CI 为 Xvfb 虚拟显示）；
  - 真实 GNOME Wayland 会话下的托盘/门户全局快捷键（.desktop 默认 X11/XWayland）；
  - Ubuntu 24.04 的自动化沙箱回退：deb/AppImage 在受限 runner 上使用 `--no-sandbox` / extract-and-run；22.04 已验证普通沙箱启动；AppImage 在 22.04 需要系统有 `libfuse2`（首次缺失时双击不会有反应，需先安装一次）；
  - Ubuntu 20.04 不在支持范围；请使用 22.04 或 24.04（20.04 双击 AppImage 无反应的常见原因仍是缺可执行权限或未安装 `libfuse2`，但本轮不为 20.04 单独验证或适配）；
  - 同时多路并发推理、扩展 PPE 专用模型、代码签名、自动更新、Windows→Linux 自动数据迁移均不在本轮范围；ARM64 的 Jetson 实机/GPU 加速未验证（见 [Ubuntu ARM64说明](Ubuntu-ARM64说明.md)）；
  - v1.2 扩展规则仍是**启发式基线**（护目镜/手套/口罩/火焰/烟雾等），默认关闭，未经现场数据验证，不宣称准确率。
- 许可：沿用 `THIRD_PARTY_NOTICES.md`；Linux 包同样包含 AGPL-3.0 的 YOLO11 权重/代码与 GPL-3.0-or-later 的 ffmpeg-static；deb 的 Noto CJK 字体通过系统依赖获取。

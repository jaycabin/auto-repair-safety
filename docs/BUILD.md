# 构建、打包与 CI 指南

本文档说明“安修卫士 / AutoRepairGuard”如何在 GitHub Actions（`windows-latest`）上生成
Windows 安装版与便携版 exe，以及本地如何复现各步骤、如何排错。README 的“构建与发布”章节
可引用本文档。

- 仓库：[jaycabin/auto-repair-safety](https://github.com/jaycabin/auto-repair-safety)（公开）
- 流水线：`.github/workflows/build-windows.yml`
- 打包配置：`electron-builder.yml`
- 目标平台：Windows 10/11 x64（NSIS 安装版 + portable 便携版，均为**未签名** exe）
- 最近成功构建：[Build Windows EXE #50985052535](https://github.com/jaycabin/auto-repair-safety/actions/runs/50985052535)（全部步骤成功）；发布：[v1.0.0](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.0.0)

---

## 1. 快速结论

| 项目 | 值 |
|---|---|
| 触发 | 推送到 `main`；或在 Actions 页面选择 **Build Windows EXE** 手动 `workflow_dispatch` |
| Runner | `windows-latest`，x64 |
| Node | 22（`actions/setup-node`，见 §7 选择原因） |
| 输出目录 | `release/` |
| 安装版 | `release/AutoRepairGuard-Setup-<version>.exe`（当前版本 1.0.0 → `AutoRepairGuard-Setup-1.0.0.exe`） |
| 便携版 | `release/AutoRepairGuard-<version>-portable.exe`（→ `AutoRepairGuard-1.0.0-portable.exe`） |
| 校验和 | `release/SHA256SUMS.txt`（`sha256sum` 格式，只含上面两个 exe） |
| 下载产物 | Actions artifact **`AutoRepairGuard-Windows-x64`** |
| 冒烟报告 | Actions artifact **`electron-smoke-report`**（失败时也有报告/截图；可能为空） |
| Workflow 超时 | 整个 job 60 分钟；`npm ci` 15、测试 20、打包 25、冒烟各 12 分钟 |

安装包/便携版均为**未签名** exe，首次运行可能触发 Windows SmartScreen 提示，见 §8。

---

## 2. 流水线步骤

`.github/workflows/build-windows.yml` 按以下顺序执行（全部在 Windows x64 runner 上）：

1. Checkout；安装 Node 22（带 npm 缓存）；缓存 Electron、electron-builder 与 ffmpeg-static 的下载缓存目录。
2. `npm ci --no-audit --no-fund`（依赖由 `package-lock.json` 锁定）。
3. `node scripts/ci-check-env.mjs` — 预检（见 §3）。
4. `npm run typecheck`。
5. `npm test`（Vitest；当前含规则/分析器、存储、RTSP 解析及模型/视觉测试）。
6. `npm run build` — Vite 构建 `dist/`，esbuild 打包 `dist-electron/{main,preload,vision-worker}.cjs`。
7. **Electron 冒烟（dev 运行时，可失败）**：`node scripts/smoke-electron.mjs`（UI 启动 + 真实检测链路）。
8. `npx electron-builder --win nsis portable --x64 --publish never` — 生成两个 exe。
9. `node scripts/ci-finalize-artifacts.mjs` — 校验产物布局与运行时依赖，写 `release/SHA256SUMS.txt`。
10. 上传 artifact `AutoRepairGuard-Windows-x64`（两个 exe + `SHA256SUMS.txt`，`if-no-files-found: error`）——先于打包后冒烟上传，保证冒烟异常时 exe 仍已可下载。
11. **Electron 冒烟（打包后的 win-unpacked，可失败）**：`node scripts/smoke-electron.mjs --packaged`（UI 启动 + 真实检测链路 + 打包资源路径）。
12. 上传 `electron-smoke-report`（`if: always()`，`if-no-files-found: ignore`）。

说明：

- 第 7、11 步设置了 `continue-on-error: true`，**冒烟失败不会阻断 exe 产出**；详见 §6。
- 不创建 GitHub Release、不引用任何 secrets；tag 发布为可选项（§9）。
- 打包使用 `--publish never`，不尝试上传发布。
- `package.json` 里的 `dist:win` 脚本（`npm run build && electron-builder --win nsis portable --publish never`）
  可用于本地 Windows 构建；CI 拆开执行以便把构建、打包、校验分段定位。

---

## 3. 环境预检 `scripts/ci-check-env.mjs`

在 `npm ci` 后、类型检查前运行；**只能在 win32-x64 上运行**（其他平台会直接失败并提示）。
它检查的是“npm ci 成功但二进制不可用”的情况：

- Node ≥ 22.12（Electron 45 的 engines 要求）；Windows x64。
- `package.json` / `package-lock.json` 可解析；lockfile 含 Windows 可选依赖条目。
- 必需输入：`electron-builder.yml`、`build/icon.ico`、`build/installerSidebar.bmp`、构建脚本、三个 ONNX 模型与 `models/README.md`。
- **electron** 包已安装；`@electron-internal/extract-zip` 的 win32-x64 原生解压模块存在（否则 Electron 懒下载会失败）。
  Electron 45 没有 `postinstall`，二进制在首次 `require('electron')` 时下载，所以此时 `node_modules/electron/dist` 不存在是正常的。
- **onnxruntime-node** 的 `bin/napi-v6/win32/x64/{onnxruntime.dll,onnxruntime_binding.node,DirectML.dll}` 存在且非空；
  在子进程里 `require('onnxruntime-node')` 并确认 `InferenceSession.create` 可用（能真正加载 DLL）。
- **ffmpeg-static** 的 `node_modules/ffmpeg-static/ffmpeg.exe` 存在，并实际执行 `ffmpeg.exe -version`；
  缺这个文件通常意味着 `npm ci` 的安装脚本没有执行或下载失败（见 §7）。
- **esbuild / rolldown / lightningcss** 的 win32-x64 二进制包已安装，并实际跑一次 esbuild TS 转换。
  Vite 8 依赖这些 `optionalDependencies`；如果锁文件缺 Windows 条目，会在这里给出明确失败。
- playwright-core、electron-builder、vite、vitest、typescript 已安装。

任何 `[fail]` 都会让该步失败。`[warn]`（例如 Electron 运行时尚未下载、锁文件缺某条可选依赖）不阻断。

---

## 4. electron-builder 配置要点

`electron-builder.yml`：

| 配置 | 值 | 说明 |
|---|---|---|
| `appId` | `com.jaycabin.autorepairguard` | 应用标识；NSIS 注册表/安装标识由它派生 |
| `productName` | `安修卫士` | 窗口/快捷方式/安装目录显示名；`win-unpacked/安修卫士.exe` |
| `asar` | `false` | 应用以明文目录放在 `resources/app/`，便于 `worker_threads` 加载 `vision-worker.cjs` 与 `onnxruntime-node` 原生 DLL；代价是安装体积更大、启动略慢 |
| `files` | `dist/**`、`dist-electron/**`、`package.json` + 生产 `node_modules`（builder 自动收集） | 只把运行所需文件放进 `resources/app` |
| `extraResources` | `models/*.onnx`、`models/README.md` → `resources/models` | 主进程在打包后从 `process.resourcesPath/models` 读取（`src/main/main.ts` 的 `resolveModelsDir()`）；开发时从 `<app>/models` 读取 |
| `electronLanguages` | `zh-CN`、`en-US` | 保留中文界面所需的 Electron locale，去掉其余语言包 |
| `win.target` | `nsis` + `portable`，均 `x64` | 两个 exe |
| `win.icon` | `build/icon.ico` | 多尺寸 ico（16–256） |
| `win.requestedExecutionLevel` | `asInvoker` | 应用自身不请求管理员权限 |
| `npmRebuild` / `nodeGypRebuild` / `buildDependenciesFromSource` | `false` | `onnxruntime-node`、`ffmpeg-static` 都是预编译 N-API/二进制，没有 `binding.gyp`，无需（也不应）按 Electron 重编 |
| `nsis.artifactName` | `AutoRepairGuard-Setup-${version}.${ext}` | 安装版文件名 |
| `portable.artifactName` | `AutoRepairGuard-${version}-portable.${ext}` | 便携版文件名 |
| `nsis.oneClick` | `false` | 向导式（assisted）安装，不是一键安装 |
| `nsis.allowToChangeInstallationDirectory` | `true` | 允许选择安装目录 |
| `nsis.installerLanguages` / `nsis.language` | `zh_CN` / `"2052"` | 仅包含简体中文 NSIS 语言（`SimpChinese`），向导与安装/卸载文案为中文；`language` 同时用于版本信息资源 |
| `nsis.createDesktopShortcut` / `createStartMenuShortcut` | `true` / `true` | 桌面快捷方式（默认“始终”）与开始菜单快捷方式 |
| `nsis.shortcutName` | `安修卫士` | 快捷方式名称（默认取 productName，显式写出） |
| `nsis.installerIcon` / `uninstallerIcon` | `build/icon.ico` | 安装器与卸载器图标 |
| `nsis.installerSidebar` / `uninstallerSidebar` | `build/installerSidebar.bmp` | 向导左侧品牌图（164×314，深色 + 琥珀色） |

补充：

- **per-target artifactName** 是 electron-builder 支持的写法：`NsisOptions.artifactName` 与
  `PortableOptions.artifactName` 分别生效，优先级为“目标专属 → `win.artifactName` → 顶层 `artifactName`”
  （`app-builder-lib/out/platformPackager.js` 的 `artifactPatternConfig()`；`scheme.json` 中两者均有该字段）。
  产物名全部为 ASCII，`${version}` 取自 `package.json` 的 `version`；中文产品名只出现在显示名与
  `win-unpacked/安修卫士.exe` 中。因此不需要为两个 target 分别跑两次 electron-builder 或从命令行传
  不同的 `-c.artifactName`。
- 安装模式页：`oneClick: false` 且未强制 `perMachine`，向导会显示“为所有用户 / 仅为我安装”的选择页；
  选“仅为我安装”无需管理员权限。若想固定为所有人安装，可设 `nsis.perMachine: true`（需要 UAC）；
  若想固定为当前用户并隐藏该页，需要自定义 NSIS 脚本，不在当前配置范围内。
- 未要求卸载时删除用户数据（`config.json`、`events.json`、`snapshots/` 保留在用户数据目录）。
- **onnxruntime 平台精简**：`onnxruntime-node` 的 npm 包自带 macOS/Linux/Windows arm64 二进制（合计约 294 MB）。
  本构建只出 Windows x64，因此 `files` 中用
  `!bin/napi-v6/darwin/**`、`!bin/napi-v6/linux/**`、`!bin/napi-v6/win32/arm64/**`
  排除非目标平台文件（这些模式对 `node_modules` 收集器按“包内相对路径”生效）。省下约 230 MB 未压缩体积。
  `ci-finalize-artifacts.mjs` 若发现这些目录仍被带入会给出 `[note]` 提示（不阻断构建）。
- **ffmpeg-static** 是生产依赖且被 esbuild external（RTSP 支持），`resources/app/node_modules/ffmpeg-static/ffmpeg.exe`
  必须存在；`ci-check-env.mjs` 与 `ci-finalize-artifacts.mjs` 都会校验。
- 渲染进程用的 `react` / `react-dom` / `lucide-react` 以及 `jpeg-js` 会被 Vite/esbuild 打进 bundle，
  但仍作为生产依赖被复制进安装包（体积优化项，当前未排除，避免主进程未来直接依赖它们时踩坑）。

图标与向导侧栏图由 `build/generate-icons.py` 生成（Pillow；需要 Python 3 + Pillow）：

```bash
# 本机可用的解释器；也可用任何带 Pillow 的 python3
/data/dsh/home/.cache/ar-tools/python/bin/python3 build/generate-icons.py
# 指定中文字体（不指定时按候选列表查找；找不到时侧栏回退为英文文案）
python3 build/generate-icons.py --font /path/to/cjk-font.ttf
```

生成物：`build/icon.png`（256×256）、`build/icon.ico`（16/24/32/48/64/128/256 多尺寸）、
`build/installerSidebar.bmp`（164×314，24 位 BMP）。配色为深海军蓝底 + 琥珀色盾牌 + 深色安全帽剪影。

---

## 5. 本地构建说明（重要）

### 5.1 为什么本地不直接产出 Windows exe

当前开发/打包验证环境是 Linux（`/data/dsh/home/测试`），没有 Wine、也没有下载 Electron 运行时。
electron-builder 在 Linux 上打 Windows NSIS 包需要 Wine（以及 electron-builder 的 NSIS/winCodeSign 工具链），
而且本项目要求本机不触发 Windows 打包。因此：

- **Windows exe 的权威构建方式是 GitHub Actions**（`windows-latest`）。
- 本地不要执行 `npm run dist:win`、`npx electron-builder --win ...`，也不要尝试用 Wine 绕过。
- 本地可以做：`npm ci`、`npm run typecheck`、`npm test`、`npm run build`、YAML/schema 静态校验、
  `node --check scripts/*.mjs`、`node scripts/smoke-electron.mjs --check`（只查前置条件，不启动 App）。
- 本地 `npm ci` 后 `node_modules/electron/dist` 也可能为空：Electron 45 在首次 `require('electron')` 时
  才下载对应平台二进制；本地（Linux）如需运行 Electron，需要在有图形环境（或 Xvfb）的机器上执行。

### 5.2 在 Windows 上手动构建（可选）

```powershell
# 需要 Node 22.x（与 CI 一致）、Git、网络可访问 GitHub Releases / npm registry
npm ci --no-audit --no-fund
node scripts/ci-check-env.mjs
npm run typecheck
npm test
npm run build
node scripts/smoke-electron.mjs            # 可选：dev 运行时冒烟，需要有桌面会话
npx electron-builder --win nsis portable --x64 --publish never
node scripts/ci-finalize-artifacts.mjs
node scripts/smoke-electron.mjs --packaged # 可选：打包产物冒烟
```

产物与校验和写入 `release/`。本地 Windows 构建要注意：
`npm ci` 会触发 `ffmpeg-static` 下载 `ffmpeg.exe`，Electron 运行时/electron-builder 工具链首次也会联网下载
（NSIS、winCodeSign 等，来自 electron-userland/electron-builder-binaries）。

### 5.3 从 Actions 下载产物

在 Actions 页面选择工作流 **Build Windows EXE** 并运行成功后，在运行详情页的 **Artifacts** 区域下载 `AutoRepairGuard-Windows-x64`。
使用 GitHub CLI（公开仓库；建议先 `gh auth login` 以保证 API 配额）：

```bash
gh run list --workflow build-windows.yml --limit 5
gh run download <run-id> -n AutoRepairGuard-Windows-x64 -D release
ls -la release/
```

解压后应包含两个 exe 与 `SHA256SUMS.txt`；按项目交付要求把它们放到仓库的 `release/`（该目录已被
`.gitignore` 忽略，作为构建产物保存，不进 git 历史）。

校验（任选其一）：

```powershell
# PowerShell
Get-FileHash -Algorithm SHA256 .\AutoRepairGuard-Setup-1.0.0.exe
Get-FileHash -Algorithm SHA256 .\AutoRepairGuard-1.0.0-portable.exe
# 与 SHA256SUMS.txt 中的值比对
```

```bash
# Git Bash / Linux / macOS
sha256sum -c SHA256SUMS.txt
```

`SHA256SUMS.txt` 每行格式为 `<sha256小写十六进制>  <文件名>`（两个空格，与 `sha256sum` 兼容）。

---

## 6. Electron 冒烟测试

脚本：`scripts/smoke-electron.mjs`（使用 devDependency `playwright-core` 的 `_electron`，不新增依赖）。

| 命令 | 作用 |
|---|---|
| `node scripts/smoke-electron.mjs` | 用构建后的 `dist/` + `dist-electron/` 启动 `electron .`（dev 运行时） |
| `node scripts/smoke-electron.mjs --packaged` | 启动 `release/win-unpacked/安修卫士.exe`（打包后运行时；自动跳过 `chrome_crashpad_handler.exe`、卸载器、`elevate.exe` 等辅助 exe） |
| `node scripts/smoke-electron.mjs --check` | 只检查前置条件（构建产物、playwright-core、Electron 包/打包 exe、样例图），**不启动、不下载**；任何平台可用 |
| `SMOKE_EXECUTABLE=<path> node scripts/smoke-electron.mjs --packaged` | 指定其它打包 exe |
| `node scripts/smoke-electron.mjs --user-data-dir=<dir>` | 显式指定 Chromium profile 目录（dev 默认已隔离；packaged 模式可借此避免写入真实 `%APPDATA%\AutoRepairGuard`） |

检查内容：

1. 进程能启动并保持运行（`_electron.launch` 成功、窗口事件出现、进程未提前退出）。
2. 渲染进程实际挂载：`document.body.innerText` 非空（只有正确标题、白屏/空页面会失败）。
3. 窗口标题含“安修”，**或**页面出现核心 UI 文字（“实时监控 / 事件中心 / 规则与区域 / 系统设置 /
   安全帽 / 反光背心 / 告警 / 演示”等）或“安修卫士”。
4. **真实检测链路**（dev 与 packaged 两种模式都会跑）：页面加载后，脚本把
   `tests/fixtures/sample-ppe.jpg` 的 base64 通过 `page.evaluate` 传入渲染层，调用
   `window.autoRepairAPI.getConfig()` 取 `activeCameraId`，再以唯一 `frameId`、
   `timestamp: Date.now()`、`jpegDataUrl: data:image/jpeg;base64,...` 调用
   `window.autoRepairAPI.detect(...)`，并调用 `listEvents()`。断言：
   `ok:true`、`persons.length >= 2`、`timings.totalMs > 0`、`listEvents` 可调用且返回数组。
   这覆盖了 **renderer → preload（contextBridge）→ main IPC → worker_threads → onnxruntime → ONNX → IPC → renderer**
   全链路；检测结果摘要、timings 与 IPC 往返耗时写入报告的 “Detection chain” 一节。
5. 渲染进程无未捕获异常（`pageerror`）、无页面崩溃（`crash`）。控制台 error/warning 会记录到报告但不单独判失败。
6. 截图（成功或失败均尝试）与文本/JSON 报告写到 `test-results/electron-smoke/`（或 `SMOKE_REPORT_DIR`）。

运行环境要点：

- 脚本用 `AR_DATA_DIR` 把应用数据重定向到 `test-results/electron-smoke-data/<label>`（不在报告 artifact 内），避免污染真实用户配置；
  会删除 `ELECTRON_RUN_AS_NODE`、`NODE_OPTIONS`、`VITE_DEV_SERVER_URL` 以免误连开发服务器。
- dev 模式额外传 `--user-data-dir=test-results/electron-smoke-profile/<label>`，隔离 Chromium 自身的 profile
  （Session Storage/Preferences/DIPS 等）：每次运行前重建、结束后保留用于诊断，位于 gitignored 的 `test-results/`，
  不会写入真实 `%APPDATA%\AutoRepairGuard`。若调用方已在命令行或 `SMOKE_ELECTRON_ARGS` 中提供 `--user-data-dir`，
  则尊重该值、不再追加默认目录。packaged 模式保持原启动参数；如需隔离其 profile，请显式传入 `--user-data-dir=<dir>`。
- dev 模式首次运行会触发 Electron 二进制懒下载；如果下载失败会明确报出并退出 1。
- 可选 `SMOKE_ELECTRON_ARGS` 传额外 Chromium 开关（空白分隔，例如 `--disable-gpu` 或
  `--user-data-dir=D:\path\profile`；含 `--user-data-dir` 时不再追加 dev 默认隔离目录），用于排查 runner 的
  GPU/渲染问题或指定 profile。
- 检测链路断言失败也会让冒烟脚本以非 0 退出，但 workflow 中冒烟步骤仍是 `continue-on-error: true`，
  因此**不会阻断 exe 产物**；失败原因见报告与 `electron-smoke-report`。若要单独排查，可在 Windows 桌面会话或
  带 Xvfb 的 Linux 上直接运行脚本（dev 模式需先 `npm run build`；packaged 模式需先完成 electron-builder）。
- 报告 artifact：`electron-smoke-report`，包含 `test-results/electron-smoke/` 下的
  `report-{dev,packaged}.{txt,json}`、`smoke-{dev,packaged}.png`（若截图成功）。
- 单个脚本有 480 秒看门狗；workflow 每步 `timeout-minutes: 12`。

### 为什么在 CI 中先设为非阻断

GitHub 托管的 `windows-latest` 是带桌面会话的 Windows VM，通常可以启动 Electron GUI（Playwright 的
Electron 测试常见于此）。但 **GitHub 不保证** runner 的 GUI/GPU/桌面会话行为，且 Electron 45 的窗口启动
可能受 runner 镜像更新影响。因此 workflow 里两个冒烟步骤都是：

```yaml
continue-on-error: true
```

即：冒烟失败只会在 job 中显示为失败步骤并留下报告，**两个 exe 仍会正常校验并上传**。这符合“先保证
能构建出产物，再迭代冒烟”的交付优先级。

### 如何转为阻断（首轮 Actions 验证通过后）

1. 打开首轮运行日志，确认 `Smoke test built app` 和 `Smoke test packaged app` 两步为绿色；
2. 把 `.github/workflows/build-windows.yml` 中对应步骤的 `continue-on-error: true` 改为 `false`（或删除该行）；
3. 重新触发构建验证。

若 runner 无法启动 GUI（例如报错 `Unable to open X display`、进程启动即退出、窗口等待超时）：

- 初始降级方案：保持 `continue-on-error: true`，接受冒烟只在报告/截图中留证；构建与 `ci-finalize-artifacts.mjs`
  仍会校验构建产物、模型、onnxruntime DLL、ffmpeg 与打包后 Node 运行时（不依赖 GUI）。
- 进一步降级：仅在本地 Windows 机器 / 带桌面会话的自建 runner 上运行冒烟，或删除 workflow 中的两个冒烟步骤
  （保留脚本供手工运行）。
- 不要把没有验证过的冒烟设为阻断；失败时先看 `electron-smoke-report` 里的 stderr、标题、截图与控制台信息。
- 若只是 GPU 问题，可尝试在 workflow 冒烟步骤的 `env` 中设置 `SMOKE_ELECTRON_ARGS: --disable-gpu`。

---

## 7. npm 安装脚本（allowScripts）与二进制获取

这是本项目最容易在 CI 中“安静坏掉”的部分：

| 依赖 | 二进制/脚本 | 说明 |
|---|---|---|
| `electron` 45 | 无 `postinstall`；`node_modules/electron/index.js` 首次 require 时下载 `electron.exe` | `npm ci` 后 `dist/` 为空是正常的；冒烟步骤与 electron-builder 各自下载（缓存目录不同，workflow 已缓存两者） |
| `ffmpeg-static` 5.3 | `postinstall`：`node install.js` 下载平台 ffmpeg 并写为 `ffmpeg.exe`（约 80 MB） | **必须有安装脚本执行**；这是选择 Node 22/npm 10 的主要原因 |
| `onnxruntime-node` 1.31 | `postinstall`：`node ./script/install` | 在 win32/x64 下 `install-metadata` 的 requirements 为空，脚本直接退出；Win32/x64 二进制已随 npm 包提供，不依赖网络 |
| `esbuild` | `postinstall` 校验平台二进制 | 平台二进制由 optionalDependency（`@esbuild/win32-x64`）提供 |

### Node 22 与 npm 11 的关系

- CI 固定 `node-version: "22"`。Node 22 自带 npm 10，安装脚本默认执行；`ffmpeg-static` 能正常下载，`ci-check-env.mjs` 会再次校验。
- 如果改用 Node 24（npm 11）：截至 npm 11.19，`allowScripts` 策略还是**提示性**的（安装脚本默认仍会执行，只列出未审查的包），
  但官方文档明确未来版本会默认阻止未列入 `package.json` 的 `allowScripts` 的安装脚本。届时可能表现为
  `ffmpeg-static/ffmpeg.exe` 缺失、`ci-check-env.mjs` 报错。
- 处理方式（需改 `package.json`，由负责人决定）：在 `package.json` 增加类似
  `"allowScripts": {"esbuild": true, "ffmpeg-static": true, "onnxruntime-node": true}`（具体键值格式以所用 npm 版本文档为准），
  或继续固定 Node 22。**不要**在项目级 `npm ci` 上加 `--allow-scripts=...`：npm 文档说明该参数在项目作用域的
  `install/ci/update/rebuild` 中是错误用法（它面向 `npx` / 全局安装）。
- 即使安装脚本全部被跳过：`onnxruntime-node` 在 win32/x64 仍可用（二进制随包），`electron` 仍会懒下载；
  但 `ffmpeg-static` 会缺 `ffmpeg.exe`，RTSP 功能失效且 `ci-check-env.mjs` 会失败。
- 锁文件是在 Linux 上生成的，但已包含 Windows 可选依赖条目（`@esbuild/win32-x64`、`@rolldown/binding-win32-x64-msvc`、
  `lightningcss-win32-x64-msvc` 等）；`ci-check-env.mjs` 会在安装后核对。若以后出现 Windows 可选依赖缺失，
  在 Windows 上重新生成 `package-lock.json` 并提交。

---

## 8. 未签名 exe 与 SmartScreen

- 当前构建**不配置代码签名**：workflow 不引用证书 secrets，环境变量 `CSC_IDENTITY_AUTO_DISCOVERY=false` 避免意外发现本机证书。
- 后果：安装版/便携版均为未签名 exe。从网络下载后首次运行时，Windows SmartScreen 可能显示“Windows 已保护你的电脑”，
  需要点击“更多信息 → 仍要运行”。这并不代表文件损坏。
- 正式对外分发前应采购代码签名证书（EV 或 OV；EV 对 SmartScreen 信誉更有利），在仓库 secrets 中配置
  `CSC_LINK` / `CSC_KEY_PASSWORD`（或 `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`）并在 workflow 中传入；
  届时也可考虑启用 `forceCodeSigning: true` 防止未签名产物漏出。当前**未**做这些配置。
- 对外交付时应同时提供 `SHA256SUMS.txt`，接收方可核对哈希与构建记录。

### 目标机运行前提：VC++ 运行库（重要）

`onnxruntime-node` 的 `onnxruntime.dll` / `onnxruntime_binding.node` 导入 `MSVCP140.dll`、`VCRUNTIME140.dll`
（可用二进制字符串检查确认），而 Electron 自带的 Windows 运行时并不包含这两个 VC++ 运行库 DLL。GitHub Actions
runner 与多数开发机已安装 Visual C++ 2015–2022 x64 运行库，所以 CI 的检测链路冒烟/探针可以通过；但**干净的目标机**
若未安装 VC++ 运行库，可能出现“UI 正常打开、但视觉检测在 worker 加载 onnxruntime 时失败”的情况（报告会显示
detect 失败/onnxruntime DLL 加载错误）。

- 交付说明建议写明运行前提：安装 [Microsoft Visual C++ 2015–2022 Redistributable (x64)](https://aka.ms/vs/17/release/vc_redist.x64.exe)。
- 如需彻底免安装依赖，可在后续版本把官方 `vc_redist.x64.exe` 随安装包附带并在 NSIS 中检测/静默安装，或把
  所需的 VC++ 运行库 DLL 随应用同目录分发（需评估微软再分发许可、版本匹配与体积）。本轮 CI/打包未做该集成，需负责人决定。

---

## 9. 版本、tag 与发布（可选）

- 版本号来源：`package.json` 的 `version`。改版本后重新构建即可，产物名会自动变为
  `AutoRepairGuard-Setup-<新版本>.exe` / `AutoRepairGuard-<新版本>-portable.exe`；
  `ci-finalize-artifacts.mjs` 与 workflow 的 glob 都按该版本校验/匹配。
- 当前 workflow **不处理 tag、不创建 Release**（按要求保持最小失败面）。如需 tag 发布，可新增 job：
  在 `on.push.tags` 触发、等待本 job 产物后用 `gh release create "${{ github.ref_name }}" release/*.exe release/SHA256SUMS.txt --generate-notes`
  （需要 `permissions: contents: write`，使用内置 `GITHUB_TOKEN`）。使用前请确认 Actions 允许创建 Release。
- 本轮交付方式：Actions 构建成功后下载 artifact，将两个 exe 与校验和放到 `release/` 并记录运行链接。

---

## 10. CI 排错提示

| 现象 | 可能原因与处理 |
|---|---|
| `npm ci` 失败：`npm ERR! ` 与 `ffmpeg-static` 下载/ETIMEDOUT/GitHub 403 | 首次安装需从 GitHub Releases 下载 ffmpeg；检查 runner 网络或重试。确认使用 Node 22（npm 10）。若反复失败，可设置 `FFMPEG_BINARIES_URL` 镜像（见 ffmpeg-static README）或先本地缓存，属依赖层调整，需与负责人确认。 |
| `ci-check-env.mjs` 报 `ffmpeg-static win32-x64 binary missing` | 安装脚本未执行/下载失败。删除 `node_modules` 重新 `npm ci`；查看 npm ci 日志中的 `ffmpeg-static` 输出；不要用 `--ignore-scripts`。 |
| `ci-check-env.mjs` 报 `node_modules/...` 缺失或 `*.node` 缺失 | 依赖未装全，或 lockfile 缺 Windows 可选依赖。删除 `node_modules` 重装；必要时在 Windows 上重新生成 lockfile。 |
| `ci-check-env.mjs` 报 onnxruntime DLL/绑定缺失 | 依赖安装不完整；确认 `onnxruntime-node` 为 1.31.x 且 `bin/napi-v6/win32/x64` 存在。 |
| `npm test` 失败 | 先看 Vitest 输出定位是规则/存储/RTSP 还是模型推理测试；本地可在 Linux 上跑多数单元测试（模型测试也需 onnxruntime-node Linux 二进制，当前依赖包自带）。测试本身的问题不在 CI 配置范围，由对应开发者修复。 |
| Electron 冒烟失败：`Electron runtime is not available` / 下载超时 | Electron 二进制从 GitHub 懒下载（首次约 100+ MB）。检查网络、清掉损坏的缓存后重试；因冒烟非阻断，exe 仍会上传。electron-builder 会另下一份。 |
| 冒烟失败：`BrowserWindow` 超时 / 白屏 / 无任何 body 文本 | 打包后运行时可能未加载 `dist/index.html`、主进程异常、单实例锁冲突或 runner 无桌面会话。看 `electron-smoke-report` 的 stderr、URL、标题；本地在 Windows 上手动运行同一命令复现。 |
| 冒烟失败：`renderer did not crash` / `uncaught renderer exception` | 检查 renderer 控制台与报告中的 pageerror；通常是 UI 代码异常，或从依赖了不存在的预加载 API。 |
| 冒烟失败：`window.autoRepairAPI` 不存在 / detect IPC 失败 | preload 未注入（检查 `dist-electron/preload.cjs` 是否构建、BrowserWindow 的 preload 路径）或主进程 IPC 抛错。看报告 Detection chain 的 `fatal`/`error`、主进程 stderr 与 `vision:detect` 日志。 |
| 冒烟失败：detect 返回 `ok:false` / 超时 | 可能是 worker 未启动、模型目录找不到（dev 为 `<app>/models`，packaged 为 `resources/models`）、onnxruntime DLL 加载失败或 CPU 推理过慢（主进程单次 detect 超时 90s）。先用 `ci-check-env`/打包运行时探针确认依赖，再查报告。 |
| 冒烟失败：`detect found >= 2 persons` 不满足 | 样例图检测结果不符合预期（人物 < 2）。检查模型文件是否被替换/损坏、后处理/阈值是否回归；也可对比 `tests/pipeline.test.ts` 的同一断言。 |
| 冒烟失败：`listEvents callable` 不满足 | 主进程 `events:list` IPC 或 store 初始化异常；看主进程 stderr。 |
| 冒烟失败：打包模式找不到 exe | `--packaged` 需要先成功运行 electron-builder；`release/win-unpacked/` 不存在或 exe 命名变化时，用 `SMOKE_EXECUTABLE` 指定路径。 |
| electron-builder 报 NSIS/winCodeSign 下载失败 | 首次打包需从 `electron-userland/electron-builder-binaries` 下载 NSIS、winCodeSign 等；重试或检查网络。成功一次后会被 workflow 的 cache 缓存。 |
| electron-builder 报 `cannot find specified resource "build/icon.ico"` | 确认 `build/icon.ico` 已提交且 `directories.buildResources: build`、`win.icon` paths 正确；在 Linux 仓库中先运行 `build/generate-icons.py` 再提交（当前已生成并提交）。 |
| 产物名不是 `AutoRepairGuard-Setup-<version>.exe` | `ci-finalize-artifacts.mjs` 会明确报缺哪个文件并列出 `release/*.exe`；检查 `nsis.artifactName`/`portable.artifactName` 是否被改动、`version` 是否与预期一致。通常不要用顶层/`win.artifactName` 覆盖目标专属值。 |
| `ci-finalize-artifacts.mjs` 报模型哈希不一致 / 模型缺失 | `extraResources` 的 `from: models`、`to: models`、`filter` 被改动，或构建前 `models/` 不完整；确认 3 个 ONNX 与 README 在仓库中。 |
| 报 `resources/app.asar exists` | 有人把 `asar` 改回 `true`。本项目依赖 `asar: false`（`py`/worker/原生模块加载约定），改回前需与负责人确认。 |
| 报 `packaged runtime probe failed` | `resources/app/node_modules` 内 onnxruntime-node/ffmpeg-static 或其依赖缺失，或模型无法加载；看 probe 的 stderr。常见原因是依赖被 `files` 排除规则误伤或新增了未打进包的 external 依赖。 |
| 报 `packaged onnxruntime-node still contains Linux/macOS binaries` | 只是 `[note]`（不失败）：`files` 的平台排除规则未生效，产物偏大；检查排除模式与 electron-builder 版本。 |
| 打包超时 / 上传缓慢 | 产物较大（Electron + ffmpeg + onnxruntime + 模型 + 渲染依赖，未压缩约数百 MB）。workflow 已延长打包超时并对 exe 关闭额外压缩；若持续超时，先看日志卡在哪一步（常见是下载网络或杀毒扫描）。 |
| Actions 未触发 | 确认推送到 `main`（workflow 只监听 `main`）或使用 Actions 页面 **Run workflow**；仓库为公开。 |
| 冒烟步骤显示失败但 job 成功 | 预期行为：`continue-on-error: true`。到 artifacts 下载 `electron-smoke-report` 查看原因；确认 runner GUI 支持后再改为阻断（§6）。 |

---

## 11. 产物内的布局与验收检查

`ci-finalize-artifacts.mjs` 会验证的打包后布局（`asar: false`）：

```text
release/
├─ AutoRepairGuard-Setup-1.0.0.exe      # NSIS 安装版（中文向导，可选安装目录，桌面/开始菜单快捷方式）
├─ AutoRepairGuard-1.0.0-portable.exe   # 便携版
├─ SHA256SUMS.txt                       # 两个 exe 的 SHA256
└─ win-unpacked/
   ├─ 安修卫士.exe                       # 应用主程序（Electron 45 运行时）
   └─ resources/
      ├─ app/
      │  ├─ package.json
      │  ├─ dist/                       # Vite 渲染层（index.html + assets/）
      │  ├─ dist-electron/              # main.cjs / preload.cjs / vision-worker.cjs
      │  └─ node_modules/               # 生产依赖（含 onnxruntime-node win32-x64、ffmpeg-static）
      └─ models/                        # 来自仓库 models/ 的 3 个 ONNX + README.md
```

脚本硬性检查：两个 exe 存在、以 `MZ` 开头且 > 1 MB；`release/win-unpacked` 中应用 exe 存在；
`resources/app.asar` 不存在；`package.json` 的 `main` 目标存在；`dist/index.html`、`dist-electron` 三件套存在；
`onnxruntime.dll`/`onnxruntime_binding.node` 存在；`ffmpeg-static/ffmpeg.exe` 存在且与源文件同尺寸；
三个模型与 README 与源文件 SHA256 一致；并用 Node 子进程从**打包后的 `node_modules`** 加载
`onnxruntime-node`（依次创建 3 个模型 session）与 `ffmpeg-static`。全部通过才写 `SHA256SUMS.txt`。

> 打包后运行时探针使用 CI 的 Node 22 加载打包目录里的 N-API 模块；真正的 Electron GUI 行为仍以冒烟步骤为准
> （冒烟非阻断，见 §6）。

---

## 12. 第三方二进制与许可证提示

- `ffmpeg-static` 分发的 FFmpeg 二进制为 **GPL-3.0-or-later**；`onnxruntime-node` 为 MIT；Electron 为 MIT。
  随安装包分发前请评估 GPL 义务（源码提供、可替换性等）以及是否接受该依赖；如不接受，可移除 RTSP/ffmpeg-static
  或改用许可证更宽松的解码方案。
- 模型权重许可（Ultralytics YOLO11 AGPL-3.0、PPE 模型卡 Apache-2.0 但基座为 YOLO11 等）见 `models/README.md`；
  正式商业交付前需复核或替换。构建产物包含这些模型（`resources/models`）。
- 本文档不构成法律意见。

---

## 13. 相关文件索引

| 文件 | 作用 |
|---|---|
| `.github/workflows/build-windows.yml` | Windows 构建/测试/打包/上传流水线 |
| `electron-builder.yml` | Windows NSIS + portable 打包配置 |
| `scripts/ci-check-env.mjs` | `npm ci` 后的环境与原生二进制预检 |
| `scripts/ci-finalize-artifacts.mjs` | 产物布局/模型/运行时校验 + 生成 `SHA256SUMS.txt` |
| `scripts/smoke-electron.mjs` | Electron 启动冒烟（dev / 打包 / 仅预检） |
| `build/icon.ico` / `build/icon.png` / `build/installerSidebar.bmp` | 应用与安装向导视觉资源 |
| `build/generate-icons.py` | 重新生成上述图标与侧栏图 |
| `scripts/build-electron.mjs` | esbuild 打包主进程/preload/视觉 worker（不是 electron-builder 配置） |
| `models/` | 三个 ONNX 模型与来源/许可说明；打包进 `resources/models` |
| `src/main/main.ts` | `resolveModelsDir()` 与窗口/打包路径约定 |

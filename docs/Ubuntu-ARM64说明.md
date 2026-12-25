# Ubuntu ARM64（aarch64 / Jetson）移植说明（v1.2.1）

- 日期：2026-12-25
- 版本：安修卫士 **v1.2.1**
- 目标平台：**Ubuntu 20.04 / 22.04 LTS ARM64（aarch64）**，主要面向 NVIDIA Jetson（JetPack Ubuntu 20.04 / 22.04）等 ARM64 Linux 桌面；x86_64 电脑请使用 [Ubuntu 移植说明](Ubuntu移植说明.md) 与 x86_64 产物。
- 工作流：`.github/workflows/build-linux-arm64.yml`（原生 `ubuntu-22.04-arm` runner；无交叉编译）
- 产物：与 Windows / Ubuntu x64 同在 [Release v1.2.1](https://github.com/jaycabin/auto-repair-safety/releases/tag/v1.2.1)：
  - `auto-repair-guard-1.2.1-arm64.AppImage`（185,081,476 字节；SHA-256 `0c9f27ef3fb4e521bdcb665c355a5b577534a09613ecab82853683342f6bee40`）
  - `auto-repair-guard-1.2.1-arm64.deb`（152,803,660 字节；SHA-256 `2f8abb343a14c24a2609ad8777fec27e3c85a35e07fd080c83b576214264e827`）
  - `SHA256SUMS-arm64.txt`（以上两个文件）

> 架构提示：Jetson 是 ARM64（`uname -m` 输出 `aarch64`）。x86_64/amd64 的 AppImage 或 deb 不能在这台机器上运行；请务必下载文件名带 **`arm64`** 的附件。文件名带 `x86_64` 或 `amd64` 的是给 Intel/AMD 电脑的。

## 1. 安装与双击运行

### AppImage（推荐，已按双击方式验证）

```bash
cd ~/Downloads   # 或 ~/下载
curl -L -O https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/auto-repair-guard-1.2.1-arm64.AppImage
curl -L -O https://github.com/jaycabin/auto-repair-safety/releases/download/v1.2.1/SHA256SUMS-arm64.txt
sha256sum -c --ignore-missing SHA256SUMS-arm64.txt

sudo apt update && sudo apt install -y libfuse2   # AppImage 挂载依赖，只需一次
chmod +x auto-repair-guard-1.2.1-arm64.AppImage
```

然后直接**双击 AppImage** 即可（或在终端运行 `./auto-repair-guard-1.2.1-arm64.AppImage`）。

- 本版 AppImage 使用 electron-builder 的**静态 AppImage 启动器**（`toolsets.appimage: "1.0.3"`，type2-runtime 20251108），不再依赖 legacy ARM64 启动器所要求的未版本化 `libz.so`；因此 Ubuntu 20.04 不需要安装 `zlib1g-dev`，只需系统有 `libfuse2`。
- 如果双击没反应：确认可执行权限（`chmod +x`）、确认已装 `libfuse2`、确认文件在支持 `exec` 的本地分区（复制到主目录，不要在 NTFS/U 盘上直接运行）。
- 如果系统 locale 不是 UTF-8（例如容器/SSH 的 `LANG=C`），请先在启动环境中设置 `LANG=en_US.UTF-8`（或 `C.UTF-8`）再启动；我们在容器里观察到 C locale 下 Electron preload 不加载，设置 UTF-8 后正常。普通 Ubuntu 桌面默认已是 UTF-8。

### deb

```bash
sudo apt install ./auto-repair-guard-1.2.1-arm64.deb
auto-repair-guard
```

- 安装后出现在应用菜单「安修卫士」；包架构为 `arm64`。
- 也采用 UTF-8 locale 前提（普通桌面无需额外操作）。

## 2. 构建与打包

- 在 GitHub 原生 ARM64 runner `ubuntu-22.04-arm` 上执行：`npm ci`（自动获得 `ffmpeg-static` arm64 与 `onnxruntime-node` arm64）→ `typecheck` → `329` 项单测 → `vision:check` → `npm run build` → `electron-builder --linux deb AppImage --arm64`。
- `electron-builder.yml`：
  - `linux.target` 为 `deb` / `AppImage` 同时声明 `x64` 与 `arm64`；`artifactName` 生成 `auto-repair-guard-<version>-arm64.*`。
  - `linux.files` 同时打包两个 Linux 架构的 onnxruntime-node 预编译库，`scripts/after-pack.cjs` 在打包后按目标架构裁剪（x64 包保留 x64、ARM64 包保留 arm64），避免把另一架构的 25MB 原生库塞进安装包。
  - `toolsets.appimage: "1.0.3"` 使用静态 AppImage 启动器，修复 legacy ARM64 启动器在 Ubuntu 20.04 上因缺 `libz.so` 而无法启动的问题（AppImage 的 squashfs 压缩相应为 zstd）。
- 本机 x64/Windows 产物仍按原工作流构建；在含 ARM64 改动的提交 `608637d` 上额外触发了回归并全部成功：x64 Linux run [#51712810260](https://github.com/jaycabin/auto-repair-safety/actions/runs/51712810260)（构建 + 22.04/24.04 验证）与 Windows run [#51712813125](https://github.com/jaycabin/auto-repair-safety/actions/runs/51712813125)。

## 3. 验证记录（run [#51711981776](https://github.com/jaycabin/auto-repair-safety/actions/runs/51711981776)，提交 `608637d`）

三个 job 全部成功：

1. **Ubuntu 22.04 ARM64 构建与打包**（`build-linux-arm64`）
   - 329 项测试与 vision 检查通过；`afterPack` 日志：`kept arm64, removed x64`；
   - 产出 `auto-repair-guard-1.2.1-arm64.deb`（arm64）、`auto-repair-guard-1.2.1-arm64.AppImage`、`SHA256SUMS-arm64.txt`；
   - AppImage 启动器已换为静态 runtime；产物只带 arm64 onnxruntime 载荷。
2. **Ubuntu 22.04 ARM64 安装/双击式验证**（`verify-ubuntu-22-04-arm64`）
   - deb 安装后以桌面入口参数 `--ozone-platform=x11` 启动（不加 `--no-sandbox`）：**PASS**，真实 ONNX `persons=3`；
   - AppImage 直接走 FUSE，不设 `APPIMAGE_EXTRACT_AND_RUN`、启动参数为 `[]`（等同文件管理器双击）：**PASS**，真实 ONNX `persons=3`；
   - 抓取 **14 张** 1439×899 实机截图；2 条真实“闯入禁区”事件；page/console/main 错误均为 0；
   - 报告见 `docs/verification/ubuntu-22.04-arm64/`，截图见 `docs/screenshots/ubuntu-22.04-arm64/`。
3. **Ubuntu 20.04 ARM64 容器兼容验证**（`verify-ubuntu-20-04-arm64`，Jetson 同代系统库）
   - 容器：`ubuntu:20.04`（aarch64，glibc 2.31），Node 22；以普通用户 `tester` 运行，UTF-8 locale；**未安装 `zlib1g-dev`**；
   - apt 安装 arm64 deb 成功；AppImage 以 `APPIMAGE_EXTRACT_AND_RUN=1` 解包运行（作业容器没有 `/dev/fuse`，无法做 FUSE 挂载）：**PASS**，真实 ONNX `persons=3`；
   - deb 冒烟：**PASS**，真实 ONNX `persons=3`；
   - 报告见 `docs/verification/ubuntu-20.04-arm64/`。
   - 启动参数为 `--ozone-platform=x11 --no-sandbox`（容器环境；非 root）；FUSE 普通双击路径在 22.04 ARM64 上已单独验证。

## 4. 限制与未验证项

- **未在真实 Jetson 硬件上运行**：验证使用的是 GitHub ARM64 Ubuntu 22.04 虚拟机、Ubuntu 20.04 ARM64 容器和构建产生的真实 arm64 包；没有实测具体 Jetson 型号（Orin/Nano 等）、JetPack 内核、NVIDIA 驱动、X11 桌面会话、真实摄像头/RTSP、打印机、托盘/快捷键。
- Jetson 上仅使用 **ONNX Runtime CPU** 推理，未启用 CUDA/TensorRT；实际推理帧率与 Orin 型号/散热/功耗模式有关，未做性能基准。
- Ubuntu 20.04 的验证在容器内完成，未验证 FUSE 挂载（容器无 `/dev/fuse`）；22.04 ARM64 上验证了普通 FUSE 双击路径。Jetson 20.04 双击运行需要系统有 `libfuse2`；若系统 locale 非 UTF-8，需设置 UTF-8 locale。
- 未验证 Ubuntu 24.04 ARM64、armv7l（32 位 ARM）、Windows ARM64；未做代码签名/自动更新。
- 其余业务功能与数据目录/隐私设置与 x64 版本一致，详见 [Ubuntu 移植说明](Ubuntu移植说明.md) 与 README。

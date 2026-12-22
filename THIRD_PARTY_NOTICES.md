# 第三方组件与许可提示

本文件是 v1.0 MVP 的第三方依赖、模型与素材提示，不构成法律意见。正式商业分发前请由责任方复核并取得必要授权。

## 模型权重

| 文件 | 来源 | 许可/注意事项 |
|---|---|---|
| `models/coco-yolo11n.onnx` | Ultralytics YOLO11n（COCO 预训练） | Ultralytics 代码/权重为 AGPL-3.0（商业分发需商业授权或替换）。由官方 `yolo11n.pt` 导出为 ONNX。 |
| `models/pose-yolo11n.onnx` | Ultralytics YOLO11n-pose | 同上（AGPL-3.0）。由官方 `yolo11n-pose.pt` 导出为 ONNX。 |
| `models/ppe-yolo11n.onnx` | Hugging Face `wesjos/Yolo-hard-hat-safety-vest`（`yolo11n_safety.pt`） | 模型卡标注 Apache-2.0；基座为 Ultralytics YOLO11，上游代码/权重许可可能仍然适用，需复核。导出为 ONNX。 |

公开 PPE 训练数据来源与许可见 [models/README.md](models/README.md)。本仓库不包含 `.pt` 训练权重，仅包含用于推理的 ONNX 文件与测试素材。

## 运行时与依赖

| 组件 | 用途 | 许可（以实际版本为准） |
|---|---|---|
| Electron | 桌面壳 | MIT |
| React / React DOM | 界面 | MIT |
| Vite、Vitest、TypeScript、esbuild | 开发/构建/测试 | MIT / Apache-2.0 / BSD 类 |
| ONNX Runtime Node | 本地推理 | MIT |
| jpeg-js | JPEG 解码 | MIT |
| lucide-react | 图标 | ISC |
| electron-builder | Windows 打包 | MIT |
| ffmpeg-static（含 FFmpeg 二进制） | RTSP 解码 | **GPL-3.0-or-later**（ffmpeg-static 及 FFmpeg 构建） |
| Playwright（playwright-core） | 冒烟测试 | Apache-2.0 |

## 界面字体与设计工具

| 组件 | 用途 | 许可 |
|---|---|---|
| Public Sans（Public Sans Project Authors） | 界面西文与数字字体 | **SIL OFL 1.1**；许可见 `src/renderer/assets/fonts/PublicSans-OFL.txt` |
| Taste Skill 2.6（Leonxlnx），仅设计阶段使用 | 页面方向、版式检查与文案写作辅助；不随应用分发 | MIT |
| Lucian UX/UI Prompt 1.2.0（Seokwoooo），参考并移植两个元素 | #009 Rolling label button → 开始/停止监测按钮；#426 Stats → 总览 KPI 数字滚动。源码见 `src/renderer/components/RollingStartButton.tsx`、`RollingNumber.tsx`、`styles/lucian.css` | **MIT**；版权与许可全文见 `src/renderer/assets/lucian-uxui-LICENSE.txt` |

## 测试素材

- `tests/fixtures/sample-ppe.jpg` 来自 GitHub 仓库 [nonwesjoe/YOLO-safety-detection](https://github.com/nonwesjoe/YOLO-safety-detection) 的测试图，仅作内部离线测试，不随 exe 分发。若用于公开发布，请替换为许可清晰的图片并保留署名。

## 数据与商标

- 本项目不包含任何汽修现场采集的视频/图片数据；
- “安修卫士 / AutoRepair Guard”为工作名称，正式发布前请确认商标与命名可用性。

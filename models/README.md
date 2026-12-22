# 模型与测试素材来源

本项目 v1.0 使用公开模型权重作为**演示基线**，未使用汽修现场数据训练或验证。

| 本地文件 | 来源 | 说明 | 许可 |
|---|---|---|---|
| `coco-yolo11n.onnx` | Ultralytics YOLO11n（COCO 预训练，`yolo11n.pt`，来自 Ultralytics 官方 assets v8.4.0） | 人员/手机通用检测；导出 ONNX（imgsz=640, opset=12, simplify） | Ultralytics YOLO11 代码/权重为 AGPL-3.0；商业分发需评估商业授权 |
| `pose-yolo11n.onnx` | Ultralytics YOLO11n-pose（`yolo11n-pose.pt`，Ultralytics 官方 assets v8.4.0） | 17 关键点姿态估计 | 同上（AGPL-3.0） |
| `ppe-yolo11n.onnx` | [wesjos/Yolo-hard-hat-safety-vest](https://huggingface.co/wesjos/Yolo-hard-hat-safety-vest)（`yolo11n_safety.pt`） | 5 类：hat、nohat、novest、person、vest；mAP50≈0.708（作者数据卡） | 模型卡: Apache-2.0；基座为 YOLO11，上游许可见上 |

测试素材：

- `tests/fixtures/sample-ppe.jpg`：来自 [nonwesjoe/YOLO-safety-detection](https://github.com/nonwesjoe/YOLO-safety-detection) 的样例图，仅用于离线推理/构建冒烟测试，不随 exe 分发。正式使用前建议替换为 CC-BY 数据集的图片并保留署名。

> 正式商业交付前：必须复核上游代码、训练数据与权重的许可；必要时采购 Ultralytics 商业授权，或替换为许可证清晰的模型/自训练模型。

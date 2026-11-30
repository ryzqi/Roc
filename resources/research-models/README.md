# 原生文档解析模型

基础模型由应用在用户主动选择后下载到模型目录。源码仓库不包含 ONNX 权重。[`models.lock.json`](./models.lock.json) 固定每个文件的 immutable source revision、URL、大小、SHA-256 和许可证；安装与加载前均进行校验。

| 包 | 文件 | 下载量 |
| --- | --- | ---: |
| `compact` | PP-OCRv6-tiny detection/recognition 与字典、PP-DocLayout-S、SLANet | 18,967,109 B |

解析结果和模型包指纹中的推理库版本取自应用实际安装的 `paddleocr` 和 `onnxruntime-node`。

PaddleOCR.js 推理运行库为 MIT。模型按其上游仓库声明使用 Apache-2.0：OCRv6-tiny 与 SLANet 来自 PaddlePaddle Hugging Face 仓库；PP-DocLayout-S 与 OCRv6-tiny 字典来自 `x3zvawq/paddleocr-js-onnx` 的 Paddle 模型 ONNX 转换。具体 revision 与摘要以锁文件为准。

设置「文献与解析」默认选择轻量结构解析（`compact`）。带可用文本层的普通 PDF 可直接提取原生文字，扫描或混合页面按需加载 OCR。PDF 改用完整解析后按所选档位执行，入库任务何时固定档位见[文献入库](../../docs/research-literature-acquisition.md#解析档位与共享任务)。

完整解析（`complete`）要求 Apple Silicon 和 macOS 15 或更新版本，通过设置下载独立的 OvisOCR3 MLX 8-bit 权重和运行依赖。模型下载 1,020,807,733 B，固定 wheels 下载 199,429,047 B；缺少共享 CPython/uv 时另行准备。它们均不进入默认应用包。来源与 SHA-256 见 [`prequantized.lock.json`](../ovis-ocr/prequantized.lock.json)，生命周期见 [安装合同](../../docs/research-ovis-lifecycle.md)。

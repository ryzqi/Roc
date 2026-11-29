# Ovis 下载锁

`wheels.lock.json` 从 [requirements.lock](../ovis-ocr/requirements.lock) 固定 wheel 的下载地址、大小和 SHA-256。部署时，[下载实现](../../src/main/plugins/research/ovis-downloads.ts)将这些 wheel 与 [8-bit 权重锁](../ovis-ocr/prequantized.lock.json)合并。它校验下载内容，随后交给安装器使用。

从仓库根用锁定的 CPython 运行 `scripts/research/pin-ovis-wheels.py --output <新文件路径>` 可复核或重建 wheel 锁。生产安装和清理见 [Ovis 生命周期](../../docs/research-ovis-lifecycle.md)。早期本地转换的命令和实测记录保存在[历史版本](https://github.com/ryzqi/Roc/blob/9b403f0d4c5917feb97c43df32f663f19772562f/resources/ovis-downloads/README.md)。

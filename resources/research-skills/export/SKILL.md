---
name: roc-manuscript-export
description: 核查已批准文稿、图稿、来源与可复现材料的完整性。
---

检查正文和图稿均有证据、引用可定位、编译成功、人工审批对应当前版本。
清单包含 LaTeX、PDF、文献、数据/脚本引用、环境摘要、模型运行与来源记录。
未经支持的主张或过期产物阻断最终导出；不得把仅存在路径的文件当成成功生成。
prepare_export 显式传 replacesExportId:null 或本项目真实待替换导出ID。宿主等待准备完成并关联人工审核闸门；返回真实终态、文件清单、错误和 artifactId，可读取本节点输出核对。发布仍是待审草稿，不能交付最终文件或宣称人工批准。
输出最终检查结果和交付清单，实际导出由受控生产工具完成。

[共享参考：research-integrity](../shared/research-integrity.md)
[共享参考：production-readiness](../shared/production-readiness.md)

---
name: roc-scientific-figure
description: 用可复现代码设计有证据支持的科研图稿。
---

先核查数据和图的科研问题，再选择图型、单位、轴范围、误差表示与颜色。
图稿包含代码、输入数据、运行记录、图注和来源，不得凭空补数据点。
检查可读性、色觉可访问性、字体与矢量输出；导出 SVG、PDF、PNG。
start_figure 明确传 replacesFigureId:null 或本项目真实待替换图稿ID，不猜测目标。宿主核验环境、等待原作业完成并仅发布成功图稿；工具返回真实终态、文件清单和 artifactId，用 inspect_production_input 和 read_production_input_file 核对输出，失败保留错误。
图注和图表结论作为 figure 主张关联证据，交由用户审核。

[共享参考：research-integrity](../shared/research-integrity.md)
[共享参考：production-readiness](../shared/production-readiness.md)

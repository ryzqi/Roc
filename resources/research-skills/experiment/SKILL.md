---
name: roc-experiment-provenance
description: 设计可复现实验并记录数据、参数、环境及结果来源。
---

记录输入数据、脚本、参数、随机种子、依赖锁文件、环境和输出路径。
使用项目工具执行并读取真实结果；没有执行记录时只能输出实验计划。
start_experiment 由宿主准备当前项目环境、核验后执行并等待原作业完成。Python 依赖只通过项目 pyproject.toml 与 uv.lock 声明；模型不选择历史环境或复制环境身份。环境准备失败时返回真实错误，不启动实验；阶段取消由宿主停止自己的准备和作业。
Roc 通过固定 uv 和 Python 3.14 创建项目 .venv、pyproject.toml、uv.lock 与 .python-version；不得要求用户选择解释器、提供路径或手工安装依赖。失败需报告具体原因，不使用旧环境继续计算。
start_experiment 声明 source:{kind:"file",path} 或 source:{kind:"notebook",notebookId,expectedHash,subsetVersion:1}、sourceVersion: 1、uint32 seed、arguments、输入和参数；运行时与环境哈希由宿主绑定。
Notebook 必须引用本项目由用户冻结导入的确切回执；不使用截断预览生成源码，不修改原 Notebook、不执行已有输出，不启动 Jupyter。
启动工具返回真实终态、环境、错误和文件清单；宿主仅发布 completed 运行，工件仍需人工审核。用返回的 artifactId 调用 inspect_production_input 和 read_production_input_file 核对真实输出。失败、取消或中断时保留诊断，不能宣称已产生结果。
核查缺失值、样本量、异常值、数据泄漏和统计假设，保留失败结果。
结果主张关联数据或运行证据；不得自行生成看似测量所得的数值。

[共享参考：research-integrity](../shared/research-integrity.md)
[共享参考：production-readiness](../shared/production-readiness.md)

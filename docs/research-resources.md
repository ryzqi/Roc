# 科研资源与外部服务

在「文献检视器 → 外部资源」选择服务。查询结果按项目保存，既不自动收录论文，也不改变证据或审批状态。

| 任务 | 入口 | 额外操作 |
| --- | --- | --- |
| 查询数据集或软件 DOI | [科研资源](#datacite) | 手动关联论文版本或已完成的托管实验 |
| 查看模型或数据集文件 | [Hugging Face](#hugging-face) | 审核许可和文件清单后可下载固定版本 |
| 查看公开讨论和修改记录 | [OpenReview](#openreview) | 手动捕获下一页，每页独立保存 |

查论文引用、勘误与撤稿见[学术关系](research-scholarly-relations.md)，向外发布见 [Zenodo](research-zenodo.md)。Roc 不提供 OSF Projects 创建、上传或持续写入同步，服务范围见 [OSF API 说明](https://help.osf.io/article/744-osf-projects-api-impact)和 [COS 公告](https://www.cos.io/osf-changes)。

## 查询、重试与历史

- 三个面板均[按需加载](research-reading-radar.md#阅读与笔记布局)，历史每页 20 条。切换项目、文献或记录后丢弃过期响应。只读项目可查历史、放弃草稿，不能新增观察。
- 回执丢失时用原参数和原 `requestId` 重试。同项目内，进行中的相同请求共享作业，已保存请求直接返回原记录，归档后仍可重放。修改参数或重新查询须换 ID。取消或关闭阻止迟到保存，收到取消信号后仍要等最终回执。
- 元数据经 [LiteratureSearchService](../src/main/plugins/research/literature-service.ts) 读取。每次尝试限 15 秒，含准入等待，响应最多 4 MiB。临时故障最多重试三次，冷却或取消可提前结束。[主机限流与缓存](research-literature-fusion.md#准入缓存与关闭)按应用策略执行，服务方另有配额。缓存按项目、URL、Accept 隔离，命中沿用原获取时间，无新增 GET。相比之下，[学术关系](research-scholarly-relations.md#网络与读取边界)的 15 秒覆盖该来源全部尝试。
- 读取时核对记录身份、项目、请求、端点与哈希。失败、字段缺失和成功但结果为空分别展示。匿名请求得到 403 或 404 只能说明本次无法读取。接口名与输入输出见 [IPC 注册表](../src/shared/ipc-registry.ts)，存储升级见[数据库维护](database-storage.md)。

## DataCite

[资源服务](../src/main/plugins/research/resource-service.ts)按 DOI 查询公开元数据，服务方配额见 [DataCite 限流说明](https://support.datacite.org/docs/rate-limit)。

- [DataCite Public API](https://support.datacite.org/docs/api) 和 [GET DOI](https://support.datacite.org/reference/get_dois-id)：使用 JSON API v2 的 `/dois/{doi}`，仅读取公开 findable 记录。
- [DataCite Metadata Schema 4.7 version](https://datacite-metadata-schema.readthedocs.io/en/4.7/properties/version/)：保存 Provider 报告的原始版本，不推断最新版本。`reportedSchemaVersion` 保留返回值；通用 kernel-4 URI 不被解释为具体 4.7 注册版本。
- [Rights](https://datacite-metadata-schema.readthedocs.io/en/4.7/properties/rights/)：保存 rights、rightsUri、rightsIdentifier、rightsIdentifierScheme、schemeUri 和 lang。许可元数据不是内容下载或再分发授权。
- [RelatedIdentifier](https://datacite-metadata-schema.readthedocs.io/en/4.7/properties/relatedidentifier/)：保留资源 A → B 的原始标识类型、relationType、resourceTypeGeneral、relationTypeInformation 和元数据 scheme 字段。4.7 的额外关系说明为自由文本，不转换成已验证科研结论。

外部响应选择已声明字段，核对 data.type、data.id、attributes.doi、findable 状态和 Dataset/Software 类型；JournalArticle 等其他资源类型拒绝。缺省 version、rights 和 relatedIdentifiers 保存为 null；已报告的空集合保存为 []，两者不混用。

### 不可变观察与读取

每次捕获显式提供 projectId、requestId 和 DOI。DOI 使用现有规范化函数，项目须存在且未归档。保存请求、查询时间、端点、元数据、获取时间、原始响应哈希、实际 GET 回执、缓存命中和治理观察。失败保存为 error 观察，metadata 为 null；取消和关闭不保存迟到结果。

当前结构保存 `research_resource_observations` 和项目/DOI 索引，不推断既有文献或实验的资源关系。规范化 JSON 的 SHA-256 绑定物理行 id、项目、requestId、DOI、端点及主机；读取重新校验完整记录。

四个生成式 IPC 方法为 `captureResource`、`cancelResourceCapture`、`getResourceHistory` 和 `getResource`。捕获只返回摘要，历史每页最多 50 条，关系每页最多 100 条。标题最多 32 个、许可最多 64 个、关系最多 10000 个；超限失败，不截断成成功。

### 显式关联

关联是追加保存的 `user_declared_context` 人工相关性声明。请求绑定成功观察的 resourceId/contentHash，以及主进程提供的目标身份。它不证明下载了哪些字节、实际使用了哪个数据集，也不改变审批。

论文绑定真实项目 membership、未归档状态、revision、DOI（允许显式 null）及 `{id,revision,metadata,bibliography}` 的哈希。实验只接受当前项目已完成的托管 execution，绑定 inputHash、environment.hash 与完整 schema-parsed execution 哈希；必须具有环境、输入哈希、结束时间、零退出码且无 error。手工登记或未完成实验不能作为目标。

目标分页接口返回主进程计算的身份，每页最多 50 条。人工明确保存 rationale；IPC 不接受 actor 或 approved，身份由实际窗口绑定。事务内在插入前后校验项目、资源及目标版本，漂移回滚。相同 projectId/requestId 精确重放，不同内容拒绝。

历史/read 返回 `{association,currentState}`，状态为 current、target_changed 或 target_unavailable。论文取消项目关联/归档或托管执行不再存在时标明 unavailable；版本变化标明 changed。保存的记录保持原始目标版本、标题、资源哈希、人工身份、时间和关联哈希。资源或账本损坏明确失败，不能转成 unavailable。归档项目允许旧关联读取及精确重放，不能新增。

实验完成后迟到的 finish 不覆盖终态；publish 添加 artifactId 后完整执行哈希会变化，旧关联显示 target_changed，需要用户明确关联新版本。实验 get 还验证物理行的项目、runId、requestId 和 status 与快照一致。

生成式 IPC 方法：`associateResource`、`getResourceAssociation`、`getResourceAssociationHistory`、`getResourceTargets`。

### 阅读器资源面板

「文献检视器 → 外部资源 → 科研资源」按需加载项目面板，共同布局见[阅读与笔记布局](research-reading-radar.md#阅读与笔记布局)。人工填写 DOI 后查询，
可真实取消；观察历史每页 20 条、原始关系每页 50 条。许可六字段、报告版本、缺省/空集合、
失败及 GET/缓存/哈希回执分别显示，关系保持来源方向。

关联从真实论文/托管实验目标选择并填写依据。未保存、保存中和未确认回执锁定切换与关闭；
精确重试保持 DOI/requestId 或完整关联请求，重新读取须明确放弃旧草稿。只读项目可查历史和放弃草稿，
不能发起写入。迟到回执按项目/论文/资源隔离；历史展示人工身份及版本 current/changed/unavailable。

## Hugging Face

[Hugging Face 适配器](../src/main/plugins/research/huggingface-adapter.ts)按 [Hub API](https://huggingface.co/docs/hub/api) 和 [SDK](https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/hf_api.py) 匿名读取。选择 `model` 或 `dataset`，填写仓库 ID 和完整的 40 位小写提交 SHA，分支、标签和短 SHA 均不可用。

```text
GET https://huggingface.co/api/{models|datasets}/{repo}/revision/{sha}?blobs=true
```

返回的 `id`、`sha` 必须与请求一致。`siblings` 最多 10,000 项，每项须有唯一安全相对路径 `rfilename`、`size` 和 `blobId`。可选的 `lfs` 保留 `size`、`sha256`、`pointerSize`，大小须一致，不能用 tree API 的 `oid` 替代。保留 `private`、`gated`、`disabled`、`lastModified` 和[卡片许可](https://huggingface.co/docs/hub/model-cards)字段，缺省为 null。固定提交和当前访问权限分别记录。

`research_hf_observations` 追加保存快照。捕获摘要省略清单，接口每页最多 50 条历史或 100 个文件。面板每页 50 个文件，跨页保留路径和大小。元数据查询不下载文件、不接受受限条款，也不验证文件内容。

### 审核与下载

1. 在可写项目中选择 1–20 个不同文件，填写总字节上限（0–512 MiB）、总超时（1–120 秒）及许可审核意见。单文件上限 256 MiB，发请求前核对总大小。`private` 和 `gated` 必须明确为 false，`disabled=true` 拒绝下载，缺省时保留未知状态供审核。
2. 主进程按发送窗口和项目核实人工身份。`startHuggingFaceDownload` 绑定观察 ID、内容哈希、选项及审核人，先在 `research_hf_downloads` 写入 running 回执再返回 ID。未保存审核锁定切换和关闭。原请求重试只读取现有进度。归档阻止新任务和文件提交。
3. [下载器](../src/main/plugins/research/huggingface-downloader.ts)只访问带完整 SHA 的 HTTPS resolve 地址，逐段编码路径。最多手动重定向五次，仅允许 huggingface.co、其子域和 hf.co 子域，拒绝非默认端口、用户信息和片段。请求不带凭据，回执只记文件、主机、时间、状态、Retry-After 和安全错误码，不保存签名地址。与元数据共用主机限流，每跳收到文件字节前最多尝试四次，之后失败不自动重试或续传。
4. 普通文件按 [Git blob SHA-1](https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/utils/sha.py) 校验 `blob {size}\0` 加正文，LFS 按[原始内容 SHA-256](https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/utils/_verification.py) 对比 `lfs.sha256`。两者均记录实际大小和原始 SHA-256。下载不会加载或执行模型。

本地路径为 `research-resources/{sha256(projectId)}/{downloadId}/file-{index}`，远端文件名只作元数据。目录拒绝符号链接，临时文件以 0600 独占创建且不跟随链接。同一文件句柄流式计量和计算哈希，写入前检查上限，验证后同步、关闭、重命名并提交回执。超大分块可使收到的字节超过写入上限。每 1 MiB 和阶段边界记录进度，`lastRecordedTransferredBytes` 仅代表最后持久化的读数。

面板每秒刷新运行中回执，读取失败时保留上次结果。更新按修订号比较并回读，已验证文件和传输计数不能倒退。失败或取消只清理当前临时文件，保留已验证文件。关闭时中止并等待，重启清理已知临时文件并将遗留 running 标为 interrupted。持久化错误显式报告，删除项目先等待任务退出。

## OpenReview

[OpenReview 适配器](../src/main/plugins/research/openreview-adapter.ts)只匿名读取 API v2 的 [Note](https://docs.openreview.net/reference/api-v2/entities/note/fields) 和 [Edit](https://docs.openreview.net/reference/api-v2/entities/edit)。查询可选 Note ID、论坛 ID、邀请或指定 Note 的修改记录。按关键词找论文另见[学术检索](research-literature-fusion.md#查询规划来源与日期)。

- **翻页**。访问 `https://api2.openreview.net/notes` 或 `/notes/edits`，带 `sort=id:asc`、`count=true`、limit 和可选 after，远端不用 offset。单篇请求一条，每次最多 50 条。ID 必须严格递增且大于游标。非单篇查询满页时用末条 ID 和新请求 ID 继续，即使 count 等于页长也不能推断后面为空。已存条目在面板内每页显示 20 条。
- **可见性**。顶层 readers 必须含 everyone，nonreaders 不得排除 everyone。字段须公开或继承公开权限。任一条目格式错误或私有则整页失败。保留字段包装和权限、签名、来源日期、会场与许可。`id == forum` 标识投稿，`replyto` 和邀请保留回复角色，回复不自动归为评审。
- **修改记录**。公开 Edit 保留自身内容、邀请、替换信息和原始 Note 差量，差量最多 1 MiB。权限操作和删除说明发生了什么变更，无法据此还原完整历史或确定变更后可见性。详情展开后才加载展示。
- **保存**。`research_openreview_observations` 保存本次页面，逐条核验 `sourceHash`，整页核验含请求和传输事实的 `contentHash`。事务写入前后检查项目范围并回读，归档或损坏会回滚。空页记零条，失败记 `page=null`、未知数量、错误码和请求回执。编辑中、捕获中或回执待确认时锁定折叠、切换历史和继续翻页。

协议细节见 [OpenAPI](https://docs.openreview.net/reference/api-v2/openapi-definition) 和 [Python 客户端](https://github.com/openreview/openreview-py/blob/master/openreview/api/client.py)。真实服务互操作与科研判断需[独立验证](development.md#性能科学质量与外部服务)。

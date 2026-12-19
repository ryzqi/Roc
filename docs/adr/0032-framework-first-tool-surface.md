# ADR 0032: Framework-first tool surface

Status: implemented for the model-facing tool surface; no new virtual-machine provider.

## Problem and audit

Roc already uses Deep Agents, LangChain and LangGraph. Replacing those with a second agent loop, tool dispatcher, filesystem schema set, or approval engine would increase duplicated behavior and risk losing durable effects. The gaps are in composition:

- The previous exclusive group menu hid `read_file` and search after selecting a domain or an edit group. A normal inspect/change/check task had to navigate groups to recover basic reads.
- MCP grouped all granted tools for a server in one unbounded schema list. V3 limited exposure to seven at a time, but repeated every page and opaque model name in the selector's own schema. Its startup history forecast still reserved the whole deferred MCP registry, and the wire schema receipt could be overwritten by a catalog fingerprint.
- Runtime observation maintained a second input/output fingerprint implementation instead of using the existing canonical catalog.
- Deep Agents requires `read_file` while constructing filesystem middleware; Roc left that bootstrap tool registered even in scopes not granted a reader, relying on a later filter.
- Native `delete` construction and descriptions were duplicated, while a retired regex intent router remained under production source despite having no caller.

## Decision

Use a stable, read-only core and one explicitly selected extension. The model-facing names remain the existing Deep Agents names; do not create parallel `read`, `cat`, `write`, `bash` or universal `call_tool` aliases.

1. **Core**: `read_file`, `ls`, `glob`, `grep`, `ask_user`, `select_tools`, in that order, intersected with actual registration, the frozen manifest, execution scope and role. Only exact builtin identities with `effectClass: none` can enter the core.
2. **Extensions**: existing editing, execution, deletion, network, research, memory and delegation groups. Selection changes only the extension slice on the next model turn. Writes and `execute` are not ambient core tools. The previous extension is removed, not accumulated.
3. **Bounded discovery**: each extension has at most seven tools; a model request has at most thirteen tools. Direct `select_tools({group})` calls still work. Its flat schema is constant-size; `select_tools({group:"list", query?, offset?})` gives up to three available groups per response, optionally ranked by exact identifiers and short keywords, without switching or executing. Pass `nextOffset` with the same query to continue. Browse reports the currently selected group without changing it. An exact group or tool identity outranks a partial hit; keywords may span the service and one tool, not multiple unrelated tools on a page. Built-in group IDs also get a compact prompt hint. MCP pages are sorted by frozen remote name, not the opaque local alias, and their boundaries stay anchored to frozen grants when a definition is missing. Bounded sanitized labels map to the real model-callable names; remote descriptions, URLs and commands are not discovery data.
4. **One catalog**: exposure and role catalogs share the same canonical descriptor validation and fingerprints. The per-model pass computes the needed descriptors without building unused retrieval cards, graph or aggregate hash. Only the pure surface projection is cached by the authorized bound names. Descriptions, nested input/output schemas and metadata are still revalidated on every binding, even at the same object identity. A bad definition clears the binding and observations atomically.
5. **One execution path**: LangChain tools and middleware, native Deep Agents filesystem/subagent machinery, and LangGraph state/interrupts/checkpoints remain the execution implementation. Roc composes policy; it does not add a competing planner or dispatcher.

The legacy group IDs stay callable, including the read-only navigation groups. Those groups select no extension when their operations are already core. This avoids breaking callers solely to reduce menu labels. Future removal of these aliases is a separate protocol change.

## Design references and deliberately unused helpers

- [Pi tool factories](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/index.ts) separate a small coding/read-only vocabulary from actual operations. Roc follows the small orthogonal vocabulary, not Pi's host-shell implementation or a renamed duplicate of the same tools.
- [Pi extension guidance](https://github.com/earendil-works/pi/blob/b807b284b354aaff3b7a8b618d44007cc74d7a50/packages/coding-agent/docs/extensions.md) separates short active-tool guidance from input schemas; [Pi edit](https://github.com/earendil-works/pi/blob/b807b284b354aaff3b7a8b618d44007cc74d7a50/packages/coding-agent/src/core/tools/edit.ts#L19-L46) makes matching parameters explicit. Roc likewise keeps detailed defaults and edit rules on fields, but preserves its sequential edit transaction: later edits see the previous edits in the same batch.
- [Codex shell spec](https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/tools/handlers/shell_spec.rs#L32-L149) separates command, working directory and completion semantics. Roc documents cwd and exit status explicitly without copying interactive session parameters into completion-first model tools.
- [Codex router](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/router.rs), [registry](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/registry.rs), and [orchestrator](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/orchestrator.rs) separate model exposure, dispatch and execution approval. Roc applies that separation through its existing LangChain middleware and frozen manifest rather than copying another runtime.
- [Deep Agents 1.17.3 filesystem source](https://github.com/langchain-ai/deepagentsjs/blob/4d1f66e72fec667bc86e254d8d10c5e235298b4b/libs/deepagents/src/middleware/fs.ts) and the installed package are the actual API reference, not unversioned examples.
- [LangChain 1.6.12 middleware exports](https://github.com/langchain-ai/langchainjs/blob/9f3367130fe97977661f4d80b3a30cd7bcf39185/libs/langchain/src/agents/middleware/index.ts) include LLM selectors, provider tool search, retries, limits and HITL. Provider search does not work with every configurable provider; an LLM selector adds a model round and probabilistic omission. Neither implements Roc's deterministic explicit extension policy. That small policy remains a `createMiddleware` composition, not a replacement runtime.
- Native todo support remains intentionally disabled by the existing named override: this change does not reintroduce a parallel planning state beside Roc's task contract. Likewise native retries/limits are not installed on top of existing run/resource/effect accounting. An uncertain write cannot be retried just because a generic retry helper exists.

## Reuse inventory

| Responsibility | Existing implementation reused | Why Roc still has an adapter |
| --- | --- | --- |
| `ls`, `read_file`, `glob`, `grep`, `write_file`, `delete` | Deep Agents `createFilesystemMiddleware`, native callables and focused projections of their schemas | Virtual workspace/skills/memory routes, published PDF evidence, recovery receipts, precise permissions |
| Workspace/storage routing | Deep Agents `CompositeBackend`, `FilesystemBackend`, `StoreBackend` | Atomic publication, workspace identity, ripgrep and versioned research content |
| `edit_file` | Roc transaction over the same backend | Upstream single replacement does not provide Roc's whole-list validation, single publication, expected-version and durable effect receipt. Keep this narrow gap, not a second general file API. |
| Delegation | Deep Agents `createDeepAgent` / subagent middleware | Frozen parent ceiling, named research roles, isolated child state and readonly files |
| Tool schemas and dispatch | LangChain `tool`, validation helpers and `createMiddleware` | Roc capability/effect/resource admission before dispatch; no new generic dispatcher |
| Approval and resumption | Deep Agents/LangChain `interruptOn`; LangGraph `Command`, state and checkpoints | Roc persistent effects and idempotency remain necessary because a resumed node may execute again |
| Skills and memory | Deep Agents loaders/cache/backend interfaces | Research scopes and trust-neutral memory guidance |
| Context retention | Existing Roc compaction on LangChain middleware | Preserve evidence recovery and pending effects (ADR 0027); do not run two compactors |
| Shell | Existing broker, command session, macOS isolated environment | Workspace/run binding, cancellation, effect receipts and bounded output; not replaceable by unsandboxed LocalShellBackend |
| Research domain and public web | Existing Roc domain factories and authorized MCP tools | Paper/evidence handles, source/version validation and local application services are not generic upstream tools |

No dependency upgrades are required. This change targets the repository's pinned `deepagents 1.17.3`, `langchain 1.6.12`, `@langchain/core 1.5.5`, and `@langchain/langgraph 1.8.1`. Upstream APIs are not treated as available merely because a newer website documents them.

## Approval, state and history

The exposure authority fingerprint includes surface version 4, while the `rocToolGroup` state format stays version 3. V2 or foreign-scope selections do not restore an editing/execution group. A new main run on an existing conversation can start with its own host-selected read-only project/workspace group; no prior selected extension or call sequence is inherited. The run harness's existing implementation/version freeze rejects cross-revision resume with `run_harness_revision_changed` before execution; it does not replay an old pending approval against new code. Historical checkpoints and receipts are not rewritten. Finish a resumable old run under its original revision or reconcile its effects before starting a new run under this revision. A fresh run needs its own applicable authorization.

Direct or hallucinated calls outside the selected extension still fail in the runtime protocol and final effect guard. The recoverable error gives the exact available group when known, otherwise it points to the current schemas or the scoped listing, never a hidden tool. Core visibility does not bypass filesystem checks, role restrictions, approvals, resource admission, or the effect ledger. Tool results and page descriptions cannot change the manifest.

For startup history compaction, `deriveBootstrapContextCapacityProfile` ignores precisely the deferred MCP names from frozen provenance, reserves local tools, and uses the tightest root/child prompt budget. The model boundary still accounts for the actual selected frame and rejects overflow before dispatch. Usage receipts keep separate fingerprints for what was sent to the provider and the canonical catalog contract; neither substitutes for the other.

## MacBook isolation boundary

The current `MacOsIsolatedEnvironment` is macOS Seatbelt (`sandbox-exec`), **not a virtual machine**. Deep Agents `virtualMode` only changes path mapping; `LocalShellBackend` runs host processes; neither supplies VM isolation. This refactor does not add an unverified VM wrapper or silently replace a MacBook VM with cloud Linux or host execution.

If a future task requires a VM boundary, provision and validate it on the intended MacBook, then integrate a vetted existing VM execution provider behind the current broker/backend boundary. Until then such work is unavailable, not a reason to fall back to trusted-host execution. Linux tests prove portable policy/graph behavior only; they cannot certify Apple Silicon, Seatbelt, Gatekeeper or a macOS guest.

## Verification and tradeoffs

- `tests/unit/tool-surface.test.mjs` drives a real LangChain graph: immediate core reads, stable schema prefix, explicit extension activation, same-turn denial, replacement, role and parent ceilings, new-run checkpoint recovery, and a real list/select/call sequence. It also checks 350-name paging, absence and revoked selection, and atomic drift after mutating the same schema/metadata object.
- `tests/unit/framework-capability-middleware.test.mjs` drives native framework tools and official provider payloads, including removal of the ungranted bootstrap reader.
- The existing `check-v2-tool-groups.mjs` and `check-v2-builder-groups.mjs` command paths verify the live surface, including native Deep Agents child execution, persisted usage/role receipts and provider schema hashes. Frozen V1 evaluation source remains unchanged.
- The offline fixture `evaluation/tasks/tool-exposure/measure-selector-overhead.mjs` measures serialized selector schema size and local middleware work. For 0, 70, and 350 authorized MCP tools its schema is 573 bytes in each case (previously 420, 3,923, and 17,935 bytes), with six visible tools in each opening frame. This is not live latency, token billing, or answer-quality evidence.
- Prompt/argument tests assert actual LangChain provider serialization and parsed defaults, not just Zod source declarations. Scoped hints cover choosing and verifying tools, while the schema documents argument names, index bases, scope and receipts.
- Regenerate the tool inventory after changes; run cold-resume, command-session, effect, permission and role regressions. The old retired regex routing implementation is removed from `src/`; its independent frozen benchmark snapshot remains.

The core costs more schema tokens on a domain-only turn than an exclusive two-tool group. In exchange it removes mandatory navigation before ordinary reads and keeps a stable native-tool prefix. This is a behavioral/design tradeoff, not a measured improvement in answer quality or latency. Real model benchmarks and native MacBook smoke remain distinct acceptance work.

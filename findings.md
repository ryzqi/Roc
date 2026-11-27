# Findings & Decisions

## Requirements
-

## Research Findings
-

## Technical Decisions
| Decision | Rationale |
|----------|-----------|

## Issues Encountered
| Issue | Resolution |
|-------|------------|

## Resources
-
# Findings

- The repository already has `motion/react`, Floating UI, semantic tokens, `AnchoredPopover`, `SelectionIndicator`, and `ActionButton`; Wave 1 should extend these rather than introduce a second component system.
- `tokens.css` and `motion.ts` currently expose `--ease-soft`/`motionEasing.soft` and legacy durations. The plan requires a single Apple-out curve for overlay entry and a faster exit curve while preserving compatibility aliases.
- `reading.css` contains `:has(> details[open])` grid-track changes and `[open]` flex reordering; `rag-studio.css` changes `flex-basis` on open. These are direct primary-view reflow sources.
- `AnchoredPopover` already uses fixed positioning, Floating Portal, focus behavior, and reduced-motion state. The Wave 1 change is primarily token/CSS alignment.
- Baseline startup failed with `required_plugin_failed:@roc/plugin-research: capability_not_declared`: the manifest omitted the four `research.documentImportBatch.*` descriptors even though the lazy document provider registered them. The fix declares existing descriptors, preserving all registry checks and schemas.
- Installed Streamdown 2.8 already provides incremental parsing, incomplete-Markdown repair and memoized blocks. Wave 4 should reuse those mechanisms and add frame coalescing/containment rather than split Markdown at blank lines, which breaks references, lists and fenced blocks.

- Planning resume: the default .planning selector resolves an unrelated artifact-cleanup task. This refactor continues to own the existing root task_plan.md/progress.md/findings.md; explicit root plan format validation passes. No global planner configuration or unrelated plan was changed.
- GUI tests, native layout audits and benchmarks must run serially. Linked worktrees use direct local node binaries: invoking the package-manager wrapper there can rebuild shared native dependencies.
- The final Wave 2 workspace regression caught a real narrow-reader bug: native ResourceStatus details expanded in the header auto grid track and reduced the heading width to zero at 440px. Its secondary content must use an anchored popover while state remains owned by ResourceStatus. This is a product fix, not a locator relaxation.
- Wave 3 review reproduced inverse-undo identity ambiguity when two different figure/claim locations share one metricId. Shared restoration needs the actual location identity and a regression before extending numeric mapping Undo.

- Benchmark audit: the actual 5000/5000 workload is a roughly 75KB single paragraph; existing Streamdown block memo and upstream chat RAF batching are already present. A second render RAF is not evidence of the target frame rate. Formal workload wrapper clears ROC_PERF_RAW_TRACE_DIR; raw traces require a separate direct bench-macos-app diagnostic run with explicit cleaned environment and fresh paths. No performance threshold is claimed yet.
- Shared menu labels can also name the portal dialog/listbox, and a placeholder radio can share its parent group label. Test helpers must constrain incoming locators to the actual select/menu trigger/radiogroup before opening; this preserves the caller scope without relying on a first-match shortcut.
- Reading-note drafts need a discard/reload path after permission loss; the editor remains mounted, autosave stops, failed rereads preserve content, and source viewing/export remains available. Runtime verification is in the active serial queue.

- Wave 3 visual check: inspected fresh artifact-inspector captures dark-420.png and relations-1100-light-no-preference.png (2026-11-27 22:45). Narrow source text wraps inside its scroll region; fixed header/navigation and wide relation-review focus outline remain visible. Reviewer identity is now secondary while the user role remains readable.
- Portal actions cannot rely solely on an inherited disabled fieldset when their captured focus anchor can be removed. ReviewQualityPlan must pass its pending and draft locks into the quality-definition Undo hook explicitly.
- Secondary disclosure must retain the primary distinction between selected evidence rows: title and locator stay visible; source IDs and exact hashes remain available inside technical details.

- Wave 4 feedback review confirmed that a batch start receipt only registers work and must not announce import completion. Copy feedback must be scoped to its action/content: citation keys and BibTeX are separate actions, and a PDF selection change invalidates the earlier selection receipt, including late clipboard completion. The next isolated handoff includes these fixes.

- OpenReview's four-option segmented control has a wider intrinsic width than its former native select. In an auto-sized first grid column it pushes the target field beyond the 650px drawer. A single shrinkable form column preserves labels and bounded scrolling without hiding overflow. The original failing screenshot is .artifacts/research-optimization/openreview-a5b/light-650-source.png.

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

# Wave 2 validation handoff

Status: Verified passing for the changed Wave 2 paths and the targeted regressions listed below. Workdir for every command: `/tmp/roc-ui-wave2` (physical `/private/tmp/roc-ui-wave2`). Parent owns integration and commit. GUI lock released after all Electron suites finished.

## Scope and actual readonly coverage

- Reader: four Inspector groups, anchored metadata/parse/reading tools, translation region and character-based source scroll anchoring. Hidden retained reader relinquishes Escape/focus ownership; local drafts survive. The 320–360px wide Inspector slot is reserved independently of open state.
- Artifact Inspector: kind-aware top groups and one active content panel, current panel/reading location preservation, version details popovers, evidence review authorization includes `writable`.
- Wiki/RAG/relations/Monitor history use compact controls and local disclosure. Settings compact pills and wide filtered navigation each keep one keyboard tab stop when active section is excluded.
- Reader pipeline followup: `ResourceStatus` has a `popover` presentation used by `PaperReader`; its request, retry and selected-stage state stay in the mounted outer component. The floating body can leave without cancelling a pending retry. Failure is indicated on the trigger and remains readable on reopen. Its existing standalone `disclosure` and `inspector` modes remain supported. This fixes measured title width 0 at 440px after the old inline pipeline had been opened.

Readonly changes verified in this stage:

| Owner | Hidden write actions | Retained/readable behavior | Runtime evidence |
| --- | --- | --- | --- |
| PaperReader | citation edit/save/derive/export-to-workspace, parse/reparse/cancel controls, excerpt-to-note | existing citation draft becomes readOnly, cancel/copy/read/translation stay usable | `reading-layout` readonly regression; no simulated project write |
| RagStudio | capture evidence, save note, scan/rebuild/pause/retry index | source opening, copied text, counts and index navigation | `retrieval-workspace` readonly regression |
| ArtifactRelations / StageArtifactInspector | new caption/proposal/review writes and submit; evidence migration/replacement decision permission receives writable=false | retained draft textarea, disabled existing choices, explicit discard, source refresh/read | `artifact-inspector` new readonly relation regression checks no SQLite changes |
| WikiPages | create/edit, compile/regenerate, assistant update, rollback and submit | exact retained new/edit drafts become readOnly; cancel/preview/history/paging remain | all Wiki tests in reader/resource batch, including both new/edit permission changes and readonly history |
| MonitorHistory | mark-read action | existing alerts, checked history, version/check/alert pagers | complete `research-monitors` final run, including added readonly history assertions |

This is not a claim that every readonly action in the repository has been migrated. Wave 3 owns ReadingNotesPanel, ReadingTranslationPanel, ResourceStatus retry/add-PDF gating, MonitorsPanel/MonitorEditor and other artifact child editors. In the Wave 2 commit the existing MonitorEditor readonly save assertion remains `toBeDisabled`; Wave 3 must change it to `toHaveCount(0)` with its source change.

## Current passing coverage

- `reading-layout`: 12/12, including hidden view ownership, retained drafts, reverse translation anchor, pipeline rectangle stability at 420/820/1200/1440 window widths, portal-body clipping checks, readonly citation controls.
- `literature-workspace-layout` 7/7 and `literature-processing` 26/26 in final pipeline batch. New pipeline tests retain selected stage/pending retry through Escape, preserve returned focus, surface delayed failure on reopen, and assert unchanged primary reading rectangle. Original standalone pipeline retry/failure/hydration behavior also passes.
- `research-monitors`: all 15 cases pass in reader/monitor closure batch. Added readonly history case passes. DOI diagnostic test waits for actual query version 2 before keyboard expansion, avoiding an in-flight save remount.
- `idea-plans`, `artifact-dock`, `argument-outline`, `paper-deep-knowledge`, `reading-view-boundary`: 19/19 in the final combined run.
- `artifact-inspector`: all cases including the new readonly relation draft test passed in corrected-artifacts batch. `idea-outcomes`: all 7 cases passed there using Python 3.14; its required version assertion is unchanged.
- Broad suites passed after their affected failures were corrected: retrieval-workspace, research-huggingface/resources/openreview, scholarly-relations, paper-reader (real PDF worker/selection/lifecycle), wiki-pages, artifact-production, citation-coverage, collaboration, export-publication, figure-consistency, journal-compliance, research-impact, response-matrix and scientific-consistency. See the exact broad commands and logs below.
- Settings targeted search and compact-resize navigation: 2/2. Full integrated settings suite remains with Wave 3 because it changes the native picker to SelectMenu and must update the old native `:open` Escape test.

## Exact checks and logs

All commands were run from `/tmp/roc-ui-wave2`. `node_modules` is shared from root; no pnpm wrapper/install/native rebuild was run by Wave 2.

```sh
node_modules/.bin/tsc --noEmit -p tsconfig.json
node scripts/ui-audit/audit-motion-rules.mjs src/renderer
node_modules/.bin/electron-vite build > /tmp/roc-wave2-build-closure.log 2>&1
node scripts/check-renderer-chunks.mjs
git diff --check
```

All passed after the ResourceStatus followup. Motion: 436 files / 0 violations. Eager renderer JS: 627173 bytes across 36 files. All JS chunks within 500000 bytes; ELK worker hash verified.

```sh
PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/reading-layout.test.mjs > /tmp/roc-wave2-reader-final-green.log 2>&1
# 12/12

PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/reading-layout.test.mjs tests/renderer/research-monitors.test.mjs > /tmp/roc-wave2-reader-monitor-closure.log 2>&1
# Monitor 15/15. One obsolete reader-resource-status.open assertion failed; changed to trigger aria-expanded and all 12 reader cases passed in command above.

PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/literature-workspace-layout.test.mjs tests/renderer/literature-processing.test.mjs tests/renderer/research-monitors.test.mjs > /tmp/roc-wave2-final-pipeline-monitor.log 2>&1
# Literature 33/33. Monitor diagnostic timing failed, then all 15 Monitor cases passed in closure command above.

PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/idea-plans.test.mjs tests/renderer/artifact-dock.test.mjs tests/renderer/argument-outline.test.mjs tests/renderer/paper-deep-knowledge.test.mjs tests/renderer/reading-view-boundary.test.mjs > /tmp/roc-wave2-remaining-readers.log 2>&1
# 19/19

PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/artifact-inspector.test.mjs tests/renderer/idea-plans.test.mjs tests/renderer/idea-outcomes.test.mjs > /tmp/roc-wave2-corrected-artifacts.log 2>&1
# ArtifactInspector and IdeaOutcomes fully pass. IdeaPlans source-title locator failed once; corrected to actual evidence-source region under verification tab and passed in 19/19 run.

PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 --test-name-pattern='settings search retains|compact' tests/renderer/radix-settings-dialog.test.mjs > /tmp/roc-wave2-settings-search.log 2>&1
# 2/2
```

Earlier broad evidence retained (later reruns above supersede resolved failures, no logs were overwritten):

```sh
node --test --test-concurrency=1 tests/renderer/reading-layout.test.mjs tests/renderer/wiki-pages.test.mjs tests/renderer/research-resources.test.mjs tests/renderer/research-huggingface.test.mjs tests/renderer/research-openreview.test.mjs tests/renderer/scholarly-relations.test.mjs tests/renderer/paper-reader.test.mjs > /tmp/roc-wave2-readers-resources.log 2>&1
# 132/135 before source-anchor + two obsolete history/native-details test assertions were fixed.

node --test --test-concurrency=1 tests/renderer/reading-layout.test.mjs tests/renderer/retrieval-workspace.test.mjs tests/renderer/research-huggingface.test.mjs tests/renderer/research-resources.test.mjs tests/renderer/artifact-inspector.test.mjs tests/renderer/artifact-production.test.mjs tests/renderer/citation-coverage.test.mjs tests/renderer/collaboration.test.mjs tests/renderer/export-publication.test.mjs tests/renderer/figure-consistency.test.mjs tests/renderer/idea-plans.test.mjs tests/renderer/idea-outcomes.test.mjs tests/renderer/journal-compliance.test.mjs tests/renderer/research-impact.test.mjs tests/renderer/response-matrix.test.mjs tests/renderer/scientific-consistency.test.mjs > /tmp/roc-wave2-final-regressions.log 2>&1
# 161/170. Resolved: 7 Python PATH hook failures; one legacy approval-copy assertion; one hidden source-title locator. Reader/HF/resource fixes already pass in this log.
```

Additional retained diagnosis evidence: `/tmp/roc-wave2-literature-final.log` (title collapsed at 440px), `/tmp/roc-wave2-literature-visibility.log` (actual heading width=0 ancestor geometry), `/tmp/roc-wave2-focus-rerun.log` (obsolete local settings native select test). Artifact, Monitor and resource screenshots persist under this worktree's `.artifacts/research-optimization/`. Reading-layout's default captures were temporary fixture files, so only its runtime assertions/logs persist; root's integrated capture should pass `ROC_UI_CAPTURE_DIR` for durable final reader screenshots.

## Integration sequence

Root has applied the initial core/tests, core-followup/tests/layout audit, settings-nav-final and tests-final-delta patches. Apply `/tmp/roc-wave2-final-closure.patch` after them. The closure delta is based on `/tmp/roc-wave2-post-final-baseline` (root after prior final delta) and includes only:

- `src/renderer/literature/PaperReader.tsx`
- `src/renderer/literature/ResourceStatus.tsx`
- `tests/renderer/literature-workspace-layout.test.mjs`
- `tests/renderer/literature-processing.test.mjs`
- `tests/renderer/reading-layout.test.mjs`
- `tests/renderer/research-monitors.test.mjs`

Preserve root's Wave 1 reading/RAG scrollbar gutters. No changes after final closure patch. Do not stage this worktree's `progress.md`, symlinked `node_modules`, or copied Wave 1 primitives. Include `tests/renderer/fixtures/choose-option.mjs` in the Wave 2 commit as requested; Wave 3 excludes that base helper from its patch.

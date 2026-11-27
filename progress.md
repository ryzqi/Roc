# Progress Log

## Session: 2026-11-27

### Current Status
- **Phase:** 1 - Requirements & Discovery
- **Started:** 2026-11-27

### Actions Taken
-

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|

### Errors
| Error | Resolution |
|-------|------------|
# Progress

## 2026-11-27

- Restored the user-provided implementation plan and initialized file-based tracking.
- Confirmed existing design system and overlay primitives; no second UI library is needed.
- Wave 1 implementation is next.

- Wave 1: aligned CSS/JS entry/exit durations, retained legacy CSS alias, added controlled SegmentedControl and DisclosurePanel/DisclosureBody, and portal-backed SelectMenu with search, typeahead and IME guard.
- Removed the known reading/RAG open-state track mutations and added stable gutters to existing vertical scroll selectors.
- Added initial focus injection to AnchoredPopover so choice menus reopen on the selected option.
- Started typecheck. Delegated isolated Wave 2–4 worktrees under existing AGENTS complexity guidance; integration remains sequential.

- Wave 1 production build, design audit (299 files), motion audit (432 files), motion contract (7 tests) and shared-control/anchored-popover Electron suites (18 tests) passed. Choice menus passed light/dark 380px clipping checks with `cut=0`; opening a searchable menu now reveals its selected value.
- Initial full layout audit stopped before measuring UI: the baseline research plugin registered batch import capabilities without declaring them. Added the four existing descriptors to the manifest and asserted their presence in the real initialization regression. Reproduced the missing declarations, then passed all 12 research-plugin-lazy tests. Committed prerequisite fix as `60e29c8`.
- One parallel test run encountered a transient `@pdf-lib/upng` resolution failure. The dependency was present on inspection and the same test passed without dependency edits after the build finished.
- Full Wave 1 layout audit passed on the production build using an isolated data root: 2097 control checks, two themes, eight viewports, native 125/200/400 percent zoom and normal/reduced motion, all scenes cut=0. During validation a dark-theme minimum-column model menu crossed the column by 7px; added a real edge-aligned regression and fitted width before translation. The model popover group passed 3/3, build and both static audits passed again. Waves 2–4 remain in isolated worktrees and will be integrated sequentially.

- Wave 2 core and its follow-up are integrated for validation. Hidden readers now release Escape/focus ownership; archived surfaces preserve drafts and hide writes. Translation closing had a one-line source-anchor drift; the fix reuses the original source character until a user scroll. Focused runtime regression is pending.
- Wave 2 layout audit navigation is updated for compact settings pills; the already-committed visible literature-list locator was retained while merging the duplicate patch hunk.
- Wave 2 integrated direct typecheck/build/chunk checks passed (627173 eager JS bytes, 36 files); motion 436 files/0 violations and design 302 files/0 implemented-rule violations. Reviewed actual dark 420px artifact inspector and light 1100px relation-editor screenshots: tab navigation, scrollable evidence and focus ring remain visible. Final focused runtime reruns still pending.
- Reviewed the Wave 2 dark 640px settings screenshot: compact search/pill navigation and fixed save footer remain visible. The wide filtered navigation needed the same fallback Tab stop as compact navigation; the worker has added it and is validating keyboard access.
- Wave 3 preflight finds overlap only in 15 renderer tests, where Wave 2 changed navigation and Wave 3 changed selection controls. Product patch hunks apply; use a three-way integration after the Wave 2 commit and retain both behaviors.

- Wave 2 closure integrated: pipeline uses an anchored surface with its state owned outside the mount boundary. Final reader 12/12, workspace/processing 33/33, monitors 15/15, supplemental reader/artifact 19/19, targeted settings 2/2 passed. Root source/test comparison matched worker except CSS carrying root Wave 1 gutters. Root repeated typecheck/build/chunks/design/motion/diff checks successfully after the final patch. Full evidence in docs/ux-motion/wave2-validation.md; preparing the stage commit and Wave 3 integration.

- Wave 2 committed as 6c096f1. Applied Wave 3 main handoff with three-way merge and followup; seven renderer test conflicts are assigned to the Wave 3 worker. Root integrated typecheck/build/chunks/design/motion pass (634845 eager bytes, 34 files; motion441/design305). Added a focused TechnicalDetails hidden-view regression before fixing its missing ViewActivity cleanup. Wave 3 worker owns the GUI queue and pending permission/source-draft regressions.

- Wave 3 integration conflicts are resolved. AnchoredPopover now releases hidden-view portals centrally; its complete 13-case suite passes. ReviewStudyGroup no longer treats its own dirty draft registration as a write lock; all 13 study tests pass, including remove/undo after edits. Root typecheck and provider-inference/draft-undo/motion-contract unit tests pass after readonly notes and diagnostic-popover fixes.
- Integrated runtime coverage currently passes 110 distinct cases across 11 suites: authoring18, choice6, desktop-action9, desktop-editor11, form4, literature-action23, notebook8, overview3, studies13, anchored13, collaboration2. Shared test helper failures were narrowed to the real control when dialog/listbox or placeholder radio shares its label; readonly cancel assertions were updated to absence. Reading-note guards and remaining business suites are rerunning serially. These counts do not attest the unfinished full renderer gate.
- Final terminology inspection found OpenReview entry summary IDs and expanded source hash outside technical details; the assigned worker is correcting this specific omission. ExecutionTree already lives inside the closed execution/diagnostics disclosure and remains there, preserving its asynchronous export state.
- Wave 4 frozen-patch preflight found three conflicts (CollaborationExternal, AcademicRadarPanel, literature-workspace-layout test); the other 41 files apply. Integration notes and a fresh-output raw-trace diagnostic command are prepared at /tmp/roc-wave4-integration-notes.md. No Wave 4 patch or benchmark has been run on root yet.
- Wave 3 label regression reproduced a shared-control bug: an enclosing native label forwarded its click to the first radio button and changed the selected value. ChoiceField now cancels that forwarding and focuses the selected enabled choice, without intercepting real option/link/input clicks. The complete seven-case choice/undo group is queued to verify the fix. Before-fix evidence: /tmp/roc-wave3-label-before.tap.
- Business queue: 120/133 passed; failures were triaged rather than marked passing. Response-matrix edit gating now also respects report.canEdit; technical-detail menu buttons must not be mistaken for wide choice fields in geometry tests. A test-only uncancelled timeout queried a disposed export fixture database; cleanup is being fixed. The full unit/build/renderer gate starts after these focused corrections.
- Wave 3 focused corrections passed: choice/undo 7/7 (including fail-before label regression), all three exact geometry audits, and export cancellation without the disposed-database timeout. Final pnpm build passes at 634895 eager JS bytes / 33 files; design305 and motion441 have zero implemented-rule violations. Full unit gate is now running with Python 3.14 on PATH; the full 111-file renderer run follows serially.

- Full unit gate completed: 3129 tests, 3121 passed, seven failed, one skipped. Failures are isolated to document-import-batch timing (four cases), Ovis structural replay fixture, review-tool allowlist and scientific-evidence fixture. Those unchanged tests are being diagnosed without weakening production validation. A final source audit is moving remaining actor/run/result metadata into existing technical detail surfaces while preserving scientific identifiers and business context.
- The four baseline unit fixtures now retain deterministic parser concurrency, current supported Ovis identity, the actual read-only review tool allowlist and a complete scientific-evidence query budget. Focused verification passes; the complete unit gate still needs rerunning after the GUI queue finishes.
- The full serial renderer gate is running through the review suites. Initial failures include outdated native-select/details/readonly assertions and a missing native canvas external in the protocol test bundle; corrected files will be rerun in full. No complete-renderer pass is claimed.
- Independent Wave 3 review found two concrete issues: a removed quality-domain section detaches Undo from the fieldset lock, and referenced evidence rows lost their visible title/locator. Added a held-save regression for the former, awaiting fail-before evidence; restored title/locator for the latter while keeping IDs/hashes in details. Task fact history keeps savedBy IDs inside its existing details body.
- To preserve the planned stage boundary, the five remaining native selects and nine business loading icons are being extracted from the frozen Wave 4 patch into a minimal Wave 3 controls patch. Existing shared components are sufficient; copy/selection/count/scroll effects remain in Wave 4. The extraction leaves root and both frozen patches unchanged until reviewed integration.

- Independent Wave 4 static review completed at /tmp/roc-wave4-review.md. Both frozen patch SHA256 values match the handoff. Confirmed two P2 feedback issue groups: batch registration falsely announces completed import, and copy success is reused across bulk citation actions/PDF selection contents. Parent accepted integration fixes. Undo ownership, reduced-motion primitives and final streaming text were reviewed without another confirmed defect; dynamic preference/focus/RAF boundary checks and the 5000/5000 performance gate remain unverified. No GUI/tests/source changes were made by the reviewer, and no implementation phase is marked complete.

- Wave 3 final-controls patch integrated after all ten baseline and final SHA checks: no business native selects remain, and spinning indicators now live in shared components. Two verification script locators now exercise the current-paper menu. Full root typecheck and script syntax checks pass. The detached quality-domain Undo regression failed as expected before the pending/draft lock was passed explicitly; its full-suite green check remains queued.

- Full renderer first pass finished: 1204 tests, 1168 passed, 36 failed, none skipped (2415 s). Failed/affected full files are rerunning with immediate TAP diagnostics. Root fixed protocol refresh showing the retained draft as historical authority: historical body is default, an explicit read-only toggle still exposes retained draft content. Scholarly capture/retry entrances now obey archive and project-association permissions as well as project writability.
- Inspected the freshly failed 650px OpenReview source screenshot: the auto-width first grid column squeezes the target field out of the inspector and creates a horizontal scrollbar. The two top-labeled fields now use one shrinkable column. The existing strict width/clip suite will rerun on the fix.

- Continued full-file renderer reruns: controls 100/108 and receipts 133/135. OpenReview geometry, resource focus, retained protocol draft, scholarly archive/unlink permissions, title screening, and Zenodo checks now pass. Remaining failures are tracked individually; no aggregate all-green claim yet.
- Protocol test bundling exposed a baseline fixture mismatch: production PDF asset resolution uses import.meta.url, while the fixture emitted CommonJS. The fixture now uses ESM with external packages, matching the main-process module contract; syntax check passes and its full Electron run is queued.
- Complete unit gate rerun started at .runtime/ui-wave3-unit-final-rerun.log with the project Python on PATH. GUI verification is paused during this run to avoid interference with animation and focus measurements.

- Wave 3 native lifecycle probe captured a real scroll-ownership failure (7 cases, 6 passed, 1 failed): after the same failed receipt changes, a native wheel return to history is overridden by Virtuoso's pending LAST retry. The trace records native wheel followed by remeasurement and scrollTo back to 16104px; evidence is in .runtime/ui-wave3-lifecycle-scroll-probe.{log,json}. Product correction is in progress.
- Added persistent wheel/Home regressions covering history retention, explicit return to latest and resumed live-output following. Disclosure-only checks now await observable scrollTop/scrollHeight stability before programmatic navigation. The latest build is ready; 14 other affected full files are running serially in .runtime/ui-wave3-rerun-final-files.log, with the full lifecycle file reserved for the product correction. No phase is marked complete.

- Wave 3 closure: all 33 failed/affected renderer files now pass full-file reruns; lifecycle 110/110 includes real wheel/Home, natural and explicit return-to-latest, and eight successive half-pixel scroll positions without a feedback loop. The last Ovis unit fixture passed all 6 cases after aligning the read budget with its existing 32000-token query plan. Original full-run failures remain recorded separately.
- Final Wave 3 build/chunk gate and design/motion audits pass again (634780 eager bytes/33 files; design305, motion441). The 17 Undo/2 Confirm targets are present and no business native select or loading spinner remains. Preparing the stage commit; frozen Wave 4 patches remain unapplied.

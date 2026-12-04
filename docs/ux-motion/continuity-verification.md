# Continuity motion verification

All commands below run from the repository root. Changes preserve the existing renderer,
routes, dependencies, data, fonts and final layout. Each numbered part is committed separately.

## 1. Selection and tab content

Shared selection reuses one decorative element per container and ID. Content handoffs use the
stable local region's native View Transition. Retained editors, loading readiness, request
identity and draft guards remain owned by their original components.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First and last frames match static geometry | Native selection test measures every endpoint and stable control hit rectangle; content test verifies the inspector rectangle is unchanged. |
| Short/long text, first/last selection | Native selection fixture exercises short and long labels, Home/End, underline and vertical rail endpoints. Missing images and empty lists do not occur in the indicator itself; content loading/error states are covered separately. |
| Repeated clicks and mid-animation reversal | Native tests preserve the same span, sample interrupted geometry, retain early outgoing snapshots and inherit late opacity/transform. |
| Scroll, minimum window and split resize | Native tests resize to 880 × 640, change split width and perform actual scrolling; active geometry settles without resize animation. |
| Appearance and pixels | Real macOS Electron, DPR 2; light, dark and minimum-window component captures inspected. |
| Reduced motion and keyboard | 280/224ms selection, 300/240ms content; live reduced preference removes transforms and subsequent transitions use 150ms opacity. Arrow/Home/End focus and inactive content isolation are asserted. |
| Accessibility | Existing roles, accessible names, inert/hidden states and focus ownership remain covered by renderer tests. VoiceOver audio has not been manually verified. |
| Drag cancellation | Not applicable to selection/content handoffs; divider behavior remains in the workspace verification scope. |

Checks completed: `pnpm typecheck`, `pnpm build`, `pnpm audit:motion` (490 files, zero violations),
`pnpm audit:design` (zero errors; existing advisory rules also flag intentional FLIP rectangle reads),
`node --test tests/unit/motion-contract.test.mjs` (7/7),
`node --test tests/renderer/selection-continuity.test.mjs` (6/6),
`node --test tests/renderer/feedback-motion-lifecycle.test.mjs` (12/12),
`node --test --test-concurrency=1 tests/renderer/literature-import-state.test.mjs tests/renderer/radar-browser-network.test.mjs` (19/19).

`node --test --test-concurrency=1 tests/renderer/content-handoff.test.mjs tests/renderer/settings-dialog.test.mjs tests/renderer/management-draft-guards.test.mjs`
passes 68/68 (11 + 30 + 27). Related Artifact (41), citation (11), figure (7), journal (9)
and scientific consistency (8) cases pass. `surface-motion.test.mjs` passes 15/15.

Wide, desktop and both drawer-breakpoint sizes passed before final fixes. A minimum-window Settings input edge failed because reusing a
scrolled native container retained an invisible scrollbar hit region; an A/B with the previous
keyed scroll root isolated the cause. The final implementation keeps that keyed root inside a
stable capture slot, preserving original control geometry. The same real-window Settings
path now passes 71 five-point hit checks across 13 categories. The complete minimum-window
light/dark rerun initially passed 287 control checks and 103 captures before the native-zoom
stage timed out. Running native zoom before CDP viewport emulation and polling native size,
zoom factor and renderer dimensions together resolves the harness failure without changing
geometry tolerances. `ROC_UI_AUDIT_VIEWPORTS=native-minimum ROC_UI_AUDIT_DIR=.artifacts/continuity-item-2-layout pnpm audit:layout`
now passes all 306 control checks and 115 captures, including actual 125%, 200% and 400%
native zoom in both appearances. This run uses the completed item 1 build.
The dedicated Settings suite also passes its actual 400% native-zoom case. Final minimum-window
Settings/light and Radar/dark captures were inspected without static geometry changes.

`node --test --test-concurrency=1 tests/renderer/literature-action-guards.test.mjs` passes 25/25,
including same-source resets and expanded Radar control geometry.
`ROC_UI_PHASE=transitions node scripts/verify-ui-ux.mjs` passes all 11 real-shell checks, including
editor draft/caret and terminal retention, reduced-motion navigation without blank frames,
project identity changes and failed-save/discard guards.

Radar keeps its control-area limit relative to the full workspace, including after adding the
stable capture region; reselecting the current source still resets details, errors and selection.
VoiceOver audio and manual IME entry remain unverified.

## 2. Anchored menus and selectors

`AnchoredPopover` measures its real trigger or selection coordinate and transforms the same
opaque frame between that source and the existing panel rectangle. Content retains its
layout, scroll container and hit area. Visible options enter after halfway at 25ms intervals;
one highlight follows pointer or physical focus. Search results, Wiki source details and
inline manual drafts retain their committed presentation throughout closing.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First and last frames, opaque surface, same identity | Native anchored tests measure source/destination rectangles, current-frame reversal, corrected corner radii, stable hit targets and unchanged text size. |
| Long/short text, empty and first/last options | SelectMenu and context menus cover empty results and disabled choices; anchored fixture covers 60 long options, direct flex children and constrained scrolling. |
| Repeated actions and closing halfway | Five surface reversals, synchronous close/reopen, retained highlight, new-request identity and draft isolation are asserted. Focus follows the current opening after the prior restore completes. |
| Window and pane changes | Resize, scroll and collision positioning settle immediately; minimum and narrow-window shadow gutters and dialog-local bounds are checked. |
| Timing and reduced motion | Source expansion uses 280ms, keyboard 224ms, 25ms item spacing; live reduced motion removes geometry and retains 150ms opacity. |
| Keyboard and accessibility | Escape stack, Tab ordering, roving focus, nested synthetic IME events, disabled options and immediate inert/aria-hidden isolation are covered. VoiceOver audio and manual IME entry remain unverified. |
| Static pixels and drag cancellation | Light/dark DPR 2 captures cover menus, focused controls and editor popovers. These controls have no drag gesture; existing divider cancellation is checked in desktop interactions. |

`ROC_POPOVER_CAPTURE=.artifacts/continuity-item-2-popover node --test tests/renderer/anchored-popover.test.mjs`
passes 23/23. `pnpm build` (including typecheck and renderer chunk limits), `pnpm audit:motion`
(492 files, zero violations), `pnpm audit:design` (zero errors, 46 advisories) and
`node --test tests/unit/motion-contract.test.mjs` (7/7) pass.

`node --test --test-concurrency=1 tests/renderer/popover-close-lifetime.test.mjs` passes 3/3;
`ROC_UI_CAPTURE_DIR=.artifacts/continuity-item-2-inline node --test --test-concurrency=1 tests/renderer/inline-command-bar.test.mjs`
passes 6/6; `node --test --test-concurrency=1 --test-name-pattern='selected LaTeX|polish ' tests/renderer/authoring-tools-layout.test.mjs`
passes 4/4 against the final core. Closing now retains the last rendered position and constraints
when selection changes the trigger width or a source request resolves beside a pending position.
The regressions assert the complete exit remains active and reopening reads a new source visit.
Three native 880 × 640, DPR 2 inline-editor captures have zero clipping findings; toolbar,
manual draft and dark/reduced preview pixels were inspected.

`node --test --test-concurrency=1 tests/renderer/choice-controls.test.mjs tests/renderer/context-menu.test.mjs tests/renderer/surface-motion.test.mjs`
passes 29/29 in the integrated run. `node --test --test-concurrency=1 tests/renderer/desktop-interactions.test.mjs tests/renderer/project-session-layout.test.mjs`
passes 49/49 after aligning two old 100ms expectations to the accepted 150ms reduced-motion
contract; all geometry and interaction assertions remain in place.
`ROC_UI_PHASE=layout node scripts/verify-ui-ux.mjs` passes all 11 real-shell checks, including
pane presets, draft retention, save/discard and project-leave guards. Final context-menu
dark pixels were inspected at DPR 2; `git diff --check` passes. VoiceOver audio and manual
IME entry are still not covered by this automated evidence.

## 3. Status pill and execution timeline

The real status pill anchors the same opaque timeline frame. Diagnostics keep their original
mounting lifetime, scroll and expansion state. Manual opening focuses the first control;
automatic failure disclosure preserves the unsent composer draft and its focus. Logical
closing immediately isolates the panel, retains its pixels through exit and restores focus
only when focus still belongs to the panel.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frames and static geometry | Native tests measure the real pill and panel, stable hit targets, unchanged text size and the same frame through reversal. |
| Text, empty, first/last and scroll | Long records, empty and asynchronously populated diagnostics, retained input/disclosure state and a scrolled panel are exercised. No image or draggable card exists in this surface. |
| Repeated input and interruption | Close/reopen resumes from the current frame; cancelled exits cannot hide a reopened panel. Composing Escape is ignored; deliberate Escape closes and Enter reopens. |
| Window and split layout | 320/400px assistant columns in a shown 880 × 640 Electron window; resize settles immediately. All four light/dark captures report cut=0. |
| Reduced motion and keyboard | Pointer 280ms, keyboard 224ms; live reduced preference removes transforms and uses 150ms opacity, including exit. Tab remains nonmodal and outside focus dismisses. |
| Accessibility and visual inspection | Existing region/label/expanded semantics remain; closed content is inert/aria-hidden. DPR 2 light/dark pixels inspected. VoiceOver audio and manual IME entry remain unverified. |

`pnpm typecheck`, `pnpm build`, `pnpm audit:motion` (492 files, zero violations) and
`git diff --check` pass. `node --test --test-concurrency=1 tests/renderer/execution-timeline-motion.test.mjs tests/renderer/assistant-panel-guards.test.mjs tests/renderer/assistant-activity-layout.test.mjs`
passes 30/30. Captures are written to `.artifacts/continuity-item-3-timeline/`.

## 4. Workspace panes, reader drawers and dialogs

Workspace, reader and modal surfaces retain their real controls while one opaque frame grows
from the opener (or the existing pane edge when no opener exists). Closing isolates input
immediately and retains drafts through the return motion. Inline canvas changes use a local
Element View Transition; accepted navigation settles pending pane changes before leaving.
Responsive changes and divider resizing settle immediately.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| Source/destination and interruption | Workspace frame tests measure source, target and reversal rectangles; the canvas test measures its local transform and scale during reversal. Stable trigger hit areas and opaque backgrounds are asserted. These rectangle checks do not establish pixel identity for text rewrapping inside a resized canvas. |
| Text, empty content and scrolling | Settings covers long forms, empty choices, scrolled lists and nested dialogs; reading covers long notes and metadata. Original editor instances and drafts survive closing/reopening and breakpoint changes. No new image or card drag interaction exists here. |
| Repeated input and cancellation | Five rapid surface reversals, closing during delayed frames, pending pane then project/history navigation, and unmount before capture are covered. Divider cancellation, scope changes and pending saves retain their original behavior. |
| Window and split layouts | Real shown Electron workspace fixtures exercise 880 × 640, drawer/balanced/wide modes and narrow zoom widths; native Settings checks include 400% zoom. Light/dark workspace captures inspected; existing clipping assertions pass. |
| Reduced motion and keyboard | Drawer 300ms and modal 360ms; keyboard durations are shorter. Live reduced preference removes transforms and uses 150ms opacity. Escape, initial focus, nested guards and opener restoration pass. |
| Static visuals and accessibility | Frame/content separation preserves final pane sizes and real inputs. Artifact focus and hidden reader focus regressions pass. VoiceOver audio, manual IME and a manual titlebar drag/double-click inspection are not established by these automated checks. |

From the repository root, `pnpm build`, `pnpm audit:motion` (494 files, zero violations),
`git diff --check`, and
`node --test tests/unit/motion-contract.test.mjs tests/unit/renderer-routes.test.mjs tests/unit/renderer-navigation-guard.test.mjs`
pass (27/27). The sequential native run of workspace-frame, artifact-dock, surface-motion,
settings-dialog, reading-layout, anchored-popover and execution-timeline-motion passed 99/100;
its one new failure exposed the resize baseline bug. After fixing it,
`ROC_UI_AUDIT_DIR=.artifacts/continuity-item-4-workspace node --test --test-concurrency=1 tests/renderer/workspace-frame.test.mjs`
passes 9/9. `node --test --test-concurrency=1 tests/renderer/desktop-interactions.test.mjs tests/renderer/artifact-dock.test.mjs`
passes 43/43, and `node --test tests/renderer/workspace-route-motion.test.mjs` passes 2/2.
`ROC_UI_PHASE=layout node scripts/verify-ui-ux.mjs` passes all 11 actual-shell checks with
isolated data. The fixture's native application and temporary data directories are closed
and removed by teardown.

## 5. Library row, inspector and reader

The clicked paper title and opaque inspector frame share their identity with the next
state. Complete visible words retain their glyph runs and use uniform font scaling;
wrapped titles separate line baselines before joining the original row. Metadata and
status content fade out by 30%; destination and retained source content enter after 50%.
The row's real button remains available throughout native double-click sequences.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frames and title continuity | Native tests measure source/destination and interrupted rectangles. Paused 0/35/55/100% light/dark DPR 2 captures were inspected; adjacent words do not collide at any sampled 10% interval on return. Rectangle checks do not prove exact glyph raster identity across font weights. |
| Long/short text, missing image, list boundaries | Long wrapped titles, ordinary short titles, metadata-only records, first/last keyboard navigation, empty libraries and a scrolled 1,000-paper virtual list are covered. Visible rows remain 64px. |
| Rapid input and halfway return | Native delayed double-click opens the reader; interrupted return resumes from the current frame. The original reader and edits survive browsing and detail selection. No card drag interaction exists in this surface. |
| Window, split layout and static appearance | Inspector dock/overlay dimensions and responsive changes pass; resizing settles immediately. Asynchronous processing receipts reserve the real stage layout while loading. Switching 20 papers under 4× CPU throttling yields CLS 0. This does not establish compositor FPS. |
| Reduced motion and keyboard | Reduced motion uses 150ms opacity without geometry; normal title/frame travel uses 360ms, shortened for keyboard input. Initial focus, row navigation, Escape, retained reader focus and opener restoration pass. |
| Accessibility and remaining manual checks | Existing names, selection and status announcements remain; the loading stage layout is inert and hidden from accessibility. VoiceOver audio, real IME entry and manual titlebar drag/double-click are not verified by these tests. |

From the repository root, `pnpm build`, `pnpm audit:motion` (496 files, zero violations),
`node --test tests/unit/motion-contract.test.mjs` (7/7), and `git diff --check` pass.
`ROC_LITERATURE_CAPTURE=.artifacts/continuity-item-5-ready node --test --test-concurrency=1 tests/renderer/literature-zero-reflow.test.mjs tests/renderer/library-state-motion.test.mjs`
passes 26/26. After fixing the wrapped-title collision,
`ROC_LITERATURE_CAPTURE=.artifacts/continuity-item-5-wrap node --test --test-concurrency=1 --test-name-pattern='paper title|wrapped title|capture shared|native delayed' tests/renderer/literature-zero-reflow.test.mjs`
passes 4/4. The earlier six-suite native regression passed 64/65; its sole receipt-loading
layout-shift failure is covered by the passing 4× CPU run above. The other suites were
`literature-list-layout`, `literature-retention`, `literature-workspace-layout` and
`reading-note-guards`. Fixtures close their native windows and remove isolated data.

## 6. Project entry, return and canvas navigation

Project navigation connects the clicked title instance to the overview or existing titlebar
name after the route guard and target module are ready. The retained portal preserves its
filter, scroll and return focus. Canvas navigation uses a local content handoff with direction
from the selected destination; editor identity and lazy-load recovery remain intact.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frames and identity | Real Electron fixtures measure the actual clicked duplicate, reverse path and focus. Light/dark DPR 2 captures at 0/35/55/100% cover outgoing portal content and long wrapped headings; title glyph raster identity across weights is not asserted. |
| Text, empty data and scrolling | Long/short headings, duplicate recent/main entries, retained filtering and scrolling, module loading and failed/empty view states are covered. No image or card drag is introduced. |
| Repeated actions and interruption | Latest accepted navigation wins; stale guarded callbacks, same-route cancellation, pending pane capture followed by navigation and unmount cleanup are covered. |
| Window and split layout | Shown 880 × 640 fixtures and wider DPR 2 captures cover resizing without motion. Full application-shell checks retain live editors/terminal and project isolation. |
| Reduced motion and keyboard | 150ms opacity-only preference, shortened keyboard transition, focus at the heading and return to the original row are asserted. |
| Static appearance and accessibility | Portal Activity removes inactive main IDs and rails. Existing semantic names and guards remain. Full-shell error capture was taken during a modal transition, so it is not static-pixel evidence. VoiceOver audio, real IME and manual titlebar dragging/double-click remain unverified. |

From the repository root, `pnpm build`, `pnpm audit:motion` (497 files, zero violations),
`git diff --check`, and
`node --test tests/unit/motion-contract.test.mjs tests/unit/renderer-routes.test.mjs tests/unit/renderer-navigation-guard.test.mjs`
pass (27/27). The initial project/canvas/route run passed 18/19; its pane completion-order
regression was fixed without changing the assertion, and
`node --test tests/renderer/workspace-route-motion.test.mjs` passes 2/2.
`ROC_UI_PHASE=transitions ROC_CLIP_AUDIT=.agents/skills/desktop-agent-ui/scripts/clip-audit.js node scripts/verify-ui-ux.mjs`
passes all 11 real-shell checks against isolated data; report is
`.artifacts/ui-ux/transitions/report.json`. Fixtures close windows and remove isolated data.
Final `node --test --test-concurrency=1 tests/renderer/project-navigation-motion.test.mjs tests/renderer/canvas-view-loading.test.mjs tests/renderer/workspace-route-motion.test.mjs`
passes 18 tests, with the optional capture test skipped (its earlier capture-enabled run passed).

## 7. Project, literature, file, session and management lists

`ListMotion` preserves visible row identities during filtering, insertion, removal,
pinning and layout changes. Element View Transitions capture noninteractive paint,
icons and words; the original buttons, labels and menus keep native hit testing.
The superseded pin-only and library ghost-row implementations are removed.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frames and handoff | Native endpoint geometry, interrupted reversal and wrapped-word overlap checks pass. DPR 2 light/dark captures were inspected; resized frames compensate radius and border scale. These checks do not establish exact glyph raster equality. |
| Text, boundaries and empty state | Long/short titles, missing metadata/images, first/last rows, empty filtering, populated project/session/management lists and scrolled virtual file/library lists are covered. Only visible parts are captured, capped at 80 rows. |
| Rapid input and interruption | Native trusted click, double-click and context-menu events reach the original controls during capture. New changes start from sampled current geometry. Scroll, resize, scope and live preference changes cancel capture. No draggable-card interaction exists in these lists. |
| Grid and split layout | Cross-row moves leave/reenter at row edges; title baselines separate during wrapping. Minimum/wider windows, file virtualization and narrow management layouts pass. Resize/breakpoint changes do not start motion. |
| Reduced motion, focus and keyboard | Reduced motion uses 150ms opacity only. Existing list navigation, active descendant, action disclosures, pending drafts and focus restoration pass. |
| Static appearance and accessibility | Existing labels, selected states, list content and final layout remain. Decorative capture spans are aria-hidden. Manual VoiceOver audio, real IME and titlebar dragging/double-click remain unverified. |

From the repository root: `pnpm build`, `pnpm audit:motion` (498 files, zero violations),
`node --test tests/unit/motion-contract.test.mjs` (7/7), and `git diff --check` pass.
The broader native regression passed 107/107 across `list-continuity`, `library-state-motion`,
`project-session-layout`, `file-tree-delete`, `file-tree-virtualization`, `task-center`,
`research-tasks`, `management-draft-guards` and `literature-list-layout`.
After transform-origin, word wrapping and action-label fixes,
`ROC_LIST_CAPTURE=.artifacts/continuity-item-7-list node --test --test-concurrency=1 tests/renderer/list-continuity.test.mjs tests/renderer/project-session-layout.test.mjs tests/renderer/management-draft-guards.test.mjs`
passed 44/44. After radius compensation the list/management subset passed 33/33.
The real full-shell transition check passed 11/11 using
`ROC_UI_PHASE=transitions ROC_CLIP_AUDIT=.agents/skills/desktop-agent-ui/scripts/clip-audit.js node scripts/verify-ui-ux.mjs`.
All fixtures use disposable isolated data and close their native windows.

## 8. Command search and result continuity

Search uses the existing titlebar search control as its explicit visual origin,
including keyboard entry. The opaque frame opens in 280ms (224ms for keyboard),
with destination content after halfway; result membership uses shared visible IDs.
Independent inspectors retain their own anchored exit while the library owns its
shared navigation. A manual pane toggle within the same layout is not suppressed
by a viewport resize whose event has not yet been delivered.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frame and reversal | Native source/target rectangles and interrupted reopening pass. Light/dark DPR 2 captures at 0/50/100% were inspected; no translucent underlying text or clipped final text. |
| Content and boundaries | Long/short result labels, reordered first/last entries, loading/unavailable/empty groups, clearing query and stable IDs are covered. Search has no images or drag interaction. |
| Repeated input and focus | Trusted clicks remain live. Active descendant points to a real presented option; Enter activates that same announced option while new results await capture. Escape restores the search button. |
| Window and split layout | Native 880 × 640 opening, wider native resize settlement and workspace drawer/inline geometry regressions pass. Same-mode resizing preserves the next manual opening. |
| Reduced motion and keyboard | 150ms opacity-only opening, live preference, query focus, arrow navigation and IME guards are covered by native renderer regressions. |
| Static appearance and accessibility | Final layout/content/semantics remain. VoiceOver audio, real IME candidates, manual trackpad and titlebar dragging/double-click remain unverified. |

From the repository root, `pnpm build`, `pnpm typecheck`, `pnpm audit:motion`
(498 files, zero violations), `node --test tests/unit/motion-contract.test.mjs`
(7/7), and `git diff --check` pass.
`ROC_SEARCH_CAPTURE=.artifacts/continuity-item-8-search node --test --test-concurrency=1 tests/renderer/search-continuity.test.mjs tests/renderer/surface-motion.test.mjs tests/renderer/workspace-frame.test.mjs tests/renderer/literature-workspace-layout.test.mjs`
passed 35/35 before the additional pending-result Enter regression.
`ROC_SEARCH_CAPTURE=.artifacts/continuity-item-8-search node --test --test-concurrency=1 tests/renderer/search-continuity.test.mjs tests/renderer/desktop-interactions.test.mjs`
passes 43/43, including immediate Enter after typing from an empty query and Enter
while a previous result is still presented. Native fixtures close their windows
and remove disposable isolated data.

## 9. Composer attachments

Attachment insertion/removal uses the shared scoped `ListMotion` presentation boundary.
Stable image, name and frame identities move while real remove buttons keep native hit testing.
Draft updates and file I/O remain immediate; deleting the focused control returns focus to the
composer only while the original scope still owns focus. Superseded whole-chip capture is removed.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frame and static layout | Native tests compare chip start rectangles and current-frame reversal; containment and the previous block layout produce identical chip, textarea and action rectangles. |
| Text, images, endpoints and empty state | Long truncated/short filenames, missing preview, first/last removal, empty-to-populated insertion and scrolled strips are covered. |
| Rapid input and cancellation | Trusted native remove clicks during motion, scope replacement, stale image reads, retained draft and external focus pass. Scrolling and container resizing settle immediately. File-drop cancellation retains the existing drag-depth behavior; there is no draggable reorder gesture. |
| Timing, reduced motion and keyboard | Shared 280ms local movement, shorter keyboard duration; empty insertion after a pending file read uses 150ms opacity only. Live preference cancels existing geometry. Focused deletion returns to the textarea. |
| Appearance and accessibility | Real shown 880 × 640 Electron window at DPR 2; light/dark endpoints and midpoint inspected. Existing accessible names and input semantics remain. VoiceOver audio, physical trackpad and real IME entry remain manual gaps. |

From the repository root, `pnpm build`, `pnpm audit:motion` (498 files, zero violations),
`node --test tests/unit/motion-contract.test.mjs` (7/7), and `git diff --check` pass.
`node --test --test-concurrency=1 tests/renderer/attachment-continuity.test.mjs tests/renderer/desktop-interactions.test.mjs`
passed 41 tests with the optional screenshot case skipped.
`ROC_ATTACHMENT_CAPTURE=.artifacts/continuity-item-9-attachments node --test --test-concurrency=1 tests/renderer/attachment-continuity.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/library-state-motion.test.mjs tests/renderer/search-continuity.test.mjs`
passes 22 tests, including the added static-layout/resize check and attachment captures;
two unrelated optional capture cases are skipped. Fixtures close windows and remove isolated data.

## 10. Disclosures, tool history and feedback flow

`FlowMotion` captures visible siblings around a single final layout commit. `DetailsMotion`
retains the real native details/summary, refs, lazy onToggle behavior and external reading
restoration. All existing renderer disclosures use this shared boundary or ActivityBlockShell.
Persistent field/error boundaries cover insertion and removal. The former grid-height animation
and immediate-height exception are removed; virtualizer heights settle once.

Native leaf controls share their old pixels while the real unnamed controls retain native hit
areas at the committed rectangle. Editing immediately releases the snapshot. Text, icons and
frames use stable identities; overlapping captures take over at their current frame and separate
panes continue independently. No duplicate controls or synthetic event forwarding are introduced.

| Acceptance criterion | Evidence / scope |
| --- | --- |
| First/last frame and handoff | Real source/final rectangles, constant committed layout heights, sibling geometry and current-frame reversal pass. DPR 2 light/dark frames at 0/50/65/75/100% were inspected; native controls and summaries have one visible paint with no overlapping text. |
| Content and boundaries | Long/short text, first/last/empty feedback, retained drafts, scroll settlement, restored native disclosures and a 500-row history are covered. Capture is bounded to visible descendants. These disclosures contain no image expansion or card drag gesture. |
| Rapid input | Repeated toggles, simultaneous details/disclosure and field validation, same-parent feedback takeover, trusted retry clicks and native text editing pass. Existing async error/undo ownership guards remain. |
| Window, panes and appearance | Shown 880 × 640 Electron fixture, light/dark DPR 2, static resizing and broader monitor/settings/assistant layouts pass. Native layout changes once without width/height/grid interpolation. |
| Reduced motion, focus and accessibility | 150ms opacity-only flow, live preference changes, keyboard summary activation, focus return, field draft retention and unchanged live-region semantics pass. |
| Static visuals and manual limits | Final content, wrapper geometry and native semantics are retained. VoiceOver audio, physical trackpad/titlebar drag/double-click and real IME candidate entry remain unverified. |

Commands ran from the repository root:

- `pnpm build` passes, including renderer chunk limits.
- `pnpm audit:motion` passes (500 files, zero violations/input failures).
- `node --test tests/unit/motion-contract.test.mjs` passes 7/7; `git diff --check` passes.
- `node --test --test-concurrency=1 tests/renderer/flow-continuity.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/settings-dialog.test.mjs` passes 43 tests with one optional screenshot skipped, including all 30 settings cases.
- `ROC_FLOW_CAPTURE=.artifacts/continuity-item-10-flow node --test --test-concurrency=1 tests/renderer/flow-continuity.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/assistant-activity-layout.test.mjs tests/renderer/choice-controls.test.mjs tests/renderer/feedback-motion-lifecycle.test.mjs tests/renderer/research-monitors.test.mjs tests/renderer/library-state-motion.test.mjs tests/renderer/attachment-continuity.test.mjs tests/renderer/search-continuity.test.mjs` passes 73 tests, zero failures and three unrelated optional captures skipped.

The settings fixture now builds through the existing Vite helper so its real PDF worker/font
imports resolve consistently with the application. Native fixtures remove their isolated data
and close their windows.

## Final contract enforcement and verification

| Part | Commit |
| --- | --- |
| Selection and tab content | `25add01` |
| Anchored menus and selectors | `c2b8bb5` |
| Status pill and timeline | `2834aa5` |
| Workspace panes and modals | `ce83165` |
| Literature inspector and reader | `ae19eb6` |
| Project and canvas navigation | `0a91b2f` |
| Lists, filtering and rearrangement | `ef9ca1d` |
| Command search | `877667f` |
| Composer attachments | `a4aff4c` |
| Disclosures and feedback flow | `54c0b87` |
| Capture ownership, pending input and native regression fixes | `4e6f4d9` |

The accepted rules now live in `AGENTS.md`, `docs/design-system.md` and
`docs/ux-motion/motion-contract.md`. The motion audit parses CSS using the existing Vite
PostCSS dependency as well as static JSX classes. It rejects layout-property transitions
and keyframes, explicit/implicit `transition: all`, local numeric timing and filter/shadow
animation. The existing macOS PR workflow runs the audit, renderer regressions and
audit/shared-timing contract tests. Runtime geometry, interruption and input still require
native evidence; this static check does not resolve dynamic classes or animation targets.

The complete renderer run exposed presentation-commit timing that smaller motion fixtures
did not cover. The regression fixes preserve disclosure intent when an inspector hides before
capture, wait for actual list presentation before restoring Undo focus, and commit requested
controls before native Tab/editing proceeds. Import metadata toggles evaluate against the
current draft instead of retained callbacks. Deterministic tests cover a same-task hide and
Tab while capture is deliberately held; the 1,000-row Undo tests retain their original focus
and cancellation assertions.

Static clipping fixtures now inspect the actual opaque shadow frame after its transition and
closed picker presence finish. Native disclosure checks await the committed `open` attribute;
all geometry, clipping, focus and exact 150ms reduced-exit assertions remain enforced. Fixtures
with newly reachable PDF/font assets use the existing Vite builder, matching application asset
resolution. No product data or default profile is used for these checks.

### Chromium capture ordering

The first full renderer rerun completed with 1,355 passes, one failure and six optional
skips. The sole failure was `small pin reversals retain visual position, project focus,
disclosures and scroll`: Chromium aborted the scoped transition with
`Prepaint layout check failed`. Repeating 30 interrupted pin reversals reproduced it while
the connected capture root and its 1100 × 522 rectangle remained unchanged.

Chromium 156.0.8078.109 enables `ViewTransitionDOMCallbackAfterCommit`, which can run the DOM
update before capture resolution has released old element references. A removed pin icon
or paint span can then fail the old element's prepaint check. The installed
[style tracker](https://github.com/chromium/chromium/blob/156.0.8078.109/third_party/blink/renderer/core/view_transition/view_transition_style_tracker.cc)
only checks `!element_data->target_element`; upstream
[main, inspected 2026-12-04](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/view_transition/view_transition_style_tracker.cc)
also checks `state_ == State::kOldSnapshotFrozen` in `RunPostPrePaintStepsForElement`.

`src/main/chromium-runtime-flags.ts` now selects capture-before-update at application startup
by disabling that early-callback feature. Native View Transitions remain enabled. There is
one runtime configuration, with no version branch or alternative renderer animation path.
The unreliable two-frame renderer delay is removed. Native component fixtures import the
same feature set through `tests/renderer/fixtures/electron.mjs`. Revisit the switch when
upgrading Electron, using the repeated real pin-removal regression to verify capture order.

The differential run passed ten consecutive native tests with 30 additional reversals each.
After removing diagnostic probes and the frame delay, the project/list/disclosure suites
pass 25 tests, with two optional screenshots skipped; the persistent regression retains
subpixel reversal, focus, disclosure, scroll and exact 150ms reduced-motion assertions.

### Overlapping native capture ownership

The next full renderer run completed with 1,344 passes, 12 failures and six optional skips.
One inspector assertion sampled a still-moving opaque frame; the local endpoint wait now covers
both frame and contents without changing its exact zero-gap requirement. The other failures
started with a native compositor crash during a keyboard literature removal, followed by ten
cases attempting to use that crashed renderer.

The single-removal workflow reproduced the crash with exit code 5. A native debugger stopped
at a compositor breakpoint; the unsymbolicated stack alone did not establish the cause.
A single-variable probe settling the active document transition before the nested list capture
made the original reproduction pass. A new native cross-scope regression failed before the fix
because the document capture remained active when the list claimed its descendant paint.

`view-transition-scope.ts` now coordinates navigation, list, content and workspace capture owners.
Ancestor/descendant owners release old paint and synchronously commit accepted pending input
before the next capture. Independent lists still run together. Late native callbacks cannot
commit twice, and a superseded document animation frame cannot start a stale capture. List and
content owners recheck validity after a previous owner's commit can unmount their capture root.
Temporary debug probes and debugger instrumentation have been removed.

`node --test --test-concurrency=1 tests/renderer/view-transition-scopes.test.mjs tests/renderer/literature-automatic-workflow.test.mjs tests/renderer/artifact-inspector.test.mjs`
passes 76/76 tests, including four real native scope regressions, the original crash, 1,000-row
Undo and the exact inspector geometry assertions.
`node --test --test-concurrency=1 tests/renderer/project-session-layout.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/flow-continuity.test.mjs tests/renderer/content-handoff.test.mjs tests/renderer/project-navigation-motion.test.mjs tests/renderer/workspace-route-motion.test.mjs tests/renderer/workspace-frame.test.mjs tests/renderer/library-state-motion.test.mjs tests/renderer/canvas-view-loading.test.mjs`
passes 71 tests, with three optional screenshot cases skipped.

### Final renderer result and static Zotero audit

The final serial `pnpm test:renderer` run completed 1,366 cases in 39m22s:
1,359 passed, one failed and six optional screenshots were skipped. All capture ownership,
pin reversal, disclosure and keyboard-focus regressions passed. The only failure was the
Zotero keyboard workflow's static clipping audit, which sampled a retained closing picker.

The isolated original workflow reproduced the same failure in 1.5s. Its diagnostic state
showed `data-state="close"`, `aria-hidden="true"` and an opaque frame still moving at 108.3ms;
the modal frame was already settled. The old readiness predicate excluded closing pickers,
so the audit reported their in-flight shadow instead of the final layout.

Only that local static audit now waits for closing picker presence to release. Production
motion, `chooseOption`, rapid input, keyboard/import assertions and exact zero cut/hidden
requirements are unchanged. The original reproduction then passed, followed by
`ROC_UI_AUDIT_DIR=.artifacts/continuity-zotero-diagnosis node --test --test-concurrency=1 tests/renderer/zotero-import.test.mjs`:
31/31 passed, with all 28 static audits reporting zero cut and hidden issues. The diagnostic
probe was removed. The default final screenshot was inspected after the retained frame left.

The 39-minute full renderer command was not repeated after this test-only readiness change.
The final evidence therefore consists of the full run plus the corrected complete Zotero
file, not a claim that one final monolithic `pnpm test` or `pnpm test:renderer` run passed.
Logs are retained in `.artifacts/ui-ux/transitions/renderer-full-1359-pass-1-fail.log` and
`.artifacts/ui-ux/transitions/zotero-import-final.log`.

From `/Users/Apple_501/Desktop/Roc/Roc`:

- `pnpm build`: passed, including type checking, skill and renderer chunk checks.
- `pnpm audit:motion`: 546 files, zero violations and zero input failures.
- `pnpm audit:design`: zero errors, 54 advisory findings, including intentional FLIP geometry reads.
- `node --test tests/unit/ui-audit.test.mjs tests/unit/motion-contract.test.mjs`: 15 passed.
- `pnpm test` unit stage (`pnpm test:unit`): 3,311 passed, zero failures and one skipped; the subsequent audit changes
  are covered by the 15 passing contract/audit tests above.
- `pnpm test:renderer`: 1,359 passed, one static-audit failure and six optional skips; the
  corrected Zotero file subsequently passed 31/31, as detailed above.
- `node --test --test-concurrency=1 tests/renderer/project-session-layout.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/flow-continuity.test.mjs`: 25 passed, zero failures, two optional screenshots skipped.
- `node scripts/smoke-electron.mjs`: 23/23 passed against the final built application and an isolated data root.
- `ROC_UI_PHASE=transitions ROC_CLIP_AUDIT=.agents/skills/desktop-agent-ui/scripts/clip-audit.js node scripts/verify-ui-ux.mjs`: 12/12 passed; all six static endpoint audits report zero cut/hidden issues.
- `git diff --check`: passed.

The final real-window run captures 880 × 640, 1099 × 700 and 1100 × 700 in both native
appearances at DPR 2. All six `writing-*-light.png` / `writing-*-dark.png` images in
`.artifacts/ui-ux/transitions/` were inspected: labels, control boundaries, editor baselines
and selected states are legible without clipping. Resizing preserves the saved editor text
and switches drawer/balanced layout at the existing breakpoint. The report is
`.artifacts/ui-ux/transitions/report.json`; the isolated profile is removed by teardown.
The gate enters CodeMirror text through Cmd+A and keyboard input, asserting the exact text
before navigation. Browser DOM-range `fill` could leave an original trailing empty line;
the editor implementation and exact saved-byte assertions are unchanged.
These web-content captures do not include native traffic-light pixels or establish physical
titlebar gestures.

VoiceOver audio, physical trackpad/titlebar dragging and double-click, and real IME candidate
entry remain manual gaps. Automated ARIA, focus and composition checks do not establish
those manual results.

The 24 task-created `.artifacts/continuity-item-*` diagnosis/capture directories were removed
after inspection (168.3 MiB). Final `.artifacts/ui-ux/transitions/` evidence and unrelated
artifacts remain in place; earlier per-item artifact paths above record historical runs.
The final Zotero diagnosis directory was also removed after reviewing its motion probe and
28 passing static audits; its final test log remains with the shell evidence.

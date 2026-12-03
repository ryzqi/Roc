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
light/dark rerun passes 287 control checks and 103 captures, then the independent native-zoom
stage times out waiting for its first viewport. The full layout command is not a passing result.
The dedicated Settings suite passes its actual 400% native-zoom case. Final minimum-window
Settings/light and Radar/dark captures were inspected without static geometry changes.

`node --test --test-concurrency=1 tests/renderer/literature-action-guards.test.mjs` passes 25/25,
including same-source resets and expanded Radar control geometry.
`ROC_UI_PHASE=transitions node scripts/verify-ui-ux.mjs` passes all 11 real-shell checks, including
editor draft/caret and terminal retention, reduced-motion navigation without blank frames,
project identity changes and failed-save/discard guards.

Radar keeps its control-area limit relative to the full workspace, including after adding the
stable capture region; reselecting the current source still resets details, errors and selection.
VoiceOver audio and manual IME entry remain unverified.

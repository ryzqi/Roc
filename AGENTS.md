# macOS Desktop UI Rules

## Product context

This is a macOS desktop application built with Electron, TypeScript and React.
Design it as a focused native-like utility, not as a marketing website.

## macOS window and interface

These rules apply to every page, subview, inspector, editor, drawer, menu and dialog, including empty, loading, failure and populated states. The component contract and acceptance matrix live in [docs/design-system.md](docs/design-system.md).

- Use one integrated 40px draggable title bar with Electron `hiddenInset` and a fixed 76 × 40px traffic-light safe area. Explicitly mark all controls and editable regions `no-drag`. Preserve native double-click zoom. The main window minimum is 880 × 640. Check both the minimum and the drawer breakpoint when resizing.
- Disable selection on chrome, enable it on document content and inputs, and disable image and icon dragging. Suppress root overscroll. Give each scrollable pane its own inertial scrolling and unobtrusive overlay scrollbar. Use the default arrow for buttons, menu items and tabs, the text cursor for editing, and the pointer for external links.
- Use alignment, whitespace and neutral sidebar material to group information. Keep content in one main plane. Omit nested cards, extra dividers, slogans, subtitles, secondary labels and text that explains the layout. Keep field labels, object data, errors, status and consequences that a user needs to act.
- Use semantic tokens for light and dark, CSS system preference and the Electron native appearance snapshot. Use white/light grey and charcoal/dark grey for roughly 90% of the interface. Reserve one muted accent for primary actions, focus and key data. Primary and secondary text are #181818 and #6A6A6A in light appearance, #F2F2F2 and #9A9A9A in dark appearance. Desaturate selections and accents when the window loses focus. Use a 1px subtle border and one ambient shadow on floating surfaces. Omit gradients, neon, high saturation and card shadows.
- Bundle Geist. Fall back to -apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB and sans-serif. Enable antialiasing and tabular numerals throughout. Use 18px/600–700 for titles and 14px or 16px/400–500 for body text. Layout spacing is in multiples of 4px. Allow about 1.5 times the usual page padding. Use radii from 8–40px proportional to the component. Derive the inner radius from the outer radius minus the inset.
- Use Reicon via `DesktopIcon`, a 24 × 24px slot with 18px artwork and 1.5px painted strokes. Keep icons monochrome, aligned to the Retina pixel grid, with accessible action names. Use text, shapes and selection semantics as well as color.
- Reveal secondary actions on hover, focus or interaction. Keep all core actions reachable by keyboard. Preserve focus rings, selected, pressed and disabled states. Use functional motion from the shared presets and respect reduced motion.
- Own application menus and ordinary context menus in the Electron main process. Custom menus use delayed open and close, a pointer-safe triangle at submenu boundaries and collision-aware positioning. Escape dismisses the top layer or cancels the edit. Restore focus to the opener. Cmd+W closes the window, Cmd+Q quits and Cmd+, opens settings. Respect pending drafts.
- After each interface change, render the affected flows in a **real macOS Electron window**. Inspect actual pixels at 2×, text baselines, clipping, 4px spacing, traffic lights, title bar dragging, double-click zoom, clickable controls, minimum size, system light/dark and focus/blur. Exercise normal navigation and keyboard entry points with populated and empty data. Use an isolated data root, commit completed parts and remove task-generated temporary artifacts.

## Continuity motion

The binding contract is [docs/ux-motion/motion-contract.md](docs/ux-motion/motion-contract.md);
verify against [the acceptance matrix](docs/ux-motion/continuity-verification.md) and report results in the final response.

- Change transitions within existing components, tokens and layout. Preserve functions, content and
  resting geometry. Do not add demonstration scenes, fonts, backdrop layers, dependencies or route
  architecture to implement motion; dependencies and routing changes require explicit authorization.
- Reuse the moving element or a shared identity. Measure both real endpoints; animate geometry with
  transform, never width/height/top/left/margin/padding/grid/flex. Do not copy text for crossfades or
  scale the application window. Keep expanded surfaces opaque and nested radii concentric.
- Use the installed Electron/Chromium capabilities and existing View Transitions/FLIP boundaries.
  Navigation starts after the existing route guard, before state commit. Unsupported APIs update
  directly; do not restore old animation aliases or compatibility implementations.
- Use shared motion presets. Source-only content fades within 25–35%; destination-only content
  starts at 45–55%; menu/list entries use 25ms stagger. Spatial keyboard transitions are shorter.
  A new action takes over the current frame without input locks or animation queues.
- Preserve native hit areas, focus, ARIA/live regions and IME behavior. Never clone controls or
  forward synthetic events to simulate native interaction. Opening a panel focuses its title/first
  control; closing restores the opener according to existing focus ownership and draft guards.
- Use `ListMotion` for stable visible item identities, `FlowMotion`/`DetailsMotion` for disclosures
  and feedback. Commit real layout once, including virtual rows. Grid items crossing rows travel
  through row edges. Independent panes own independent captures. All native document/element
  captures claim `view-transition-scope`; overlapping ancestors/descendants settle old visual work
  and accepted pending input before the next capture. Late callbacks must not apply state twice.
- Resizing, responsive breakpoints and divider dragging are static layout operations. Hover must
  not move layout. Existing direct manipulation follows the pointer 1:1 and supports cancellation.
- Honor live `prefers-reduced-motion: reduce`: remove motion transforms and retain about 150ms
  opacity, preserving structural positioning transforms. Test quick reversals, native keyboard and
  trusted pointer input, scrolled/empty/long content, 880 × 640 and drawer breakpoint, both themes
  and DPR 2. Record manual VoiceOver/IME/trackpad gaps explicitly instead of claiming they passed.
- Run `pnpm audit:motion`, relevant native renderer checks and the required build/tests. The audit
  covers static JSX classes and CSS transitions/keyframes; runtime continuity still needs actual
  Electron evidence. Report verification results in the final response; do not retain verification documents.
  Commit completed parts only when authorized.

## Electron rules

- Keep renderer code independent from Node.js APIs.
- Use preload and contextBridge for native capabilities.
- Do not expose ipcRenderer directly to the renderer.
- Keep native menus, shortcuts and file-system operations in the main process.

## Shell structure rules

The renderer has exactly one shell (`src/renderer/app/AppShell.tsx`): a top bar, a left sidebar
(files / literature / sessions), an assistant column, and a canvas. `<= 1099px` turns the sidebar and
the assistant into drawers; settings and the command palette are overlays. There is no second shell
and no second frontend ([ADR 0022](docs/adr/0022-single-frontend-after-cutover.md)).

- Project-scoped surfaces live in the shell: canvas views (`?view=`), drawers (Git, management) and
  the assistant column. Do not add a route page for something that belongs to the current project.
- `data-testid` follows the shell's own `<area>-<element>` naming (`sidebar-tab-sessions`,
  `mgmt-view-summary`). Never re-add a legacy prefix
  (`research-*`, `chat-*`, `workbench-*`, `settings-view`); there is no alias layer.
- Canvas views are lazily imported modules registered in `src/renderer/app/view-registry.ts`. New
  heavy dependencies must stay out of the eager graph (`pnpm check:renderer-chunks` enforces it).
- Secrets never reach the renderer's persisted state, `localStorage` stays behind
  `src/renderer/app/ui-state.ts` with the `roc.ui.` prefix, and PDF previews use the
  `files.preview*` protocol URL (no Blob URL).

## Persisted startup compatibility

- Changes to database schemas or persisted receipt formats require packaged startup verification
  against an isolated copy of populated historical data before delivery. Compare the stored contract
  with the actual packaged build; fresh-profile smoke and SQL migration checks do not cover recovery
  of existing content.
- Startup fingerprints and garbage collection must read historical ownership/hash metadata through
  validators for explicitly supported stored versions. Preserve snapshot hash, relational identity
  and scope checks. Keep current scientific content decoding, publication and rollback strict; do
  not relabel, delete or silently regenerate legacy snapshots to make startup pass.
- For these contract changes, run the affected schema/migration and historical recovery regressions
  (`tests/unit/database-schema.test.mjs`, `tests/unit/research-schema-migration.test.mjs`,
  `tests/unit/research-paper-card-versions.test.mjs`, `tests/unit/research-scientific-generations.test.mjs`).
  Cover valid legacy startup and resource retention, rejection of damaged/unknown metadata, and
  preservation of source bytes, scientific rows, ready cards and Wiki history.

## Packaged macOS startup troubleshooting

- If Finder launch fails, inspect both `~/.roc/logs/app.jsonl` and
  `~/.roc/plugin-data/logs/app.jsonl`, then run
  `node scripts/smoke-mac.mjs release/mac-arm64/Roc.app` from the repository root. Smoke uses an
  isolated `ROC_DATA_ROOT`; passing smoke does not prove the default `~/.roc` profile can start.
  An `spctl` rejection for an ad-hoc build is not by itself evidence of the cause.
- For `database_fast_probe_unhealthy`, check SQLite integrity and compare schema metadata with the
  target build before rebuilding or changing user data. A healthy SQLite file can still be
  incompatible; derive the required schema from the current source and actual package. Do not
  bypass the probe, reset the profile, or delete WAL/SHM/journal files.
- For a supported mismatch, stop Roc and follow the [offline migration workflow](docs/database-storage.md).
  Verify the staged candidate and its isolated startup against the exact packaged build before
  atomically replacing the incompatible database in the authorized data root. Startup receipts must
  match the build and intended source root; rebuilds require fresh startup verification. Inspect
  `verification.removedRows` and preserve history outside any explicitly authorized deletion scope.
  Keep the original app, database snapshot and backup outside temporary storage.
- Finish with a normal quit and plain `open release/mac-arm64/Roc.app` cold launch against the
  authorized real data root, without a `ROC_DATA_ROOT` override. Confirm an on-screen native main
  window, open an existing project, read existing library/document records and check new records in both
  log locations for fatal startup errors.
- Resolve macOS path aliases or compare filesystem device/inode identity when asserting data roots.
  If a current-Space window check finds nothing, inspect native window/hidden state and activate the
  app with `open` before concluding it crashed.

## Documentation

- Do not create or retain task-specific acceptance records, verification reports, test summaries,
  execution logs, handoff notes, or planning/progress/findings documents as deliverables. Report
  changed files, check commands, working directories, results and remaining gaps in the final response.
- If tools require temporary planning files, logs, screenshots, recordings or sampled evidence,
  inspect them during the task and remove task-generated artifacts before delivery. Do not commit,
  archive, relocate or hide them in ignored directories to retain them. Retention requires an explicit
  user request for those artifacts.
- Maintain reusable product contracts, development guides and acceptance standards in their existing
  documents; do not append per-task results or execution histories. This cleanup rule applies to
  development-task artifacts, not application-owned records, user data or required recovery backups.
- Product vocabulary: [CONTEXT.md](CONTEXT.md); current contracts: [docs/README.md](docs/README.md).
- Stage capabilities without standalone routes can still have artifact inspectors; see
  [workbench](docs/research-workbench.md) and [artifact inspector](docs/research-artifact-inspector.md).

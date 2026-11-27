# Task Plan: Roc UI motion refactor

## Goal
Implement the staged UI and motion refactor described in `roc_ui_motion_refactor_plan.md`, preserving the existing Electron shell and committing each completed wave.

## Next Step
Implementation and acceptance are complete. Wave 1/2/3 commits are 4f40fa7, 6c096f1 and 739f815; the commit containing this record delivers Wave 4. Final build/static audits pass, unit is 3128 pass / one existing skip, and complete affected-file renderer reruns resolve every initial failure (1247 distinct cases). Final layout passes all 783 scenes / 2305 control checks with cut=0. All 15 independent performance runs pass; long-stream cross-run RAF P95 is 10.2ms. Exact commands and remaining physical-device/soak limits are in docs/ux-motion/wave4-validation.md. No further implementation step remains in this plan.

## Current Phase
Complete

## Phases

### Phase 1: Wave 1 — Stop reflow and establish primitives
- [x] Align motion tokens and overlay/chrome transitions
- [x] Remove toolbar/disclosure rules that rewrite layout tracks
- [x] Add stable scroll-region primitives and shared controls
- [x] Add focused renderer tests
- **Status:** complete

### Phase 2: Wave 2 — Core workspace surfaces
- [x] Refactor reader inspector and artifact inspector
- [x] Migrate settings and literature high-frequency controls
- [x] Run focused renderer regressions
- **Status:** complete

### Phase 3: Wave 3 — Risk and vocabulary cleanup
- [x] Add undo/confirm protection to destructive actions
- [x] Remove internal identifiers from primary UI
- [x] Migrate remaining select controls and loading affordances
- **Status:** complete

### Phase 4: Wave 4 — Motion coverage and streaming performance
- [x] Extend selection/copy/count motion primitives
- [x] Convert activity disclosures
- [x] Memoize streaming markdown blocks and batch RAF updates
- [x] Complete final regression, layout and five-round performance acceptance
- **Status:** complete

### Phase 5: Delivery
- [x] Run required checks for completed waves
- [x] Review changes and record commands, results and remaining gaps
- **Status:** complete

## Decisions Made
| Decision | Rationale |
|----------|-----------|
| Keep existing `motion/react`, Floating UI and semantic token chain | ADR 0023 requires one token chain and existing components already provide focus/portal behavior. |
| Deliver one commit per wave | Explicit user requirement; each commit must be independently reviewable. |

## Errors Encountered
| Error | Resolution |
|-------|------------|

# Task Plan: Roc UI motion refactor

## Goal
Implement the staged UI and motion refactor described in `roc_ui_motion_refactor_plan.md`, preserving the existing Electron shell and committing each completed wave.

## Next Step
Integrate the prepared Wave 3 main patch and its readonly/undo follow-ups; resolve test overlaps while preserving Wave 2 navigation. Run integrated regressions and commit Wave 3.

## Current Phase
Wave 3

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
- [ ] Add undo/confirm protection to destructive actions
- [ ] Remove internal identifiers from primary UI
- [ ] Migrate remaining select controls and loading affordances
- **Status:** in_progress

### Phase 4: Wave 4 — Motion coverage and streaming performance
- [ ] Extend selection/copy/count motion primitives
- [ ] Convert activity disclosures
- [ ] Memoize streaming markdown blocks and batch RAF updates
- **Status:** pending

### Phase 5: Delivery
- [ ] Run required checks for completed waves
- [ ] Review commits and report remaining gaps
- **Status:** pending

## Decisions Made
| Decision | Rationale |
|----------|-----------|
| Keep existing `motion/react`, Floating UI and semantic token chain | ADR 0023 requires one token chain and existing components already provide focus/portal behavior. |
| Deliver one commit per wave | Explicit user requirement; each commit must be independently reviewable. |

## Errors Encountered
| Error | Resolution |
|-------|------------|

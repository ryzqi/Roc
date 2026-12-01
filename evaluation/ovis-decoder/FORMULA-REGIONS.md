# Historical formula measurement regions v3

This document records the retained v3 measurement policy. The formula-region and
official scoring implementations have been removed, so this checkout cannot
recompute these measurements. Existing contracts, inference and results remain
outside the cleanup scope; their presence must be checked separately. The
historical implementation paths and hashes in the JSON remain unchanged.

The user approved measuring formulas together with their numbers after observing
a v2 mismatch between combined gold regions and predictions with separate
formula-number regions. The contract was defined after seeing those results.
The original v1/v2 contracts, scores, failures, raw coordinates and inference
were preserved unchanged. The decoder candidate failed the independent caption
recall gate under v2; the later measurement policy did not erase that result.

[`acceptance-regions-v3.json`](acceptance-regions-v3.json) pins the prior contract, matcher, implementation,
seven saved score/inference arms and their qualified gold-denominator audits.
The historical protocol required freezing the contract and scorer before scoring.

Association uses only each side's own coordinates and categories, independently
for gold and predictions. A number's center must lie within a display formula's
vertical span, with at least half its height overlapping. Their horizontal spans
must be disjoint. Prefer formulas to the number's left; if none qualify, consider
formulas to its right. Choose the smallest horizontal gap. Equal-distance ties
stay unbound. If several numbers choose the same formula, all stay unbound; there
is no reassignment. Inline formulas are never extended.

For an unambiguous pair, a measurement-only copy uses the bounding union as the
formula region. The separate number region stays present. Already combined gold
regions remain unchanged. No region, category, order, text or prediction is
deleted. Missing and ambiguous associations remain visible with reasons. There
is no coordinate shift, clipping, text repair or gold-guided association of model
predictions. This rule cannot certify every individual region for citation.

The unchanged v2 matcher measures these copies. All numeric geometry limits,
including IoU >= 0.5, remain binding. Every family retains its gold and prediction
counts. Only the formula and aggregate geometry statistics may change. Caption
and other families keep their original measurements. Text, official CDM/TEDS and
reading-order measurements were reused from qualified, hash-bound v2 reports;
the historical scorer first reproduced the original geometry/order measurements
exactly.

The output protocol retained per-page associations, scores, comparisons and
input hashes in a new directory. Input drift or inability to reproduce the
original measurements invalidated the run. A successful scorer exit indicated
execution, with quality acceptance recorded separately in each comparison's
`passed` field. No application enablement or resource qualification followed
automatically from those results. The policy is retained for interpreting prior
records, not as a current automated acceptance gate.

type Capture = {root: Node; settle: () => void};
const captures = new Set<Capture>();

/** A native capture cannot outlive an ancestor's captured paint. Settle overlapping
 * owners before measuring the next state; independent panes keep their flights.
 * Settling accepts pending logical input synchronously and releases old paint. */
export function claimViewTransitionScope(root: Node, settle: () => void): () => void {
  for (const capture of captures) {
    if (!root.contains(capture.root) && !capture.root.contains(root)) continue;
    captures.delete(capture);
    capture.settle();
  }
  const capture = {root, settle};
  captures.add(capture);
  return () => {captures.delete(capture);};
}

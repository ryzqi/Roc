const readers = new WeakMap<HTMLDetailsElement, () => boolean>();

/** A reading snapshot must include an action waiting for its old-paint capture. */
export function readDisclosureOpen(element: HTMLDetailsElement): boolean {
  return readers.get(element)?.() ?? element.open;
}

export function registerDisclosureState(element: HTMLDetailsElement, read: () => boolean): () => void {
  readers.set(element, read);
  return () => {readers.delete(element);};
}

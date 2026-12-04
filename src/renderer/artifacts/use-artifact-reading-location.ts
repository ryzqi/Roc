import {useCallback, useLayoutEffect, useRef} from 'react';
import {readDisclosureOpen} from '../shared/disclosure-state';
import type {ResearchArtifactInspectRequest} from '../../shared/schemas/research-artifact-inspector';
import type {ArtifactInspectorPanel, ArtifactReadingLocations, ProductionFileLocation} from './artifact-reading-location';

export function useArtifactReadingLocation(
  request: Pick<ResearchArtifactInspectRequest, 'projectId' | 'artifactId'>,
  version: string | undefined,
  locations: ArtifactReadingLocations,
  productionOpen: boolean,
  restoreFocus = true,
  selected = true,
  panel?: ArtifactInspectorPanel
) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const productionFileRef = useRef<{version: string | undefined; location: ProductionFileLocation} | null>(null);
  const setProductionFile = useCallback((location: ProductionFileLocation): void => {
    productionFileRef.current = {version, location};
  }, [version]);
  const scope = JSON.stringify([request.projectId, request.artifactId]);
  const saved = locations.get(scope);
  const location = saved !== undefined && saved.version === version ? saved : null;

  const save = (): void => {
    // A hidden pane has no usable layout; preserve its last visible capture.
    if (!selected) return;
    const body = bodyRef.current;
    const current = {version, productionOpen};
    if (body === null || current.version === undefined) return;
    const active = document.activeElement;
    locations.set(scope, {
      version: current.version,
      scrollTop: body.scrollTop,
      openDetails: Array.from(body.querySelectorAll<HTMLDetailsElement>('details[data-reading-key]'))
        .filter(readDisclosureOpen).map(element => element.dataset.readingKey!),
      focusKey: active instanceof HTMLElement && body.contains(active) ? active.dataset.readingKey ?? null : null,
      textScrollTop: body.querySelector('[data-testid="artifact-production-text"]')?.scrollTop ?? 0,
      productionOpen: current.productionOpen,
      panel,
      productionFile: current.productionOpen && productionFileRef.current?.version === current.version ?
        productionFileRef.current.location : null
    });
  };

  const saveRef = useRef(save);
  saveRef.current = save;
  useLayoutEffect(() => () => saveRef.current(), [scope]);

  useLayoutEffect(() => {
    if (!selected) return;
    const body = bodyRef.current;
    if (body === null || location === null) return;
    // Source modules and verified files mount asynchronously. Follow actual DOM/layout
    // changes until the reader interacts; never restore over a new manual position.
    const restore = (): void => {
      for (const details of body.querySelectorAll<HTMLDetailsElement>('details[data-reading-key]')) {
        const open = location.openDetails.includes(details.dataset.readingKey!);
        if (details.open !== open) details.open = open;
      }
      const focus = Array.from(body.querySelectorAll<HTMLElement>('[data-reading-key]'))
        .find(element => element.dataset.readingKey === location.focusKey);
      if (restoreFocus && focus !== undefined && focus.getClientRects().length > 0 && !focus.hasAttribute('disabled')) {
        focus.focus({preventScroll: true});
      }
      const text = body.querySelector<HTMLElement>('[data-testid="artifact-production-text"]');
      if (text !== null) text.scrollTop = location.textScrollTop;
      body.scrollTop = location.scrollTop;
    };
    const mutations = new MutationObserver(restore);
    const sizes = new ResizeObserver(restore);
    mutations.observe(body, {childList: true, subtree: true});
    if (body.firstElementChild !== null) sizes.observe(body.firstElementChild);
    const stop = (): void => {mutations.disconnect(); sizes.disconnect();};
    for (const event of ['pointerdown', 'keydown', 'wheel']) body.addEventListener(event, stop, {capture: true, once: true});
    restore();
    return () => {
      stop();
      for (const event of ['pointerdown', 'keydown', 'wheel']) body.removeEventListener(event, stop, true);
    };
  }, [scope, version, restoreFocus, selected]); // Restore only a verified version, with the owning surface's focus policy.

  return {bodyRef, location, setProductionFile, save};
}

/** Open the diagnostic surface associated with this trigger, including nested dialogs. */
export async function openTechnicalDetails(trigger) {
  await trigger.click();
  const surfaceId = await trigger.getAttribute('aria-controls');
  if (!surfaceId) throw new Error('Technical details trigger has no controlled surface');
  const surface = trigger.page().locator(`[id=${JSON.stringify(surfaceId)}]`);
  await surface.waitFor({state: 'visible'});
  return surface;
}

export async function readTechnicalText(trigger, contentTestId) {
  const surface = await openTechnicalDetails(trigger);
  try {
    return await (contentTestId ? surface.getByTestId(contentTestId) : surface).innerText();
  } finally {
    await trigger.page().keyboard.press('Escape');
    await surface.waitFor({state: 'hidden'});
  }
}

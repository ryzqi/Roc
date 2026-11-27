/** Read diagnostic text through the same secondary surface a user opens. */
export async function readTechnicalText(trigger, contentTestId) {
  await trigger.click();
  const surfaceId = await trigger.getAttribute('aria-controls');
  if (!surfaceId) throw new Error('Technical details trigger has no controlled surface');
  const surface = trigger.page().locator(`[id=${JSON.stringify(surfaceId)}]`);
  await surface.waitFor({state: 'visible'});
  try {
    return await (contentTestId ? surface.getByTestId(contentTestId) : surface).innerText();
  } finally {
    await trigger.page().keyboard.press('Escape');
    await surface.waitFor({state: 'hidden'});
  }
}

import {chooseOption} from './choose-option.mjs';

/** Navigate through the actual inspector controls without altering document geometry. */
export async function openReaderInspector(page, tab) {
  const toggle = page.getByTestId('reader-inspector-toggle');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator(`#reader-inspector-tab-${tab}`).click();
}

export async function openReaderResources(page, service = 'resources') {
  await openReaderInspector(page, 'resources');
  await chooseOption(page.getByRole('radiogroup', {name: '资源服务', exact: true}), service);
}

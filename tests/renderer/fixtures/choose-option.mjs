/** Exercise the visible shared control; native support is for surfaces not yet migrated. */
export async function chooseOption(control, selection) {
  control = choiceControl(control);
  const tag = await control.evaluate(element => element.tagName);
  if (tag === 'SELECT') return control.selectOption(selection);
  const option = typeof selection === 'string' ? {value: selection} : selection;
  const segmented = await control.getAttribute('role') === 'radiogroup';
  if (!segmented) await control.click();
  const choices = segmented ? control.getByRole('radio') : await openedChoices(control);
  const target = option.index !== undefined ? choices.nth(option.index)
    : option.label !== undefined ? choices.filter({hasText: new RegExp(`^${escapeRegExp(option.label)}$`)})
      : choices.locator(`xpath=self::*[@data-value=${xpathString(String(option.value))}]`);
  await target.click();
}

function escapeRegExp(value) {return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');}
function xpathString(value) {
  if (!value.includes("'")) return `'${value}'`;
  return `concat(${value.split("'").map(part => `'${part}'`).join(',"\'",')})`;
}

async function openedChoices(control) {
  const surfaceId = await control.getAttribute('aria-controls');
  const surface = surfaceId ? control.page().locator(`xpath=//*[@id=${xpathString(surfaceId)}]`) : control.page();
  const listbox = surface.getByRole('listbox');
  await listbox.waitFor({state: 'visible'});
  return listbox.getByRole('option');
}

export async function choiceValue(control) {
  control = choiceControl(control);
  return control.evaluate(element => element.tagName === 'SELECT' ? element.value
    : element.getAttribute('role') === 'radiogroup' ? element.querySelector('[aria-checked="true"]')?.dataset.value ?? ''
      : element.dataset.value ?? '');
}

export async function choiceOptions(control) {
  control = choiceControl(control);
  if (await control.evaluate(element => element.tagName === 'SELECT')) return control.locator('option').evaluateAll(elements => elements.map(element => ({value: element.value, label: element.textContent, disabled: element.disabled})));
  if (await control.getAttribute('role') === 'radiogroup') return control.getByRole('radio').evaluateAll(elements => elements.map(element => ({value: element.dataset.value, label: element.textContent, disabled: element.disabled})));
  await control.click();
  const values = await (await openedChoices(control)).evaluateAll(elements => elements.map(element => ({value: element.dataset.value, label: element.textContent, disabled: element.disabled})));
  await control.page().keyboard.press('Escape');
  return values;
}

export function choiceByLabel(root, name, options = {}) {
  const query = {name, ...options};
  return root.getByRole('radiogroup', query).or(root.getByRole('button', query)).or(root.getByRole('combobox', query));
}

function choiceControl(control) {
  // A menu dialog and its listbox share the field label after opening. Keep the
  // caller's scope while resolving only the actual form control.
  return control.and(control.page().locator('select, button[aria-haspopup="dialog"], [role="radiogroup"]'));
}

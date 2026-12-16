// Enter and Space produce trusted clicks. Escape dismisses overlays without a click.
export async function recordActivations(page) {
  const trace = await page.evaluateHandle(() => {
    const actions = [];
    const viewport = [innerWidth, innerHeight];
    const record = event => {
      if (!event.isTrusted) return;
      if (event.type === 'keydown') {
        if (event.key === 'Escape' && !event.repeat && !event.isComposing) actions.push('Escape');
        return;
      }
      const control = event.target.closest('button, input[type=checkbox], [role=option], summary');
      if (control) actions.push(control.dataset.testid ?? control.getAttribute('role') ?? control.localName);
    };
    document.addEventListener('click', record, true);
    document.addEventListener('keydown', record, true);
    return () => {
      document.removeEventListener('click', record, true);
      document.removeEventListener('keydown', record, true);
      return {viewport, activations: actions.length, actions};
    };
  });
  return async t => {
    const result = await trace.evaluate(stop => stop());
    await trace.dispose();
    t.diagnostic(JSON.stringify(result));
  };
}

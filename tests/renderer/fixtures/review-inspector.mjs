import assert from 'node:assert/strict';

export async function exposeReviewBridge({page, api, channels, windowId, getFixture, calls}) {
  await page.exposeFunction('callMain', async (method, input) => {
    const f = getFixture(); calls.push({method, input});
    if (method === 'source' || method === 'asset') {
      try {
        const response = await f.registry.invoke(`research.document.${method}`, input);
        return {ok: true, bytes: Array.from(new Uint8Array(await response.arrayBuffer())),
          headers: Object.fromEntries(response.headers)};
      } catch (error) {return {ok: false, message: error.message};}
    }
    api.parseIpcRequestArgs(channels[method], [input]);
    if (method === f.failMethod && f.readFailure) return {ok: false, error: f.readFailure};
    const result = await f.bridge.invoke(`research.${method}`, [input], windowId);
    if (method === 'getDocumentContent' && f.mismatchContent && result.ok) {
      return {...result, data: {...result.data, run: {...result.data.run, id: 'wrong-echoed-full-parse'}}};
    }
    if (method === f.loseReply) {
      f.loseReply = null; assert.equal(result.ok, true, JSON.stringify(result));
      return {ok: false, error: {message: 'Synthetic actual commit reply lost'}};
    }
    if (method === f.deferMethod) {
      return new Promise(resolve => {f.release = () => resolve(result); f.started();});
    }
    return result;
  });
}

async function openReviewFullText(page, f, writable) {
  const tid = id => page.getByTestId(id);
  await page.evaluate(({request, writable}) => window.mount(request, writable),
    {request: {mode: 'manage', projectId: f.project.id, versionId: f.protocol.version.id}, writable});
  await tid('artifact-review-corpus-inspect').first().waitFor();
  await tid('artifact-review-corpus-inspect').first().focus();
  await page.keyboard.press('Enter');
  await tid('artifact-review-dedup').waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="artifact-review-dedup-refresh"]').disabled);
  if (f.frozen === null) return false;
  await tid('artifact-review-screening-inspect').focus(); await page.keyboard.press('Enter');
  await tid('artifact-review-screening-plan').waitFor();
  await tid('artifact-review-screening-plan-frozen').waitFor();
  await tid('artifact-review-title-inspect').focus(); await page.keyboard.press('Enter');
  await tid('artifact-review-title').waitFor();
  await tid('artifact-review-title-frozen').waitFor();
  await tid('artifact-review-fulltext-inspect').focus(); await page.keyboard.press('Enter');
  return true;
}

export async function mountReviewFullText(page, f, writable = true) {
  if (!await openReviewFullText(page, f, writable)) return;
  await page.getByTestId('artifact-review-fulltext-counts').waitFor();
}

export async function mountReviewExtractions(page, f, writable = true) {
  if (!await openReviewFullText(page, f, writable)) return;
  await page.getByTestId('artifact-review-fulltext-frozen').waitFor();
  await page.getByTestId('artifact-review-extractions-inspect').focus(); await page.keyboard.press('Enter');
  await page.getByTestId('artifact-review-extractions').waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="artifact-review-extractions-refresh"]').disabled);
}

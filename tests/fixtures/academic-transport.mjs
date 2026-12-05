/** Domain unit tests inject HTTP fixtures; shared scheduling is covered by search/academic-transport.test.mjs. */
export const anonymousAcademicTransport = {
  async execute(request, consume, {signal = new AbortController().signal} = {}) {
    signal.throwIfAborted();
    if (!request.fetchImpl) throw new Error('academic_fixture_fetch_required');
    const response = await request.fetchImpl(request.url, {method: 'GET', headers: {accept: request.accept},
      signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer'});
    signal.throwIfAborted();
    return consume(response, signal);
  }
};

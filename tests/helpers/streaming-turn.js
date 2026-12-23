'use strict';

// Anchor and jitter tests append their own deltas. Supply a bound, idle
// stream so the real send path can mount its prompt in an empty workspace.
module.exports = async function prepareStreamingTurn(evaluate) {
  await evaluate(`(() => {
    const session = sessionsCache.find(item => item.id === currentSessionId);
    session.modelBinding = { profileId: 'motion-fixture' };
    session.modelSelectionRequired = false;
    const previous = window.fetch;
    window.fetch = (url, options) => String(url).endsWith('/api/chat')
      ? Promise.resolve(new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } }))
      : previous(url, options);
  })()`);
};

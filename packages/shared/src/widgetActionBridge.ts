/** Runs inside the opaque-origin widget iframe. No credentials or host APIs cross this bridge. */
export const widgetActionBridge = `(() => {
  const pending = new Map();
  function call(kind, body) {
    if (pending.size >= 16) return Promise.reject(new Error('Too many pending widget actions.'));
    const callId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(callId);
        const error = new Error('Action response unavailable. Check the result using the same requestId before trying again.');
        error.requestId = body.requestId;
        reject(error);
      }, 45000);
      pending.set(callId, { resolve, reject, timer, requestId: body.requestId });
      parent.postMessage({ type: 'agentcanvas:widget-action', callId, kind, ...body }, '*');
    });
  }
  window.runWidgetAction = (name, input = null, options = {}) => {
    const requestId = options.requestId || crypto.randomUUID();
    let value;
    try { value = JSON.parse(JSON.stringify(input)); }
    catch { return Promise.reject(new Error('Action input must be JSON.')); }
    if (new TextEncoder().encode(JSON.stringify(value)).length > 65536) return Promise.reject(new Error('Action input exceeds 64 KiB.'));
    return call('run', { name, input: value, requestId }).then(result => {
      if (result.status === 'succeeded') return result.data;
      const error = new Error(result.error || 'Action is still running. Check its result before trying again.');
      error.requestId = requestId;
      error.status = result.status;
      throw error;
    });
  };
  window.getWidgetActionResult = requestId => call('get', { requestId });
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'agentcanvas:widget-action-result') return;
    const item = pending.get(event.data.callId);
    if (!item) return;
    pending.delete(event.data.callId);
    clearTimeout(item.timer);
    if (event.data.error) {
      const error = new Error(event.data.error);
      error.requestId = item.requestId;
      item.reject(error);
    } else item.resolve(event.data.result);
  });
})();`

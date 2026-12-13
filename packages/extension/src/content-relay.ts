if (!(window as any).__VCT_RELAY_INSTALLED__) {
  (window as any).__VCT_RELAY_INSTALLED__ = true;
  window.postMessage({ type: 'VCT_EXT_RELAY_READY' }, '*');

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.type !== 'VCT_RELAY_REQUEST') return;
    const { reqId, url, headers, body } = ev.data;
    chrome.runtime.sendMessage({ type: 'VCT_BG_HTTP', url, headers, body }, (response) => {
      const runtimeErr = chrome.runtime.lastError?.message;
      window.postMessage(
        {
          type: 'VCT_RELAY_RESPONSE',
          reqId,
          data: response?.data,
          error: runtimeErr || response?.error
        },
        '*'
      );
    });
  });
}

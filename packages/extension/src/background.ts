chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'ISOLATED',
    files: ['content-relay.js']
  });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    files: ['content.js']
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'VCT_BG_HTTP') return false;

  (async () => {
    try {
      const parsed = new URL(msg.url);
      if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        sendResponse({ error: 'Refused non-loopback target URL' });
        return;
      }
      const resp = await fetch(msg.url, {
        method: 'POST',
        headers: msg.headers ?? {},
        body: msg.body
      });
      const data = await resp.json();
      sendResponse({ data });
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  })();

  return true;
});

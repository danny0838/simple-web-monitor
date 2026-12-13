import * as WM from './api.mjs';

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'wm:parseDoc') { return false; }
  try {
    sendResponse(WM.extractFromDocumentSource(msg.text, msg.mime, msg.selector));
  } catch (e) {
    sendResponse({found: false, error: e.message});
  }
  return false;
});

import * as WM from './api.mjs';

WM.api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'wm:parseHTML') { return false; }
  try {
    const doc = new DOMParser().parseFromString(msg.html, 'text/html');
    sendResponse(WM.extractFromDocument(doc, msg.selectorType, msg.selector));
  } catch (e) {
    sendResponse({found: false, error: String((e && e.message) || e)});
  }
  return false;
});

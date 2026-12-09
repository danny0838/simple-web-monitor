/**
 * Bundled by tools/build.js into src/snippet/extractor.mjs as `injectedFunction`,
 * which background.js passes to scripting.executeScript({func}). The build embeds
 * the rollup bundle (api.mjs and its deps included) inside the exported wrapper
 * because executeScript serializes only the function source, not any closure
 * variable. The page's live `document` is supplied here, not via args.
 * @param {string} selector
 * @param {string} selectorMode
 * @returns {{found: boolean, text?: string, error?: string}}
 */
import {extractFromDocument} from '../../api.mjs';

export default function extractElementInPage(selector, selectorMode) {
  return extractFromDocument(document, selector, selectorMode);
}

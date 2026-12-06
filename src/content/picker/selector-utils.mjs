/**
 * DOM-only selector generation helpers for the element picker.
 * Pure functions — safe to bundle into the injected content script.
 */

export function cssEscape(s) {
  if (window?.CSS?.escape) {
    return CSS.escape(s);
  }
  return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

function nthOfType(el) {
  let idx = 0;
  let sib = el;
  while (sib) {
    if (sib.nodeType === 1 && sib.tagName === el.tagName) {
      idx++;
    }
    sib = sib.previousElementSibling;
  }
  let total = idx;
  sib = el.nextElementSibling;
  while (sib) {
    if (sib.nodeType === 1 && sib.tagName === el.tagName) {
      total++;
    }
    sib = sib.nextElementSibling;
  }
  return {index: idx, total: total};
}

function classPart(el) {
  return Array.prototype.slice.call(el.classList).slice(0, 2)
    .map((c) => '.' + cssEscape(c))
    .join('');
}

function buildPath(el, useIds) {
  const parts = [];
  let cur = el;
  while (cur?.nodeType === 1) {
    let part = cur.tagName.toLowerCase();
    if (useIds && cur.id) {
      part += '#' + cssEscape(cur.id);
      parts.unshift(part);
      break;
    }
    const nth = nthOfType(cur);
    if (nth.total > 1) {
      part += ':nth-of-type(' + nth.index + ')';
    }
    part += classPart(cur);
    parts.unshift(part);
    if (cur === document.documentElement) {
      break;
    }
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

/**
 * Build the shortest unique CSS selector for el (id > class+structure path).
 * @param {Element} el
 * @returns {string}
 */
export function getCssSelector(el) {
  if (el.id) {
    const idSel = '#' + cssEscape(el.id);
    try {
      if (document.querySelectorAll(idSel).length === 1) {
        return idSel;
      }
    } catch {
      // fall through
    }
  }
  const sel = buildPath(el, true);
  try {
    if (document.querySelectorAll(sel).length === 1) {
      return sel;
    }
  } catch {
    // fall through
  }
  return buildPath(el, false);
}

/**
 * Absolute XPath for el.
 * @param {Element} el
 * @returns {string}
 */
export function getXPath(el) {
  const parts = [];
  let cur = el;
  while (cur?.nodeType === 1) {
    const tag = cur.tagName.toLowerCase();
    const nth = nthOfType(cur);
    parts.unshift(nth.total > 1 ? tag + '[' + nth.index + ']' : tag);
    if (cur === document.documentElement) {
      break;
    }
    cur = cur.parentElement;
  }
  return '/' + parts.join('/');
}

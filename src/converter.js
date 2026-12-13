(function (root) {
  'use strict';

  var shared = root.GeminiMdExporter || {};
  if ((!shared.unwrapGoogleRedirect || !shared.utf8ToBase64) && typeof require === 'function') {
    try {
      shared = Object.assign({}, require('./shared.js'), shared);
    } catch (_err) {
      // Ignore in non-CommonJS browser contexts
    }
  }

  var unwrapGoogleRedirect = shared.unwrapGoogleRedirect || function (u) { return u || ''; };
  var utf8ToBase64 = shared.utf8ToBase64 || function (s) {
    return btoa(unescape(encodeURIComponent(String(s || ''))));
  };

  var ELEMENT_NODE = 1;
  var TEXT_NODE = 3;
  var DOCUMENT_NODE = 9;
  var DOCUMENT_FRAGMENT_NODE = 11;

  var SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'MAT-ICON',
    'GEM-ICON',
    'MAT-RIPPLE',
    'MAT-SPINNER',
    'MAT-PROGRESS-BAR',
    'MAT-TOOLTIP-COMPONENT',
    'MODEL-THOUGHTS',
    'MESSAGE-ACTIONS',
    'RESPONSE-FEEDBACK',
    'TTS-CONTROL',
    'COPY-BUTTON',
    'EXPORT-TO-DOCS-BUTTON',
    'EXPORT-TO-SHEETS-BUTTON',
    'TABLE-FOOTER',
    'TOOLBAR',
    'IMMERSIVE-CONTENT-ACTIONS',
    'THUMB-UP-BUTTON',
    'THUMB-DOWN-BUTTON'
  ]);

  var SKIP_CLASSES = [
    'code-block-decoration',
    'code-block-header',
    'table-footer',
    'export-sheets-button',
    'hide-from-message-actions',
    'buttons-container',
    'action-buttons',
    'toolbar',
    'thoughts-container',
    'thinking-container',
    'cdk-visually-hidden',
    'visually-hidden',
    'sr-only'
  ];

  var CITATION_TAGS = new Set([
    'SOURCE-FOOTNOTE',
    'SOURCES-CAROUSEL-INLINE',
    'INLINE-CITATION',
    'CITATION-CHIP'
  ]);

  var BLOCK_TAGS = new Set([
    'P',
    'DIV',
    'SECTION',
    'ARTICLE',
    'HEADER',
    'FOOTER',
    'ASIDE',
    'MAIN',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'UL',
    'OL',
    'LI',
    'BLOCKQUOTE',
    'PRE',
    'CODE-BLOCK',
    'TABLE',
    'TABLE-BLOCK',
    'HR',
    'FIGURE',
    'FIGCAPTION',
    'DETAILS',
    'SUMMARY',
    'MESSAGE-CONTENT',
    'SINGLE-IMAGE',
    'GENERATED-IMAGE',
    'WEB-PREVIEW',
    'ATTACHMENT-CONTAINER'
  ]);

  function getTag(el) {
    return el && el.tagName ? el.tagName.toUpperCase() : '';
  }

  function hasClass(el, cls) {
    if (!el) return false;
    if (el.classList && typeof el.classList.contains === 'function') {
      return el.classList.contains(cls);
    }
    var raw = typeof el.className === 'string' ? el.className : '';
    return raw.split(/\s+/).indexOf(cls) !== -1;
  }

  function getClassString(el) {
    if (!el) return '';
    if (typeof el.className === 'string') return el.className;
    if (el.getAttribute) return el.getAttribute('class') || '';
    return '';
  }

  function encodeMdUrl(url) {
    return String(url || '')
      .trim()
      .replace(/ /g, '%20')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29');
  }

  function getLongestBacktickRun(text) {
    var matches = String(text || '').match(/`+/g);
    if (!matches) return 0;
    var max = 0;
    for (var i = 0; i < matches.length; i++) {
      if (matches[i].length > max) max = matches[i].length;
    }
    return max;
  }

  function containsSlot(node) {
    if (!node) return false;
    if (node.querySelector) {
      try {
        if (node.querySelector('slot')) return true;
      } catch (_err) {
        // Ignore query error
      }
    }
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === ELEMENT_NODE) {
        if (getTag(kids[i]) === 'SLOT' || containsSlot(kids[i])) return true;
      }
    }
    return false;
  }

  /**
   * Returns effective children for traversal, supporting Light DOM, open Shadow DOM, and <slot>.
   * @param {Node} node
   * @returns {Array<Node>}
   */
  function getEffectiveChildren(node) {
    if (!node) return [];
    if (node.nodeType === ELEMENT_NODE && getTag(node) === 'SLOT' && typeof node.assignedNodes === 'function') {
      var assigned = node.assignedNodes({ flatten: true });
      if (assigned && assigned.length > 0) {
        return Array.from(assigned);
      }
    }
    if (node.nodeType === ELEMENT_NODE && node.shadowRoot && node.shadowRoot.childNodes && node.shadowRoot.childNodes.length > 0) {
      var shadowKids = Array.from(node.shadowRoot.childNodes);
      if (!containsSlot(node.shadowRoot) && node.childNodes && node.childNodes.length > 0) {
        return shadowKids.concat(Array.from(node.childNodes));
      }
      return shadowKids;
    }
    return Array.from(node.childNodes || []);
  }

  function isHiddenByStyleOrAttr(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    if (el.hasAttribute && el.hasAttribute('hidden')) return true;
    var styleAttr = el.getAttribute ? (el.getAttribute('style') || '') : '';
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return true;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return true;
    return false;
  }

  function isExtensionUi(el) {
    return !!(el && el.getAttribute && el.getAttribute('data-gemini-md-exporter'));
  }

  function isUiChromeAncestor(el) {
    var cur = el;
    while (cur && cur.nodeType === ELEMENT_NODE) {
      var tag = getTag(cur);
      if (
        tag === 'MAT-ICON' ||
        tag === 'TOOLBAR' ||
        tag === 'EXPORT-TO-DOCS-BUTTON' ||
        tag === 'EXPORT-TO-SHEETS-BUTTON' ||
        tag === 'TABLE-FOOTER' ||
        tag === 'COPY-BUTTON' ||
        tag === 'MODEL-THOUGHTS' ||
        isExtensionUi(cur)
      ) {
        return true;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '').toLowerCase() : '';
      if (role === 'toolbar') return true;
      var cls = getClassString(cur);
      if (cls && (cls.indexOf('copy-button') !== -1 || hasClass(cur, 'toolbar') || hasClass(cur, 'action-buttons') || hasClass(cur, 'table-footer') || hasClass(cur, 'code-block-decoration'))) {
        return true;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === ELEMENT_NODE ? cur.parentNode : null);
    }
    return false;
  }

  function parseBestSrcset(srcset) {
    var raw = String(srcset || '').trim();
    if (!raw) return '';
    // Split candidates while avoiding breaking data: URIs
    var entries = raw.split(/,(?=\s*(?:https?:|\/|blob:|data:))/i);
    var bestUrl = '';
    var bestScore = -1;
    for (var i = 0; i < entries.length; i++) {
      var part = entries[i].trim();
      if (!part) continue;
      var tokens = part.split(/\s+/);
      var url = tokens[0];
      var desc = tokens[1] || '';
      var score = 0;
      if (/^\d+w$/i.test(desc)) {
        score = parseInt(desc, 10);
      } else if (/^[\d.]+x$/i.test(desc)) {
        score = parseFloat(desc) * 1000;
      } else {
        score = i + 1;
      }
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  function isFaviconUrl(src) {
    var s = String(src || '');
    return (
      /google\.com\/s2\/favicons/i.test(s) ||
      /gstatic\.com\/faviconV2/i.test(s) ||
      /\/favicon\.(?:ico|png|svg)(?:[?#]|$)/i.test(s)
    );
  }

  function resolveImgSrc(el) {
    if (!el) return '';
    var candidates = [
      el.currentSrc,
      el.getAttribute && el.getAttribute('src'),
      typeof el.src === 'string' ? el.src : '',
      el.getAttribute && el.getAttribute('data-src'),
      el.getAttribute && el.getAttribute('data-lazy-src'),
      parseBestSrcset(el.getAttribute && el.getAttribute('srcset'))
    ];
    for (var i = 0; i < candidates.length; i++) {
      var val = String(candidates[i] || '').trim();
      if (val) return val;
    }
    if (el.parentElement && getTag(el.parentElement) === 'PICTURE') {
      var picKids = el.parentElement.children || [];
      for (var j = 0; j < picKids.length; j++) {
        if (getTag(picKids[j]) === 'SOURCE') {
          var srcFromSource = parseBestSrcset(picKids[j].getAttribute && picKids[j].getAttribute('srcset'));
          if (srcFromSource) return srcFromSource;
        }
      }
    }
    return '';
  }

  function getNumericAttr(el, name) {
    if (!el || !el.getAttribute) return NaN;
    var val = el.getAttribute(name);
    if (val == null || val === '') return NaN;
    var n = parseFloat(val);
    return isNaN(n) ? NaN : n;
  }

  function isContentImg(el) {
    if (!el || el.nodeType !== ELEMENT_NODE || getTag(el) !== 'IMG') return false;
    var src = resolveImgSrc(el);
    if (!src) return false;
    if (isFaviconUrl(src)) return false;

    var cls = getClassString(el);
    if (/\bfavicon\b/i.test(cls)) return false;

    var w = getNumericAttr(el, 'width');
    var h = getNumericAttr(el, 'height');
    var nw = typeof el.naturalWidth === 'number' ? el.naturalWidth : 0;
    var nh = typeof el.naturalHeight === 'number' ? el.naturalHeight : 0;

    if ((!isNaN(w) && w > 0 && w <= 24) || (!isNaN(h) && h > 0 && h <= 24)) {
      return false;
    }
    if (nw > 0 && nw <= 24 && nh > 0 && nh <= 24) {
      return false;
    }

    if (typeof el.getBoundingClientRect === 'function' && nw > 0) {
      try {
        var rect = el.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.width <= 24 && rect.height > 0 && rect.height <= 24) {
          return false;
        }
      } catch (_err) {
        // Ignore detached elements
      }
    }

    var hasLargeDimension = (!isNaN(w) && w > 48) || (!isNaN(h) && h > 48) || nw > 48 || nh > 48;
    if (/\bicon\b/i.test(cls) && !hasLargeDimension) {
      return false;
    }

    if (/^data:image\/svg\+xml/i.test(src)) {
      var svgSmall = (!isNaN(w) && w > 0 && w <= 32) || (!isNaN(h) && h > 0 && h <= 32) || (nw > 0 && nw <= 32 && nh > 0 && nh <= 32);
      if (svgSmall) return false;
      var hasDiagramSize = (!isNaN(w) && w > 32) || (!isNaN(h) && h > 32) || nw > 32 || nh > 32 || src.length > 200;
      if (!hasDiagramSize) return false;
    }

    return true;
  }

  function isContentCanvas(el) {
    if (!el || el.nodeType !== ELEMENT_NODE || getTag(el) !== 'CANVAS') return false;
    if (isHiddenByStyleOrAttr(el) || isUiChromeAncestor(el)) return false;

    var w = getNumericAttr(el, 'width');
    var h = getNumericAttr(el, 'height');
    if (isNaN(w) && typeof el.width === 'number' && el.width > 0) w = el.width;
    if (isNaN(h) && typeof el.height === 'number' && el.height > 0) h = el.height;

    var rw = 0;
    var rh = 0;
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        var rect = el.getBoundingClientRect();
        if (rect) {
          rw = rect.width || 0;
          rh = rect.height || 0;
        }
      } catch (_err) {
        // Ignore
      }
    }

    var maxW = Math.max(!isNaN(w) ? w : 0, rw);
    var maxH = Math.max(!isNaN(h) ? h : 0, rh);
    return maxW >= 48 || maxH >= 48;
  }

  function parseViewBoxSize(svgEl) {
    if (!svgEl || !svgEl.getAttribute) return { w: 0, h: 0 };
    var vb = svgEl.getAttribute('viewBox') || svgEl.getAttribute('viewbox') || '';
    var parts = vb.trim().split(/[\s,]+/);
    if (parts.length === 4) {
      var vw = parseFloat(parts[2]);
      var vh = parseFloat(parts[3]);
      if (!isNaN(vw) && !isNaN(vh)) return { w: vw, h: vh };
    }
    return { w: 0, h: 0 };
  }

  function isContentSvg(el) {
    if (!el || el.nodeType !== ELEMENT_NODE || getTag(el) !== 'SVG') return false;
    if (isHiddenByStyleOrAttr(el) || isUiChromeAncestor(el)) return false;

    var cls = getClassString(el);
    if (/\b(mat-icon|icon|spinner)\b/i.test(cls)) return false;

    var w = getNumericAttr(el, 'width');
    var h = getNumericAttr(el, 'height');
    var rw = 0;
    var rh = 0;
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        var rect = el.getBoundingClientRect();
        if (rect) {
          rw = rect.width || 0;
          rh = rect.height || 0;
        }
      } catch (_err) {
        // Ignore
      }
    }

    var maxRendered = Math.max(rw, rh, !isNaN(w) ? w : 0, !isNaN(h) ? h : 0);
    if (maxRendered > 0 && maxRendered <= 48) {
      return false;
    }
    if (maxRendered >= 64) {
      return true;
    }

    var vb = parseViewBoxSize(el);
    var inVisualHost = !!(
      (el.closest && el.closest('figure, .chart, .mermaid')) ||
      /\b(chart|mermaid|diagram|graph|plot)\b/i.test(cls) ||
      (el.getAttribute && (el.getAttribute('role') || '').toLowerCase() === 'img')
    );

    if (inVisualHost && (vb.w >= 64 || vb.h >= 64 || maxRendered === 0)) {
      return true;
    }
    return false;
  }

  function extractBgImageUrl(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return '';
    if (isHiddenByStyleOrAttr(el) || isUiChromeAncestor(el)) return '';

    var txt = (el.textContent || '').trim();
    if (txt) return '';
    if (el.querySelector && el.querySelector('img, canvas, svg')) return '';

    var role = el.getAttribute ? (el.getAttribute('role') || '').toLowerCase() : '';
    var cls = getClassString(el);
    var looksLikeMedia = role === 'img' || /(image|photo|media|figure|thumbnail|chart|visual)/i.test(cls);
    if (!looksLikeMedia) return '';

    var bgVal = '';
    if (el.style && el.style.backgroundImage) {
      bgVal = el.style.backgroundImage;
    } else if (el.getAttribute) {
      var styleAttr = el.getAttribute('style') || '';
      var styleMatch = styleAttr.match(/background(?:-image)?\s*:\s*([^;]+)/i);
      if (styleMatch) bgVal = styleMatch[1];
    }
    if (!bgVal && el.ownerDocument && el.ownerDocument.defaultView && typeof el.ownerDocument.defaultView.getComputedStyle === 'function') {
      try {
        bgVal = el.ownerDocument.defaultView.getComputedStyle(el).backgroundImage || '';
      } catch (_err) {
        bgVal = '';
      }
    }
    if (!bgVal || bgVal === 'none') return '';

    var urlMatch = bgVal.match(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)/i);
    if (!urlMatch) return '';
    var url = (urlMatch[1] || urlMatch[2] || urlMatch[3] || '').trim();
    if (!url || !/^(?:https?:|data:image\/|blob:)/i.test(url)) return '';
    if (isFaviconUrl(url)) return '';
    if (/^data:image\/svg\+xml/i.test(url) && url.length <= 200) return '';
    return url;
  }

  function hasContentMedia(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    if (isHiddenByStyleOrAttr(el) || isExtensionUi(el)) return false;

    var tag = getTag(el);
    if (tag === 'MAT-ICON' || tag === 'TOOLBAR') return false;
    if (tag === 'IMG' && isContentImg(el)) return true;
    if (tag === 'CANVAS' && isContentCanvas(el)) return true;
    if (tag === 'SVG' && isContentSvg(el)) return true;
    if (extractBgImageUrl(el)) return true;

    var kids = getEffectiveChildren(el);
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === ELEMENT_NODE && hasContentMedia(kids[i])) {
        return true;
      }
    }
    return false;
  }

  function isMathElement(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    var tag = getTag(el);
    if (tag === 'MATH') return true;
    if (el.hasAttribute && el.hasAttribute('data-math')) return true;
    return (
      hasClass(el, 'math-block') ||
      hasClass(el, 'math-inline') ||
      hasClass(el, 'katex-display') ||
      hasClass(el, 'katex')
    );
  }

  function stripOuterMathDelimiters(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (s.length >= 4 && s.slice(0, 2) === '$$' && s.slice(-2) === '$$') {
      return s.slice(2, -2).trim();
    }
    if (s.length >= 4 && s.slice(0, 2) === '\\[' && s.slice(-2) === '\\]') {
      return s.slice(2, -2).trim();
    }
    if (s.length >= 4 && s.slice(0, 2) === '\\(' && s.slice(-2) === '\\)') {
      return s.slice(2, -2).trim();
    }
    if (s.length >= 2 && s[0] === '$' && s[s.length - 1] === '$') {
      return s.slice(1, -1).trim();
    }
    return s;
  }

  function convertMathElement(el, ctx) {
    var raw = '';
    if (el.hasAttribute && el.hasAttribute('data-math')) {
      raw = el.getAttribute('data-math') || '';
    }
    if (!raw && el.querySelector) {
      var ann = el.querySelector('annotation[encoding="application/x-tex"]') || el.querySelector('annotation');
      if (ann && ann.textContent) {
        raw = ann.textContent;
      }
    }
    if (!raw && el.querySelector) {
      var mathml = el.querySelector('.katex-mathml');
      if (mathml && mathml.textContent) {
        raw = mathml.textContent;
      }
    }
    if (!raw) {
      raw = el.textContent || '';
    }

    var latex = stripOuterMathDelimiters(raw);
    if (!latex) return '';

    var tag = getTag(el);
    var displayAttr = el.getAttribute ? (el.getAttribute('display') || '').toLowerCase() : '';
    var isBlock =
      hasClass(el, 'math-block') ||
      hasClass(el, 'katex-display') ||
      (tag === 'MATH' && displayAttr === 'block') ||
      (tag === 'DIV' && el.hasAttribute && el.hasAttribute('data-math')) ||
      latex.indexOf('\n') !== -1;

    if (ctx.inTableCell) {
      return '$' + latex.replace(/\s*\n\s*/g, ' ').trim() + '$';
    }
    if (isBlock) {
      return '\n\n$$\n' + latex + '\n$$\n\n';
    }
    return '$' + latex + '$';
  }

  function isCitationElement(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    var tag = getTag(el);
    if (CITATION_TAGS.has(tag)) return true;

    if (
      el.hasAttribute &&
      (el.hasAttribute('data-citation-id') ||
        el.hasAttribute('data-turn-source-index') ||
        el.hasAttribute('data-source-id'))
    ) {
      return true;
    }

    var cls = getClassString(el);
    if (/\b(source-footnote|inline-citation|citation-chip|sources-carousel-inline)\b/i.test(cls)) {
      return true;
    }

    if (tag === 'SUP') {
      if (el.querySelector && el.querySelector('source-footnote, sources-carousel-inline, inline-citation, citation-chip, [data-citation-id], [data-turn-source-index], [data-source-id], button')) {
        return true;
      }
      var supText = (el.textContent || '').trim();
      if (/^\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]$/.test(supText)) {
        return true;
      }
      if (el.querySelector) {
        var anchor = el.querySelector('a[href]');
        if (anchor && /^\[?\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]?$/.test(supText)) {
          return true;
        }
      }
    }

    return false;
  }

  function formatCitationElement(el, ctx) {
    var style = ctx.citationStyle || 'inline';
    var items = ctx.sourceRegistry && typeof ctx.sourceRegistry.resolveCitationNode === 'function'
      ? ctx.sourceRegistry.resolveCitationNode(el)
      : [];

    if (!items || items.length === 0) {
      return '';
    }
    if (style === 'strip') {
      return '';
    }
    if (style === 'footnotes') {
      return items.map(function (it) { return '[^' + it.index + ']'; }).join('');
    }
    if (style === 'plain') {
      return items.map(function (it) { return '[' + it.index + ']'; }).join(' ');
    }
    return items.map(function (it) {
      if (it.url) {
        return '[\\[' + it.index + '\\]](' + encodeMdUrl(it.url) + ')';
      }
      return '[' + it.index + ']';
    }).join(' ');
  }

  function shouldSkipElement(el, skipElements, allowHiddenFromMessageActions) {
    if (!el || el.nodeType !== ELEMENT_NODE) return false;
    if (skipElements && skipElements.has(el)) return true;
    if (isExtensionUi(el)) return true;

    var tag = getTag(el);
    if (SKIP_TAGS.has(tag)) return true;

    if (isHiddenByStyleOrAttr(el)) return true;

    if (el.getAttribute && String(el.getAttribute('aria-hidden') || '').toLowerCase() === 'true') {
      return true;
    }

    var role = el.getAttribute ? (el.getAttribute('role') || '').toLowerCase() : '';
    if (role === 'toolbar') return true;

    var cls = getClassString(el);
    if (cls) {
      if (cls.indexOf('copy-button') !== -1) return true;
      for (var i = 0; i < SKIP_CLASSES.length; i++) {
        if (allowHiddenFromMessageActions && SKIP_CLASSES[i] === 'hide-from-message-actions') {
          continue;
        }
        if (hasClass(el, SKIP_CLASSES[i])) return true;
      }
    }

    if (tag === 'BUTTON') return true;

    return false;
  }

  function extractCodeLanguage(el, codeEl) {
    var candidates = [codeEl, el];
    for (var i = 0; i < candidates.length; i++) {
      var node = candidates[i];
      if (!node) continue;
      var cls = getClassString(node);
      var langMatch = cls.match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+#.-]+)/i);
      if (langMatch) return langMatch[1].toLowerCase();
      if (node.getAttribute) {
        var dataLang = node.getAttribute('data-lang') || node.getAttribute('data-language');
        if (dataLang && dataLang.trim()) return dataLang.trim().toLowerCase();
      }
    }

    if (el && el.querySelector) {
      var header = el.querySelector('.code-block-decoration, .code-block-header, .language-label');
      if (header) {
        var lines = (header.textContent || '')
          .split(/\r?\n/)
          .map(function (s) { return s.trim(); })
          .filter(Boolean);
        for (var j = 0; j < lines.length; j++) {
          var line = lines[j];
          if (/^(copy|copy code|copied|download|use code with caution)$/i.test(line)) {
            continue;
          }
          line = line.replace(/\s*(?:copy code|copy|copied)$/i, '').trim();
          if (line && line.length <= 24 && !/\s{2,}/.test(line)) {
            return line.toLowerCase().replace(/\s+/g, '');
          }
        }
      }
    }
    return '';
  }

  function convertCodeBlock(el, ctx) {
    var codeEl = null;
    if (getTag(el) === 'PRE') {
      codeEl = (el.querySelector && el.querySelector('code')) || el;
    } else if (el.querySelector) {
      codeEl = el.querySelector('pre code') || el.querySelector('pre') || el.querySelector('code') || el;
    } else {
      codeEl = el;
    }

    var lang = extractCodeLanguage(el, codeEl);
    var raw = (codeEl.textContent || '').replace(/\r\n/g, '\n').replace(/\u200B/g, '');
    if (raw.endsWith('\n')) {
      raw = raw.slice(0, -1);
    }

    if (ctx.inTableCell) {
      var single = raw.replace(/\s*\n\s*/g, ' ').trim();
      var inlineFence = '`'.repeat(getLongestBacktickRun(single) + 1);
      var pad = (/^`/.test(single) || /`$/.test(single)) ? ' ' : '';
      return inlineFence + pad + single + pad + inlineFence;
    }

    var fence = '`'.repeat(Math.max(3, getLongestBacktickRun(raw) + 1));
    return '\n\n' + fence + lang + '\n' + raw + '\n' + fence + '\n\n';
  }

  function collectTableRows(tableEl) {
    var headerRows = [];
    var bodyRows = [];

    var children = tableEl.children || [];
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      var ctag = getTag(child);
      if (ctag === 'THEAD') {
        var theadKids = child.children || [];
        for (var j = 0; j < theadKids.length; j++) {
          if (getTag(theadKids[j]) === 'TR') headerRows.push(theadKids[j]);
        }
      } else if (ctag === 'TBODY' || ctag === 'TFOOT') {
        var bodyKids = child.children || [];
        for (var k = 0; k < bodyKids.length; k++) {
          if (getTag(bodyKids[k]) === 'TR') bodyRows.push(bodyKids[k]);
        }
      } else if (ctag === 'TR') {
        bodyRows.push(child);
      }
    }

    if (headerRows.length === 0 && bodyRows.length === 0 && tableEl.querySelectorAll) {
      bodyRows = Array.from(tableEl.querySelectorAll('tr'));
    }

    var headerRow = headerRows.length > 0 ? headerRows[0] : bodyRows.shift();
    if (headerRows.length > 1) {
      bodyRows = headerRows.slice(1).concat(bodyRows);
    }

    return { headerRow: headerRow, bodyRows: bodyRows };
  }

  function getRowCells(trEl) {
    if (!trEl) return [];
    var cells = [];
    var children = trEl.children || [];
    for (var i = 0; i < children.length; i++) {
      var tag = getTag(children[i]);
      if (tag === 'TH' || tag === 'TD') {
        cells.push(children[i]);
      }
    }
    return cells;
  }

  function getCellAlignment(cellEl) {
    if (!cellEl) return '';
    var align = cellEl.getAttribute ? (cellEl.getAttribute('align') || '').toLowerCase().trim() : '';
    if (!align && cellEl.getAttribute) {
      var style = cellEl.getAttribute('style') || '';
      var m = style.match(/text-align\s*:\s*(left|center|right)/i);
      if (m) align = m[1].toLowerCase();
    }
    if (!align && cellEl.style && cellEl.style.textAlign) {
      align = String(cellEl.style.textAlign).toLowerCase().trim();
    }
    if (align === 'left') return ':---';
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    return '---';
  }

  function convertTableCell(cellEl, ctx) {
    var cellCtx = Object.assign({}, ctx, { inTableCell: true, inPre: false });
    var raw = convertChildren(cellEl, cellCtx);
    var cleaned = raw
      .replace(/\r\n/g, '\n')
      .replace(/\n{2,}/g, '<br>')
      .replace(/\n/g, '<br>')
      .replace(/^(?:<br>)+|(?:<br>)+$/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\|/g, '\\|')
      .trim();
    return cleaned;
  }

  function convertTable(el, ctx) {
    var tableEl = getTag(el) === 'TABLE' ? el : (el.querySelector && el.querySelector('table'));
    if (!tableEl) {
      return convertChildren(el, ctx);
    }

    var collected = collectTableRows(tableEl);
    if (!collected.headerRow) return '';

    var headerCellEls = getRowCells(collected.headerRow);
    var bodyCellElRows = collected.bodyRows.map(getRowCells);

    var maxCols = headerCellEls.length;
    for (var r = 0; r < bodyCellElRows.length; r++) {
      if (bodyCellElRows[r].length > maxCols) {
        maxCols = bodyCellElRows[r].length;
      }
    }
    if (maxCols === 0) return '';

    var headerCells = [];
    var alignments = [];
    for (var c = 0; c < maxCols; c++) {
      var hEl = headerCellEls[c];
      headerCells.push(hEl ? convertTableCell(hEl, ctx) : '');
      var al = hEl ? getCellAlignment(hEl) : '---';
      if (al === '---' && bodyCellElRows[0] && bodyCellElRows[0][c]) {
        al = getCellAlignment(bodyCellElRows[0][c]);
      }
      alignments.push(al || '---');
    }

    var lines = [];
    lines.push('| ' + headerCells.join(' | ') + ' |');
    lines.push('| ' + alignments.join(' | ') + ' |');

    for (var b = 0; b < bodyCellElRows.length; b++) {
      var rowEls = bodyCellElRows[b];
      var rowCells = [];
      for (var col = 0; col < maxCols; col++) {
        rowCells.push(rowEls[col] ? convertTableCell(rowEls[col], ctx) : '');
      }
      lines.push('| ' + rowCells.join(' | ') + ' |');
    }

    return '\n\n' + lines.join('\n') + '\n\n';
  }

  function wrapInline(content, marker) {
    var raw = String(content || '');
    var m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m) return '';
    if (!m[2]) {
      return (m[1] || m[3]) ? ' ' : '';
    }
    return m[1] + marker + m[2] + marker + m[3];
  }

  function isInlineBlockBoundary(node) {
    if (!node || node.nodeType !== ELEMENT_NODE) return false;
    var tag = getTag(node);
    return (
      tag === 'P' ||
      tag === 'UL' ||
      tag === 'OL' ||
      tag === 'BLOCKQUOTE' ||
      tag === 'PRE' ||
      tag === 'CODE-BLOCK' ||
      tag === 'TABLE' ||
      tag === 'TABLE-BLOCK' ||
      tag === 'H1' ||
      tag === 'H2' ||
      tag === 'H3' ||
      tag === 'H4' ||
      tag === 'H5' ||
      tag === 'H6' ||
      tag === 'HR' ||
      tag === 'FIGURE'
    );
  }

  function indentLines(text, indent) {
    return String(text || '')
      .split('\n')
      .map(function (line) {
        return line.trim() === '' ? '' : indent + line;
      })
      .join('\n');
  }

  function convertListItem(liEl, marker, ctx) {
    var indentPad = ' '.repeat(marker.length);
    var childNodes = getEffectiveChildren(liEl);
    var checkboxPrefix = '';

    for (var i = 0; i < childNodes.length; i++) {
      var n = childNodes[i];
      if (n.nodeType === TEXT_NODE && !n.textContent.trim()) continue;
      if (n.nodeType === ELEMENT_NODE && getTag(n) === 'INPUT' && (n.getAttribute('type') || '').toLowerCase() === 'checkbox') {
        var checked = n.checked === true || n.hasAttribute('checked');
        checkboxPrefix = checked ? '[x] ' : '[ ] ';
        childNodes.splice(i, 1);
      } else if (n.nodeType === ELEMENT_NODE && getTag(n) === 'P' && n.querySelector) {
        var innerCb = n.querySelector('input[type="checkbox"]');
        if (innerCb && n.firstChild === innerCb) {
          var cbChecked = innerCb.checked === true || innerCb.hasAttribute('checked');
          checkboxPrefix = cbChecked ? '[x] ' : '[ ] ';
        }
      }
      break;
    }

    var firstInlineParts = [];
    var blockSegments = [];
    var seenFirstBlock = false;
    var childCtx = Object.assign({}, ctx, { listDepth: (ctx.listDepth || 0) + 1 });

    for (var j = 0; j < childNodes.length; j++) {
      var child = childNodes[j];
      if (child.nodeType === TEXT_NODE) {
        if (!child.textContent.trim() && (seenFirstBlock || firstInlineParts.length === 0)) {
          continue;
        }
      }
      if (!seenFirstBlock && child.nodeType === ELEMENT_NODE && getTag(child) === 'P' && firstInlineParts.length === 0) {
        var pText = convertChildren(child, childCtx).trim();
        if (pText) {
          firstInlineParts.push(pText);
          seenFirstBlock = true;
          continue;
        }
      }
      if (!seenFirstBlock && !isInlineBlockBoundary(child)) {
        var piece = convertNode(child, childCtx);
        if (piece) firstInlineParts.push(piece);
      } else {
        seenFirstBlock = true;
        var blockPiece = convertNode(child, childCtx).trim();
        if (blockPiece) blockSegments.push(blockPiece);
      }
    }

    var firstLineText = firstInlineParts.join('').replace(/\n+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
    var out = marker + checkboxPrefix + firstLineText;

    for (var b = 0; b < blockSegments.length; b++) {
      var seg = blockSegments[b];
      var isSubList = /^(\s*)(?:- |\d+\. )/.test(seg) && seg.indexOf('\n\n') === -1;
      var indented = indentLines(seg, indentPad);
      if (isSubList && !firstLineText) {
        out = marker + checkboxPrefix + seg;
      } else if (isSubList) {
        out += (b > 0 ? '\n\n' : '\n') + indented;
      } else {
        out += (firstLineText || b > 0 ? '\n\n' : '') + indented;
      }
    }

    return out;
  }

  function convertList(listEl, ctx) {
    var ordered = getTag(listEl) === 'OL';
    var startAttr = ordered && listEl.getAttribute ? parseInt(listEl.getAttribute('start') || '1', 10) : 1;
    var counter = isNaN(startAttr) ? 1 : startAttr;

    var items = [];
    var children = listEl.children || [];
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (getTag(child) !== 'LI') continue;
      if (shouldSkipElement(child, ctx.skipElements, ctx.allowHiddenFromMessageActions)) continue;
      var marker = ordered ? (counter + '. ') : '- ';
      if (ordered) counter++;
      items.push(convertListItem(child, marker, ctx));
    }

    if (items.length === 0) return '';
    var hasMultiPara = items.some(function (item) { return item.indexOf('\n\n') !== -1; });
    var joined = items.join(hasMultiPara ? '\n\n' : '\n');
    return ctx.listDepth > 0 ? '\n' + joined + '\n' : '\n\n' + joined + '\n\n';
  }

  function convertBlockquote(el, ctx) {
    var inner = normalizeMarkdown(convertChildren(el, ctx)).trim();
    if (!inner) return '';
    var quoted = inner
      .split('\n')
      .map(function (line) {
        return line.trim() === '' ? '>' : '> ' + line;
      })
      .join('\n');
    return '\n\n' + quoted + '\n\n';
  }

  function isInsideInlineTextParagraph(el) {
    if (!el || !el.parentElement) return false;
    var p = el.parentElement;
    if (getTag(p) !== 'P') return false;
    var kids = p.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === el) continue;
      if (c.nodeType === TEXT_NODE && c.textContent && c.textContent.trim()) return true;
      if (c.nodeType === ELEMENT_NODE && getTag(c) !== 'BR' && (c.textContent || '').trim()) return true;
    }
    return false;
  }

  function emitImageMarkdown(entry, ctx) {
    var safeAlt = String(entry.alt || '').replace(/[\r\n]+/g, ' ').replace(/\]/g, '\\]').trim();
    var token;
    if (ctx.imageMode === 'embed' && entry.id) {
      token = '![' + safeAlt + '][' + entry.id + ']';
    } else {
      token = '![' + safeAlt + '](' + encodeMdUrl(entry.dataUrl || entry.src) + ')';
    }
    if (ctx.inTableCell || ctx.inLink || isInsideInlineTextParagraph(entry.element)) {
      return token;
    }
    return '\n\n' + token + '\n\n';
  }

  function resolveAltText(el) {
    var alt = '';
    if (el && el.getAttribute) {
      alt = el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    }
    alt = String(alt || '').replace(/[\r\n]+/g, ' ').trim();
    if (!alt && el && el.closest) {
      var fig = el.closest('figure');
      if (fig && fig.querySelector) {
        var cap = fig.querySelector('figcaption');
        if (cap && cap.textContent) {
          alt = cap.textContent.replace(/\s+/g, ' ').trim();
        }
      }
    }
    return alt;
  }

  function registerAndEmitMedia(info, ctx) {
    if (ctx.imageRegistry && typeof ctx.imageRegistry.register === 'function') {
      var entry = ctx.imageRegistry.register(info);
      return emitImageMarkdown(entry, ctx);
    }
    return emitImageMarkdown(info, ctx);
  }

  var SVG_STYLE_PROPS = [
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-dasharray',
    'stroke-linecap',
    'stroke-linejoin',
    'opacity',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'dominant-baseline',
    'color',
    'stop-color',
    'stop-opacity'
  ];

  var UNSAFE_SVG_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'APPLET']);

  function sanitizeSvgMarkupString(markup) {
    return String(markup || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<script\b[^>]*\/>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi, '');
  }

  function normalizeSvgDataUrl(rawUrl) {
    var s = String(rawUrl || '').trim();
    if (!/^data:image\/svg\+xml/i.test(s)) return s;
    var commaIdx = s.indexOf(',');
    if (commaIdx === -1) return s;
    var header = s.slice(0, commaIdx);
    var payload = s.slice(commaIdx + 1);

    if (/;base64$/i.test(header)) {
      return s;
    }

    var decoded = payload;
    try {
      decoded = decodeURIComponent(payload);
    } catch (_err) {
      decoded = payload;
    }
    var cleaned = sanitizeSvgMarkupString(decoded).trim();
    if (!cleaned) return '';
    if (!/\sxmlns=/.test(cleaned.slice(0, cleaned.indexOf('>') + 1))) {
      cleaned = cleaned.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    return 'data:image/svg+xml;base64,' + utf8ToBase64(cleaned);
  }

  function convertImage(el, ctx) {
    if (!isContentImg(el)) return '';
    var rawSrc = resolveImgSrc(el);
    var src = /^data:/i.test(rawSrc) || /^blob:/i.test(rawSrc) ? rawSrc : unwrapGoogleRedirect(rawSrc);
    if (/^data:image\/svg\+xml/i.test(src)) {
      src = normalizeSvgDataUrl(src);
      if (!src) return '';
    }
    var dataUrl = /^data:image\//i.test(src) ? src : null;
    return registerAndEmitMedia({
      kind: 'img',
      src: src,
      dataUrl: dataUrl,
      alt: resolveAltText(el),
      element: el
    }, ctx);
  }

  function convertPicture(el, ctx) {
    var img = el.querySelector ? el.querySelector('img') : null;
    if (img) {
      return convertImage(img, ctx);
    }
    var source = el.querySelector ? el.querySelector('source[srcset]') : null;
    if (source) {
      var best = parseBestSrcset(source.getAttribute('srcset'));
      if (best && !isFaviconUrl(best)) {
        var resolvedBest = /^data:image\/svg\+xml/i.test(best) ? normalizeSvgDataUrl(best) : unwrapGoogleRedirect(best);
        if (!resolvedBest) return '';
        return registerAndEmitMedia({
          kind: 'img',
          src: resolvedBest,
          dataUrl: /^data:image\//i.test(resolvedBest) ? resolvedBest : null,
          alt: resolveAltText(el),
          element: el
        }, ctx);
      }
    }
    return '';
  }

  function convertCanvas(el, ctx) {
    if (!isContentCanvas(el)) return '';
    var dataUrl = '';
    if (typeof el.toDataURL === 'function') {
      try {
        dataUrl = el.toDataURL('image/png');
      } catch (_err) {
        dataUrl = '';
      }
    }
    if (!dataUrl || dataUrl === 'data:,') return '';
    var alt = resolveAltText(el) || 'Chart';
    return registerAndEmitMedia({
      kind: 'canvas',
      src: dataUrl,
      dataUrl: dataUrl,
      alt: alt,
      element: el
    }, ctx);
  }

  function escapeXmlAttr(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function serializeElementMarkup(node) {
    if (!node) return '';
    if (node.nodeType === TEXT_NODE) {
      return String(node.textContent || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    if (node.nodeType !== ELEMENT_NODE) return '';

    var tag = node.tagName ? node.tagName.toLowerCase() : 'div';
    var attrs = '';
    var hasXmlns = false;
    var attrList = node.attributes || [];
    for (var i = 0; i < attrList.length; i++) {
      var aName = attrList[i].name;
      if (aName === 'xmlns') hasXmlns = true;
      attrs += ' ' + aName + '="' + escapeXmlAttr(attrList[i].value) + '"';
    }
    if (tag === 'svg' && !hasXmlns) {
      attrs += ' xmlns="http://www.w3.org/2000/svg"';
    }

    var inner = '';
    var kids = node.childNodes || [];
    for (var j = 0; j < kids.length; j++) {
      inner += serializeElementMarkup(kids[j]);
    }
    return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
  }

  function sanitizeAndInlineSvgClone(origNode, cloneNode, getCs) {
    if (!cloneNode || cloneNode.nodeType !== ELEMENT_NODE) return;

    var attrs = cloneNode.attributes ? Array.from(cloneNode.attributes) : [];
    for (var i = 0; i < attrs.length; i++) {
      var name = String(attrs[i].name || '');
      var lower = name.toLowerCase();
      var val = String(attrs[i].value || '').trim();
      if (lower.indexOf('on') === 0) {
        if (cloneNode.removeAttribute) cloneNode.removeAttribute(name);
      } else if ((lower === 'href' || lower === 'xlink:href') && /^(?:javascript|vbscript):/i.test(val)) {
        if (cloneNode.removeAttribute) cloneNode.removeAttribute(name);
      }
    }

    if (getCs && origNode && origNode.nodeType === ELEMENT_NODE) {
      try {
        var cs = getCs(origNode);
        if (cs && typeof cs.getPropertyValue === 'function') {
          var existingStyle = cloneNode.getAttribute ? (cloneNode.getAttribute('style') || '') : '';
          var styleParts = existingStyle ? [existingStyle.replace(/;+$/, '')] : [];
          for (var p = 0; p < SVG_STYLE_PROPS.length; p++) {
            var prop = SVG_STYLE_PROPS[p];
            var pVal = cs.getPropertyValue(prop);
            if (!pVal) continue;
            if (existingStyle && new RegExp('(?:^|;)\\s*' + prop + '\\s*:', 'i').test(existingStyle)) continue;
            styleParts.push(prop + ':' + pVal);
          }
          if (styleParts.length > 0 && cloneNode.setAttribute) {
            cloneNode.setAttribute('style', styleParts.join(';'));
          }
        }
      } catch (_err) {
        // Ignore computed style failures
      }
    }

    var origKids = origNode ? Array.from(origNode.childNodes || []) : [];
    var cloneKids = Array.from(cloneNode.childNodes || []);
    for (var k = cloneKids.length - 1; k >= 0; k--) {
      var cChild = cloneKids[k];
      if (cChild.nodeType === ELEMENT_NODE && UNSAFE_SVG_TAGS.has(getTag(cChild))) {
        if (cloneNode.removeChild) cloneNode.removeChild(cChild);
        continue;
      }
      var oChild = origKids[k] || null;
      if (cChild.nodeType === ELEMENT_NODE) {
        sanitizeAndInlineSvgClone(oChild, cChild, getCs);
      }
    }
  }

  function serializeSvgElement(el) {
    var target = el;
    if (el && typeof el.cloneNode === 'function') {
      try {
        target = el.cloneNode(true);
        var view = el.ownerDocument && el.ownerDocument.defaultView;
        var getCs = (view && typeof view.getComputedStyle === 'function') ? view.getComputedStyle.bind(view) : null;
        if (getCs) {
          try {
            var probeCs = getCs(el);
            if (!probeCs || typeof probeCs.getPropertyValue !== 'function') {
              getCs = null;
            }
          } catch (_e) {
            getCs = null;
          }
        }
        sanitizeAndInlineSvgClone(el, target, getCs);

        if (target.setAttribute) {
          if (!target.getAttribute('xmlns')) {
            target.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          }
          var curW = target.getAttribute('width');
          var curH = target.getAttribute('height');
          var needsW = !curW || /%$/.test(String(curW).trim());
          var needsH = !curH || /%$/.test(String(curH).trim());
          if ((needsW || needsH) && typeof el.getBoundingClientRect === 'function') {
            try {
              var rect = el.getBoundingClientRect();
              if (rect && rect.width > 0 && rect.height > 0) {
                var rw = Math.round(rect.width);
                var rh = Math.round(rect.height);
                if (needsW) target.setAttribute('width', String(rw));
                if (needsH) target.setAttribute('height', String(rh));
                if (!target.getAttribute('viewBox') && !target.getAttribute('viewbox')) {
                  target.setAttribute('viewBox', '0 0 ' + rw + ' ' + rh);
                }
              }
            } catch (_rectErr) {
              // Ignore
            }
          }
        }
      } catch (_cloneErr) {
        target = el;
      }
    }

    var raw = '';
    if (typeof XMLSerializer === 'function') {
      try {
        raw = new XMLSerializer().serializeToString(target);
      } catch (_err) {
        raw = '';
      }
    }
    if (!raw && typeof target.outerHTML === 'string' && target.outerHTML.trim()) {
      raw = target.outerHTML;
    }
    if (!raw) {
      raw = serializeElementMarkup(target);
    }
    raw = sanitizeSvgMarkupString(raw);
    if (raw && !/\sxmlns=/.test(raw.slice(0, raw.indexOf('>') + 1))) {
      raw = raw.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    return raw;
  }

  function convertSvg(el, ctx) {
    if (!isContentSvg(el)) return '';
    var markup = serializeSvgElement(el);
    if (!markup) return '';
    var dataUrl = 'data:image/svg+xml;base64,' + utf8ToBase64(markup);
    var alt = resolveAltText(el) || 'Diagram';
    return registerAndEmitMedia({
      kind: 'svg',
      src: dataUrl,
      dataUrl: dataUrl,
      alt: alt,
      element: el
    }, ctx);
  }

  function getStylePx(el, prop) {
    if (!el) return 0;
    var val = '';
    if (el.style && el.style[prop]) {
      val = String(el.style[prop]);
    } else if (el.getAttribute) {
      var styleAttr = el.getAttribute('style') || '';
      var m = styleAttr.match(new RegExp(prop + '\\s*:\\s*([\\d.]+)px', 'i'));
      if (m) return parseFloat(m[1]) || 0;
    }
    var pm = val.match(/^([\d.]+)px/i);
    return pm ? (parseFloat(pm[1]) || 0) : 0;
  }

  function isContentIframe(el) {
    if (!el || el.nodeType !== ELEMENT_NODE || getTag(el) !== 'IFRAME') return false;
    if (isHiddenByStyleOrAttr(el) || isUiChromeAncestor(el)) return false;

    var rw = 0;
    var rh = 0;
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        var rect = el.getBoundingClientRect();
        if (rect) {
          rw = rect.width || 0;
          rh = rect.height || 0;
        }
      } catch (_err) {
        // Ignore
      }
    }

    var sw = getStylePx(el, 'width');
    var sh = getStylePx(el, 'height');
    var aw = getNumericAttr(el, 'width');
    var ah = getNumericAttr(el, 'height');

    var maxW = Math.max(rw, sw, !isNaN(aw) ? aw : 0);
    var maxH = Math.max(rh, sh, !isNaN(ah) ? ah : 0);

    if ((maxW > 0 && maxW <= 40) || (maxH > 0 && maxH <= 40)) {
      return false;
    }

    var src = el.getAttribute ? (el.getAttribute('src') || '') : '';
    var inPreview = !!(el.closest && el.closest('web-preview, .attachment-container'));
    if (inPreview || /usercontent\.goog|gemini-code-immersive|chart|preview/i.test(src)) {
      return true;
    }
    return (maxW >= 100 && maxH >= 100) || (maxH >= 100 && maxW === 0);
  }

  function convertIframe(el, ctx) {
    if (!isContentIframe(el)) return '';
    var alt = '';
    if (el.closest) {
      var fig = el.closest('figure');
      if (fig && fig.querySelector) {
        var cap = fig.querySelector('figcaption');
        if (cap && cap.textContent) {
          alt = cap.textContent.replace(/\s+/g, ' ').trim();
        }
      }
    }
    var src = el.getAttribute ? (el.getAttribute('src') || '') : '';
    var entry = ctx.imageRegistry && typeof ctx.imageRegistry.register === 'function'
      ? ctx.imageRegistry.register({
        kind: 'iframe',
        src: src,
        dataUrl: null,
        alt: alt,
        element: el
      })
      : null;

    if (!entry || !entry.id) return '';
    var safeAlt = String(entry.alt || '').replace(/[\r\n]+/g, ' ').replace(/\]/g, '\\]').trim();
    var token = '![' + safeAlt + '][' + entry.id + ']';
    if (ctx.inTableCell || ctx.inLink) return token;
    return '\n\n' + token + '\n\n';
  }

  function convertWebPreview(el, ctx) {
    var iframe = el.querySelector ? el.querySelector('iframe') : null;
    if (iframe && isContentIframe(iframe)) {
      return convertIframe(iframe, ctx);
    }
    var media = extractOnlyMedia(el, ctx);
    if (media) return media;
    return '';
  }

  function extractOnlyMedia(el, ctx) {
    if (!el || el.nodeType !== ELEMENT_NODE) return '';
    if (isHiddenByStyleOrAttr(el) || isUiChromeAncestor(el)) return '';

    var tag = getTag(el);
    if (tag === 'IMG') return convertImage(el, ctx);
    if (tag === 'PICTURE') return convertPicture(el, ctx);
    if (tag === 'CANVAS') return convertCanvas(el, ctx);
    if (tag === 'SVG') return convertSvg(el, ctx);

    var bgUrl = extractBgImageUrl(el);
    if (bgUrl) {
      var unwrappedBg = /^data:|^blob:/i.test(bgUrl) ? bgUrl : unwrapGoogleRedirect(bgUrl);
      return registerAndEmitMedia({
        kind: 'bg',
        src: unwrappedBg,
        dataUrl: /^data:image\//i.test(unwrappedBg) ? unwrappedBg : null,
        alt: resolveAltText(el),
        element: el
      }, ctx);
    }

    var parts = [];
    var kids = getEffectiveChildren(el);
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === ELEMENT_NODE) {
        var piece = extractOnlyMedia(kids[i], ctx);
        if (piece) parts.push(piece);
      }
    }
    return parts.join('');
  }

  function convertLink(el, ctx) {
    var rawHref = el.getAttribute ? (el.getAttribute('href') || '').trim() : '';
    var linkCtx = Object.assign({}, ctx, { inLink: true });
    var label = convertChildren(el, linkCtx)
      .replace(/[\r\n]+/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    if (!rawHref || /^(?:javascript|vbscript|data):/i.test(rawHref)) {
      return label;
    }

    var unwrapped = unwrapGoogleRedirect(rawHref);
    var isPureImageToken = /^!\[(?:\\\]|[^\]])*\](?:\[[^\]]+\]|\([^)]+\))$/.test(label);
    if (isPureImageToken) {
      if (rawHref === '#' || unwrapped.indexOf('gemini.google.com') !== -1) {
        return ctx.inTableCell ? label : '\n\n' + label + '\n\n';
      }
      // Check if anchor points directly to the image asset itself
      var imgEl = el.querySelector && el.querySelector('img');
      if (imgEl) {
        var imgSrc = unwrapGoogleRedirect(resolveImgSrc(imgEl));
        if (imgSrc && imgSrc === unwrapped) {
          return ctx.inTableCell ? label : '\n\n' + label + '\n\n';
        }
      }
      var linkedImg = '[' + label + '](' + encodeMdUrl(unwrapped) + ')';
      return ctx.inTableCell ? linkedImg : '\n\n' + linkedImg + '\n\n';
    }

    if (!label) {
      if (ctx.imageMode === 'exclude' && el.querySelector && el.querySelector('img, picture, canvas, svg')) {
        return '';
      }
      label = (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || unwrapped;
    }
    var safeLabel = label.replace(/\]/g, '\\]');
    return '[' + safeLabel + '](' + encodeMdUrl(unwrapped) + ')';
  }

  function convertChildren(node, ctx) {
    var parts = [];
    var children = getEffectiveChildren(node);
    for (var i = 0; i < children.length; i++) {
      var out = convertNode(children[i], ctx);
      if (out) parts.push(out);
    }
    return parts.join('');
  }

  function formatPlanStepDescriptionText(raw) {
    var lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var prevKind = 'empty';

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/[ \t]+$/, '');
      if (!line.trim()) {
        if (out.length > 0 && out[out.length - 1] !== '') {
          out.push('');
        }
        prevKind = 'empty';
        continue;
      }

      var indentMatch = line.match(/^([ \t]*)/);
      var rawIndent = indentMatch ? indentMatch[1].replace(/\t/g, '  ').length : 0;
      var content = line.slice(indentMatch ? indentMatch[1].length : 0).replace(/[ \t]{2,}/g, ' ').trim();

      var isParenItem = /^\((?:\d+|[a-zA-Z]{1,3}|[ivxlcdmIVXLCDM]+)\)\s+/.test(content);
      var isMdListItem = /^(?:[-*+]|\d+[.)])\s+/.test(content);

      if (isParenItem || isMdListItem) {
        var depth = rawIndent === 0 ? 0 : Math.min(3, Math.ceil(rawIndent / 3));
        var prefix = '  '.repeat(depth);
        var formatted = isParenItem ? (prefix + '- ' + content) : (prefix + content);
        if (prevKind === 'text' && out.length > 0 && out[out.length - 1] !== '') {
          out.push('');
        }
        out.push(formatted);
        prevKind = 'list';
      } else {
        if (prevKind === 'list' && out.length > 0 && out[out.length - 1] !== '') {
          out.push('');
        } else if (prevKind === 'text' && out.length > 0) {
          out[out.length - 1] = out[out.length - 1] + '  ';
        }
        out.push(content);
        prevKind = 'text';
      }
    }

    var joined = out.join('\n').trim();
    return joined ? '\n\n' + joined + '\n\n' : '';
  }

  function convertNode(node, ctx) {
    if (!node) return '';

    if (node.nodeType === TEXT_NODE) {
      var text = node.textContent || '';
      if (ctx.inPre) return text;
      if (ctx.preserveLineBreaks) {
        return text.replace(/\r\n?/g, '\n');
      }
      return text.replace(/[\r\n\t ]+/g, ' ');
    }

    if (node.nodeType === DOCUMENT_NODE || node.nodeType === DOCUMENT_FRAGMENT_NODE) {
      return convertChildren(node, ctx);
    }

    if (node.nodeType !== ELEMENT_NODE) return '';

    // 1. Check math BEFORE aria-hidden="true" (KaTeX visual spans often carry aria-hidden)
    if (isMathElement(node)) {
      return convertMathElement(node, ctx);
    }

    // 2. Check citations BEFORE generic <button>, <sup>, and <a>
    if (isCitationElement(node)) {
      return formatCitationElement(node, ctx);
    }

    // 3. Rescue images/charts wrapped inside <button> or [aria-hidden="true"] without leaking button labels
    if (ctx.imageMode !== 'exclude' && !isHiddenByStyleOrAttr(node) && !isExtensionUi(node) && !(ctx.skipElements && ctx.skipElements.has(node))) {
      var tagPre = getTag(node);
      var ariaHiddenPre = node.getAttribute && String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true';
      if ((tagPre === 'BUTTON' || ariaHiddenPre) && hasContentMedia(node)) {
        return extractOnlyMedia(node, ctx);
      }
    }

    // 4. Skip noise / hidden UI chrome
    if (shouldSkipElement(node, ctx.skipElements, ctx.allowHiddenFromMessageActions)) {
      return '';
    }

    var tag = getTag(node);

    // 5. Media elements (images, pictures, canvases, diagrams, preview iframes, CSS background media)
    if (ctx.imageMode === 'exclude') {
      if (
        tag === 'WEB-PREVIEW' ||
        tag === 'IFRAME' ||
        tag === 'IMG' ||
        tag === 'PICTURE' ||
        tag === 'CANVAS' ||
        tag === 'SVG' ||
        tag === 'SINGLE-IMAGE' ||
        tag === 'GENERATED-IMAGE'
      ) {
        return '';
      }
      if (
        tag === 'FIGURE' &&
        node.querySelector &&
        node.querySelector('img, picture, canvas, svg, iframe, web-preview, single-image, generated-image') &&
        !node.querySelector('table, table-block, pre, code-block, blockquote, ul, ol')
      ) {
        return '';
      }
    } else {
      if (tag === 'WEB-PREVIEW') {
        return convertWebPreview(node, ctx);
      }
      if (tag === 'IFRAME') {
        return convertIframe(node, ctx);
      }
      if (tag === 'IMG') {
        return convertImage(node, ctx);
      }
      if (tag === 'PICTURE') {
        return convertPicture(node, ctx);
      }
      if (tag === 'CANVAS') {
        return convertCanvas(node, ctx);
      }
      if (tag === 'SVG') {
        return convertSvg(node, ctx);
      }

      var bgUrl = extractBgImageUrl(node);
      if (bgUrl) {
        var unwrappedBg = /^data:|^blob:/i.test(bgUrl) ? bgUrl : unwrapGoogleRedirect(bgUrl);
        if (/^data:image\/svg\+xml/i.test(unwrappedBg)) {
          unwrappedBg = normalizeSvgDataUrl(unwrappedBg);
        }
        if (unwrappedBg) {
          return registerAndEmitMedia({
            kind: 'bg',
            src: unwrappedBg,
            dataUrl: /^data:image\//i.test(unwrappedBg) ? unwrappedBg : null,
            alt: resolveAltText(node),
            element: node
          }, ctx);
        }
      }
    }

    // 6. Code blocks
    if (tag === 'CODE-BLOCK' || hasClass(node, 'code-block') || tag === 'PRE') {
      return convertCodeBlock(node, ctx);
    }

    // 7. Tables
    if (tag === 'TABLE-BLOCK' || tag === 'TABLE') {
      return convertTable(node, ctx);
    }

    // 8. Headings
    if (/^H[1-6]$/.test(tag)) {
      var level = parseInt(tag[1], 10);
      var hText = convertChildren(node, ctx)
        .replace(/[\r\n]+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+#+$/, '')
        .trim();
      if (!hText) return '';
      if (ctx.inTableCell) return '**' + hText + '**';
      return '\n\n' + '#'.repeat(level) + ' ' + hText + '\n\n';
    }
    var roleAttr = node.getAttribute ? (node.getAttribute('role') || '').toLowerCase().trim() : '';
    if (roleAttr === 'heading') {
      var ariaLevelRaw = node.getAttribute ? parseInt(node.getAttribute('aria-level') || '3', 10) : 3;
      var ariaLevel = isNaN(ariaLevelRaw) ? 3 : Math.min(6, Math.max(1, ariaLevelRaw));
      var ariaHText = convertChildren(node, ctx)
        .replace(/[\r\n]+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+#+$/, '')
        .trim();
      if (!ariaHText) return '';
      if (ctx.inTableCell) return '**' + ariaHText + '**';
      return '\n\n' + '#'.repeat(ariaLevel) + ' ' + ariaHText + '\n\n';
    }

    // 9. Lists
    if (tag === 'UL' || tag === 'OL') {
      return convertList(node, ctx);
    }
    if (tag === 'LI') {
      return convertListItem(node, '- ', ctx);
    }

    // 10. Blockquotes
    if (tag === 'BLOCKQUOTE') {
      return convertBlockquote(node, ctx);
    }

    // 11. Figures and captions
    if (tag === 'FIGCAPTION') {
      var capText = convertChildren(node, ctx).replace(/\s+/g, ' ').trim();
      if (!capText) return '';
      return ctx.inTableCell ? '*' + capText + '*' : '\n\n*' + capText + '*\n\n';
    }

    // 12. Breaks and horizontal rules
    if (tag === 'BR') {
      return ctx.inTableCell ? '<br>' : '  \n';
    }
    if (tag === 'HR') {
      return ctx.inTableCell ? ' ' : '\n\n---\n\n';
    }

    // 13. Inline formatting
    if (tag === 'STRONG' || tag === 'B') {
      return wrapInline(convertChildren(node, ctx), '**');
    }
    if (tag === 'EM' || tag === 'I') {
      return wrapInline(convertChildren(node, ctx), '*');
    }
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
      return wrapInline(convertChildren(node, ctx), '~~');
    }
    if (tag === 'CODE') {
      var rawCode = (node.textContent || '').replace(/[\r\n]+/g, ' ').replace(/\u200B/g, '');
      if (!rawCode) return '';
      var codeFence = '`'.repeat(getLongestBacktickRun(rawCode) + 1);
      var pad = (/^`/.test(rawCode) || /`$/.test(rawCode) || (/^\s/.test(rawCode) && /\s$/.test(rawCode) && rawCode.trim() !== '')) ? ' ' : '';
      return codeFence + pad + rawCode + pad + codeFence;
    }
    if (tag === 'SUP' || tag === 'SUB') {
      var innerSup = convertChildren(node, ctx).trim();
      if (!innerSup) return '';
      var lowerTag = tag.toLowerCase();
      return '<' + lowerTag + '>' + innerSup + '</' + lowerTag + '>';
    }
    if (tag === 'A') {
      return convertLink(node, ctx);
    }
    if (tag === 'INPUT') {
      if ((node.getAttribute && (node.getAttribute('type') || '').toLowerCase()) === 'checkbox') {
        return (node.checked === true || node.hasAttribute('checked')) ? '[x] ' : '[ ] ';
      }
      return '';
    }

    // 13b. Research plan step titles & multi-line step descriptions
    if (hasClass(node, 'research-step-title')) {
      var stepTitle = convertChildren(node, ctx)
        .replace(/[\r\n]+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      if (!stepTitle) return '';
      return ctx.inTableCell ? '**' + stepTitle + '**' : '\n\n### ' + stepTitle + '\n\n';
    }
    if (
      hasClass(node, 'research-step-description') &&
      !(node.querySelector && node.querySelector('p, ul, ol, h1, h2, h3, h4, h5, h6, table, pre, blockquote'))
    ) {
      var planStepRaw = convertChildren(node, Object.assign({}, ctx, { preserveLineBreaks: true }));
      return formatPlanStepDescriptionText(planStepRaw);
    }

    // 14. Paragraphs and generic block/inline containers
    if (tag === 'P') {
      var pBody = convertChildren(node, ctx).replace(/[ \t]+$/g, '').trim();
      if (!pBody) return '';
      return ctx.inTableCell ? pBody + '<br>' : '\n\n' + pBody + '\n\n';
    }

    var content = convertChildren(node, ctx);
    if (!content.trim()) {
      return content.indexOf(' ') !== -1 && !BLOCK_TAGS.has(tag) ? ' ' : '';
    }

    if (BLOCK_TAGS.has(tag)) {
      var trimmedBlock = content.trim();
      if (!trimmedBlock) return '';
      return ctx.inTableCell ? trimmedBlock + '<br>' : '\n\n' + trimmedBlock + '\n\n';
    }

    return content;
  }

  /**
   * Normalizes spacing and newlines across a converted Markdown document while
   * preserving fenced code blocks and intentional hard line breaks (`  \n`).
   * @param {string} raw
   * @returns {string}
   */
  function normalizeMarkdown(raw) {
    var lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    var out = [];
    var inFence = false;
    var fenceChar = '';
    var fenceLen = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fm = line.match(/^(`{3,}|~{3,})/);
      if (fm) {
        var marker = fm[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
          inFence = false;
        }
        out.push(line);
        continue;
      }

      if (inFence) {
        out.push(line);
        continue;
      }

      var hasHardBreak = /  $/.test(line) && line.trim().length > 0;
      var trimmedRight = line.replace(/[ \t]+$/, '');
      if (!trimmedRight) {
        out.push('');
        continue;
      }
      if (/^ [^ \-*>\d]/.test(trimmedRight) && !/^  /.test(trimmedRight)) {
        trimmedRight = trimmedRight.replace(/^ +/, '');
      }
      out.push(hasHardBreak ? trimmedRight + '  ' : trimmedRight);
    }

    var joined = out.join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return joined ? joined + '\n' : '';
  }

  /**
   * Converts a DOM element or document fragment into clean GitHub-Flavored Markdown.
   * @param {Node} rootNode
   * @param {object} [options]
   * @returns {string}
   */
  function htmlNodeToMarkdown(rootNode, options) {
    if (!rootNode) return '';
    var opts = options || {};
    var ctx = {
      citationStyle: opts.citationStyle || 'inline',
      imageMode: opts.imageMode || 'embed',
      sourceRegistry: opts.sourceRegistry || null,
      imageRegistry: opts.imageRegistry || null,
      skipElements: opts.skipElements || null,
      allowHiddenFromMessageActions: !!opts.allowHiddenFromMessageActions,
      preserveLineBreaks: false,
      inPre: false,
      inTableCell: false,
      inLink: false,
      listDepth: 0
    };

    var raw = convertNode(rootNode, ctx);
    return normalizeMarkdown(raw);
  }

  var api = {
    htmlNodeToMarkdown: htmlNodeToMarkdown,
    normalizeMarkdown: normalizeMarkdown,
    encodeMdUrl: encodeMdUrl,
    getEffectiveChildren: getEffectiveChildren,
    isContentImg: isContentImg,
    isContentCanvas: isContentCanvas,
    isContentSvg: isContentSvg
  };

  root.GeminiMdExporter = Object.assign(root.GeminiMdExporter || {}, api);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

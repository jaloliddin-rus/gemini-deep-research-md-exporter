(function (root) {
  'use strict';

  var shared = root.GeminiMdExporter || {};
  if ((!shared.unwrapGoogleRedirect || !shared.htmlNodeToMarkdown) && typeof require === 'function') {
    try {
      shared = Object.assign({}, require('./shared.js'), require('./converter.js'), shared);
    } catch (_err) {
      // Ignore in browser contexts
    }
  }

  var DEFAULT_SETTINGS = shared.DEFAULT_SETTINGS || {
    settingsVersion: 2,
    citationStyle: 'inline',
    imageMode: 'embed',
    includeSources: true,
    includeFrontmatter: false,
    saveAs: true,
    showInPageButton: true
  };
  var slugifyFilename = shared.slugifyFilename;
  var unwrapGoogleRedirect = shared.unwrapGoogleRedirect;
  var getDomain = shared.getDomain;
  var escapeYamlString = shared.escapeYamlString;
  var computeStats = shared.computeStats;
  var htmlNodeToMarkdown = shared.htmlNodeToMarkdown;
  var encodeMdUrl = shared.encodeMdUrl || function (u) { return u; };

  function getTag(el) {
    return el && el.tagName ? el.tagName.toUpperCase() : '';
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var view = el.ownerDocument && el.ownerDocument.defaultView;
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return false;
      if (cur.getAttribute && String(cur.getAttribute('aria-hidden') || '').toLowerCase() === 'true') {
        return false;
      }
      var styleAttr = cur.getAttribute ? (cur.getAttribute('style') || '') : '';
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return false;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;

      if (view && typeof view.getComputedStyle === 'function') {
        try {
          var cs = view.getComputedStyle(cur);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch (_err) {
          // Ignore detached elements
        }
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }
    return true;
  }

  function isDescendantOf(node, ancestor) {
    if (!node || !ancestor) return false;
    if (node === ancestor) return true;
    var cur = node.parentNode;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  /**
   * Queries elements matching a CSS selector across Light DOM and open Shadow DOM trees.
   * @param {Element|Document} rootNode
   * @param {string} selector
   * @returns {Array<Element>}
   */
  function querySelectorAllDeep(rootNode, selector) {
    var results = [];
    var seen = new Set();

    function collectFromScope(scope) {
      if (!scope) return;
      if (scope.querySelectorAll) {
        try {
          var direct = Array.from(scope.querySelectorAll(selector));
          for (var i = 0; i < direct.length; i++) {
            if (!seen.has(direct[i])) {
              seen.add(direct[i]);
              results.push(direct[i]);
            }
          }
        } catch (_err) {
          // Ignore selector errors on partial roots
        }
      }

      var allNodes = scope.querySelectorAll ? Array.from(scope.querySelectorAll('*')) : [];
      for (var j = 0; j < allNodes.length; j++) {
        if (allNodes[j].shadowRoot) {
          collectFromScope(allNodes[j].shadowRoot);
        }
      }
    }

    collectFromScope(rootNode);
    return results;
  }

  var CLEAN_TEXT_SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'MODEL-THOUGHTS',
    'TOOLBAR',
    'BUTTON',
    'MAT-ICON',
    'DEEP-RESEARCH-SOURCE-LISTS',
    'SOURCES-LIST',
    'TABLE-FOOTER',
    'EXPORT-TO-DOCS-BUTTON',
    'EXPORT-TO-SHEETS-BUTTON',
    'COPY-BUTTON',
    'MESSAGE-ACTIONS',
    'RESPONSE-FEEDBACK',
    'IMMERSIVE-CONTENT-ACTIONS'
  ]);

  var CLEAN_TEXT_SKIP_CLASS_RE = /\b(thoughts-container|thinking-container|unused-sources|code-block-decoration|code-block-header|table-footer|action-buttons|toolbar|cdk-visually-hidden|visually-hidden|sr-only)\b/i;

  function getMeaningfulWordCount(el) {
    if (!el) return 0;
    var text = (el.textContent || '').trim();
    if (!text) return 0;
    return text.split(/\s+/).length;
  }

  function collectCleanTextChunks(node, skipElements, chunks) {
    if (!node) return;
    if (node.nodeType === 3) {
      var txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) chunks.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;
    if (skipElements && skipElements.has(node)) return;
    if (node.getAttribute && node.getAttribute('data-gemini-md-exporter')) return;

    var tag = getTag(node);
    if (CLEAN_TEXT_SKIP_TAGS.has(tag)) return;
    if (node.hasAttribute && node.hasAttribute('hidden')) return;
    if (node.getAttribute && String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return;

    var styleAttr = node.getAttribute ? (node.getAttribute('style') || '') : '';
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return;
    if (node.style && (node.style.display === 'none' || node.style.visibility === 'hidden')) return;

    var cls = typeof node.className === 'string' ? node.className : '';
    if (cls && CLEAN_TEXT_SKIP_CLASS_RE.test(cls)) return;

    var children = node.childNodes || [];
    for (var i = 0; i < children.length; i++) {
      collectCleanTextChunks(children[i], skipElements, chunks);
    }
  }

  function getCleanWordCount(el, skipElements) {
    if (!el) return 0;
    var chunks = [];
    collectCleanTextChunks(el, skipElements || null, chunks);
    if (chunks.length === 0) return 0;
    var joined = chunks.join(' ').trim();
    if (!joined) return 0;
    return joined.split(/\s+/).length;
  }

  function extractInlineSnippet(el, skipElements, maxLen) {
    var limit = typeof maxLen === 'number' && maxLen > 10 ? maxLen : 52;
    if (!el) return '';
    var chunks = [];
    collectCleanTextChunks(el, skipElements || null, chunks);
    var text = chunks.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length <= limit) return text;
    var slice = text.slice(0, limit);
    var lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > Math.floor(limit * 0.5)) {
      slice = slice.slice(0, lastSpace);
    }
    return slice.replace(/[\s,.;:–-]+$/, '') + '…';
  }

  function isBoilerplateInlineResponse(node, turnPanel, cleanWordCount) {
    if (!node) return true;
    var hasStructure = !!(
      node.querySelector &&
      node.querySelector('h1, h2, h3, h4, h5, h6, table, table-block, pre, code-block, ul, ol')
    );
    if (hasStructure) return false;

    var hasEntryChip = !!(
      (turnPanel && turnPanel.querySelector && turnPanel.querySelector('deep-research-entry-chip, immersive-entry-chip')) ||
      (node.querySelector && node.querySelector('deep-research-entry-chip, immersive-entry-chip'))
    );
    if (hasEntryChip && cleanWordCount < 80) {
      return true;
    }

    if (cleanWordCount < 40) {
      return true;
    }

    return false;
  }

  function cleanPageTitle(raw) {
    return String(raw || '')
      .replace(/\s*[-|–]\s*Google Gemini\s*$/i, '')
      .replace(/\s*[-|–]\s*Gemini\s*$/i, '')
      .trim();
  }

  /**
   * Resolves the best report title from panel chrome, headings, or document.title.
   * @param {Element|null} panelEl
   * @param {Element|null} contentEl
   * @param {Document} doc
   * @returns {string}
   */
  function extractTitle(panelEl, contentEl, doc) {
    var headerSelectors = [
      '.title-text',
      '.panel-title',
      'toolbar .title',
      'header h1',
      '[data-test-id="report-title"]',
      '[data-test-id*="title"]'
    ];

    if (panelEl && panelEl.querySelector) {
      for (var i = 0; i < headerSelectors.length; i++) {
        var hdr = panelEl.querySelector(headerSelectors[i]);
        if (hdr && (!contentEl || contentEl === panelEl || !isDescendantOf(hdr, contentEl))) {
          var hdrText = (hdr.textContent || '').replace(/\s+/g, ' ').trim();
          if (hdrText && !/^(gemini|deep research|export|share)$/i.test(hdrText)) {
            return hdrText;
          }
        }
      }
    }

    if (contentEl && contentEl.querySelector) {
      var firstH1 = contentEl.querySelector('h1');
      if (firstH1) {
        var h1Text = (firstH1.textContent || '').replace(/\s+/g, ' ').trim();
        if (h1Text) return h1Text;
      }
      var firstH2 = contentEl.querySelector('h2');
      if (firstH2) {
        var h2Text = (firstH2.textContent || '').replace(/\s+/g, ' ').trim();
        if (h2Text) return h2Text;
      }
    }

    var docTitle = cleanPageTitle(doc && doc.title ? doc.title : '');
    if (docTitle && !/^gemini$/i.test(docTitle)) {
      return docTitle;
    }
    return '';
  }

  function isInsidePanelChromeOrSources(node, panelEl) {
    var cur = node;
    while (cur && cur !== panelEl && cur.nodeType === 1) {
      var tag = getTag(cur);
      if (
        tag === 'TOOLBAR' ||
        tag === 'HEADER' ||
        tag === 'FOOTER' ||
        tag === 'MODEL-THOUGHTS' ||
        tag === 'IMMERSIVE-CONTENT-ACTIONS' ||
        tag === 'DEEP-RESEARCH-SOURCE-LISTS' ||
        tag === 'SOURCES-LIST' ||
        tag === 'MAT-ICON'
      ) {
        return true;
      }
      var cls = typeof cur.className === 'string' ? cur.className : '';
      if (/\b(extended-response-toolbar|toolbar|sources-list|source-list|action-buttons|footer-row|thoughts-container)\b/i.test(cls)) {
        return true;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }
    return false;
  }

  function hasSiblingContentOutside(panelEl, matchEl) {
    if (!panelEl || !matchEl || matchEl === panelEl) return false;

    // 1. Check for multiple separate structured/message/prose blocks inside the same panel
    var blocks = panelEl.querySelectorAll
      ? Array.from(panelEl.querySelectorAll('.structured-content-container, message-content, response-element:not(.no-md), h1, h2, h3, p, pre, table-block'))
      : [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (!isElementVisible(b) || isInsidePanelChromeOrSources(b, panelEl)) continue;
      if (b.closest && b.closest('web-preview')) continue;
      if (!isDescendantOf(b, matchEl) && !isDescendantOf(matchEl, b) && getMeaningfulWordCount(b) > 0) {
        return true;
      }
    }

    // 2. Check for sibling media/figures/charts inside the panel outside matchEl (including open shadow DOM)
    var mediaNodes = querySelectorAllDeep(panelEl, 'img, canvas, single-image, generated-image, figure, web-preview, iframe');
    for (var j = 0; j < mediaNodes.length; j++) {
      var m = mediaNodes[j];
      if (isDescendantOf(m, matchEl)) continue;
      if (isInsidePanelChromeOrSources(m, panelEl)) continue;
      return true;
    }

    return false;
  }

  function pickPanelContentElement(panelEl) {
    if (!panelEl) return null;
    var selectors = [
      '.structured-content-container',
      'message-content',
      '.markdown-main-panel',
      '.markdown',
      'response-element:not(.no-md)',
      '.immersive-editor .ProseMirror',
      '.ProseMirror',
      ':scope > div.container'
    ];
    for (var i = 0; i < selectors.length; i++) {
      var found = panelEl.querySelector ? panelEl.querySelector(selectors[i]) : null;
      if (found && isElementVisible(found) && getMeaningfulWordCount(found) > 0) {
        if (selectors[i] !== ':scope > div.container' && hasSiblingContentOutside(panelEl, found)) {
          var container = panelEl.querySelector(':scope > div.container, .container, .content-container');
          if (container && isElementVisible(container) && !hasSiblingContentOutside(panelEl, container)) {
            return container;
          }
          return panelEl;
        }
        return found;
      }
    }
    var children = panelEl.children || [];
    for (var j = 0; j < children.length; j++) {
      var child = children[j];
      var cTag = getTag(child);
      if (cTag === 'HEADER' || cTag === 'TOOLBAR' || !isElementVisible(child)) continue;
      if (child.querySelector && (child.querySelector('h1, h2, h3, p') || child.querySelector('img, figure, canvas')) && (getMeaningfulWordCount(child) > 0 || hasSiblingContentOutside(panelEl, child))) {
        return child;
      }
    }
    return panelEl;
  }

  function collectPanelChromeNodes(panelEl, contentEl) {
    var chromeNodes = new Set();
    if (!panelEl || !panelEl.querySelectorAll) return chromeNodes;

    var toolbars = Array.from(panelEl.querySelectorAll('toolbar, .extended-response-toolbar, [role="toolbar"]'));
    for (var i = 0; i < toolbars.length; i++) {
      if (isDescendantOf(toolbars[i], contentEl)) {
        chromeNodes.add(toolbars[i]);
      }
    }

    var headers = Array.from(panelEl.querySelectorAll('header'));
    for (var j = 0; j < headers.length; j++) {
      var hdr = headers[j];
      if (isDescendantOf(hdr, contentEl)) {
        if (hdr.querySelector && hdr.querySelector('.title-text, .panel-title, [data-test-id*="title"], export-to-docs-button, [aria-label*="export to docs" i]')) {
          chromeNodes.add(hdr);
        }
      }
    }
    return chromeNodes;
  }

  function cleanSourceTitle(rawTitle, url) {
    var title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (title && title !== url) {
      return title;
    }
    return getDomain(url) || url;
  }

  function isTrailingHeading(headingEl, contentEl) {
    if (!headingEl || !contentEl) return false;
    var allEls = contentEl.querySelectorAll ? Array.from(contentEl.querySelectorAll('*')) : [];
    var idx = allEls.indexOf(headingEl);
    if (idx === -1) return false;
    for (var i = idx + 1; i < allEls.length; i++) {
      var el = allEls[i];
      if (isDescendantOf(el, headingEl)) continue;
      var tag = getTag(el);
      if (/^H[1-6]$/.test(tag)) {
        return false;
      }
    }
    return true;
  }

  function extractExplicitBibliography(contentEl) {
    var nodes = [];
    var entries = [];
    if (!contentEl || !contentEl.querySelectorAll) {
      return { hasInlineBibliography: false, nodes: nodes, entries: entries };
    }

    var headings = Array.from(contentEl.querySelectorAll('h1, h2, h3'));
    var bibHeading = null;
    for (var i = headings.length - 1; i >= 0; i--) {
      var text = (headings[i].textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(works cited|sources|sources used|references|bibliography)$/i.test(text)) {
        if (isTrailingHeading(headings[i], contentEl)) {
          bibHeading = headings[i];
          break;
        }
      }
    }

    if (!bibHeading) {
      return { hasInlineBibliography: false, nodes: nodes, entries: entries };
    }

    var sibling = bibHeading.nextElementSibling;
    var foundList = false;
    while (sibling) {
      var sTag = getTag(sibling);
      if (sTag === 'OL' || sTag === 'UL' || sTag === 'DEEP-RESEARCH-SOURCE-LISTS' || sTag === 'SOURCES-LIST') {
        foundList = true;
        nodes.push(sibling);
        var items = sibling.querySelectorAll ? Array.from(sibling.querySelectorAll('li, browse-web-item')) : [];
        if (items.length === 0 && sibling.querySelectorAll) {
          items = Array.from(sibling.querySelectorAll('a[href]'));
        }
        for (var j = 0; j < items.length; j++) {
          var item = items[j];
          var link = getTag(item) === 'A' ? item : (item.querySelector && item.querySelector('a[href]'));
          if (link) {
            var rawHref = (link.getAttribute('href') || '').trim();
            if (rawHref && rawHref !== '#' && !/^(?:javascript|vbscript|data):/i.test(rawHref)) {
              var unwrapped = unwrapGoogleRedirect(rawHref);
              var title = (link.textContent || '').replace(/\s+/g, ' ').trim();
              if (!title || title === unwrapped) {
                title = (item.textContent || '').replace(/\s+/g, ' ').trim();
              }
              entries.push({ url: unwrapped, title: cleanSourceTitle(title, unwrapped) });
            }
          }
        }
      } else if (sTag === 'DIV' && sibling.querySelector && sibling.querySelector('ol, ul, a[href]')) {
        foundList = true;
        nodes.push(sibling);
        var divLinks = Array.from(sibling.querySelectorAll('a[href]'));
        for (var k = 0; k < divLinks.length; k++) {
          var dl = divLinks[k];
          var href = (dl.getAttribute('href') || '').trim();
          if (href && href !== '#' && !/^(?:javascript|vbscript|data):/i.test(href)) {
            var cleanUrl = unwrapGoogleRedirect(href);
            entries.push({ url: cleanUrl, title: cleanSourceTitle(dl.textContent, cleanUrl) });
          }
        }
      } else if ((sibling.textContent || '').trim()) {
        break;
      }
      sibling = sibling.nextElementSibling;
    }

    if (foundList) {
      nodes.unshift(bibHeading);
      return { hasInlineBibliography: true, nodes: nodes, entries: entries };
    }
    return { hasInlineBibliography: false, nodes: [], entries: [] };
  }

  function collectVisibleTextChunks(node, chunks) {
    if (!node) return;
    if (node.nodeType === 3) {
      var txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) chunks.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;

    var tag = getTag(node);
    if (tag === 'IMG' || tag === 'SVG' || tag === 'MAT-ICON' || tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE') {
      return;
    }
    if (node.hasAttribute && node.hasAttribute('hidden')) return;
    if (node.getAttribute && String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return;
    var cls = typeof node.className === 'string' ? node.className : '';
    if (/\b(cdk-visually-hidden|visually-hidden|sr-only)\b/i.test(cls)) return;

    var children = node.childNodes || [];
    for (var i = 0; i < children.length; i++) {
      collectVisibleTextChunks(children[i], chunks);
    }
  }

  function extractCleanLinkTitle(itemEl, linkEl, url) {
    var root = linkEl || itemEl;
    var rawChunks = [];
    collectVisibleTextChunks(root, rawChunks);

    if (rawChunks.length === 0 && itemEl && itemEl !== root) {
      collectVisibleTextChunks(itemEl, rawChunks);
    }

    var domain = (getDomain(url) || '').toLowerCase();
    var filtered = [];
    for (var i = 0; i < rawChunks.length; i++) {
      var chunk = rawChunks[i]
        .replace(/\bopens?\s+in\s+a\s+new\s+(?:window|tab)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!chunk) continue;
      filtered.push(chunk);
    }

    var nonDomain = filtered.filter(function (c) {
      return c.toLowerCase().replace(/^www\./, '') !== domain;
    });

    var chosen = nonDomain.length > 0 ? nonDomain : filtered;
    var joined = chosen.join(' ').replace(/\s+/g, ' ').trim();

    if (domain && joined.toLowerCase().indexOf(domain) === 0 && joined.length > domain.length) {
      var rest = joined.slice(domain.length).replace(/^[\s\-:|]+/, '').trim();
      if (rest) joined = rest;
    }

    if (!joined && linkEl && linkEl.getAttribute) {
      joined = (linkEl.getAttribute('aria-label') || linkEl.getAttribute('title') || '')
        .replace(/\bopens?\s+in\s+a\s+new\s+(?:window|tab)\b/gi, '')
        .trim();
    }
    return cleanSourceTitle(joined, url);
  }

  function extractEntriesFromSourceContainer(container) {
    var entries = [];
    if (!container || !container.querySelectorAll) return entries;

    var containerCls = typeof container.className === 'string' ? container.className : '';
    if (/\b(?:unused-sources|not-used)\b/i.test(containerCls)) {
      return entries;
    }

    var scope = container;
    var usedSection = container.querySelector('.used-sources, .sources-used, [data-test-id*="used"]');
    if (usedSection && usedSection.querySelector && usedSection.querySelector('a[href]')) {
      scope = usedSection;
    }

    var webItems = Array.from(scope.querySelectorAll('browse-web-item, li, .source-item, .source-card'));
    if (webItems.length > 0) {
      for (var i = 0; i < webItems.length; i++) {
        var item = webItems[i];
        if (item.closest && item.closest('.unused-sources, [class*="unused-source"]')) continue;
        var a = item.querySelector ? item.querySelector('a[href]') : null;
        if (!a) continue;
        var rawHref = (a.getAttribute('href') || '').trim();
        if (!rawHref || rawHref === '#' || /^(?:javascript|vbscript|data):/i.test(rawHref)) continue;
        var url = unwrapGoogleRedirect(rawHref);
        entries.push({
          url: url,
          title: extractCleanLinkTitle(item, a, url),
          sourceId: item.getAttribute ? (item.getAttribute('data-source-id') || item.getAttribute('id') || '') : ''
        });
      }
      return entries;
    }

    var links = Array.from(scope.querySelectorAll('a[href]'));
    for (var j = 0; j < links.length; j++) {
      var link = links[j];
      if (link.closest && link.closest('.unused-sources, [class*="unused-source"]')) continue;
      var href = (link.getAttribute('href') || '').trim();
      if (!href || href === '#' || /^(?:javascript|vbscript|data):/i.test(href)) continue;
      var unwrapped = unwrapGoogleRedirect(href);
      entries.push({
        url: unwrapped,
        title: extractCleanLinkTitle(link, link, unwrapped),
        sourceId: link.getAttribute ? (link.getAttribute('data-source-id') || '') : ''
      });
    }
    return entries;
  }

  function parseIndicesFromText(text) {
    var nums = [];
    var cleaned = String(text || '').replace(/[\[\]()]/g, ' ').trim();
    if (!cleaned) return nums;

    var parts = cleaned.split(/[,;\s]+/);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      var rangeMatch = part.match(/^(\d+)[–-](\d+)$/);
      if (rangeMatch) {
        var start = parseInt(rangeMatch[1], 10);
        var end = parseInt(rangeMatch[2], 10);
        if (end >= start && end - start <= 10) {
          for (var n = start; n <= end; n++) nums.push(n);
          continue;
        }
      }
      if (/^\d+$/.test(part)) {
        nums.push(parseInt(part, 10));
      }
    }
    return nums;
  }

  /**
   * Builds a unified citation and source registry across trailing bibliographies,
   * Deep Research source-list panels, and inline citation chips.
   * @param {Element} contentEl
   * @param {Element|null} panelEl
   */
  function createSourceRegistry(contentEl, panelEl) {
    var sources = [];
    var byUrl = new Map();
    var byIndex = new Map();
    var bySourceId = new Map();
    var skipElements = new Set();

    function registerSource(url, title, sourceId) {
      if (!url) return null;
      var cleanUrl = unwrapGoogleRedirect(url);
      if (!cleanUrl || cleanUrl === '#' || /^(?:javascript|vbscript|data):/i.test(cleanUrl)) return null;

      var existing = byUrl.get(cleanUrl);
      if (existing) {
        if ((!existing.title || existing.title === existing.domain) && title) {
          existing.title = cleanSourceTitle(title, cleanUrl);
        }
        if (sourceId && !bySourceId.has(sourceId)) {
          bySourceId.set(sourceId, existing);
        }
        return existing;
      }

      var entry = {
        index: sources.length + 1,
        url: cleanUrl,
        title: cleanSourceTitle(title, cleanUrl),
        domain: getDomain(cleanUrl)
      };
      sources.push(entry);
      byUrl.set(cleanUrl, entry);
      byIndex.set(entry.index, entry);
      if (sourceId) {
        bySourceId.set(sourceId, entry);
      }
      return entry;
    }

    var inlineBib = extractExplicitBibliography(contentEl);
    for (var b = 0; b < inlineBib.entries.length; b++) {
      registerSource(inlineBib.entries[b].url, inlineBib.entries[b].title);
    }

    var sourceListSelector = 'deep-research-source-lists, sources-list, .sources-list, [data-test-id*="source-list"], [class*="source-list"]';
    var roots = [panelEl, contentEl].filter(Boolean);
    var matchedContainers = [];
    for (var r = 0; r < roots.length; r++) {
      var rootEl = roots[r];
      if (!rootEl.querySelectorAll) continue;
      var foundContainers = Array.from(rootEl.querySelectorAll(sourceListSelector));
      for (var c = 0; c < foundContainers.length; c++) {
        var fc = foundContainers[c];
        skipElements.add(fc);
        if (matchedContainers.indexOf(fc) === -1) {
          matchedContainers.push(fc);
        }
      }
    }
    for (var mc = 0; mc < matchedContainers.length; mc++) {
      var container = matchedContainers[mc];
      var cCls = typeof container.className === 'string' ? container.className : '';
      if (/\b(?:unused-sources|not-used)\b/i.test(cCls)) continue;
      var hasAncestorInMatched = matchedContainers.some(function (other) {
        return other !== container && isDescendantOf(container, other);
      });
      if (hasAncestorInMatched) continue;
      var containerEntries = extractEntriesFromSourceContainer(container);
      for (var e = 0; e < containerEntries.length; e++) {
        registerSource(containerEntries[e].url, containerEntries[e].title, containerEntries[e].sourceId);
      }
    }

    if (contentEl && contentEl.querySelectorAll) {
      var inlineAnchors = Array.from(contentEl.querySelectorAll(
        'source-footnote a[href], sources-carousel-inline a[href], inline-citation a[href], citation-chip a[href], [data-citation-id] a[href], [data-turn-source-index] a[href], [data-source-id] a[href], sup a[href]'
      ));
      for (var ia = 0; ia < inlineAnchors.length; ia++) {
        var anc = inlineAnchors[ia];
        var inBib = inlineBib.nodes.some(function (n) { return isDescendantOf(anc, n); });
        var inSkip = Array.from(skipElements).some(function (n) { return isDescendantOf(anc, n); });
        if (inBib || inSkip) continue;

        var rawHref = (anc.getAttribute('href') || '').trim();
        if (!rawHref || rawHref === '#' || /^(?:javascript|vbscript|data):/i.test(rawHref)) continue;
        var label = anc.getAttribute('title') || anc.getAttribute('aria-label') || '';
        if (/^\s*\[?\d+\]?\s*$/.test(label)) label = '';
        registerSource(rawHref, label);
      }
    }

    // Detect whether data-turn-source-index is 0-based (min == 0) or 1-based (live Gemini Deep Research uses 1..N)
    var turnIndexOffset = 0;
    if (contentEl && contentEl.querySelectorAll) {
      var allTurnNodes = Array.from(contentEl.querySelectorAll('[data-turn-source-index]'));
      var minTurnIdx = Infinity;
      for (var ti = 0; ti < allTurnNodes.length; ti++) {
        var tNode = allTurnNodes[ti];
        if (Array.from(skipElements).some(function (n) { return isDescendantOf(tNode, n); })) continue;
        var rawTurnAttr = (tNode.getAttribute('data-turn-source-index') || '').trim();
        if (/^\d+$/.test(rawTurnAttr)) {
          var tVal = parseInt(rawTurnAttr, 10);
          if (tVal < minTurnIdx) minTurnIdx = tVal;
        }
      }
      if (minTurnIdx === 0) {
        turnIndexOffset = 1;
      }
    }

    function resolveCitationNode(el) {
      if (!el) return [];
      var resolved = [];
      var seenIndices = new Set();

      function pushItem(item) {
        if (!item || seenIndices.has(item.index)) return;
        seenIndices.add(item.index);
        resolved.push(item);
      }

      var anchors = [];
      if (getTag(el) === 'A' && el.hasAttribute && el.hasAttribute('href')) {
        anchors.push(el);
      } else if (el.querySelectorAll) {
        anchors = Array.from(el.querySelectorAll('a[href]'));
      }

      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i];
        var href = (a.getAttribute('href') || '').trim();
        if (!href || href === '#' || /^(?:javascript|vbscript|data):/i.test(href)) continue;
        var titleAttr = a.getAttribute('title') || a.getAttribute('aria-label') || '';
        if (/^\s*\[?\d+\]?\s*$/.test(titleAttr)) titleAttr = '';
        var entry = registerSource(href, titleAttr);
        if (entry) {
          pushItem({ index: entry.index, url: entry.url, title: entry.title });
        }
      }
      if (resolved.length > 0) {
        return resolved;
      }

      var sourceId = el.getAttribute ? (el.getAttribute('data-source-id') || el.getAttribute('data-citation-id') || '') : '';
      if (sourceId && bySourceId.has(sourceId)) {
        var idEntry = bySourceId.get(sourceId);
        pushItem({ index: idEntry.index, url: idEntry.url, title: idEntry.title });
        return resolved;
      }

      // Check data-turn-source-index on node itself or child elements (e.g. <source-footnote><sup data-turn-source-index="8"></sup></source-footnote>)
      var turnNodes = [];
      if (el.hasAttribute && el.hasAttribute('data-turn-source-index')) {
        turnNodes.push(el);
      }
      if (el.querySelectorAll) {
        var childTurnNodes = Array.from(el.querySelectorAll('[data-turn-source-index]'));
        for (var ct = 0; ct < childTurnNodes.length; ct++) {
          if (turnNodes.indexOf(childTurnNodes[ct]) === -1) {
            turnNodes.push(childTurnNodes[ct]);
          }
        }
      }
      if (turnNodes.length > 0) {
        for (var tn = 0; tn < turnNodes.length; tn++) {
          var rawTurn = (turnNodes[tn].getAttribute('data-turn-source-index') || '').trim();
          if (/^\d+$/.test(rawTurn)) {
            var idx = parseInt(rawTurn, 10) + turnIndexOffset;
            var hitByTurn = byIndex.get(idx);
            pushItem({
              index: idx,
              url: hitByTurn ? hitByTurn.url : null,
              title: hitByTurn ? hitByTurn.title : null
            });
          }
        }
        if (resolved.length > 0) {
          return resolved;
        }
      }

      var nums = parseIndicesFromText(el.textContent || '');
      if (nums.length > 0) {
        for (var j = 0; j < nums.length; j++) {
          var num = nums[j];
          var hit = byIndex.get(num);
          pushItem({
            index: num,
            url: hit ? hit.url : null,
            title: hit ? hit.title : null
          });
        }
        return resolved;
      }

      return resolved;
    }

    return {
      get sources() { return sources.slice(); },
      hasInlineBibliography: inlineBib.hasInlineBibliography,
      inlineBibliographyNodes: inlineBib.nodes,
      skipElements: skipElements,
      resolveCitationNode: resolveCitationNode
    };
  }

  /**
   * Collects and deduplicates image/diagram/chart assets with deterministic image1..imageN IDs.
   */
  function createImageRegistry() {
    var images = [];
    var byKey = new Map();

    function register(info) {
      var item = info || {};
      var key = item.dataUrl || item.src || '';
      if (key && byKey.has(key)) {
        var existing = byKey.get(key);
        if (!existing.alt && item.alt) {
          existing.alt = item.alt;
        }
        if (!existing.element && item.element) {
          existing.element = item.element;
        }
        return existing;
      }

      var entry = {
        id: 'image' + (images.length + 1),
        alt: item.alt || '',
        src: item.src || '',
        kind: item.kind || 'img',
        element: item.element || null,
        dataUrl: item.dataUrl || null
      };
      images.push(entry);
      if (key) {
        byKey.set(key, entry);
      }
      return entry;
    }

    return {
      get images() { return images.slice(); },
      register: register
    };
  }

  function formatImageDefinitions(images) {
    if (!images || images.length === 0) return '';
    return images.map(function (img) {
      var target = img.dataUrl || encodeMdUrl(img.src);
      return '[' + img.id + ']: <' + target + '>';
    }).join('\n');
  }

  /**
   * Replaces reference-style image target lines `[imageN]: <...>` with resolved data URIs.
   * @param {string} markdown
   * @param {object} resolvedById
   * @returns {string}
   */
  function applyResolvedImageDataUrls(markdown, resolvedById) {
    if (!markdown || !resolvedById) return markdown;
    var lines = String(markdown).split('\n');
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
        continue;
      }
      if (inFence) continue;

      var m = line.match(/^\[(image\d+)\]:\s*<([^>]*)>\s*$/);
      if (m && Object.prototype.hasOwnProperty.call(resolvedById, m[1]) && resolvedById[m[1]]) {
        lines[i] = '[' + m[1] + ']: <' + resolvedById[m[1]] + '>';
      }
    }
    return lines.join('\n');
  }

  function hasClosedResearchCard(doc) {
    if (!doc || !doc.querySelectorAll) return false;
    var chips = Array.from(doc.querySelectorAll('deep-research-entry-chip, immersive-entry-chip, [data-test-id*="deep-research"]'));
    for (var i = 0; i < chips.length; i++) {
      if (isElementVisible(chips[i])) return true;
    }
    var buttons = Array.from(doc.querySelectorAll('button, [role="button"]'));
    for (var j = 0; j < buttons.length; j++) {
      var btn = buttons[j];
      if (!isElementVisible(btn)) continue;
      var txt = (btn.textContent || '').trim();
      if (/^open$/i.test(txt)) {
        var card = btn.closest && (btn.closest('model-response, .response-container, immersive-entry-chip, deep-research-entry-chip') || btn.parentElement);
        if (card && /deep research|report|sources/i.test(card.textContent || '')) {
          return true;
        }
      }
    }
    return false;
  }

  function findExportDocsHeuristicPanels(doc, coveredPanels) {
    var results = [];
    if (!doc || !doc.querySelectorAll) return results;

    var exportButtons = Array.from(doc.querySelectorAll('export-to-docs-button, [data-test-id*="export-to-docs"]'));
    var allButtons = Array.from(doc.querySelectorAll('button, [role="button"]'));
    for (var i = 0; i < allButtons.length; i++) {
      var b = allButtons[i];
      var txt = (b.textContent || '').trim();
      var aria = b.getAttribute ? (b.getAttribute('aria-label') || '') : '';
      if (/export to docs/i.test(txt) || /export to docs/i.test(aria)) {
        exportButtons.push(b);
      }
    }

    var seenPanels = new Set();
    for (var j = 0; j < exportButtons.length; j++) {
      var btn = exportButtons[j];
      if (!isElementVisible(btn)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(btn, p); })) continue;

      var cur = btn.parentElement;
      for (var depth = 0; depth < 10 && cur && getTag(cur) !== 'BODY' && cur.id !== 'chat-history'; depth++) {
        var headings = cur.querySelectorAll ? cur.querySelectorAll('h1, h2, h3') : [];
        var paras = cur.querySelectorAll ? cur.querySelectorAll('p') : [];
        if (headings.length >= 1 && (paras.length >= 2 || getMeaningfulWordCount(cur) >= 120)) {
          if (!seenPanels.has(cur) && !coveredPanels.some(function (p) { return isDescendantOf(cur, p) || isDescendantOf(p, cur); })) {
            seenPanels.add(cur);
            results.push(cur);
          }
          break;
        }
        cur = cur.parentElement;
      }
    }
    return results;
  }

  /**
   * Scans the DOM and returns prioritized extraction candidates.
   * @param {Document} doc
   * @returns {Array<object>}
   */
  function detectCandidates(doc) {
    if (!doc || !doc.querySelectorAll) {
      var empty = [];
      empty.needsOpenHint = false;
      return empty;
    }

    var candidates = [];
    var coveredPanels = [];
    var coveredContents = [];

    function registerCandidate(id, kind, label, confidence, panelEl, contentEl) {
      var title = extractTitle(panelEl, contentEl, doc);
      var reg = createSourceRegistry(contentEl, panelEl);
      var skipElements = new Set(reg.skipElements);
      var chromeNodes = collectPanelChromeNodes(panelEl, contentEl);
      chromeNodes.forEach(function (n) { skipElements.add(n); });

      var wordCount = getCleanWordCount(contentEl, skipElements);
      if (wordCount === 0 && getMeaningfulWordCount(contentEl) > 0 && contentEl && contentEl.querySelector && contentEl.querySelector('img, canvas, svg, iframe, web-preview')) {
        wordCount = getMeaningfulWordCount(contentEl);
      }

      var displayTitle = title || 'Untitled Report';
      if (kind === 'inline-response' && contentEl) {
        var hasH12 = !!(contentEl.querySelector && contentEl.querySelector('h1, h2'));
        if (!hasH12) {
          var firstH3 = contentEl.querySelector ? contentEl.querySelector('h3') : null;
          var h3Text = firstH3 ? (firstH3.textContent || '').replace(/\s+/g, ' ').trim() : '';
          if (h3Text) {
            displayTitle = h3Text;
            if (!title || title === cleanPageTitle(doc && doc.title ? doc.title : '')) {
              title = h3Text;
            }
          } else {
            var snippet = extractInlineSnippet(contentEl, skipElements, 52);
            if (snippet) {
              displayTitle = snippet;
            }
          }
        }
      }

      var candidate = {
        id: id,
        kind: kind,
        label: label,
        confidence: confidence,
        panelEl: panelEl,
        contentEl: contentEl,
        title: title || 'Untitled Report',
        displayTitle: displayTitle,
        wordCount: wordCount,
        sourceCount: reg.sources.length,
        needsOpenHint: false
      };
      candidates.push(candidate);
      if (panelEl) coveredPanels.push(panelEl);
      if (contentEl) coveredContents.push(contentEl);
    }

    // Priority 1: Deep Research Immersive Panel
    var drPanels = Array.from(doc.querySelectorAll('deep-research-immersive-panel'));
    for (var i = 0; i < drPanels.length; i++) {
      var drPanel = drPanels[i];
      if (!isElementVisible(drPanel)) continue;
      var drContent = pickPanelContentElement(drPanel);
      if (!drContent || getMeaningfulWordCount(drContent) === 0) continue;
      registerCandidate('deep-research-' + i, 'deep-research-panel', 'Deep Research Panel', 'high', drPanel, drContent);
    }

    // Priority 2: Canvas / Extended Response Panel
    var canvasPanels = Array.from(doc.querySelectorAll('extended-response-panel, immersive-panel'));
    for (var j = 0; j < canvasPanels.length; j++) {
      var cPanel = canvasPanels[j];
      if (!isElementVisible(cPanel)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(cPanel, p) || isDescendantOf(p, cPanel); })) continue;
      var cContent = pickPanelContentElement(cPanel);
      if (!cContent || getMeaningfulWordCount(cContent) === 0) continue;
      registerCandidate('canvas-' + j, 'canvas-panel', 'Canvas Panel', 'high', cPanel, cContent);
    }

    var proseMirrors = Array.from(doc.querySelectorAll('.immersive-editor .ProseMirror'));
    for (var k = 0; k < proseMirrors.length; k++) {
      var pm = proseMirrors[k];
      if (!isElementVisible(pm) || getMeaningfulWordCount(pm) === 0) continue;
      if (coveredContents.some(function (c) { return isDescendantOf(pm, c) || isDescendantOf(c, pm); })) continue;
      var pmPanel = (pm.closest && pm.closest('extended-response-panel, immersive-panel, .immersive-editor')) || pm.parentElement;
      if (coveredPanels.some(function (p) { return isDescendantOf(pm, p); })) continue;
      registerCandidate('canvas-pm-' + k, 'canvas-panel', 'Canvas Panel', 'high', pmPanel, pm);
    }

    // Priority 3: Export-to-Docs heuristic panel
    var heuristicPanels = findExportDocsHeuristicPanels(doc, coveredPanels);
    for (var h = 0; h < heuristicPanels.length; h++) {
      var hPanel = heuristicPanels[h];
      var hContent = pickPanelContentElement(hPanel);
      if (!hContent || getMeaningfulWordCount(hContent) === 0) continue;
      registerCandidate('export-heuristic-' + h, 'export-heuristic', 'Research Panel', 'medium', hPanel, hContent);
    }

    var hasPanelCandidate = candidates.some(function (c) {
      return c.confidence === 'high' || c.confidence === 'medium';
    });

    // Priority 4: Inline chat responses
    var inlineNodes = Array.from(doc.querySelectorAll('model-response message-content, #chat-history message-content, model-response .markdown-main-panel, model-response .markdown, message-content, .markdown-main-panel, .markdown'));
    var inlineCandidates = [];
    var seenInline = [];

    for (var m = 0; m < inlineNodes.length; m++) {
      var node = inlineNodes[m];
      if (!isElementVisible(node)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(node, p); })) continue;
      if (coveredContents.some(function (c) { return isDescendantOf(node, c) || isDescendantOf(c, node); })) continue;
      if (seenInline.some(function (s) { return isDescendantOf(node, s) || isDescendantOf(s, node); })) continue;

      var cloneCheck = node.textContent || '';
      var thoughts = node.querySelectorAll ? Array.from(node.querySelectorAll('model-thoughts, .thoughts-container, .thinking-container')) : [];
      var thoughtChars = thoughts.reduce(function (acc, t) { return acc + (t.textContent || '').trim().length; }, 0);
      var effectiveLen = cloneCheck.trim().length - thoughtChars;
      if (effectiveLen < 15) continue;

      var cleanWords = getCleanWordCount(node, null);
      var turnPanel = (node.closest && node.closest('model-response, .response-container')) || node.parentElement;
      if (hasPanelCandidate && isBoilerplateInlineResponse(node, turnPanel, cleanWords)) {
        seenInline.push(node);
        continue;
      }

      seenInline.push(node);
      inlineCandidates.push({
        domIndex: m,
        panelEl: turnPanel,
        contentEl: node,
        wordCount: cleanWords
      });
    }

    inlineCandidates.sort(function (a, b) {
      var aSubstantial = a.wordCount >= 80 ? 1 : 0;
      var bSubstantial = b.wordCount >= 80 ? 1 : 0;
      if (aSubstantial !== bSubstantial) return bSubstantial - aSubstantial;
      if (b.wordCount !== a.wordCount && Math.abs(b.wordCount - a.wordCount) > 30) {
        return b.wordCount - a.wordCount;
      }
      return b.domIndex - a.domIndex;
    });

    for (var ic = 0; ic < inlineCandidates.length; ic++) {
      var entry = inlineCandidates[ic];
      registerCandidate('inline-' + ic, 'inline-response', 'Inline Response', 'low', entry.panelEl, entry.contentEl);
    }

    var needsOpenHint = !hasPanelCandidate && hasClosedResearchCard(doc);

    var view = doc.defaultView;
    if (view && typeof view.getSelection === 'function') {
      try {
        var sel = view.getSelection();
        var selText = sel ? sel.toString().trim() : '';
        if (sel && sel.rangeCount > 0 && selText.length > 20 && typeof doc.createElement === 'function') {
          var selContainer = doc.createElement('div');
          selContainer.appendChild(sel.getRangeAt(0).cloneContents());
          candidates.push({
            id: 'selection',
            kind: 'selection',
            label: 'Selected Text',
            confidence: 'low',
            panelEl: null,
            contentEl: selContainer,
            title: 'Selected Excerpt',
            displayTitle: 'Selected Excerpt',
            wordCount: getCleanWordCount(selContainer, null),
            sourceCount: 0,
            needsOpenHint: false
          });
        }
      } catch (_err) {
        // Ignore selection access errors
      }
    }

    for (var ci = 0; ci < candidates.length; ci++) {
      candidates[ci].needsOpenHint = needsOpenHint;
    }
    candidates.needsOpenHint = needsOpenHint;
    return candidates;
  }

  function formatBibliographySection(sources, citationStyle) {
    if (!sources || sources.length === 0) return '';
    if (citationStyle === 'footnotes') {
      var defs = sources.map(function (src) {
        return '[^' + src.index + ']: [' + src.title.replace(/\]/g, '\\]') + '](' + encodeMdUrl(src.url) + ')';
      });
      return '\n\n---\n\n' + defs.join('\n') + '\n';
    }
    var lines = sources.map(function (src) {
      return src.index + '. [' + src.title.replace(/\]/g, '\\]') + '](' + encodeMdUrl(src.url) + ')';
    });
    return '\n\n---\n\n## Sources\n\n' + lines.join('\n') + '\n';
  }

  function buildFrontmatter(title, url, exportedAt, sourcesCount) {
    var lines = [
      '---',
      'title: "' + escapeYamlString(title || 'Gemini Deep Research Report') + '"',
      'source: "' + escapeYamlString(url || 'https://gemini.google.com/') + '"',
      'exported_at: "' + escapeYamlString(exportedAt) + '"',
      'generator: "Gemini Deep Research"',
      'sources_count: ' + (Number(sourcesCount) || 0),
      '---',
      '',
      ''
    ];
    return lines.join('\n');
  }

  /**
   * Extracts the active or requested Deep Research report into clean Markdown.
   * @param {Document} doc
   * @param {object} [options]
   * @returns {object}
   */
  function extractReport(doc, options) {
    var opts = Object.assign({}, DEFAULT_SETTINGS, options || {});
    var candidates = detectCandidates(doc);

    if (candidates.length === 0) {
      return {
        ok: false,
        needsOpenHint: !!candidates.needsOpenHint,
        error: candidates.needsOpenHint
          ? 'Open the Deep Research report panel first to extract the full report.'
          : 'No Gemini Deep Research report or response found on this page.'
      };
    }

    var candidate = null;
    if (opts.candidateId) {
      for (var i = 0; i < candidates.length; i++) {
        if (candidates[i].id === opts.candidateId) {
          candidate = candidates[i];
          break;
        }
      }
    }
    if (!candidate) {
      candidate = candidates[0];
    }

    var registry = createSourceRegistry(candidate.contentEl, candidate.panelEl);
    var imageRegistry = createImageRegistry();
    var skipElements = new Set(registry.skipElements);

    var chromeNodes = collectPanelChromeNodes(candidate.panelEl, candidate.contentEl);
    chromeNodes.forEach(function (n) { skipElements.add(n); });

    if (opts.citationStyle === 'footnotes' && registry.hasInlineBibliography) {
      for (var n = 0; n < registry.inlineBibliographyNodes.length; n++) {
        skipElements.add(registry.inlineBibliographyNodes[n]);
      }
    }

    var body = htmlNodeToMarkdown(candidate.contentEl, {
      citationStyle: opts.citationStyle,
      imageMode: opts.imageMode || 'embed',
      sourceRegistry: registry,
      imageRegistry: imageRegistry,
      skipElements: skipElements
    });

    var title = candidate.title && candidate.title !== 'Untitled Report'
      ? candidate.title
      : extractTitle(candidate.panelEl, candidate.contentEl, doc);

    var md = body.trim();
    if (title && !/^#\s+/.test(md)) {
      md = md ? '# ' + title + '\n\n' + md : '# ' + title;
    }

    var sources = registry.sources;
    if (opts.citationStyle === 'footnotes' && sources.length > 0) {
      md += formatBibliographySection(sources, 'footnotes').trimEnd();
    } else if (opts.includeSources && !registry.hasInlineBibliography && sources.length > 0) {
      md += formatBibliographySection(sources, opts.citationStyle).trimEnd();
    }

    var images = imageRegistry.images;
    var hasCapturedIframe = images.some(function (img) { return img.kind === 'iframe'; });
    if (images.length > 0 && ((opts.imageMode || 'embed') === 'embed' || hasCapturedIframe)) {
      md += '\n\n' + formatImageDefinitions(images);
    }

    var exportedAt = new Date().toISOString();
    var pageUrl = (doc && doc.location && doc.location.href) ? doc.location.href : 'https://gemini.google.com/';
    if (opts.includeFrontmatter) {
      md = buildFrontmatter(title, pageUrl, exportedAt, sources.length) + md;
    }

    if (md && !md.endsWith('\n')) {
      md += '\n';
    }

    var filename = slugifyFilename(title, exportedAt);
    var stats = computeStats(md, sources.length, images.length);

    return {
      ok: true,
      markdown: md,
      filename: filename,
      title: title || 'Gemini Deep Research Report',
      candidate: {
        id: candidate.id,
        kind: candidate.kind,
        label: candidate.label,
        confidence: candidate.confidence,
        title: candidate.title,
        displayTitle: candidate.displayTitle || candidate.title,
        wordCount: stats.words,
        sourceCount: sources.length
      },
      candidates: candidates.map(function (c) {
        return {
          id: c.id,
          kind: c.kind,
          label: c.label,
          confidence: c.confidence,
          title: c.title,
          displayTitle: c.displayTitle || c.title,
          wordCount: c.id === candidate.id ? stats.words : c.wordCount,
          sourceCount: c.sourceCount
        };
      }),
      needsOpenHint: !!candidates.needsOpenHint,
      stats: stats,
      sourcesCount: sources.length,
      imagesCount: images.length,
      imageAssets: images
    };
  }

  var api = {
    detectCandidates: detectCandidates,
    extractReport: extractReport,
    createSourceRegistry: createSourceRegistry,
    createImageRegistry: createImageRegistry,
    applyResolvedImageDataUrls: applyResolvedImageDataUrls,
    extractTitle: extractTitle,
    hasClosedResearchCard: hasClosedResearchCard,
    querySelectorAllDeep: querySelectorAllDeep
  };

  root.GeminiMdExporter = Object.assign(root.GeminiMdExporter || {}, api);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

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
    includePrompt: false,
    includeResearchPlan: false,
    includeReport: true,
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
    'GEM-ICON',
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

  function isButtonDisabled(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled === true) return true;
    if (el.hasAttribute && el.hasAttribute('disabled')) return true;
    if (el.getAttribute && String(el.getAttribute('aria-disabled') || '').toLowerCase() === 'true') {
      return true;
    }
    var innerBtn = el.querySelector && getTag(el) !== 'BUTTON' ? el.querySelector('button') : null;
    if (innerBtn) {
      if (innerBtn.disabled === true) return true;
      if (innerBtn.hasAttribute && innerBtn.hasAttribute('disabled')) return true;
      if (innerBtn.getAttribute && String(innerBtn.getAttribute('aria-disabled') || '').toLowerCase() === 'true') {
        return true;
      }
    }
    return false;
  }

  var LOADING_CLASS_RE = /\b(streaming|generating|loading|in-progress|researching)\b/i;

  function hasActiveLoadingIndicator(panelEl, contentEl) {
    var roots = [panelEl, contentEl].filter(Boolean);
    for (var r = 0; r < roots.length; r++) {
      var node = roots[r];
      if (!node || node.nodeType !== 1) continue;
      if (node.getAttribute && String(node.getAttribute('aria-busy') || '').toLowerCase() === 'true') {
        return true;
      }
      var cls = typeof node.className === 'string' ? node.className : '';
      if (cls && LOADING_CLASS_RE.test(cls)) {
        return true;
      }
    }

    var scope = panelEl || contentEl;
    if (!scope || !scope.querySelectorAll) return false;
    var indicators = Array.from(scope.querySelectorAll(
      'mat-progress-bar, mat-spinner, mat-progress-spinner, [role="progressbar"], [aria-busy="true"], ' +
      'deep-research-progress, research-progress, .loading-indicator, .progress-bar, .shimmer, .skeleton, ' +
      '.streaming-indicator, .generating'
    ));
    for (var i = 0; i < indicators.length; i++) {
      var ind = indicators[i];
      if (!isElementVisible(ind)) continue;
      if (ind.getAttribute && ind.getAttribute('data-gemini-md-exporter')) continue;
      return true;
    }
    return false;
  }

  var EXPORT_ICON_NAMES = new Set(['share', 'ios_share', 'download', 'docs', 'export_notes']);

  function inspectPanelToolbarExportState(panelEl) {
    var result = {
      hasExportControl: false,
      hasEnabledExportControl: false,
      hasDisabledExportControl: false
    };
    if (!panelEl || !panelEl.querySelectorAll) return result;

    var toolbars = Array.from(panelEl.querySelectorAll('toolbar, .extended-response-toolbar, header, [role="toolbar"]'));
    if (toolbars.length === 0) return result;

    for (var t = 0; t < toolbars.length; t++) {
      var tb = toolbars[t];
      if (!isElementVisible(tb)) continue;
      var controls = Array.from(tb.querySelectorAll(
        'export-to-docs-button, share-button, [data-test-id*="export"], [data-test-id*="share"], button, [role="button"]'
      ));
      for (var c = 0; c < controls.length; c++) {
        var ctrl = controls[c];
        if (!isElementVisible(ctrl)) continue;
        if (ctrl.getAttribute && ctrl.getAttribute('data-gemini-md-exporter')) continue;
        if (ctrl.closest && ctrl.closest('[data-gemini-md-exporter]')) continue;

        var tag = getTag(ctrl);
        var testId = ctrl.getAttribute ? (ctrl.getAttribute('data-test-id') || '') : '';
        var aria = ctrl.getAttribute ? (ctrl.getAttribute('aria-label') || '') : '';
        var txt = (ctrl.textContent || '').replace(/\s+/g, ' ').trim();

        var isExport =
          tag === 'EXPORT-TO-DOCS-BUTTON' ||
          tag === 'SHARE-BUTTON' ||
          /export|share/i.test(testId) ||
          /\b(share\s*&\s*export|export\s+to\s+docs|share|export)\b/i.test(aria) ||
          /\b(share\s*&\s*export|export\s+to\s+docs|share|export)\b/i.test(txt);

        if (!isExport && ctrl.querySelectorAll) {
          var icons = Array.from(ctrl.querySelectorAll('mat-icon'));
          for (var ic = 0; ic < icons.length; ic++) {
            var iconName = (icons[ic].textContent || '').trim().toLowerCase();
            if (EXPORT_ICON_NAMES.has(iconName)) {
              isExport = true;
              break;
            }
          }
        }

        if (!isExport) continue;
        result.hasExportControl = true;
        if (isButtonDisabled(ctrl)) {
          result.hasDisabledExportControl = true;
        } else {
          result.hasEnabledExportControl = true;
        }
      }
    }
    return result;
  }

  function hasVisibleStopButton(rootEl, isDocLevel) {
    if (!rootEl || !rootEl.querySelectorAll) return false;
    var candidates = Array.from(rootEl.querySelectorAll(
      '[data-test-id*="stop"], button[aria-label*="stop" i], [role="button"][aria-label*="stop" i], .stop-button, .stop-icon, button, [role="button"]'
    ));
    var seen = new Set();

    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (seen.has(el)) continue;
      seen.add(el);
      if (!isElementVisible(el)) continue;
      if (isButtonDisabled(el)) continue;
      if (el.getAttribute && el.getAttribute('data-gemini-md-exporter')) continue;
      if (el.closest && el.closest('[data-gemini-md-exporter], tts-control, audio, video')) continue;

      var testId = el.getAttribute ? (el.getAttribute('data-test-id') || '') : '';
      var aria = el.getAttribute ? (el.getAttribute('aria-label') || '') : '';
      var txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      var cls = typeof el.className === 'string' ? el.className : '';
      var combined = (aria + ' ' + txt + ' ' + testId).trim();

      if (isDocLevel && /\b(tts|audio|listen|speech|voice|video|media|play|pause|mic|microphone|dictat)\b/i.test(combined)) {
        continue;
      }

      var hasStopTestId = /stop/i.test(testId);
      var hasStopClass = /\b(stop-button|stop-icon)\b/i.test(cls);
      var hasStopIcon = false;
      if (el.querySelectorAll) {
        var icons = Array.from(el.querySelectorAll('mat-icon'));
        for (var j = 0; j < icons.length; j++) {
          var iName = (icons[j].textContent || '').trim().toLowerCase();
          if (iName === 'stop' || iName === 'stop_circle') {
            hasStopIcon = true;
            break;
          }
        }
      }

      if (isDocLevel) {
        var explicitStopLabel = /\bstop(?:\s+(?:generating|response|research|streaming|creating|answering))?\b/i.test(aria) ||
          /^\s*stop(?:\s+(?:generating|response|research|streaming))?\s*$/i.test(txt);
        if (hasStopTestId || hasStopClass || explicitStopLabel) {
          return true;
        }
      } else {
        if (hasStopTestId || hasStopClass || hasStopIcon || /\b(stop|cancel\s+research)\b/i.test(aria) || /^\s*(stop|cancel\s+research)\s*$/i.test(txt)) {
          return true;
        }
      }
    }
    return false;
  }

  function isPreReportResearchPlanPanel(panelEl) {
    if (!panelEl || !panelEl.querySelector) return false;
    var hasReportBody = !!(
      panelEl.querySelector('.structured-content-container, deep-research-source-lists') ||
      inspectPanelToolbarExportState(panelEl).hasEnabledExportControl
    );
    if (hasReportBody) return false;

    var widget = panelEl.querySelector('deep-research-confirmation-widget, [data-test-id*="confirmation-widget"]');
    if (widget && isElementVisible(widget)) {
      return true;
    }

    var btns = Array.from(panelEl.querySelectorAll('button, [role="button"]'));
    for (var i = 0; i < btns.length; i++) {
      if (!isElementVisible(btns[i])) continue;
      var txt = (btns[i].textContent || '').replace(/\s+/g, ' ').trim();
      var aria = btns[i].getAttribute ? (btns[i].getAttribute('aria-label') || '').trim() : '';
      if (/^(?:start\s+research|edit\s+plan)$/i.test(txt) || /^(?:start\s+research|edit\s+plan)$/i.test(aria)) {
        return true;
      }
    }
    return false;
  }

  function hasVisibleContentVisuals(panelEl, contentEl) {
    if (!contentEl) return false;
    var mediaNodes = querySelectorAllDeep(contentEl, 'img, canvas, svg, web-preview, iframe');
    for (var i = 0; i < mediaNodes.length; i++) {
      var m = mediaNodes[i];
      if (!isElementVisible(m)) continue;
      if (panelEl && isInsidePanelChromeOrSources(m, panelEl)) continue;
      return true;
    }
    return false;
  }

  /**
   * Evaluates whether a detected report panel is finished and ready to export/copy.
   * @param {Element|null} panelEl
   * @param {Element|null} contentEl
   * @param {Document} doc
   * @param {number} cleanWordCount
   * @returns {{ isReady: boolean, isGenerating: boolean, hasEnabledExportControl: boolean }}
   */
  function assessPanelReadiness(panelEl, contentEl, doc, cleanWordCount) {
    var hasVisuals = hasVisibleContentVisuals(panelEl, contentEl);
    var toolbarState = inspectPanelToolbarExportState(panelEl);

    if (cleanWordCount === 0 && !hasVisuals) {
      return {
        isReady: false,
        isGenerating: true,
        hasEnabledExportControl: false
      };
    }

    if (isPreReportResearchPlanPanel(panelEl)) {
      return {
        isReady: false,
        isGenerating: false,
        hasEnabledExportControl: false
      };
    }

    if (hasActiveLoadingIndicator(panelEl, contentEl)) {
      return {
        isReady: false,
        isGenerating: true,
        hasEnabledExportControl: false
      };
    }

    if (hasVisibleStopButton(panelEl, false)) {
      return {
        isReady: false,
        isGenerating: true,
        hasEnabledExportControl: false
      };
    }

    if (toolbarState.hasDisabledExportControl && !toolbarState.hasEnabledExportControl) {
      return {
        isReady: false,
        isGenerating: true,
        hasEnabledExportControl: false
      };
    }

    if (doc && hasVisibleStopButton(doc, true) && !toolbarState.hasEnabledExportControl) {
      return {
        isReady: false,
        isGenerating: true,
        hasEnabledExportControl: false
      };
    }

    return {
      isReady: true,
      isGenerating: false,
      hasEnabledExportControl: toolbarState.hasEnabledExportControl
    };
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

    function registerCandidate(id, kind, label, confidence, panelEl, contentEl, readinessOverride) {
      var title = extractTitle(panelEl, contentEl, doc);
      var reg = createSourceRegistry(contentEl, panelEl);
      var skipElements = new Set(reg.skipElements);
      var chromeNodes = collectPanelChromeNodes(panelEl, contentEl);
      chromeNodes.forEach(function (n) { skipElements.add(n); });

      var wordCount = getCleanWordCount(contentEl, skipElements);
      if (wordCount === 0 && getMeaningfulWordCount(contentEl) > 0 && hasVisibleContentVisuals(panelEl, contentEl)) {
        wordCount = getMeaningfulWordCount(contentEl);
      }

      var readiness = readinessOverride || (
        (kind === 'deep-research-panel' || kind === 'canvas-panel' || kind === 'export-heuristic')
          ? assessPanelReadiness(panelEl, contentEl, doc, wordCount)
          : {
            isReady: !hasActiveLoadingIndicator(panelEl, contentEl),
            isGenerating: hasActiveLoadingIndicator(panelEl, contentEl),
            hasEnabledExportControl: false
          }
      );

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
        isReady: readiness.isReady,
        isGenerating: readiness.isGenerating,
        hasEnabledExportControl: !!readiness.hasEnabledExportControl,
        needsOpenHint: false
      };
      candidates.push(candidate);
      if (panelEl) coveredPanels.push(panelEl);
      if (contentEl) coveredContents.push(contentEl);
    }

    function tryRegisterPanel(id, kind, label, confidence, panelEl, contentEl) {
      if (!contentEl) return;
      var reg = createSourceRegistry(contentEl, panelEl);
      var skipElements = new Set(reg.skipElements);
      var chromeNodes = collectPanelChromeNodes(panelEl, contentEl);
      chromeNodes.forEach(function (n) { skipElements.add(n); });
      var cleanWords = getCleanWordCount(contentEl, skipElements);
      var hasVisuals = hasVisibleContentVisuals(panelEl, contentEl);
      var readiness = assessPanelReadiness(panelEl, contentEl, doc, cleanWords);

      if (cleanWords === 0 && !hasVisuals && !readiness.isGenerating) {
        return;
      }
      registerCandidate(id, kind, label, confidence, panelEl, contentEl, readiness);
    }

    // Priority 1: Deep Research Immersive Panel
    var drPanels = Array.from(doc.querySelectorAll('deep-research-immersive-panel'));
    for (var i = 0; i < drPanels.length; i++) {
      var drPanel = drPanels[i];
      if (!isElementVisible(drPanel)) continue;
      var drContent = pickPanelContentElement(drPanel);
      tryRegisterPanel('deep-research-' + i, 'deep-research-panel', 'Deep Research Panel', 'high', drPanel, drContent);
    }

    // Priority 2: Canvas / Extended Response Panel
    var canvasPanels = Array.from(doc.querySelectorAll('extended-response-panel, immersive-panel'));
    for (var j = 0; j < canvasPanels.length; j++) {
      var cPanel = canvasPanels[j];
      if (!isElementVisible(cPanel)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(cPanel, p) || isDescendantOf(p, cPanel); })) continue;
      var cContent = pickPanelContentElement(cPanel);
      tryRegisterPanel('canvas-' + j, 'canvas-panel', 'Canvas Panel', 'high', cPanel, cContent);
    }

    var proseMirrors = Array.from(doc.querySelectorAll('.immersive-editor .ProseMirror'));
    for (var k = 0; k < proseMirrors.length; k++) {
      var pm = proseMirrors[k];
      if (!isElementVisible(pm)) continue;
      if (coveredContents.some(function (c) { return isDescendantOf(pm, c) || isDescendantOf(c, pm); })) continue;
      var pmPanel = (pm.closest && pm.closest('extended-response-panel, immersive-panel, .immersive-editor')) || pm.parentElement;
      if (coveredPanels.some(function (p) { return isDescendantOf(pm, p); })) continue;
      tryRegisterPanel('canvas-pm-' + k, 'canvas-panel', 'Canvas Panel', 'high', pmPanel, pm);
    }

    // Priority 3: Export-to-Docs heuristic panel
    var heuristicPanels = findExportDocsHeuristicPanels(doc, coveredPanels);
    for (var h = 0; h < heuristicPanels.length; h++) {
      var hPanel = heuristicPanels[h];
      var hContent = pickPanelContentElement(hPanel);
      tryRegisterPanel('export-heuristic-' + h, 'export-heuristic', 'Research Panel', 'medium', hPanel, hContent);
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
            isReady: true,
            isGenerating: false,
            hasEnabledExportControl: false,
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

  function compareDomOrder(doc, nodeA, nodeB) {
    if (!nodeA || !nodeB || nodeA === nodeB) return 0;
    if (typeof nodeA.compareDocumentPosition === 'function') {
      try {
        var pos = nodeA.compareDocumentPosition(nodeB);
        if (pos & 4) return -1; // nodeA precedes nodeB
        if (pos & 2) return 1;  // nodeA follows nodeB
      } catch (_err) {
        // Fallback below
      }
    }
    if (doc && doc.querySelectorAll) {
      var all = Array.from(doc.querySelectorAll('*'));
      var idxA = all.indexOf(nodeA);
      var idxB = all.indexOf(nodeB);
      if (idxA !== -1 && idxB !== -1) {
        return idxA - idxB;
      }
    }
    return 0;
  }

  var PLAN_ETA_TEXT_RE = /^(?:ready\s+in\s+(?:a\s+few\s+)?(?:mins?|minutes?|moments?|seconds?)|estimated\s+time\b.*)$/i;

  function isMeaningfulPlanStep(stepEl) {
    if (!stepEl || !stepEl.querySelectorAll) return false;
    var descs = Array.from(stepEl.querySelectorAll('.research-step-description'));
    if (descs.length === 0) return false;
    var chunks = [];
    for (var i = 0; i < descs.length; i++) {
      collectCleanTextChunks(descs[i], null, chunks);
    }
    var text = chunks.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return false;
    if (PLAN_ETA_TEXT_RE.test(text)) return false;
    return true;
  }

  function collectPlanSkipElements(el) {
    var skip = new Set();
    if (!el || !el.querySelectorAll) return skip;
    var chrome = Array.from(el.querySelectorAll(
      '.confirmation-buttons, .plan-actions, .research-plan-actions, .action-buttons, .buttons-container, ' +
      '.confirmation-footer, .plan-footer, .time-estimate, .eta, [data-test-id*="eta"], [data-test-id*="estimate"], ' +
      'toolbar, [role="toolbar"]'
    ));
    for (var i = 0; i < chrome.length; i++) {
      skip.add(chrome[i]);
    }

    var stepsContainer = el.querySelector ? el.querySelector('[data-test-id="research-steps"], .research-steps') : null;
    if (stepsContainer) {
      var sib = stepsContainer.nextElementSibling;
      while (sib) {
        skip.add(sib);
        sib = sib.nextElementSibling;
      }
    }

    var stepScope = stepsContainer || el;
    var steps = Array.from(stepScope.querySelectorAll('.research-step'));
    if (steps.length > 0) {
      var meaningful = steps.map(isMeaningfulPlanStep);
      var hasAnyDetailedStep = meaningful.some(Boolean);
      if (hasAnyDetailedStep) {
        for (var s = 0; s < steps.length; s++) {
          if (!meaningful[s]) {
            skip.add(steps[s]);
          }
        }
      }
    }
    return skip;
  }

  function findResearchPlanItem(doc, coveredPanels, hasDeepResearchContext) {
    if (!doc || !doc.querySelectorAll) return null;

    // Tier 1: Dedicated research plan widgets
    var widgetNodes = Array.from(doc.querySelectorAll(
      'deep-research-confirmation-widget, research-plan, deep-research-plan, ' +
      '[data-test-id*="research-plan"], [data-test-id*="confirmation-widget"], ' +
      '.research-plan, .research-plan-container'
    ));
    var seenWidgets = [];
    for (var w = 0; w < widgetNodes.length; w++) {
      var wEl = widgetNodes[w];
      if (!isElementVisible(wEl)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(wEl, p); })) continue;
      if (seenWidgets.some(function (prev) { return isDescendantOf(wEl, prev); })) continue;
      var wSkip = collectPlanSkipElements(wEl);
      var wWords = getCleanWordCount(wEl, wSkip);
      if (wWords === 0) continue;
      seenWidgets.push(wEl);
      return {
        id: 'research-plan',
        kind: 'research-plan',
        label: 'Research Plan',
        available: true,
        element: wEl,
        containerEl: (wEl.closest && wEl.closest('model-response, .response-container')) || wEl,
        skipElements: wSkip,
        wordCount: wWords,
        snippet: extractInlineSnippet(wEl, wSkip, 52)
      };
    }

    // Tier 2: Inline <model-response> turns outside covered panels
    var turns = Array.from(doc.querySelectorAll('model-response, .response-container'));
    var uniqueTurns = [];
    for (var t = 0; t < turns.length; t++) {
      var turn = turns[t];
      if (!isElementVisible(turn)) continue;
      if (coveredPanels.some(function (p) { return isDescendantOf(turn, p) || isDescendantOf(p, turn); })) continue;
      if (uniqueTurns.some(function (prev) { return isDescendantOf(turn, prev) || isDescendantOf(prev, turn); })) continue;
      uniqueTurns.push(turn);
    }

    function pickTurnContent(turnEl) {
      var el = (turnEl.querySelector && (
        turnEl.querySelector('message-content .markdown-main-panel') ||
        turnEl.querySelector('message-content .markdown') ||
        turnEl.querySelector('message-content') ||
        turnEl.querySelector('.markdown-main-panel') ||
        turnEl.querySelector('.markdown')
      )) || turnEl;
      return el;
    }

    // Match A: Explicit research plan markers in turn
    for (var a = 0; a < uniqueTurns.length; a++) {
      var tEl = uniqueTurns[a];
      var contentNode = pickTurnContent(tEl);
      if (!contentNode || !isElementVisible(contentNode)) continue;
      var skipSet = collectPlanSkipElements(contentNode);
      var wc = getCleanWordCount(contentNode, skipSet);
      if (wc === 0) continue;

      var hasPlanBtn = false;
      var tBtns = tEl.querySelectorAll ? Array.from(tEl.querySelectorAll('button, [role="button"]')) : [];
      for (var bi = 0; bi < tBtns.length; bi++) {
        var bTxt = ((tBtns[bi].textContent || '') + ' ' + (tBtns[bi].getAttribute ? (tBtns[bi].getAttribute('aria-label') || '') : '')).trim();
        if (/\b(start\s+research|edit\s+plan)\b/i.test(bTxt)) {
          hasPlanBtn = true;
          break;
        }
      }

      var hasPlanHeading = false;
      var heads = contentNode.querySelectorAll ? Array.from(contentNode.querySelectorAll('h1, h2, h3, h4, strong')) : [];
      for (var hi = 0; hi < heads.length; hi++) {
        if (/\bresearch\s+plan\b/i.test((heads[hi].textContent || '').trim())) {
          hasPlanHeading = true;
          break;
        }
      }

      var openSnippet = extractInlineSnippet(contentNode, skipSet, 80);
      var startsWithPlan = /^(?:here(?:'s| is)\s+(?:a|my|the)\s+)?research\s+plan\b/i.test(openSnippet);

      if (hasPlanBtn || hasPlanHeading || startsWithPlan) {
        return {
          id: 'research-plan',
          kind: 'research-plan',
          label: 'Research Plan',
          available: true,
          element: contentNode,
          containerEl: tEl,
          skipElements: skipSet,
          wordCount: wc,
          snippet: extractInlineSnippet(contentNode, skipSet, 52)
        };
      }
    }

    // Match B: Substantial model-response preceding the Deep Research entry-chip turn
    if (hasDeepResearchContext && uniqueTurns.length > 0) {
      var chipTurnIdx = -1;
      for (var ct = 0; ct < uniqueTurns.length; ct++) {
        if (uniqueTurns[ct].querySelector && uniqueTurns[ct].querySelector('deep-research-entry-chip, immersive-entry-chip')) {
          chipTurnIdx = ct;
          break;
        }
      }
      if (chipTurnIdx > 0) {
        for (var p = chipTurnIdx - 1; p >= 0; p--) {
          var prevTurn = uniqueTurns[p];
          var prevContent = pickTurnContent(prevTurn);
          if (!prevContent || !isElementVisible(prevContent)) continue;
          var prevSkip = collectPlanSkipElements(prevContent);
          var prevWords = getCleanWordCount(prevContent, prevSkip);
          if (prevWords >= 15 && !isBoilerplateInlineResponse(prevContent, prevTurn, prevWords)) {
            return {
              id: 'research-plan',
              kind: 'research-plan',
              label: 'Research Plan',
              available: true,
              element: prevContent,
              containerEl: prevTurn,
              skipElements: prevSkip,
              wordCount: prevWords,
              snippet: extractInlineSnippet(prevContent, prevSkip, 52)
            };
          }
        }
      }
    }

    return null;
  }

  function findUserPromptItem(doc, researchAnchorEl) {
    if (!doc || !doc.querySelectorAll) return null;

    var rawNodes = Array.from(doc.querySelectorAll(
      'user-query, [data-test-id="user-query"], [data-test-id*="user-query"], .user-query-container, .user-query-bubble-with-background'
    ));
    var containers = [];
    for (var i = 0; i < rawNodes.length; i++) {
      var node = rawNodes[i];
      if (!isElementVisible(node)) continue;
      if (containers.some(function (prev) { return isDescendantOf(node, prev) || isDescendantOf(prev, node); })) {
        continue;
      }
      containers.push(node);
    }

    var validPrompts = [];
    for (var j = 0; j < containers.length; j++) {
      var container = containers[j];
      var content = (container.querySelector && (
        container.querySelector('.query-text') ||
        container.querySelector('[data-test-id="query-text"]') ||
        container.querySelector('.query-content') ||
        container.querySelector('user-query-content')
      )) || container;
      if (!isElementVisible(content)) continue;
      var wc = getCleanWordCount(content, null);
      if (wc === 0) continue;
      validPrompts.push({
        containerEl: container,
        element: content,
        wordCount: wc
      });
    }

    if (validPrompts.length === 0) return null;

    var chosen = validPrompts[0];
    if (researchAnchorEl && validPrompts.length > 1) {
      var preceding = validPrompts.filter(function (p) {
        return compareDomOrder(doc, p.containerEl, researchAnchorEl) < 0;
      });
      if (preceding.length > 0) {
        chosen = preceding[preceding.length - 1];
      }
    }

    return {
      id: 'prompt',
      kind: 'prompt',
      label: 'Prompt',
      available: true,
      element: chosen.element,
      containerEl: chosen.containerEl,
      wordCount: chosen.wordCount,
      snippet: extractInlineSnippet(chosen.element, null, 52)
    };
  }

  /**
   * Detects selectable export items on the page: Report, Research Plan, and Prompt.
   * @param {Document} doc
   * @param {Array<object>} [existingCandidates]
   */
  function detectExportItems(doc, existingCandidates) {
    var candidates = existingCandidates || detectCandidates(doc);
    var coveredPanels = [];
    var hasPanelCandidate = false;
    var hasDeepResearchPanel = false;

    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (c.confidence === 'high' || c.confidence === 'medium') {
        hasPanelCandidate = true;
        if (c.panelEl) coveredPanels.push(c.panelEl);
      }
      if (c.kind === 'deep-research-panel') {
        hasDeepResearchPanel = true;
      }
    }

    var hasDeepResearchContext = hasDeepResearchPanel || hasClosedResearchCard(doc);
    var researchPlan = findResearchPlanItem(doc, coveredPanels, hasDeepResearchContext);

    if (researchPlan) {
      for (var ci = 0; ci < candidates.length; ci++) {
        var cand = candidates[ci];
        if (cand.kind !== 'inline-response') continue;
        var overlapsPlan =
          cand.contentEl === researchPlan.element ||
          isDescendantOf(cand.contentEl, researchPlan.containerEl) ||
          isDescendantOf(researchPlan.element, cand.contentEl) ||
          isDescendantOf(researchPlan.containerEl, cand.contentEl) ||
          (cand.panelEl && (
            cand.panelEl === researchPlan.containerEl ||
            isDescendantOf(researchPlan.element, cand.panelEl)
          ));
        if (overlapsPlan) {
          cand.isResearchPlan = true;
        }
      }
    }

    var researchAnchorEl = researchPlan ? researchPlan.containerEl : null;
    if (!researchAnchorEl && doc && doc.querySelector) {
      var chip = doc.querySelector('deep-research-entry-chip, immersive-entry-chip');
      if (chip) {
        researchAnchorEl = (chip.closest && chip.closest('model-response, .response-container')) || chip;
      }
    }

    var promptItem = findUserPromptItem(doc, researchAnchorEl);

    var reportItem = null;
    if (candidates.length > 0) {
      var primary = candidates[0];
      var isSameAsPlan = !hasPanelCandidate && researchPlan && (
        primary.contentEl === researchPlan.element ||
        isDescendantOf(primary.contentEl, researchPlan.containerEl) ||
        isDescendantOf(researchPlan.element, primary.contentEl)
      );
      if (!isSameAsPlan) {
        reportItem = {
          id: 'report',
          kind: 'report',
          label: 'Report',
          available: true,
          wordCount: primary.wordCount,
          snippet: primary.displayTitle || primary.title,
          isReady: primary.isReady !== false,
          isGenerating: !!primary.isGenerating,
          candidateId: primary.id,
          element: primary.contentEl,
          containerEl: primary.panelEl
        };
      }
    }

    var items = [];
    var byKind = {};
    if (reportItem) {
      items.push(reportItem);
      byKind.report = reportItem;
    }
    if (researchPlan) {
      items.push(researchPlan);
      byKind['research-plan'] = researchPlan;
    }
    if (promptItem) {
      items.push(promptItem);
      byKind.prompt = promptItem;
    }

    return {
      items: items,
      byKind: byKind,
      candidates: candidates
    };
  }

  function serializeAvailableItems(items) {
    return (items || []).map(function (it) {
      return {
        id: it.id,
        kind: it.kind,
        label: it.label,
        available: !!it.available,
        wordCount: Number(it.wordCount) || 0,
        snippet: it.snippet || '',
        isReady: it.isReady !== false,
        isGenerating: !!it.isGenerating,
        candidateId: it.candidateId || null
      };
    });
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

  function stripLeadingHeadingMatch(md, expectedText) {
    var trimmed = String(md || '').trim();
    var lines = trimmed.split('\n');
    if (lines.length === 0) return trimmed;
    var m = lines[0].match(/^#{1,3}\s+(.+?)\s*$/);
    if (!m) return trimmed;
    var h = m[1].trim().toLowerCase();
    var exp = String(expectedText || '').trim().toLowerCase();
    if (exp && h === exp) {
      return lines.slice(1).join('\n').trim();
    }
    return trimmed;
  }

  /**
   * Extracts the active or requested Deep Research items (Report, Research Plan, Prompt) into clean Markdown.
   * @param {Document} doc
   * @param {object} [options]
   * @returns {object}
   */
  function extractReport(doc, options) {
    var opts = Object.assign({}, DEFAULT_SETTINGS, options || {});
    var candidates = detectCandidates(doc);
    var detected = detectExportItems(doc, candidates);
    var serializedAvailable = serializeAvailableItems(detected.items);

    var wantPrompt;
    var wantResearchPlan;
    var wantReport;
    if (Array.isArray(opts.selectedItems)) {
      wantPrompt = opts.selectedItems.indexOf('prompt') !== -1;
      wantResearchPlan = opts.selectedItems.indexOf('research-plan') !== -1;
      wantReport = opts.selectedItems.indexOf('report') !== -1;
    } else {
      wantPrompt = !!opts.includePrompt;
      wantResearchPlan = !!opts.includeResearchPlan;
      wantReport = opts.includeReport !== false;
    }

    var candidate = null;
    if (wantReport) {
      if (opts.candidateId) {
        for (var i = 0; i < candidates.length; i++) {
          if (candidates[i].id === opts.candidateId) {
            candidate = candidates[i];
            break;
          }
        }
      }
      if (!candidate && detected.byKind.report && candidates.length > 0) {
        candidate = candidates[0];
      }
    }

    var reportGenerating = !!(candidate && candidate.isGenerating && !candidate.isReady);
    var reportExtractable = !!(candidate && !(reportGenerating && candidate.wordCount === 0));
    var promptItem = wantPrompt ? detected.byKind.prompt : null;
    var planItem = wantResearchPlan ? detected.byKind['research-plan'] : null;

    if (!reportExtractable && !promptItem && !planItem) {
      var anyGenerating = candidates.some(function (c) { return c.isGenerating && !c.isReady; });
      return {
        ok: false,
        needsOpenHint: !!candidates.needsOpenHint,
        isGenerating: anyGenerating,
        availableItems: serializedAvailable,
        error: anyGenerating
          ? 'Deep Research report is still being generated.'
          : (candidates.needsOpenHint
            ? 'Open the Deep Research report panel first to extract the full report.'
            : 'No Gemini Deep Research report or response found on this page.')
      };
    }

    var effectiveImageMode = opts.imageMode || 'embed';
    var imageRegistry = createImageRegistry();
    var sources = [];
    var reportMdBody = '';
    var reportTitle = '';

    if (reportExtractable) {
      var registry = createSourceRegistry(candidate.contentEl, candidate.panelEl);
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
        imageMode: effectiveImageMode,
        sourceRegistry: registry,
        imageRegistry: imageRegistry,
        skipElements: skipElements
      });

      reportTitle = candidate.title && candidate.title !== 'Untitled Report'
        ? candidate.title
        : extractTitle(candidate.panelEl, candidate.contentEl, doc);

      reportMdBody = body.trim();
      sources = registry.sources;
      if (opts.citationStyle === 'footnotes' && sources.length > 0) {
        reportMdBody += formatBibliographySection(sources, 'footnotes').trimEnd();
      } else if (opts.includeSources && !registry.hasInlineBibliography && sources.length > 0) {
        reportMdBody += formatBibliographySection(sources, opts.citationStyle).trimEnd();
      }
    }

    var promptMd = '';
    if (promptItem) {
      promptMd = htmlNodeToMarkdown(promptItem.element, {
        citationStyle: 'strip',
        imageMode: effectiveImageMode,
        imageRegistry: imageRegistry
      }).trim();
      promptMd = promptMd.replace(/^you said\s*\n+/i, '').trim();
    }

    var planMd = '';
    var planTitle = '';
    if (planItem) {
      if (planItem.element && planItem.element.querySelector) {
        var planTitleEl =
          planItem.element.querySelector('[data-test-id="title"]') ||
          planItem.element.querySelector('[role="heading"], h1, h2, h3');
        if (planTitleEl) {
          var pt = (planTitleEl.textContent || '').replace(/\s+/g, ' ').trim();
          if (pt && !/^research\s+plan$/i.test(pt)) {
            planTitle = pt;
          }
        }
      }
      planMd = htmlNodeToMarkdown(planItem.element, {
        citationStyle: opts.citationStyle,
        imageMode: effectiveImageMode,
        imageRegistry: imageRegistry,
        skipElements: planItem.skipElements || null,
        allowHiddenFromMessageActions: true
      }).trim();
    }

    var includedItems = [];
    if (promptMd) includedItems.push('prompt');
    if (planMd) includedItems.push('research-plan');
    if (reportExtractable) includedItems.push('report');

    if (includedItems.length === 0) {
      return {
        ok: false,
        needsOpenHint: !!candidates.needsOpenHint,
        isGenerating: reportGenerating,
        availableItems: serializedAvailable,
        error: 'Selected item could not be extracted.'
      };
    }

    var primaryCandTitle = (candidates[0] && candidates[0].title && candidates[0].title !== 'Untitled Report')
      ? candidates[0].title
      : '';
    var fallbackTitle = reportTitle || primaryCandTitle || planTitle || cleanPageTitle(doc && doc.title ? doc.title : '');
    if (/^(?:google\s+)?gemini$/i.test(fallbackTitle)) fallbackTitle = '';

    var md = '';
    var titleForOutput = fallbackTitle;
    var exportedAt = new Date().toISOString();
    var filename;

    if (includedItems.length === 1 && includedItems[0] === 'report') {
      md = reportMdBody;
      if (reportTitle && !/^#\s+/.test(md)) {
        md = md ? '# ' + reportTitle + '\n\n' + md : '# ' + reportTitle;
      }
      filename = slugifyFilename(reportTitle, exportedAt);
    } else if (includedItems.length === 1 && includedItems[0] === 'prompt') {
      md = promptMd;
      titleForOutput = fallbackTitle ? fallbackTitle + ' - Prompt' : 'Gemini Prompt';
      filename = slugifyFilename(titleForOutput, exportedAt);
    } else if (includedItems.length === 1 && includedItems[0] === 'research-plan') {
      md = planMd;
      if (fallbackTitle) {
        var strippedSelfTitle = stripLeadingHeadingMatch(md, fallbackTitle);
        if (strippedSelfTitle !== md) {
          md = '# ' + fallbackTitle + '\n\n' + strippedSelfTitle;
        }
      }
      titleForOutput = fallbackTitle ? fallbackTitle + ' - Research Plan' : 'Research Plan';
      filename = slugifyFilename(titleForOutput, exportedAt);
    } else {
      var sections = [];
      if (promptMd) {
        sections.push('## Prompt\n\n' + promptMd);
      }
      if (planMd) {
        var cleanPlan = stripLeadingHeadingMatch(planMd, 'Research Plan');
        if (fallbackTitle) {
          cleanPlan = stripLeadingHeadingMatch(cleanPlan, fallbackTitle);
        }
        sections.push('## Research Plan\n\n' + (cleanPlan || planMd));
      }
      if (reportExtractable) {
        var cleanReport = fallbackTitle ? stripLeadingHeadingMatch(reportMdBody, fallbackTitle) : reportMdBody;
        sections.push('## Report\n\n' + (cleanReport || reportMdBody));
      }
      md = sections.join('\n\n---\n\n');
      if (fallbackTitle) {
        md = '# ' + fallbackTitle + '\n\n' + md;
      }
      filename = slugifyFilename(fallbackTitle || 'Gemini Deep Research', exportedAt);
    }

    var images = effectiveImageMode === 'exclude' ? [] : imageRegistry.images;
    var hasCapturedIframe = images.some(function (img) { return img.kind === 'iframe'; });
    if (effectiveImageMode !== 'exclude' && images.length > 0 && (effectiveImageMode === 'embed' || hasCapturedIframe)) {
      md += '\n\n' + formatImageDefinitions(images);
    }

    var pageUrl = (doc && doc.location && doc.location.href) ? doc.location.href : 'https://gemini.google.com/';
    if (opts.includeFrontmatter) {
      md = buildFrontmatter(titleForOutput || reportTitle, pageUrl, exportedAt, sources.length) + md;
    }

    if (md && !md.endsWith('\n')) {
      md += '\n';
    }

    var stats = computeStats(md, sources.length, images.length);
    if (reportExtractable && includedItems.length === 1 && includedItems[0] === 'report') {
      for (var ai = 0; ai < serializedAvailable.length; ai++) {
        if (serializedAvailable[ai].kind === 'report') {
          serializedAvailable[ai].wordCount = stats.words;
          break;
        }
      }
    }
    var activeCand = candidate || candidates[0] || {
      id: includedItems[0] || 'report',
      kind: includedItems[0] || 'report',
      label: includedItems[0] === 'prompt' ? 'Prompt' : (includedItems[0] === 'research-plan' ? 'Research Plan' : 'Report'),
      confidence: 'high',
      title: titleForOutput || 'Gemini Deep Research',
      displayTitle: titleForOutput || 'Gemini Deep Research',
      wordCount: stats.words,
      sourceCount: sources.length,
      isReady: true,
      isGenerating: false,
      isResearchPlan: false
    };

    return {
      ok: true,
      markdown: md,
      filename: filename,
      title: titleForOutput || reportTitle || 'Gemini Deep Research Report',
      candidate: {
        id: activeCand.id,
        kind: activeCand.kind,
        label: activeCand.label,
        confidence: activeCand.confidence,
        title: activeCand.title,
        displayTitle: activeCand.displayTitle || activeCand.title,
        wordCount: stats.words,
        sourceCount: sources.length,
        isReady: activeCand.isReady !== false,
        isGenerating: !!activeCand.isGenerating,
        isResearchPlan: !!activeCand.isResearchPlan
      },
      candidates: candidates.map(function (c) {
        return {
          id: c.id,
          kind: c.kind,
          label: c.label,
          confidence: c.confidence,
          title: c.title,
          displayTitle: c.displayTitle || c.title,
          wordCount: (candidate && c.id === candidate.id && includedItems.length === 1 && includedItems[0] === 'report') ? stats.words : c.wordCount,
          sourceCount: c.sourceCount,
          isReady: c.isReady !== false,
          isGenerating: !!c.isGenerating,
          isResearchPlan: !!c.isResearchPlan
        };
      }),
      availableItems: serializedAvailable,
      includedItems: includedItems,
      isGenerating: reportGenerating || candidates.some(function (c) { return c.isGenerating && !c.isReady; }),
      needsOpenHint: !!candidates.needsOpenHint,
      stats: stats,
      sourcesCount: sources.length,
      imagesCount: images.length,
      imageAssets: images
    };
  }

  var api = {
    detectCandidates: detectCandidates,
    detectExportItems: detectExportItems,
    assessPanelReadiness: assessPanelReadiness,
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

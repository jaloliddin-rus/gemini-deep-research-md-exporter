(function (root, factory) {
  'use strict';
  var api = factory();
  root.GeminiMdFrameCapture = api;
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ELEMENT_NODE = 1;
  var TEXT_NODE = 3;

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var XLINK_NS = 'http://www.w3.org/1999/xlink';
  var XHTML_NS = 'http://www.w3.org/1999/xhtml';

  var MAX_RASTER_WIDTH = 1200;
  var MAX_RASTER_HEIGHT = 2800;
  var MIN_VISUAL_DIM = 40;

  var SKIP_TAGS = new Set(['SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'APPLET', 'BASE', 'META']);
  var VOID_XHTML_TAGS = new Set(['AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);

  var SVG_CAMEL_ATTRS = {
    viewbox: 'viewBox',
    preserveaspectratio: 'preserveAspectRatio',
    gradientunits: 'gradientUnits',
    gradienttransform: 'gradientTransform',
    spreadmethod: 'spreadMethod',
    patternunits: 'patternUnits',
    patterntransform: 'patternTransform',
    patterncontentunits: 'patternContentUnits',
    clippathunits: 'clipPathUnits',
    maskunits: 'maskUnits',
    maskcontentunits: 'maskContentUnits',
    filterunits: 'filterUnits',
    primitiveunits: 'primitiveUnits',
    stddeviation: 'stdDeviation',
    markerwidth: 'markerWidth',
    markerheight: 'markerHeight',
    markerunits: 'markerUnits',
    refx: 'refX',
    refy: 'refY',
    textlength: 'textLength',
    lengthadjust: 'lengthAdjust',
    startoffset: 'startOffset'
  };

  var SVG_STYLE_PROPS = [
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-linecap',
    'stroke-linejoin',
    'opacity',
    'visibility',
    'display',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'dominant-baseline',
    'letter-spacing',
    'color',
    'stop-color',
    'stop-opacity',
    'clip-path',
    'mask',
    'marker-start',
    'marker-mid',
    'marker-end'
  ];

  var HTML_STYLE_PROPS = [
    'box-sizing',
    'display',
    'position',
    'top',
    'right',
    'bottom',
    'left',
    'min-width',
    'max-width',
    'min-height',
    'max-height',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'flex-grow',
    'flex-shrink',
    'flex-basis',
    'flex-direction',
    'flex-wrap',
    'justify-content',
    'align-items',
    'align-content',
    'align-self',
    'row-gap',
    'column-gap',
    'grid-template-columns',
    'grid-column-start',
    'grid-column-end',
    'grid-row-start',
    'grid-row-end',
    'color',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'line-height',
    'letter-spacing',
    'text-align',
    'text-decoration-line',
    'text-transform',
    'white-space',
    'word-break',
    'overflow-wrap',
    'background-color',
    'background-image',
    'background-size',
    'background-position',
    'background-repeat',
    'border-top-width',
    'border-top-style',
    'border-top-color',
    'border-right-width',
    'border-right-style',
    'border-right-color',
    'border-bottom-width',
    'border-bottom-style',
    'border-bottom-color',
    'border-left-width',
    'border-left-style',
    'border-left-color',
    'border-top-left-radius',
    'border-top-right-radius',
    'border-bottom-right-radius',
    'border-bottom-left-radius',
    'box-shadow',
    'opacity',
    'visibility',
    'overflow-x',
    'overflow-y',
    'transform',
    'transform-origin',
    'z-index',
    'border-collapse',
    'border-spacing',
    'table-layout',
    'vertical-align',
    'list-style-type',
    'object-fit',
    'object-position',
    'justify-items',
    'justify-self',
    'grid-auto-flow',
    'grid-auto-columns',
    'text-overflow'
  ];

  function utf8ToBase64(str) {
    var s = String(str == null ? '' : str);
    if (typeof TextEncoder === 'function') {
      var bytes = new TextEncoder().encode(s);
      var chunkSize = 0x8000;
      var parts = [];
      for (var i = 0; i < bytes.length; i += chunkSize) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
      }
      return btoa(parts.join(''));
    }
    return btoa(unescape(encodeURIComponent(s)));
  }

  function hasSvgVisualContent(svgEl) {
    if (!svgEl || !svgEl.querySelectorAll) return false;
    var primitives = Array.from(svgEl.querySelectorAll(
      'path, rect, circle, ellipse, line, polyline, polygon, text, tspan, image, use, foreignObject, foreignobject'
    ));
    for (var i = 0; i < primitives.length; i++) {
      var el = primitives[i];
      if (el.getAttribute && el.getAttribute('data-gdr-bg') === '1') continue;
      if (isElementHidden(el)) continue;
      return true;
    }
    return false;
  }

  function parseFullViewBox(el, fallbackW, fallbackH) {
    if (el && el.getAttribute) {
      var vb = el.getAttribute('viewBox') || el.getAttribute('viewbox');
      if (vb) {
        var parts = String(vb).trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && !isNaN(parts[0]) && !isNaN(parts[1]) && parts[2] > 0 && parts[3] > 0) {
          return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
        }
      }
    }
    return { x: 0, y: 0, width: fallbackW || 800, height: fallbackH || 600 };
  }

  function hasOpaqueSvgBackground(svgEl, width, height) {
    if (!svgEl) return false;
    var rootStyle = svgEl.getAttribute ? (svgEl.getAttribute('style') || '') : '';
    var bgMatch = rootStyle.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i);
    if (bgMatch && !isTransparentColor(bgMatch[1])) {
      return true;
    }
    var vb = parseFullViewBox(svgEl, width, height);
    var kids = svgEl.children || [];
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      var tag = getTag(child);
      if (tag === 'DEFS' || tag === 'TITLE' || tag === 'DESC' || tag === 'STYLE' || tag === 'METADATA') {
        continue;
      }
      if (tag !== 'RECT') {
        return false;
      }
      var fill = child.getAttribute ? (child.getAttribute('fill') || '') : '';
      if (!fill) {
        var rStyle = child.getAttribute ? (child.getAttribute('style') || '') : '';
        var fm = rStyle.match(/(?:^|;)\s*fill\s*:\s*([^;]+)/i);
        if (fm) fill = fm[1];
      }
      var fillNorm = String(fill || '').trim().toLowerCase();
      if (!fillNorm || fillNorm === 'none' || isTransparentColor(fillNorm)) {
        return false;
      }
      var rwRaw = child.getAttribute ? (child.getAttribute('width') || '') : '';
      var rhRaw = child.getAttribute ? (child.getAttribute('height') || '') : '';
      var rwPct = /100%/.test(rwRaw);
      var rhPct = /100%/.test(rhRaw);
      var rwNum = parseFloat(rwRaw);
      var rhNum = parseFloat(rhRaw);
      var coversW = rwPct || (!isNaN(rwNum) && rwNum >= vb.width * 0.9);
      var coversH = rhPct || (!isNaN(rhNum) && rhNum >= vb.height * 0.9);
      return coversW && coversH;
    }
    return false;
  }

  function tryParseUrl(raw) {
    try {
      return new URL(String(raw || '').trim());
    } catch (_err) {
      return null;
    }
  }

  function stripBlobPrefix(rawUrl) {
    return String(rawUrl || '').trim().replace(/^blob:/i, '');
  }

  function normalizeDataImageMime(dataUrl) {
    var s = String(dataUrl || '');
    var m = s.match(/^(data:(image\/[^;,]+)(?:;[^,]*)?;base64,)/i);
    if (!m) return s;
    var declaredMime = m[2].toLowerCase();
    var rest = s.slice(m[1].length);
    var head = rest.trimStart().slice(0, 12);
    var actualMime = declaredMime;
    if (head.indexOf('/9j/') === 0) {
      actualMime = 'image/jpeg';
    } else if (head.indexOf('iVBORw0K') === 0) {
      actualMime = 'image/png';
    } else if (head.indexOf('R0lGOD') === 0) {
      actualMime = 'image/gif';
    } else if (head.indexOf('UklGR') === 0) {
      actualMime = 'image/webp';
    }
    if (actualMime !== declaredMime) {
      return 'data:' + actualMime + ';base64,' + rest;
    }
    return s;
  }

  function normalizeFrameUrl(rawUrl) {
    var s = String(rawUrl || '').trim();
    if (!s) return '';
    var parsed = tryParseUrl(s);
    if (parsed) {
      parsed.hash = '';
      return parsed.href;
    }
    var hashIdx = s.indexOf('#');
    return hashIdx === -1 ? s : s.slice(0, hashIdx);
  }

  function pickClosestByDimensions(candidates, viewportW, viewportH) {
    if (!candidates || candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    var vw = Number(viewportW) || 0;
    var vh = Number(viewportH) || 0;
    var best = candidates[0];
    var bestScore = Infinity;
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      var cw = Number(c && c.width) || 0;
      var ch = Number(c && c.height) || 0;
      var score = Math.abs(cw - vw) + Math.abs(ch - vh);
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  function matchTargetForFrame(targets, frameUrl, viewportW, viewportH) {
    if (!Array.isArray(targets) || targets.length === 0 || !frameUrl) {
      return null;
    }
    var normFrame = normalizeFrameUrl(frameUrl);
    if (!normFrame) return null;
    var parsedFrame = tryParseUrl(stripBlobPrefix(normFrame));

    var exactMatches = [];
    var pathMatches = [];
    var originMatches = [];
    var isUsercontentHost = parsedFrame && /\.usercontent\.goog$/i.test(parsedFrame.hostname || '');

    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      if (!t || !t.src) continue;
      var normTarget = normalizeFrameUrl(t.src);
      if (normTarget === normFrame) {
        exactMatches.push(t);
        continue;
      }
      if (!parsedFrame) continue;
      var parsedTarget = tryParseUrl(stripBlobPrefix(normTarget));
      if (!parsedTarget) continue;
      if (parsedTarget.origin === parsedFrame.origin) {
        if (parsedTarget.pathname === parsedFrame.pathname) {
          pathMatches.push(t);
        } else if (isUsercontentHost) {
          originMatches.push(t);
        }
      }
    }

    if (exactMatches.length > 0) {
      return pickClosestByDimensions(exactMatches, viewportW, viewportH);
    }
    if (pathMatches.length > 0) {
      return pickClosestByDimensions(pathMatches, viewportW, viewportH);
    }
    if (originMatches.length > 0) {
      return pickClosestByDimensions(originMatches, viewportW, viewportH);
    }
    return null;
  }

  function getTag(el) {
    return el && el.tagName ? String(el.tagName).toUpperCase() : '';
  }

  function getComputedStyleSafe(el) {
    try {
      var doc = el && el.ownerDocument;
      var view = doc && doc.defaultView;
      if (view && typeof view.getComputedStyle === 'function') {
        return view.getComputedStyle(el);
      }
      if (typeof getComputedStyle === 'function') {
        return getComputedStyle(el);
      }
    } catch (_err) {
      // Ignore cross-realm / disconnected node errors
    }
    return null;
  }

  function isElementHidden(el) {
    if (!el || el.nodeType !== ELEMENT_NODE) return true;
    if (el.hasAttribute && el.hasAttribute('hidden')) return true;
    if (el.style) {
      if (String(el.style.display || '').toLowerCase() === 'none') return true;
      if (String(el.style.visibility || '').toLowerCase() === 'hidden') return true;
    }
    var cs = getComputedStyleSafe(el);
    if (cs) {
      if (String(cs.display || '').toLowerCase() === 'none') return true;
      if (String(cs.visibility || '').toLowerCase() === 'hidden') return true;
    }
    return false;
  }

  function getNumericAttr(el, name) {
    if (!el || !el.getAttribute) return NaN;
    var val = el.getAttribute(name);
    if (val === null || val === '') return NaN;
    var m = String(val).trim().match(/^([\d.]+)/);
    return m ? parseFloat(m[1]) : NaN;
  }

  function getStylePx(el, prop) {
    if (!el) return 0;
    var val = (el.style && el.style[prop]) ? String(el.style[prop]) : '';
    if (!val && el.getAttribute) {
      var styleAttr = el.getAttribute('style') || '';
      var m = styleAttr.match(new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([^;]+)', 'i'));
      if (m) val = m[1].trim();
    }
    var pm = String(val).match(/^([\d.]+)px/i);
    return pm ? (parseFloat(pm[1]) || 0) : 0;
  }

  function parseViewBoxDims(el) {
    if (!el || !el.getAttribute) return null;
    var vb = el.getAttribute('viewBox') || el.getAttribute('viewbox');
    if (!vb) return null;
    var parts = String(vb).trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
    return null;
  }

  function measureElementSize(el) {
    var rw = 0;
    var rh = 0;
    var fromRect = false;
    if (el && typeof el.getBoundingClientRect === 'function') {
      try {
        var rect = el.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) {
          rw = rect.width || 0;
          rh = rect.height || 0;
          fromRect = true;
        }
      } catch (_err) {
        // Ignore
      }
    }

    var sw = getStylePx(el, 'width');
    var sh = getStylePx(el, 'height');
    var aw = getNumericAttr(el, 'width');
    var ah = getNumericAttr(el, 'height');
    var vb = parseViewBoxDims(el);

    var w = fromRect ? rw : (sw || (!isNaN(aw) ? aw : (vb ? vb.width : 0)));
    var h = fromRect ? rh : (sh || (!isNaN(ah) ? ah : (vb ? vb.height : 0)));
    return {
      width: w,
      height: h,
      fromRect: fromRect,
      hasViewBox: !!vb
    };
  }

  function getTextLengthFiltered(node, excludeEl) {
    if (!node || node === excludeEl) return 0;
    if (node.nodeType === TEXT_NODE) {
      return String(node.textContent || '').replace(/\s+/g, ' ').trim().length;
    }
    if (node.nodeType !== ELEMENT_NODE) return 0;
    var tag = getTag(node);
    if (SKIP_TAGS.has(tag) || tag === 'STYLE' || isElementHidden(node)) return 0;
    var len = 0;
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      len += getTextLengthFiltered(kids[i], excludeEl);
    }
    return len;
  }

  function unwrapVisualDocument(doc) {
    var cur = doc;
    for (var depth = 0; depth < 3; depth++) {
      if (!cur || !cur.body) break;
      var body = cur.body;

      var visuals = body.querySelectorAll ? Array.from(body.querySelectorAll('svg, canvas')) : [];
      var hasVisibleVisual = visuals.some(function (v) {
        if (isElementHidden(v)) return false;
        var sz = measureElementSize(v);
        if (sz.fromRect) return sz.width >= MIN_VISUAL_DIM && sz.height >= MIN_VISUAL_DIM;
        return sz.width >= MIN_VISUAL_DIM || sz.height >= MIN_VISUAL_DIM || sz.hasViewBox;
      });
      if (hasVisibleVisual) break;

      if (getTextLengthFiltered(body, null) > 0) break;

      var iframes = body.querySelectorAll ? Array.from(body.querySelectorAll('iframe')) : [];
      var visibleIframes = iframes.filter(function (f) { return !isElementHidden(f); });
      if (visibleIframes.length !== 1) break;

      var innerDoc = null;
      try {
        innerDoc = visibleIframes[0].contentDocument || (visibleIframes[0].contentWindow && visibleIframes[0].contentWindow.document);
      } catch (_err) {
        innerDoc = null;
      }
      if (!innerDoc || !innerDoc.body) break;
      cur = innerDoc;
    }
    return cur;
  }

  function hasMeaningfulPixels(rgbaData, width, height) {
    if (!rgbaData || rgbaData.length < 4) return false;
    var maxPixels = Math.floor(rgbaData.length / 4);
    var totalPixels = (width > 0 && height > 0) ? Math.min(maxPixels, width * height) : maxPixels;
    if (totalPixels <= 0) return false;

    var opaqueCount = 0;
    var firstOpaqueByte = -1;
    var len = totalPixels * 4;

    for (var i = 0; i < len; i += 4) {
      if (rgbaData[i + 3] >= 16) {
        opaqueCount++;
        if (firstOpaqueByte === -1) {
          firstOpaqueByte = i;
        }
      }
    }

    if (opaqueCount < totalPixels * 0.01 || firstOpaqueByte === -1) {
      return false;
    }

    var refByte = rgbaData[3] >= 16 ? 0 : firstOpaqueByte;
    var r0 = rgbaData[refByte];
    var g0 = rgbaData[refByte + 1];
    var b0 = rgbaData[refByte + 2];

    var diffCount = 0;
    var minDiffNeeded = Math.max(2, Math.floor(totalPixels * 0.002));
    for (var j = 0; j < len; j += 4) {
      if (rgbaData[j + 3] < 16) continue;
      var delta =
        Math.abs(rgbaData[j] - r0) +
        Math.abs(rgbaData[j + 1] - g0) +
        Math.abs(rgbaData[j + 2] - b0);
      if (delta >= 24) {
        diffCount++;
        if (diffCount >= minDiffNeeded) {
          return true;
        }
      }
    }

    return false;
  }

  function probeCanvasNonBlank(canvas, background) {
    if (!canvas || typeof document === 'undefined') return false;
    try {
      var probe = document.createElement('canvas');
      probe.width = 32;
      probe.height = 32;
      var ctx = probe.getContext('2d');
      if (!ctx) return false;
      if (background && !isTransparentColor(background)) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, 32, 32);
      }
      ctx.drawImage(canvas, 0, 0, 32, 32);
      var data = ctx.getImageData(0, 0, 32, 32).data;
      return hasMeaningfulPixels(data, 32, 32);
    } catch (_err) {
      return false;
    }
  }

  function isTransparentColor(colorStr) {
    var c = String(colorStr || '').trim().toLowerCase();
    if (!c || c === 'transparent') return true;
    var rgba = c.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/);
    if (rgba && parseFloat(rgba[1]) === 0) return true;
    return false;
  }

  function resolveEffectiveBackground(doc, fallbackBg) {
    var candidates = [];
    if (doc && doc.body) {
      var bodyCs = getComputedStyleSafe(doc.body);
      if (bodyCs && bodyCs.backgroundColor) candidates.push(bodyCs.backgroundColor);
      if (doc.body.style && doc.body.style.backgroundColor) candidates.push(doc.body.style.backgroundColor);
    }
    if (doc && doc.documentElement) {
      var htmlCs = getComputedStyleSafe(doc.documentElement);
      if (htmlCs && htmlCs.backgroundColor) candidates.push(htmlCs.backgroundColor);
      if (doc.documentElement.style && doc.documentElement.style.backgroundColor) candidates.push(doc.documentElement.style.backgroundColor);
    }
    for (var i = 0; i < candidates.length; i++) {
      if (!isTransparentColor(candidates[i])) {
        return candidates[i];
      }
    }
    if (fallbackBg && !isTransparentColor(fallbackBg)) {
      return fallbackBg;
    }
    return '#ffffff';
  }

  function isCandidateVisualNode(el) {
    if (!el || el.nodeType !== ELEMENT_NODE || isElementHidden(el)) return false;
    var sz = measureElementSize(el);
    if (sz.fromRect) {
      return sz.width >= MIN_VISUAL_DIM && sz.height >= MIN_VISUAL_DIM;
    }
    if (sz.width >= MIN_VISUAL_DIM && sz.height >= MIN_VISUAL_DIM) {
      return true;
    }
    if (sz.width === 0 && sz.height === 0) {
      var tag = getTag(el);
      if (tag === 'SVG' && sz.hasViewBox) return true;
      if (tag === 'CANVAS' && el.hasAttribute && (el.hasAttribute('width') || el.hasAttribute('height'))) {
        return false;
      }
      if (tag === 'CANVAS') return true;
    }
    return false;
  }

  function detectVisualStrategy(doc, viewportW, viewportH) {
    if (!doc || !doc.body) {
      return { strategy: 'foreign-object', element: null };
    }
    var body = doc.body;
    var allCanvases = body.querySelectorAll ? Array.from(body.querySelectorAll('canvas')) : [];
    var allSvgs = body.querySelectorAll ? Array.from(body.querySelectorAll('svg')) : [];

    var contentCanvases = allCanvases.filter(isCandidateVisualNode);
    var contentSvgs = allSvgs.filter(function (svg) {
      if (!isCandidateVisualNode(svg)) return false;
      // Ignore nested <svg> inside an outer candidate <svg>
      var p = svg.parentElement;
      while (p && p !== body) {
        if (getTag(p) === 'SVG' && isCandidateVisualNode(p)) return false;
        p = p.parentElement;
      }
      return true;
    });
    var allImgs = body.querySelectorAll ? Array.from(body.querySelectorAll('img')) : [];
    var contentImgs = allImgs.filter(function (img) {
      if (isElementHidden(img)) return false;
      var sz = measureElementSize(img);
      if (sz.fromRect) return sz.width >= MIN_VISUAL_DIM && sz.height >= MIN_VISUAL_DIM;
      if (sz.width > 0 || sz.height > 0) return sz.width >= MIN_VISUAL_DIM || sz.height >= MIN_VISUAL_DIM;
      return !!(img.getAttribute && (img.getAttribute('src') || img.currentSrc));
    });

    var bodySize = measureElementSize(body);
    var containerArea = (bodySize.fromRect && bodySize.width > 0 && bodySize.height > 0)
      ? bodySize.width * bodySize.height
      : Math.max((Number(viewportW) || 800) * (Number(viewportH) || 600), 1);

    if (contentCanvases.length === 1 && contentSvgs.length === 0) {
      var c = contentCanvases[0];
      var cOutside = getTextLengthFiltered(body, c);
      var cSz = measureElementSize(c);
      var cAreaOk = !cSz.fromRect || ((cSz.width * cSz.height) / containerArea >= 0.55);
      if (cOutside <= 20 && cAreaOk) {
        return { strategy: 'canvas', element: c };
      }
    }

    if (contentSvgs.length === 1 && contentCanvases.length === 0 && contentImgs.length === 0) {
      var s = contentSvgs[0];
      var sOutside = getTextLengthFiltered(body, s);
      var sSz = measureElementSize(s);
      var sAreaOk = !sSz.fromRect || ((sSz.width * sSz.height) / containerArea >= 0.55);
      if (sOutside === 0 || (sOutside <= 20 && sAreaOk)) {
        return { strategy: 'svg', element: s };
      }
    }

    return { strategy: 'foreign-object', element: body };
  }

  function sanitizeXmlText(str) {
    return String(str || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  }

  function isValidXmlAttrName(name) {
    return /^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(String(name || ''));
  }

  function stripUnsafeCss(cssText) {
    return String(cssText || '')
      .replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*'|[^;\r\n]+)[^;]*;?/gi, '')
      .replace(/url\(\s*(?:"(?:https?:)?\/\/[^"]*"|'(?:https?:)?\/\/[^']*'|(?:https?:)?\/\/[^)\s]+)\s*\)/gi, 'none')
      .replace(/url\(\s*(?:"javascript:[^"]*"|'javascript:[^']*'|javascript:[^)\s]+)\s*\)/gi, 'none');
  }

  function escapeXmlAttr(str) {
    return sanitizeXmlText(str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function serializeShimNodeToXml(node, isXhtml) {
    if (!node) return '';
    if (node.nodeType === TEXT_NODE) {
      return sanitizeXmlText(node.textContent || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    if (node.nodeType !== ELEMENT_NODE) return '';

    var tag = String(node.tagName || '').toLowerCase();
    var attrs = '';
    var attrList = node.attributes || [];
    for (var i = 0; i < attrList.length; i++) {
      var a = attrList[i];
      if (!a || !isValidXmlAttrName(a.name)) continue;
      var attrName = (!isXhtml && SVG_CAMEL_ATTRS[a.name.toLowerCase()]) || a.name;
      attrs += ' ' + attrName + '="' + escapeXmlAttr(a.value) + '"';
    }

    if (isXhtml && VOID_XHTML_TAGS.has(String(node.tagName || '').toUpperCase())) {
      return '<' + tag + attrs + ' />';
    }

    var childXhtml = isXhtml;
    if (tag === 'svg') childXhtml = false;
    else if (tag === 'foreignobject') childXhtml = true;

    var tagOut = tag === 'foreignobject' ? 'foreignObject' : tag;
    var inner = '';
    var kids = node.childNodes || [];
    for (var j = 0; j < kids.length; j++) {
      if (tag === 'style' && kids[j].nodeType === TEXT_NODE) {
        inner += sanitizeXmlText(kids[j].textContent || '');
      } else {
        inner += serializeShimNodeToXml(kids[j], childXhtml);
      }
    }
    return '<' + tagOut + attrs + '>' + inner + '</' + tagOut + '>';
  }

  function serializeXmlNode(node) {
    if (!node) return '';
    if (typeof XMLSerializer === 'function') {
      try {
        return sanitizeXmlText(new XMLSerializer().serializeToString(node));
      } catch (_err) {
        // Fallback below
      }
    }
    return sanitizeXmlText(serializeShimNodeToXml(node, false));
  }

  function hasVisibleTextContent(node) {
    if (!node) return false;
    if (node.nodeType === TEXT_NODE) {
      return /\S/.test(node.textContent || '');
    }
    if (node.nodeType !== ELEMENT_NODE) return false;
    var tag = getTag(node);
    if (SKIP_TAGS.has(tag) || tag === 'STYLE' || isElementHidden(node)) return false;
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      if (hasVisibleTextContent(kids[i])) return true;
    }
    return false;
  }

  function collectSafeStyles(doc) {
    if (!doc) return '';
    var chunks = [];
    var styleEls = doc.querySelectorAll ? Array.from(doc.querySelectorAll('style')) : [];
    for (var i = 0; i < styleEls.length; i++) {
      var txt = styleEls[i].textContent || '';
      if (txt.trim()) {
        chunks.push(txt);
      }
    }

    if (doc.styleSheets) {
      var hadStyleTags = chunks.length > 0;
      for (var s = 0; s < doc.styleSheets.length; s++) {
        try {
          var sheet = doc.styleSheets[s];
          if (hadStyleTags && sheet && sheet.ownerNode && getTag(sheet.ownerNode) === 'STYLE') {
            continue;
          }
          var rules = sheet && sheet.cssRules;
          if (!rules) continue;
          for (var r = 0; r < rules.length; r++) {
            if (rules[r] && rules[r].cssText) {
              chunks.push(rules[r].cssText);
            }
          }
        } catch (_err) {
          // Cross-origin stylesheet; ignore safely
        }
      }
    }

    return stripUnsafeCss(chunks.join('\n')).trim();
  }

  function buildInlineStyleFromComputed(el, propList, isSvg) {
    var cs = getComputedStyleSafe(el);
    if (!cs) return '';
    var posVal = cs.getPropertyValue ? String(cs.getPropertyValue('position') || '').trim() : '';
    var parts = [];
    for (var i = 0; i < propList.length; i++) {
      var prop = propList[i];
      var val = cs.getPropertyValue ? cs.getPropertyValue(prop) : '';
      if (!val) continue;
      if (prop === 'background-image') {
        val = stripUnsafeCss(val);
        if (!val || val === 'none') continue;
      }
      if (prop === 'transform' && val === 'none') continue;
      if (prop === 'box-shadow' && val === 'none') continue;
      if (prop === 'clip-path' && val === 'none') continue;
      if (prop === 'mask' && val === 'none') continue;
      if (prop === 'text-decoration-line' && val === 'none') continue;
      if ((prop === 'min-width' || prop === 'min-height') && val === 'auto') continue;
      if ((prop === 'max-width' || prop === 'max-height') && val === 'none') continue;
      if ((prop === 'top' || prop === 'right' || prop === 'bottom' || prop === 'left') && (val === 'auto' || !posVal || posVal === 'static')) continue;
      if ((prop === 'overflow-x' || prop === 'overflow-y') && val === 'visible') continue;
      if (prop === 'flex-basis' && val === 'auto') continue;
      if (prop === 'grid-template-columns' && val === 'none') continue;
      parts.push(prop + ':' + val);
    }

    if (!isSvg && cs.getPropertyValue) {
      var tag = getTag(el);
      var needsExplicitBox = tag === 'IMG' || tag === 'HR' || !hasVisibleTextContent(el);
      if (needsExplicitBox) {
        var cw = cs.getPropertyValue('width');
        var ch = cs.getPropertyValue('height');
        if (cw && cw !== 'auto') parts.push('width:' + cw);
        if (ch && ch !== 'auto') parts.push('height:' + ch);
      }
    }

    return parts.join(';');
  }

  function createSvgOrHtmlElement(doc, tagName, ns) {
    if (ns && typeof doc.createElementNS === 'function') {
      return doc.createElementNS(ns, tagName);
    }
    return doc.createElement(tagName);
  }

  function getCanvasSnapshot(canvasSnapshots, liveCanvas, canvasIdxRef) {
    if (!canvasSnapshots) return null;
    if (typeof canvasSnapshots.get === 'function') {
      return canvasSnapshots.get(liveCanvas) || null;
    }
    if (Array.isArray(canvasSnapshots)) {
      return canvasSnapshots[canvasIdxRef.index++] || null;
    }
    if (typeof canvasSnapshots === 'object') {
      return canvasSnapshots[canvasIdxRef.index++] || null;
    }
    return null;
  }

  function copySafeAttributes(srcEl, dstEl, inlineImageMap) {
    var attrs = srcEl.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      var a = attrs[i];
      if (!a) continue;
      var name = String(a.name || '');
      var lower = name.toLowerCase();
      if (!isValidXmlAttrName(name)) continue;
      if (lower.indexOf('on') === 0) continue;
      if (lower === 'srcset') continue;
      if (lower === 'style') continue; // Handled separately

      var val = String(a.value == null ? '' : a.value);
      if ((lower === 'href' || lower === 'xlink:href' || lower === 'src') && /^(?:javascript|vbscript):/i.test(val.trim())) {
        continue;
      }
      if ((lower === 'href' || lower === 'xlink:href') && getTag(srcEl) === 'IMAGE') {
        if (inlineImageMap && inlineImageMap[val]) {
          val = inlineImageMap[val];
        } else if (/^(?:https?:|blob:)/i.test(val) || /^\/\/[^/]/.test(val)) {
          continue;
        }
        if (/^data:image\//i.test(val)) {
          val = normalizeDataImageMime(val);
        }
      }
      if (lower === 'src' && getTag(srcEl) === 'IMG') {
        if (inlineImageMap && inlineImageMap[val]) {
          val = inlineImageMap[val];
        } else if (/^(?:https?:|blob:)/i.test(val) || /^\/\/[^/]/.test(val)) {
          val = '';
        }
        if (/^data:image\//i.test(val)) {
          val = normalizeDataImageMime(val);
        }
      }

      var normalizedName = (getTag(srcEl) === 'SVG' || dstEl.namespaceURI === SVG_NS)
        ? (SVG_CAMEL_ATTRS[lower] || name)
        : name;
      dstEl.setAttribute(normalizedName, sanitizeXmlText(val));
    }
  }

  function cloneSanitizedSubtree(liveNode, targetDoc, ctx) {
    if (!liveNode) return null;

    if (liveNode.nodeType === TEXT_NODE) {
      return targetDoc.createTextNode(sanitizeXmlText(liveNode.textContent || ''));
    }
    if (liveNode.nodeType !== ELEMENT_NODE) {
      return null;
    }

    var tag = getTag(liveNode);
    if (SKIP_TAGS.has(tag)) {
      return null;
    }
    if (!ctx.inSvg && tag === 'STYLE') {
      return null; // Styles are consolidated once inside wrapper
    }
    if (isElementHidden(liveNode)) {
      return null;
    }

    // Replace <canvas> with static <img> snapshot using CSS layout dimensions
    if (tag === 'CANVAS') {
      var snapshot = getCanvasSnapshot(ctx.canvasSnapshots, liveNode, ctx.canvasIdxRef);
      if (!snapshot) return null;
      var img = createSvgOrHtmlElement(targetDoc, 'img', XHTML_NS);
      img.setAttribute('src', snapshot);

      var sz = measureElementSize(liveNode);
      var cssW = sz.width || getNumericAttr(liveNode, 'width') || 300;
      var cssH = sz.height || getNumericAttr(liveNode, 'height') || 150;

      var canvasStyle = buildInlineStyleFromComputed(liveNode, HTML_STYLE_PROPS);
      var origCanvasStyle = liveNode.getAttribute ? (liveNode.getAttribute('style') || '') : '';
      var sizeCss = 'display:block;width:' + Math.round(cssW) + 'px;height:' + Math.round(cssH) + 'px;';
      img.setAttribute('style', sanitizeXmlText((canvasStyle || stripUnsafeCss(origCanvasStyle)) + ';' + sizeCss));
      return img;
    }

    var isSvg = tag === 'SVG' || ctx.inSvg;
    var ns = isSvg ? SVG_NS : XHTML_NS;
    var clone = createSvgOrHtmlElement(
      targetDoc,
      tag === 'SVG' ? 'svg' : (isSvg ? (liveNode.localName || liveNode.tagName) : tag.toLowerCase()),
      ns
    );

    copySafeAttributes(liveNode, clone, ctx.inlineImageMap);

    // Sync live form state
    if (tag === 'INPUT') {
      var inputType = String((liveNode.getAttribute && liveNode.getAttribute('type')) || 'text').toLowerCase();
      if (inputType === 'checkbox' || inputType === 'radio') {
        if (liveNode.checked) clone.setAttribute('checked', 'checked');
        else if (clone.removeAttribute) clone.removeAttribute('checked');
      } else if (typeof liveNode.value === 'string') {
        clone.setAttribute('value', sanitizeXmlText(liveNode.value));
      }
    } else if (tag === 'OPTION') {
      if (liveNode.selected) clone.setAttribute('selected', 'selected');
      else if (clone.removeAttribute) clone.removeAttribute('selected');
    }

    var computedCss = buildInlineStyleFromComputed(liveNode, isSvg ? SVG_STYLE_PROPS : HTML_STYLE_PROPS, isSvg);
    var rawAttrStyle = liveNode.getAttribute ? (liveNode.getAttribute('style') || '') : '';
    var safeAttrStyle = stripUnsafeCss(rawAttrStyle).replace(/;+\s*$/, '');
    var finalStyle = (safeAttrStyle && computedCss)
      ? (safeAttrStyle + ';' + computedCss)
      : (computedCss || safeAttrStyle);

    if (tag === 'SVG' && ctx.inHtmlForeignObject) {
      clone.setAttribute('xmlns', SVG_NS);
      var svgSz = measureElementSize(liveNode);
      var curSvgW = clone.getAttribute('width');
      var curSvgH = clone.getAttribute('height');
      if (svgSz.width > 0 && (!curSvgW || /%$/.test(String(curSvgW).trim()))) {
        clone.setAttribute('width', String(Math.round(svgSz.width)));
      }
      if (svgSz.height > 0 && (!curSvgH || /%$/.test(String(curSvgH).trim()))) {
        clone.setAttribute('height', String(Math.round(svgSz.height)));
      }
    }

    if (finalStyle) {
      clone.setAttribute('style', sanitizeXmlText(finalStyle));
    }

    if (tag === 'TEXTAREA' && typeof liveNode.value === 'string') {
      clone.textContent = sanitizeXmlText(liveNode.value);
      return clone;
    }

    var childCtx = {
      inSvg: tag === 'FOREIGNOBJECT' ? false : isSvg,
      inHtmlForeignObject: ctx.inHtmlForeignObject,
      inlineImageMap: ctx.inlineImageMap,
      canvasSnapshots: ctx.canvasSnapshots,
      canvasIdxRef: ctx.canvasIdxRef
    };

    var children = liveNode.childNodes || [];
    for (var i = 0; i < children.length; i++) {
      if (tag === 'STYLE' && children[i].nodeType === TEXT_NODE) {
        clone.appendChild(targetDoc.createTextNode(sanitizeXmlText(stripUnsafeCss(children[i].textContent || ''))));
        continue;
      }
      var clonedChild = cloneSanitizedSubtree(children[i], targetDoc, childCtx);
      if (clonedChild) {
        clone.appendChild(clonedChild);
      }
    }

    return clone;
  }

  function buildStandaloneSvg(svgEl, opts) {
    if (!svgEl) return null;
    var o = opts || {};
    var doc = o.doc || svgEl.ownerDocument;
    var measured = measureElementSize(svgEl);
    var width = Math.max(1, Math.round(Number(o.width) || measured.width || 800));
    var height = Math.max(1, Math.round(Number(o.height) || measured.height || 600));

    var clonedSvg = cloneSanitizedSubtree(svgEl, doc, {
      inSvg: true,
      inHtmlForeignObject: false,
      inlineImageMap: o.inlinedImageUrls || {},
      canvasSnapshots: null,
      canvasIdxRef: { index: 0 }
    });

    if (!clonedSvg) return null;

    clonedSvg.setAttribute('xmlns', SVG_NS);
    clonedSvg.setAttribute('xmlns:xlink', XLINK_NS);
    clonedSvg.setAttribute('width', String(width));
    clonedSvg.setAttribute('height', String(height));
    if (!clonedSvg.getAttribute('viewBox') && !clonedSvg.getAttribute('viewbox')) {
      clonedSvg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    }

    if (o.background && !isTransparentColor(o.background) && !hasOpaqueSvgBackground(clonedSvg, width, height)) {
      var vb = parseFullViewBox(clonedSvg, width, height);
      var bgRect = createSvgOrHtmlElement(doc, 'rect', SVG_NS);
      bgRect.setAttribute('data-gdr-bg', '1');
      bgRect.setAttribute('x', String(vb.x));
      bgRect.setAttribute('y', String(vb.y));
      bgRect.setAttribute('width', String(vb.width));
      bgRect.setAttribute('height', String(vb.height));
      bgRect.setAttribute('fill', sanitizeXmlText(o.background));
      if (clonedSvg.firstChild) {
        clonedSvg.insertBefore(bgRect, clonedSvg.firstChild);
      } else {
        clonedSvg.appendChild(bgRect);
      }
    }

    var svgString = serializeXmlNode(clonedSvg);
    var svgDataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
    var svgBase64DataUrl = 'data:image/svg+xml;base64,' + utf8ToBase64(svgString);
    return {
      svgString: svgString,
      svgDataUrl: svgDataUrl,
      svgBase64DataUrl: svgBase64DataUrl,
      width: width,
      height: height
    };
  }

  function buildForeignObjectSvg(doc, opts) {
    if (!doc || !doc.body) return null;
    var o = opts || {};
    var body = doc.body;
    var docEl = doc.documentElement;
    var winW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 0;
    var winH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 0;

    var rawW = Number(o.width) || Math.max(body.scrollWidth || 0, (docEl && docEl.scrollWidth) || 0, winW, 800);
    var rawH = Number(o.height) || Math.max(body.scrollHeight || 0, (docEl && docEl.scrollHeight) || 0, winH, 600);
    var width = Math.max(1, Math.min(Math.round(rawW), MAX_RASTER_WIDTH * 2));
    var height = Math.max(1, Math.min(Math.round(rawH), MAX_RASTER_HEIGHT * 2));
    var bg = o.background || resolveEffectiveBackground(doc, o.fallbackBackground);

    var svg = createSvgOrHtmlElement(doc, 'svg', SVG_NS);
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    var fo = createSvgOrHtmlElement(doc, 'foreignObject', SVG_NS);
    fo.setAttribute('x', '0');
    fo.setAttribute('y', '0');
    fo.setAttribute('width', '100%');
    fo.setAttribute('height', '100%');

    var wrapper = createSvgOrHtmlElement(doc, 'div', XHTML_NS);
    wrapper.setAttribute('xmlns', XHTML_NS);

    var bodyComputed = buildInlineStyleFromComputed(body, [
      'color', 'font-family', 'font-size', 'font-weight', 'line-height',
      'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'display', 'flex-direction', 'justify-content', 'align-items'
    ], false);
    var bodyRawStyle = body.getAttribute ? (body.getAttribute('style') || '') : '';
    var bodyMarginPadding = '';
    var bodyCs = getComputedStyleSafe(body);
    if (bodyCs && bodyCs.getPropertyValue) {
      var sides = ['top', 'right', 'bottom', 'left'];
      var extraPad = [];
      for (var si = 0; si < sides.length; si++) {
        var side = sides[si];
        var mPx = parseFloat(bodyCs.getPropertyValue('margin-' + side)) || 0;
        if (mPx > 0) {
          var pPx = parseFloat(bodyCs.getPropertyValue('padding-' + side)) || 0;
          extraPad.push('padding-' + side + ':' + Math.round(pPx + mPx) + 'px');
        }
      }
      if (extraPad.length > 0) {
        bodyMarginPadding = ';' + extraPad.join(';');
      }
    }
    var wrapperStyle =
      (bodyComputed || stripUnsafeCss(bodyRawStyle)) +
      bodyMarginPadding +
      ';width:' + width + 'px;min-height:' + height + 'px;margin:0;box-sizing:border-box;background:' + bg + ';';
    wrapper.setAttribute('style', sanitizeXmlText(wrapperStyle.replace(/^;+/, '')));

    if (body.className) {
      wrapper.setAttribute('class', sanitizeXmlText(body.className));
    }

    var safeCss = collectSafeStyles(doc);
    if (safeCss) {
      var styleEl = createSvgOrHtmlElement(doc, 'style', XHTML_NS);
      styleEl.textContent = sanitizeXmlText(safeCss);
      wrapper.appendChild(styleEl);
    }

    var ctx = {
      inSvg: false,
      inHtmlForeignObject: true,
      inlineImageMap: o.inlinedImageUrls || {},
      canvasSnapshots: o.canvasSnapshots || null,
      canvasIdxRef: { index: 0 }
    };

    var bodyKids = body.childNodes || [];
    for (var i = 0; i < bodyKids.length; i++) {
      var cloned = cloneSanitizedSubtree(bodyKids[i], doc, ctx);
      if (cloned) {
        wrapper.appendChild(cloned);
      }
    }

    fo.appendChild(wrapper);
    svg.appendChild(fo);

    var svgString = serializeXmlNode(svg);
    var svgDataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);

    return {
      svgString: svgString,
      svgDataUrl: svgDataUrl,
      width: width,
      height: height,
      background: bg
    };
  }

  function rasterizeSvgToPng(svgDataUrl, width, height, background, maxWidth, maxHeight) {
    return new Promise(function (resolve) {
      if (typeof Image !== 'function' || typeof document === 'undefined' || !svgDataUrl) {
        resolve({ ok: false, reason: 'img-load-error' });
        return;
      }

      var settled = false;
      var img = new Image();
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve({ ok: false, reason: 'timeout' });
        }
      }, 4000);

      img.onload = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        try {
          var w = Math.max(1, Math.round(Number(width) || img.naturalWidth || 800));
          var h = Math.max(1, Math.round(Number(height) || img.naturalHeight || 600));
          var dpr = (typeof window !== 'undefined' && Number(window.devicePixelRatio)) || 2;
          var capW = (Number(maxWidth) || MAX_RASTER_WIDTH) / Math.max(w, 1);
          var capH = (Number(maxHeight) || MAX_RASTER_HEIGHT) / Math.max(h, 1);
          var scale = Math.max(0.5, Math.min(2, Math.max(1, dpr), capW, capH));

          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));

          var ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve({ ok: false, reason: 'blank-canvas' });
            return;
          }

          ctx.fillStyle = background || '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          if (!probeCanvasNonBlank(canvas, background || '#ffffff')) {
            resolve({ ok: false, reason: 'blank-canvas' });
            return;
          }

          var pngUrl = canvas.toDataURL('image/png');
          if (!pngUrl || pngUrl === 'data:,') {
            resolve({ ok: false, reason: 'blank-canvas' });
            return;
          }
          resolve({ ok: true, dataUrl: pngUrl });
        } catch (_err) {
          resolve({ ok: false, reason: 'security-error' });
        }
      };

      img.onerror = function () {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, reason: 'img-load-error' });
        }
      };

      img.src = svgDataUrl;
    });
  }

  function resolveSingleImageUrl(rawUrl, sampleEl) {
    if (sampleEl && getTag(sampleEl) === 'IMG' && sampleEl.complete && sampleEl.naturalWidth > 0) {
      try {
        var c = document.createElement('canvas');
        c.width = sampleEl.naturalWidth;
        c.height = sampleEl.naturalHeight;
        var ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(sampleEl, 0, 0);
          var d = c.toDataURL('image/png');
          if (d && d !== 'data:,') return Promise.resolve(d);
        }
      } catch (_err) {
        // Cross-origin tainted <img>; fall back to fetch / runtime
      }
    }

    if (typeof fetch === 'function') {
      return fetch(rawUrl)
        .then(function (resp) {
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          return resp.blob();
        })
        .then(function (blob) {
          return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onloadend = function () {
              resolve(typeof reader.result === 'string' ? reader.result : null);
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        })
        .catch(function () {
          return fetchViaRuntime(rawUrl);
        });
    }

    return fetchViaRuntime(rawUrl);
  }

  function fetchViaRuntime(url) {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage || !/^https?:\/\//i.test(url)) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'FETCH_IMAGE_DATA_URL', url: url }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.ok || !resp.dataUrl) {
            resolve(null);
            return;
          }
          resolve(resp.dataUrl);
        });
      } catch (_err) {
        resolve(null);
      }
    });
  }

  function inlineExternalImagesInDoc(doc) {
    if (!doc || !doc.body || !doc.body.querySelectorAll) {
      return Promise.resolve({});
    }

    var els = Array.from(doc.body.querySelectorAll('img, image'));
    var urlMap = new Map();
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (isElementHidden(el)) continue;
      var raw = getTag(el) === 'IMAGE'
        ? (el.getAttribute('href') || el.getAttribute('xlink:href') || '')
        : (el.currentSrc || el.getAttribute('src') || '');
      raw = String(raw || '').trim();
      if (!raw || raw.indexOf('data:') === 0 || raw[0] === '#') continue;
      if (/^(?:https?:|blob:)/i.test(raw) && !urlMap.has(raw)) {
        urlMap.set(raw, el);
      }
    }

    var entries = Array.from(urlMap.entries());
    if (entries.length === 0) {
      return Promise.resolve({});
    }

    var out = {};
    var cursor = 0;
    var concurrency = Math.min(4, entries.length);

    function worker() {
      if (cursor >= entries.length) return Promise.resolve();
      var pair = entries[cursor++];
      return resolveSingleImageUrl(pair[0], pair[1])
        .then(function (dataUrl) {
          if (dataUrl) {
            out[pair[0]] = dataUrl;
          }
        })
        .catch(function () {
          // Leave uninlined
        })
        .then(worker);
    }

    var workers = [];
    for (var w = 0; w < concurrency; w++) {
      workers.push(worker());
    }
    return Promise.all(workers).then(function () {
      return out;
    });
  }

  function compositeCanvasWithBackground(canvas, background, maxWidth, maxHeight) {
    try {
      var w = Math.max(1, canvas.width || 1);
      var h = Math.max(1, canvas.height || 1);
      var scale = Math.min(1, (maxWidth || MAX_RASTER_WIDTH) / w, (maxHeight || MAX_RASTER_HEIGHT) / h);
      var outW = Math.max(1, Math.round(w * scale));
      var outH = Math.max(1, Math.round(h * scale));

      var out = document.createElement('canvas');
      out.width = outW;
      out.height = outH;
      var ctx = out.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = background || '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      ctx.drawImage(canvas, 0, 0, outW, outH);
      var url = out.toDataURL('image/png');
      return url && url !== 'data:,' ? url : null;
    } catch (_err) {
      return null;
    }
  }

  function captureFrameIfMatched(targets) {
    if (typeof window === 'undefined' || window === window.top || typeof document === 'undefined') {
      return Promise.resolve(null);
    }

    var target = matchTargetForFrame(targets, window.location.href, window.innerWidth, window.innerHeight);
    if (!target) {
      return Promise.resolve(null);
    }

    var doc = unwrapVisualDocument(document);
    var bg = resolveEffectiveBackground(doc, target.backgroundColor);
    var strategyInfo = detectVisualStrategy(doc, window.innerWidth || target.width, window.innerHeight || target.height);

    if (strategyInfo.strategy === 'canvas' && strategyInfo.element) {
      var canvasEl = strategyInfo.element;
      if (!probeCanvasNonBlank(canvasEl, bg)) {
        return Promise.resolve({ ok: false, id: target.id, strategy: 'canvas', reason: 'blank-canvas' });
      }
      var canvasPng = compositeCanvasWithBackground(canvasEl, bg, MAX_RASTER_WIDTH, MAX_RASTER_HEIGHT);
      if (!canvasPng) {
        return Promise.resolve({ ok: false, id: target.id, strategy: 'canvas', reason: 'security-error' });
      }
      return Promise.resolve({ ok: true, id: target.id, strategy: 'canvas', dataUrl: canvasPng });
    }

    if (strategyInfo.strategy === 'svg' && strategyInfo.element) {
      if (!hasSvgVisualContent(strategyInfo.element)) {
        return Promise.resolve({ ok: false, id: target.id, strategy: 'svg', reason: 'empty-svg' });
      }
      return inlineExternalImagesInDoc(doc).then(function (inlinedImageUrls) {
        var svgRes = buildStandaloneSvg(strategyInfo.element, {
          doc: doc,
          background: bg,
          inlinedImageUrls: inlinedImageUrls
        });
        if (!svgRes || !svgRes.svgBase64DataUrl) {
          return { ok: false, id: target.id, strategy: 'svg', reason: 'svg-serialize-error' };
        }
        return {
          ok: true,
          id: target.id,
          strategy: 'svg',
          dataUrl: svgRes.svgBase64DataUrl
        };
      });
    }

    // Strategy: 'foreign-object'
    var body = doc && doc.body;
    if (!body) {
      return Promise.resolve({ ok: false, id: target.id, strategy: 'foreign-object', reason: 'no-body' });
    }

    var canvasSnapshots = new Map();
    var allCanvases = body.querySelectorAll ? Array.from(body.querySelectorAll('canvas')) : [];
    for (var i = 0; i < allCanvases.length; i++) {
      var c = allCanvases[i];
      if (isElementHidden(c)) continue;
      var sz = measureElementSize(c);
      var isContent = sz.width >= MIN_VISUAL_DIM && sz.height >= MIN_VISUAL_DIM;
      if (isContent && !probeCanvasNonBlank(c, bg)) {
        return Promise.resolve({ ok: false, id: target.id, strategy: 'foreign-object', reason: 'tainted-or-blank-canvas' });
      }
      try {
        var snap = c.toDataURL('image/png');
        if (!snap || snap === 'data:,') {
          if (isContent) {
            return Promise.resolve({ ok: false, id: target.id, strategy: 'foreign-object', reason: 'tainted-or-blank-canvas' });
          }
        } else {
          canvasSnapshots.set(c, snap);
        }
      } catch (_err) {
        if (isContent) {
          return Promise.resolve({ ok: false, id: target.id, strategy: 'foreign-object', reason: 'tainted-or-blank-canvas' });
        }
      }
    }

    return inlineExternalImagesInDoc(doc).then(function (inlinedImageUrls) {
      var docEl = doc.documentElement;
      var w = Math.max(window.innerWidth || 0, Number(target.width) || 0, body.scrollWidth || 0);
      var h = Math.max(body.scrollHeight || 0, (docEl && docEl.scrollHeight) || 0, window.innerHeight || 0, Number(target.height) || 0);

      var fo = buildForeignObjectSvg(doc, {
        width: w,
        height: h,
        background: bg,
        canvasSnapshots: canvasSnapshots,
        inlinedImageUrls: inlinedImageUrls
      });
      if (!fo) {
        return { ok: false, id: target.id, strategy: 'foreign-object', reason: 'serialize-error' };
      }

      return rasterizeSvgToPng(fo.svgDataUrl, fo.width, fo.height, bg, MAX_RASTER_WIDTH, MAX_RASTER_HEIGHT)
        .then(function (rast) {
          if (rast.ok) {
            return { ok: true, id: target.id, strategy: 'foreign-object', dataUrl: rast.dataUrl };
          }
          if (rast.reason === 'img-load-error') {
            return {
              ok: true,
              id: target.id,
              strategy: 'foreign-object',
              kind: 'svg-raw',
              svgDataUrl: fo.svgDataUrl,
              width: fo.width,
              height: fo.height,
              background: bg
            };
          }
          return { ok: false, id: target.id, strategy: 'foreign-object', reason: rast.reason };
        });
    });
  }

  return {
    normalizeFrameUrl: normalizeFrameUrl,
    matchTargetForFrame: matchTargetForFrame,
    unwrapVisualDocument: unwrapVisualDocument,
    hasMeaningfulPixels: hasMeaningfulPixels,
    probeCanvasNonBlank: probeCanvasNonBlank,
    isTransparentColor: isTransparentColor,
    resolveEffectiveBackground: resolveEffectiveBackground,
    detectVisualStrategy: detectVisualStrategy,
    sanitizeXmlText: sanitizeXmlText,
    isValidXmlAttrName: isValidXmlAttrName,
    stripUnsafeCss: stripUnsafeCss,
    serializeXmlNode: serializeXmlNode,
    collectSafeStyles: collectSafeStyles,
    buildStandaloneSvg: buildStandaloneSvg,
    buildForeignObjectSvg: buildForeignObjectSvg,
    rasterizeSvgToPng: rasterizeSvgToPng,
    inlineExternalImagesInDoc: inlineExternalImagesInDoc,
    captureFrameIfMatched: captureFrameIfMatched,
    normalizeDataImageMime: normalizeDataImageMime,
    utf8ToBase64: utf8ToBase64,
    hasSvgVisualContent: hasSvgVisualContent,
    hasVisibleTextContent: hasVisibleTextContent
  };
});

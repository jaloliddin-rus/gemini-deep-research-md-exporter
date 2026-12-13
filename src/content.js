(function (root) {
  'use strict';

  if (root.__geminiMdExporterInitialized) {
    return;
  }
  root.__geminiMdExporterInitialized = true;

  var api = root.GeminiMdExporter || {};
  var loadSettings = api.loadSettings;
  var saveSettings = api.saveSettings;
  var DEFAULT_SETTINGS = api.DEFAULT_SETTINGS || {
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
  var STORAGE_KEY = api.STORAGE_KEY || 'geminiMdExporterSettings';
  var detectCandidates = api.detectCandidates;
  var detectExportItems = api.detectExportItems;
  var extractReport = api.extractReport;
  var applyResolvedImageDataUrls = api.applyResolvedImageDataUrls;

  var currentSettings = Object.assign({}, DEFAULT_SETTINGS);
  var lastActiveImageMode = 'embed';
  var pillDismissed = false;
  var syncTimer = null;
  var settleTimer = null;
  var toastTimer = null;
  var STREAM_SETTLE_MS = 1500;
  var panelStabilityMap = typeof WeakMap === 'function' ? new WeakMap() : null;
  var activePopover = null;
  var activePopoverAnchor = null;

  var DOWNLOAD_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
    '<polyline points="14 2 14 8 20 8"></polyline>' +
    '<path d="M12 12v6"></path>' +
    '<path d="m9.5 15.5 2.5 2.5 2.5-2.5"></path>' +
    '</svg>';

  var COPY_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>' +
    '</svg>';

  var CHECK_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="20 6 9 17 4 12"></polyline>' +
    '</svg>';

  var CHEVRON_DOWN_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="6 9 12 15 18 9"></polyline>' +
    '</svg>';

  function detectDarkTheme() {
    try {
      var body = document.body;
      var html = document.documentElement;
      if (
        (body && body.classList && /dark/i.test(body.className)) ||
        (html && html.classList && /dark/i.test(html.className))
      ) {
        return true;
      }
      if (body && typeof getComputedStyle === 'function') {
        var bg = getComputedStyle(body).backgroundColor;
        var m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (m && (m[4] === undefined || parseFloat(m[4]) > 0.1)) {
          var lum = 0.2126 * parseInt(m[1], 10) + 0.7152 * parseInt(m[2], 10) + 0.0722 * parseInt(m[3], 10);
          return lum < 128;
        }
      }
      return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
    } catch (_err) {
      return false;
    }
  }

  function applyThemeClass(el) {
    if (!el) return;
    var dark = detectDarkTheme();
    el.classList.toggle('gdr-md-dark', dark);
    el.classList.toggle('gdr-md-light', !dark);
  }

  function showToast(message, isError, persistMs) {
    try {
      var existing = document.querySelector('[data-gemini-md-exporter="toast"]');
      if (existing) existing.remove();

      var toast = document.createElement('div');
      toast.setAttribute('data-gemini-md-exporter', 'toast');
      toast.setAttribute('role', 'status');
      if (isError) toast.classList.add('gdr-md-toast-error');
      toast.textContent = message;
      document.body.appendChild(toast);

      requestAnimationFrame(function () {
        toast.classList.add('gdr-md-toast-visible');
      });

      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        toast.classList.remove('gdr-md-toast-visible');
        setTimeout(function () {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 200);
      }, persistMs || 3200);
    } catch (_err) {
      // Ignore UI toast failures
    }
  }

  function triggerBlobDownload(filename, markdown) {
    var blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
  }

  function sendDownload(filename, markdown, saveAs) {
    return new Promise(function (resolve) {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        try {
          chrome.runtime.sendMessage(
            {
              type: 'DOWNLOAD_MARKDOWN',
              filename: filename,
              markdown: markdown,
              saveAs: !!saveAs
            },
            function (resp) {
              if (chrome.runtime.lastError) {
                if (!saveAs) {
                  triggerBlobDownload(filename, markdown);
                  resolve({ ok: true, fallback: true });
                } else {
                  resolve({ ok: false, error: chrome.runtime.lastError.message });
                }
                return;
              }
              if (resp && resp.canceled) {
                resolve({ ok: false, canceled: true, error: resp.error });
                return;
              }
              if (!resp || !resp.ok) {
                if (!saveAs) {
                  triggerBlobDownload(filename, markdown);
                  resolve({ ok: true, fallback: true });
                } else {
                  resolve({ ok: false, error: (resp && resp.error) || 'Save failed' });
                }
                return;
              }
              resolve({ ok: true, downloadId: resp.downloadId });
            }
          );
          return;
        } catch (err) {
          if (saveAs) {
            resolve({ ok: false, error: err && err.message ? err.message : 'Save failed' });
            return;
          }
        }
      }
      if (!saveAs) {
        triggerBlobDownload(filename, markdown);
        resolve({ ok: true, fallback: true });
      } else {
        resolve({ ok: false, error: 'Save As requires browser extension runtime.' });
      }
    });
  }

  function waitMs(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function nextAnimationFrames(count) {
    var n = count || 1;
    var p = Promise.resolve();
    for (var i = 0; i < n; i++) {
      p = p.then(function () {
        return new Promise(function (resolve) {
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(resolve);
          } else {
            setTimeout(resolve, 16);
          }
        });
      });
    }
    return p;
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('Failed to decode captured image')); };
      img.src = dataUrl;
    });
  }

  function captureVisibleTabViaBackground() {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_TAB' }, function (resp) {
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

  function findScrollableAncestor(el) {
    var cur = el ? el.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.scrollHeight > cur.clientHeight + 4) {
        try {
          var oy = typeof getComputedStyle === 'function' ? getComputedStyle(cur).overflowY : 'auto';
          if (/(auto|scroll|overlay)/i.test(oy)) {
            return cur;
          }
        } catch (_err) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function getClipBounds(scrollEl, iframeEl) {
    var bounds = {
      left: 0,
      top: 0,
      right: window.innerWidth || 1280,
      bottom: window.innerHeight || 800
    };
    if (scrollEl && scrollEl !== document.documentElement && scrollEl !== document.body && scrollEl.getBoundingClientRect) {
      var sr = scrollEl.getBoundingClientRect();
      bounds.left = Math.max(bounds.left, sr.left);
      bounds.top = Math.max(bounds.top, sr.top);
      bounds.right = Math.min(bounds.right, sr.right);
      bounds.bottom = Math.min(bounds.bottom, sr.bottom);
    }

    var panel = iframeEl && iframeEl.closest ? iframeEl.closest('deep-research-immersive-panel, extended-response-panel, immersive-panel') : null;
    var toolbar = (panel && panel.querySelector('toolbar, .extended-response-toolbar')) || document.querySelector('deep-research-immersive-panel toolbar, .extended-response-toolbar');
    if (toolbar && toolbar.getBoundingClientRect) {
      var tr = toolbar.getBoundingClientRect();
      if (tr.height > 0 && tr.bottom > bounds.top && tr.top <= bounds.top + 80) {
        bounds.top = Math.max(bounds.top, tr.bottom);
      }
    }
    return bounds;
  }

  function captureIframeAsPngDataUrl(iframeEl) {
    if (!iframeEl || typeof iframeEl.getBoundingClientRect !== 'function' || typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    var initRect = iframeEl.getBoundingClientRect();
    var iframeW = Math.round(initRect.width);
    var iframeH = Math.round(initRect.height);
    if (iframeW < 40 || iframeH < 40) {
      return Promise.resolve(null);
    }

    var scrollEl = findScrollableAncestor(iframeEl);
    var originalScrollTop = scrollEl ? scrollEl.scrollTop : 0;

    var outScale = Math.max(0.5, Math.min(window.devicePixelRatio || 1, 1200 / Math.max(iframeW, 1)));
    var outCanvas = document.createElement('canvas');
    outCanvas.width = Math.max(1, Math.round(iframeW * outScale));
    outCanvas.height = Math.max(1, Math.round(iframeH * outScale));
    var outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      return Promise.resolve(null);
    }

    var yCaptured = 0;
    var slices = 0;
    var maxSlices = 12;

    function captureNextSlice() {
      if (yCaptured >= iframeH - 2 || slices >= maxSlices) {
        return Promise.resolve();
      }
      slices++;

      var r = iframeEl.getBoundingClientRect();
      var clip = getClipBounds(scrollEl, iframeEl);
      var delta = (r.top + yCaptured) - (clip.top + 4);
      if (scrollEl && Math.abs(delta) > 2) {
        scrollEl.scrollTop += delta;
      }

      return nextAnimationFrames(2).then(function () {
        return waitMs(150);
      }).then(function () {
        r = iframeEl.getBoundingClientRect();
        clip = getClipBounds(scrollEl, iframeEl);

        var visLeft = Math.max(r.left, clip.left);
        var visRight = Math.min(r.right, clip.right);
        var visTop = Math.max(r.top, clip.top);
        var visBottom = Math.min(r.bottom, clip.bottom);

        if (visRight - visLeft <= 4 || visBottom - visTop <= 4) {
          return;
        }

        // Hide our floating UI overlays cleanly for the capture frame
        var uiOverlays = Array.from(document.querySelectorAll('[data-gemini-md-exporter="toast"], [data-gemini-md-exporter="floating-pill"], [data-gemini-md-exporter="selector-popover"]'));
        var prevVis = uiOverlays.map(function (el) { return el.style.visibility; });
        uiOverlays.forEach(function (el) { el.style.visibility = 'hidden'; });

        return nextAnimationFrames(1).then(function () {
          return captureVisibleTabViaBackground();
        }).then(function (shotUrl) {
          uiOverlays.forEach(function (el, idx) { el.style.visibility = prevVis[idx]; });
          if (!shotUrl) {
            return;
          }
          return loadImageFromDataUrl(shotUrl).then(function (shotImg) {
            var vw = Math.max(window.innerWidth || 1, 1);
            var vh = Math.max(window.innerHeight || 1, 1);
            var sxRatio = shotImg.naturalWidth / vw;
            var syRatio = shotImg.naturalHeight / vh;

            var sx = Math.max(0, visLeft * sxRatio);
            var sy = Math.max(0, visTop * syRatio);
            var sw = Math.min(shotImg.naturalWidth - sx, (visRight - visLeft) * sxRatio);
            var sh = Math.min(shotImg.naturalHeight - sy, (visBottom - visTop) * syRatio);

            var dx = Math.max(0, (visLeft - r.left) * outScale);
            var dy = Math.max(0, (visTop - r.top) * outScale);
            var dw = (visRight - visLeft) * outScale;
            var dh = (visBottom - visTop) * outScale;

            if (sw > 1 && sh > 1 && dw > 1 && dh > 1) {
              outCtx.drawImage(shotImg, sx, sy, sw, sh, dx, dy, dw, dh);
            }

            var nextCaptured = Math.floor(visBottom - r.top);
            if (nextCaptured > yCaptured + 2) {
              yCaptured = nextCaptured;
              return captureNextSlice();
            }
          });
        }).catch(function () {
          uiOverlays.forEach(function (el, idx) { el.style.visibility = prevVis[idx]; });
        });
      });
    }

    return captureNextSlice()
      .then(function () {
        if (scrollEl) scrollEl.scrollTop = originalScrollTop;
        if (yCaptured <= 0) return null;
        var outUrl = outCanvas.toDataURL('image/png');
        return outUrl && outUrl !== 'data:,' ? outUrl : null;
      })
      .catch(function () {
        if (scrollEl) scrollEl.scrollTop = originalScrollTop;
        return null;
      });
  }

  function isTransparentColorStr(colorStr) {
    var c = String(colorStr || '').trim().toLowerCase();
    if (!c || c === 'transparent') return true;
    var rgba = c.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/);
    return !!(rgba && parseFloat(rgba[1]) === 0);
  }

  function resolveContainerBackground(el) {
    try {
      var cur = el;
      while (cur && cur.nodeType === 1) {
        if (typeof getComputedStyle === 'function') {
          var bg = getComputedStyle(cur).backgroundColor;
          if (!isTransparentColorStr(bg)) return bg;
        }
        cur = cur.parentElement;
      }
      if (document.body && typeof getComputedStyle === 'function') {
        var bodyBg = getComputedStyle(document.body).backgroundColor;
        if (!isTransparentColorStr(bodyBg)) return bodyBg;
      }
    } catch (_err) {
      // Fall back to theme color
    }
    return detectDarkTheme() ? '#131314' : '#ffffff';
  }

  function isCanvasNonBlankPixels(canvas, background) {
    try {
      var probe = document.createElement('canvas');
      probe.width = 32;
      probe.height = 32;
      var pCtx = probe.getContext('2d');
      if (!pCtx) return false;
      if (background && !isTransparentColorStr(background)) {
        pCtx.fillStyle = background;
        pCtx.fillRect(0, 0, 32, 32);
      }
      pCtx.drawImage(canvas, 0, 0, 32, 32);
      var data = pCtx.getImageData(0, 0, 32, 32).data;
      var total = 32 * 32;
      var opaque = 0;
      var firstOpaque = -1;
      for (var i = 0; i < data.length; i += 4) {
        if (data[i + 3] >= 16) {
          opaque++;
          if (firstOpaque === -1) firstOpaque = i;
        }
      }
      if (opaque < total * 0.01 || firstOpaque === -1) return false;
      var ref = data[3] >= 16 ? 0 : firstOpaque;
      var r0 = data[ref];
      var g0 = data[ref + 1];
      var b0 = data[ref + 2];
      var diffs = 0;
      for (var j = 0; j < data.length; j += 4) {
        if (data[j + 3] < 16) continue;
        if (Math.abs(data[j] - r0) + Math.abs(data[j + 1] - g0) + Math.abs(data[j + 2] - b0) >= 24) {
          diffs++;
          if (diffs >= 2) return true;
        }
      }
      return false;
    } catch (_err) {
      return false;
    }
  }

  function rasterizeSvgDataUrl(svgDataUrl, opts) {
    return new Promise(function (resolve) {
      if (typeof Image !== 'function' || typeof document === 'undefined') {
        resolve(null);
        return;
      }
      var settled = false;
      var img = new Image();
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 3500);

      img.onload = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          var o = opts || {};
          var w = Math.max(1, Math.round(Number(o.width) || img.naturalWidth || 800));
          var h = Math.max(1, Math.round(Number(o.height) || img.naturalHeight || 600));
          var scale = 1;
          if (opts) {
            var dpr = Math.max(1, (typeof window !== 'undefined' && Number(window.devicePixelRatio)) || 2);
            var maxW = Number(o.maxWidth) || 1200;
            var maxH = Number(o.maxHeight) || 2800;
            scale = Math.max(0.5, Math.min(2, dpr, maxW / Math.max(w, 1), maxH / Math.max(h, 1)));
          }
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          var ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          if (o.background) {
            ctx.fillStyle = o.background;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          if (o.checkNonBlank && !isCanvasNonBlankPixels(canvas, o.background)) {
            resolve(null);
            return;
          }
          var pngUrl = canvas.toDataURL('image/png');
          resolve(pngUrl && pngUrl !== 'data:,' ? pngUrl : null);
        } catch (_err) {
          resolve(null);
        }
      };

      img.onerror = function () {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      };

      img.src = svgDataUrl;
    });
  }

  function blobUrlToDataUrl(blobUrl) {
    return fetch(blobUrl)
      .then(function (resp) {
        if (!resp.ok) throw new Error('Blob fetch failed');
        return resp.blob();
      })
      .then(function (blob) {
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onloadend = function () {
            resolve(typeof reader.result === 'string' ? reader.result : null);
          };
          reader.onerror = function () {
            reject(new Error('FileReader failed'));
          };
          reader.readAsDataURL(blob);
        });
      })
      .catch(function () {
        return null;
      });
  }

  function imgElementToCanvasDataUrl(el) {
    try {
      if (!el || el.tagName !== 'IMG' || !el.complete || !el.naturalWidth || !el.naturalHeight) {
        return null;
      }
      var canvas = document.createElement('canvas');
      canvas.width = el.naturalWidth;
      canvas.height = el.naturalHeight;
      var ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(el, 0, 0);
      var out = canvas.toDataURL('image/png');
      return out && out !== 'data:,' ? out : null;
    } catch (_err) {
      return null;
    }
  }

  function fetchImageViaBackground(url) {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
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

  function resolveSingleAsset(asset) {
    if (!asset) return Promise.resolve(null);
    if (asset.dataUrl && asset.dataUrl.indexOf('data:image/') === 0) {
      return Promise.resolve(asset.dataUrl);
    }
    if (asset.src && asset.src.indexOf('blob:') === 0) {
      return blobUrlToDataUrl(asset.src).then(function (dataUrl) {
        return dataUrl || imgElementToCanvasDataUrl(asset.element);
      });
    }
    if (asset.src && /^https?:\/\//i.test(asset.src)) {
      return fetchImageViaBackground(asset.src).then(function (dataUrl) {
        return dataUrl || imgElementToCanvasDataUrl(asset.element);
      });
    }
    return Promise.resolve(imgElementToCanvasDataUrl(asset.element));
  }

  function extractIframeVisualsViaBackground(targets) {
    return new Promise(function (resolve) {
      if (
        !targets ||
        targets.length === 0 ||
        typeof chrome === 'undefined' ||
        !chrome.runtime ||
        !chrome.runtime.sendMessage
      ) {
        resolve({});
        return;
      }
      try {
        chrome.runtime.sendMessage(
          { type: 'EXTRACT_IFRAME_VISUALS', targets: targets },
          function (resp) {
            if (chrome.runtime.lastError || !resp || !resp.ok || !resp.results) {
              resolve({});
              return;
            }
            resolve(resp.results);
          }
        );
      } catch (_err) {
        resolve({});
      }
    });
  }

  function embedReportImages(extractResult, imageMode) {
    if (imageMode === 'exclude') {
      return Promise.resolve(extractResult);
    }
    if (!extractResult || !extractResult.ok || !extractResult.imageAssets || extractResult.imageAssets.length === 0) {
      return Promise.resolve(extractResult);
    }

    var allAssets = extractResult.imageAssets.slice();
    var iframeAssets = allAssets.filter(function (a) { return a.kind === 'iframe'; });
    var otherAssets = imageMode === 'embed' ? allAssets.filter(function (a) { return a.kind !== 'iframe'; }) : [];

    if (iframeAssets.length === 0 && otherAssets.length === 0) {
      return Promise.resolve(extractResult);
    }

    var resolvedById = {};
    var cursor = 0;
    var concurrency = Math.min(4, otherAssets.length);

    function nextWorker() {
      if (cursor >= otherAssets.length) return Promise.resolve();
      var asset = otherAssets[cursor++];
      return resolveSingleAsset(asset)
        .then(function (dataUrl) {
          if (dataUrl) {
            resolvedById[asset.id] = dataUrl;
          }
        })
        .catch(function () {
          // Keep original URL on failure
        })
        .then(nextWorker);
    }

    var workers = [];
    for (var i = 0; i < concurrency; i++) {
      workers.push(nextWorker());
    }

    return Promise.all(workers).then(function () {
      if (iframeAssets.length === 0) {
        return;
      }

      // 1. Try direct in-iframe Canvas/SVG/DOM extraction across all frames in parallel
      var targets = iframeAssets.map(function (asset) {
        var el = asset.element;
        var rect = (el && typeof el.getBoundingClientRect === 'function')
          ? el.getBoundingClientRect()
          : { width: 0, height: 0 };
        var src = asset.src || (el && el.getAttribute ? (el.getAttribute('src') || '') : '');
        return {
          id: asset.id,
          src: src,
          width: Math.round(rect.width || 0),
          height: Math.round(rect.height || 0),
          backgroundColor: resolveContainerBackground(el)
        };
      });

      showToast('Extracting report visuals (' + iframeAssets.length + ')...', false, 6000);

      return extractIframeVisualsViaBackground(targets).then(function (directById) {
        var fallbackIframeAssets = [];
        var processDirect = Promise.resolve();

        iframeAssets.forEach(function (asset) {
          processDirect = processDirect.then(function () {
            var direct = directById ? directById[asset.id] : null;
            if (direct && direct.ok && direct.dataUrl) {
              resolvedById[asset.id] = direct.dataUrl;
              return;
            }
            if (direct && direct.ok && direct.kind === 'svg-raw' && direct.svgDataUrl) {
              return rasterizeSvgDataUrl(direct.svgDataUrl, {
                width: direct.width,
                height: direct.height,
                background: direct.background,
                checkNonBlank: true
              }).then(function (pngUrl) {
                if (pngUrl) {
                  resolvedById[asset.id] = pngUrl;
                } else {
                  console.warn('[Gemini -> MD] Direct iframe extraction fell back for', asset.id, 'top-frame-svg-rasterize-failed');
                  fallbackIframeAssets.push(asset);
                }
              });
            }
            console.warn('[Gemini -> MD] Direct iframe extraction fell back for', asset.id, direct || 'no-match');
            fallbackIframeAssets.push(asset);
          });
        });

        return processDirect.then(function () {
          if (fallbackIframeAssets.length === 0) {
            return;
          }
          // 2. Fallback to sequential visible-tab capture only for frames that couldn't be extracted directly
          var seq = Promise.resolve();
          fallbackIframeAssets.forEach(function (asset, idx) {
            seq = seq.then(function () {
              showToast('Capturing remaining visuals (' + (idx + 1) + '/' + fallbackIframeAssets.length + ')...', false, 6000);
              return captureIframeAsPngDataUrl(asset.element).then(function (pngDataUrl) {
                if (pngDataUrl) {
                  resolvedById[asset.id] = pngDataUrl;
                }
              });
            });
          });
          return seq;
        });
      });
    }).then(function () {
      var updatedMarkdown = applyResolvedImageDataUrls
        ? applyResolvedImageDataUrls(extractResult.markdown, resolvedById)
        : extractResult.markdown;
      return Object.assign({}, extractResult, { markdown: updatedMarkdown });
    });
  }

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () {
        return execCommandCopy(text);
      });
    }
    return execCommandCopy(text);
  }

  function execCommandCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        ta.parentNode.removeChild(ta);
        if (ok) resolve();
        else reject(new Error('Copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function flashButtonFeedback(btn, labelText) {
    if (!btn) return;
    var origHtml = btn.innerHTML;
    var origTitle = btn.title;
    btn.classList.add('gdr-md-success');
    btn.innerHTML = CHECK_ICON_SVG;
    if (labelText) {
      var labelSpan = document.createElement('span');
      labelSpan.textContent = String(labelText);
      btn.appendChild(labelSpan);
    }
    setTimeout(function () {
      btn.classList.remove('gdr-md-success');
      btn.innerHTML = origHtml;
      btn.title = origTitle;
    }, 1800);
  }

  function formatSummaryStats(result) {
    var words = result.stats ? result.stats.words : 0;
    var imgs = result.imagesCount || (result.stats ? result.stats.images : 0);
    var srcs = result.sourcesCount || (result.stats ? result.stats.sources : 0);
    var parts = [words + ' words'];
    if (imgs > 0) parts.push(imgs + ' images');
    if (srcs > 0) parts.push(srcs + ' sources');
    return parts.join(', ');
  }

  function formatActionTargetLabel(result) {
    var items = result && Array.isArray(result.includedItems) ? result.includedItems : [];
    if (items.length === 0 || (items.length === 1 && items[0] === 'report')) {
      return 'Markdown';
    }
    var labels = {
      prompt: 'Prompt',
      'research-plan': 'Research Plan',
      report: 'Report'
    };
    return items.map(function (k) { return labels[k] || k; }).join(' + ');
  }

  function saveWithFilePicker(suggestedFilename, produceResultFn) {
    var pickerPromise;
    try {
      pickerPromise = window.showSaveFilePicker({
        suggestedName: suggestedFilename,
        types: [
          {
            description: 'Markdown Document',
            accept: { 'text/markdown': ['.md'] }
          }
        ]
      });
    } catch (syncErr) {
      if (syncErr && syncErr.name === 'AbortError') {
        return Promise.resolve({ ok: false, canceled: true });
      }
      return Promise.resolve({ ok: false, fallbackNeeded: true, error: syncErr });
    }

    return pickerPromise.then(function (handle) {
      // Only start scrolling/capturing AFTER the OS Save As dialog closes!
      return produceResultFn().then(function (finalResult) {
        return handle.createWritable().then(function (writable) {
          return writable.write(finalResult.markdown).then(function () {
            return writable.close();
          }).then(function () {
            return { ok: true, savedName: handle.name || suggestedFilename, result: finalResult };
          });
        });
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, canceled: true };
      }
      return { ok: false, fallbackNeeded: true, error: err };
    });
  }

  function performExport(candidateId, mode, triggerBtn, optionsOverride) {
    var opts = Object.assign({}, currentSettings, optionsOverride || {}, candidateId ? { candidateId: candidateId } : {});
    var syncResult = extractReport(document, opts);
    if (!syncResult || !syncResult.ok) {
      showToast((syncResult && syncResult.error) || 'Could not extract report.', true);
      return Promise.resolve(syncResult);
    }

    function runEmbed() {
      return embedReportImages(syncResult, opts.imageMode || 'embed');
    }

    if (mode === 'copy') {
      return runEmbed().then(function (finalResult) {
        return copyTextToClipboard(finalResult.markdown).then(function () {
          flashButtonFeedback(triggerBtn, triggerBtn && triggerBtn.classList.contains('gdr-md-copy-btn') ? '' : 'Copied!');
          showToast('Copied ' + formatActionTargetLabel(finalResult) + ' (' + formatSummaryStats(finalResult) + ')');
          return serializeExtractionForMessage(finalResult);
        }).catch(function () {
          showToast('Clipboard copy failed. Try using the popup.', true);
          return serializeExtractionForMessage(finalResult);
        });
      });
    }

    // Invoke showSaveFilePicker FIRST on in-page click so the page is unobstructed during iframe screenshot capture
    if (opts.saveAs && !opts.fromMessage && typeof window.showSaveFilePicker === 'function') {
      return saveWithFilePicker(syncResult.filename, runEmbed).then(function (pickRes) {
        if (pickRes.ok) {
          flashButtonFeedback(triggerBtn, 'Saved!');
          showToast('Saved ' + pickRes.savedName + ' (' + formatSummaryStats(pickRes.result) + ')');
          return serializeExtractionForMessage(pickRes.result);
        }
        if (pickRes.canceled) {
          return { ok: false, canceled: true };
        }
        return runEmbed().then(function (finalResult) {
          return sendDownload(finalResult.filename, finalResult.markdown, true).then(function (dlRes) {
            if (dlRes.canceled) return { ok: false, canceled: true };
            if (!dlRes.ok) {
              showToast(dlRes.error || 'Could not save report.', true);
              return dlRes;
            }
            flashButtonFeedback(triggerBtn, 'Exported!');
            showToast('Exported ' + finalResult.filename + ' (' + formatSummaryStats(finalResult) + ')');
            return serializeExtractionForMessage(finalResult);
          });
        });
      });
    }

    return runEmbed().then(function (finalResult) {
      return sendDownload(finalResult.filename, finalResult.markdown, !!opts.saveAs).then(function (dlRes) {
        if (dlRes.canceled) {
          return { ok: false, canceled: true };
        }
        if (!dlRes.ok) {
          showToast(dlRes.error || 'Could not save report.', true);
          return dlRes;
        }
        flashButtonFeedback(triggerBtn, 'Exported!');
        showToast('Exported ' + finalResult.filename + ' (' + formatSummaryStats(finalResult) + ')');
        return serializeExtractionForMessage(finalResult);
      });
    });
  }

  function findPanelToolbarContainer(panelEl) {
    if (!panelEl || !panelEl.querySelector) return null;
    var selectors = [
      'toolbar .action-buttons',
      '.extended-response-toolbar .action-buttons',
      '[class*="toolbar"] .action-buttons',
      '.action-buttons',
      'toolbar',
      '.extended-response-toolbar'
    ];
    for (var i = 0; i < selectors.length; i++) {
      var found = panelEl.querySelector(selectors[i]);
      if (found) return found;
    }

    var exportBtn = panelEl.querySelector('export-to-docs-button, [data-test-id*="export-to-docs"]');
    if (exportBtn && exportBtn.parentElement) {
      return exportBtn.parentElement;
    }

    var btns = Array.from(panelEl.querySelectorAll('button, [role="button"]'));
    for (var j = 0; j < btns.length; j++) {
      var label = ((btns[j].textContent || '') + ' ' + (btns[j].getAttribute('aria-label') || '')).trim();
      if (/export to docs|share\s*&\s*export/i.test(label) && btns[j].parentElement) {
        return btns[j].parentElement;
      }
    }
    return null;
  }

  function closeSelectorPopover() {
    if (activePopover && activePopover.parentNode) {
      activePopover.parentNode.removeChild(activePopover);
    }
    if (activePopoverAnchor) {
      activePopoverAnchor.setAttribute('aria-expanded', 'false');
    }
    activePopover = null;
    activePopoverAnchor = null;
  }

  function positionPopover(popover, anchorBtn, openUpward) {
    if (!popover || !anchorBtn || typeof anchorBtn.getBoundingClientRect !== 'function') return;
    var rect = anchorBtn.getBoundingClientRect();
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 800;
    var popW = popover.offsetWidth || 230;
    var popH = popover.offsetHeight || 220;

    var left = Math.min(vw - popW - 12, Math.max(12, rect.right - popW));
    var top;
    if (openUpward || (rect.bottom + popH + 12 > vh && rect.top - popH - 12 > 0)) {
      top = Math.max(12, rect.top - popH - 6);
    } else {
      top = Math.min(vh - popH - 12, rect.bottom + 6);
    }
    popover.style.left = Math.round(left) + 'px';
    popover.style.top = Math.round(top) + 'px';
  }

  function persistPopoverSettings(partial) {
    currentSettings = Object.assign({}, currentSettings, partial);
    if (currentSettings.imageMode && currentSettings.imageMode !== 'exclude') {
      lastActiveImageMode = currentSettings.imageMode;
    }
    if (typeof saveSettings === 'function') {
      saveSettings(partial).then(function (saved) {
        if (saved) currentSettings = saved;
      });
    }
  }

  function toggleSelectorPopover(anchorBtn, candidateId, openUpward) {
    if (activePopover && activePopoverAnchor === anchorBtn) {
      closeSelectorPopover();
      return;
    }
    closeSelectorPopover();

    var detected = typeof detectExportItems === 'function' ? detectExportItems(document) : { items: [], byKind: {} };
    var byKind = detected.byKind || {};

    var popover = document.createElement('div');
    popover.setAttribute('data-gemini-md-exporter', 'selector-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Select items to copy or export');
    popover.className = 'gdr-md-popover';
    applyThemeClass(popover);

    var header = document.createElement('div');
    header.className = 'gdr-md-popover-title';
    header.textContent = 'Include in copy & export';
    popover.appendChild(header);

    var itemDefs = [
      { kind: 'report', settingKey: 'includeReport', label: 'Report' },
      { kind: 'research-plan', settingKey: 'includeResearchPlan', label: 'Research plan' },
      { kind: 'prompt', settingKey: 'includePrompt', label: 'Prompt' }
    ];

    var localState = {
      includeReport: currentSettings.includeReport !== false,
      includeResearchPlan: !!currentSettings.includeResearchPlan,
      includePrompt: !!currentSettings.includePrompt
    };

    var checkboxesByKey = {};
    var hintEl = document.createElement('div');
    hintEl.className = 'gdr-md-popover-hint gdr-md-hidden';
    hintEl.textContent = 'Select at least one item';

    var popCopyBtn = document.createElement('button');
    var popExportBtn = document.createElement('button');

    function updatePopoverActionState() {
      var anyCheckedAvailable = itemDefs.some(function (d) {
        var found = byKind[d.kind];
        return !!(found && found.available && found.isReady !== false && localState[d.settingKey]);
      });
      popCopyBtn.disabled = !anyCheckedAvailable;
      popExportBtn.disabled = !anyCheckedAvailable;
      hintEl.classList.toggle('gdr-md-hidden', anyCheckedAvailable);
    }

    itemDefs.forEach(function (def) {
      var info = byKind[def.kind] || null;
      var available = !!(info && info.available && info.isReady !== false);

      var row = document.createElement('label');
      row.className = 'gdr-md-popover-item' + (available ? '' : ' gdr-md-popover-item-disabled');

      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = available && !!localState[def.settingKey];
      cb.disabled = !available;
      cb.dataset.settingKey = def.settingKey;
      checkboxesByKey[def.settingKey] = cb;

      cb.addEventListener('change', function () {
        localState[def.settingKey] = cb.checked;
        updatePopoverActionState();
        if (localState.includeReport || localState.includeResearchPlan || localState.includePrompt) {
          persistPopoverSettings({
            includeReport: localState.includeReport,
            includeResearchPlan: localState.includeResearchPlan,
            includePrompt: localState.includePrompt
          });
        }
      });

      var nameSpan = document.createElement('span');
      nameSpan.className = 'gdr-md-popover-item-label';
      nameSpan.textContent = def.label;

      var metaSpan = document.createElement('span');
      metaSpan.className = 'gdr-md-popover-item-meta';
      if (available) {
        metaSpan.textContent = (info.wordCount || 0).toLocaleString() + 'w';
      } else {
        metaSpan.textContent = (info && info.isGenerating) ? 'Generating' : 'Not found';
      }

      row.appendChild(cb);
      row.appendChild(nameSpan);
      row.appendChild(metaSpan);
      popover.appendChild(row);
    });

    var div1 = document.createElement('div');
    div1.className = 'gdr-md-popover-divider';
    popover.appendChild(div1);

    var imgRow = document.createElement('label');
    imgRow.className = 'gdr-md-popover-item';
    var imgCb = document.createElement('input');
    imgCb.type = 'checkbox';
    imgCb.checked = currentSettings.imageMode !== 'exclude';
    imgCb.dataset.settingKey = 'includeImages';
    imgCb.addEventListener('change', function () {
      var nextMode = imgCb.checked ? (lastActiveImageMode || 'embed') : 'exclude';
      persistPopoverSettings({ imageMode: nextMode });
    });
    var imgLabel = document.createElement('span');
    imgLabel.className = 'gdr-md-popover-item-label';
    imgLabel.textContent = 'Include images';
    imgRow.appendChild(imgCb);
    imgRow.appendChild(imgLabel);
    popover.appendChild(imgRow);

    popover.appendChild(hintEl);

    var div2 = document.createElement('div');
    div2.className = 'gdr-md-popover-divider';
    popover.appendChild(div2);

    var actions = document.createElement('div');
    actions.className = 'gdr-md-popover-actions';

    popCopyBtn.type = 'button';
    popCopyBtn.className = 'gdr-md-popover-action';
    popCopyBtn.innerHTML = COPY_ICON_SVG + '<span>Copy</span>';
    popCopyBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var chosen = Object.assign({}, localState);
      closeSelectorPopover();
      performExport(candidateId, 'copy', null, chosen);
    });

    popExportBtn.type = 'button';
    popExportBtn.className = 'gdr-md-popover-action gdr-md-popover-action-primary';
    popExportBtn.innerHTML = DOWNLOAD_ICON_SVG + '<span>Export .md</span>';
    popExportBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var chosen = Object.assign({}, localState);
      closeSelectorPopover();
      performExport(candidateId, 'download', null, chosen);
    });

    actions.appendChild(popCopyBtn);
    actions.appendChild(popExportBtn);
    popover.appendChild(actions);

    popover.addEventListener('click', function (e) {
      e.stopPropagation();
    });

    updatePopoverActionState();
    document.body.appendChild(popover);
    activePopover = popover;
    activePopoverAnchor = anchorBtn;
    anchorBtn.setAttribute('aria-expanded', 'true');
    positionPopover(popover, anchorBtn, openUpward);
  }

  function syncOpenPopoverCheckboxes() {
    if (!activePopover) return;
    applyThemeClass(activePopover);
    var map = {
      includeReport: currentSettings.includeReport !== false,
      includeResearchPlan: !!currentSettings.includeResearchPlan,
      includePrompt: !!currentSettings.includePrompt,
      includeImages: currentSettings.imageMode !== 'exclude'
    };
    var inputs = activePopover.querySelectorAll('input[type="checkbox"]');
    for (var i = 0; i < inputs.length; i++) {
      var key = inputs[i].dataset.settingKey;
      if (key && !inputs[i].disabled && Object.prototype.hasOwnProperty.call(map, key)) {
        inputs[i].checked = map[key];
      }
    }
  }

  function updatePanelStability(cand) {
    if (!panelStabilityMap || !cand || !cand.panelEl) return true;
    var now = Date.now();
    var textLen = (cand.contentEl && cand.contentEl.textContent ? cand.contentEl.textContent.length : 0) + (cand.wordCount || 0);
    var prev = panelStabilityMap.get(cand.panelEl);
    if (!prev) {
      panelStabilityMap.set(cand.panelEl, {
        len: textLen,
        lastChangedAt: now,
        growing: false
      });
      return true;
    }
    if (textLen !== prev.len) {
      prev.len = textLen;
      prev.lastChangedAt = now;
      prev.growing = true;
    }
    if (prev.growing) {
      var elapsed = now - prev.lastChangedAt;
      if (elapsed < STREAM_SETTLE_MS) {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(syncUI, STREAM_SETTLE_MS - elapsed + 100);
        return false;
      }
      prev.growing = false;
    }
    return true;
  }

  function isCandidateReadyForInPageUi(cand) {
    if (!cand || !cand.panelEl) return false;
    if (cand.isReady !== true || cand.isGenerating) return false;
    return updatePanelStability(cand);
  }

  function removeInPageControls() {
    closeSelectorPopover();
    var nodes = document.querySelectorAll('[data-gemini-md-exporter="toolbar-group"], [data-gemini-md-exporter="floating-pill"], [data-gemini-md-exporter="menu-item"], [data-gemini-md-exporter="selector-popover"]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].remove();
    }
  }

  function syncToolbarControls(candidates) {
    var panelCandidates = candidates.filter(function (c) {
      return (
        (c.kind === 'deep-research-panel' || c.kind === 'canvas-panel' || c.kind === 'export-heuristic') &&
        isCandidateReadyForInPageUi(c)
      );
    });

    var existingGroups = Array.from(document.querySelectorAll('[data-gemini-md-exporter="toolbar-group"]'));
    for (var g = 0; g < existingGroups.length; g++) {
      var grp = existingGroups[g];
      var stillValid = panelCandidates.some(function (c) { return c.panelEl && c.panelEl.contains(grp); });
      if (!stillValid) {
        if (activePopoverAnchor && grp.contains(activePopoverAnchor)) {
          closeSelectorPopover();
        }
        grp.remove();
      } else {
        applyThemeClass(grp);
      }
    }

    var hasVisibleToolbarButton = false;
    for (var i = 0; i < panelCandidates.length; i++) {
      var cand = panelCandidates[i];
      var toolbar = findPanelToolbarContainer(cand.panelEl);
      if (!toolbar) continue;

      var existing = toolbar.querySelector('[data-gemini-md-exporter="toolbar-group"]');
      if (existing) {
        existing.dataset.candidateId = cand.id;
        hasVisibleToolbarButton = true;
        continue;
      }

      var group = document.createElement('div');
      group.setAttribute('data-gemini-md-exporter', 'toolbar-group');
      group.className = 'gdr-md-toolbar-group';
      group.dataset.candidateId = cand.id;
      applyThemeClass(group);

      var exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'gdr-md-btn';
      exportBtn.title = 'Export directly to Markdown (.md)';
      exportBtn.innerHTML = DOWNLOAD_ICON_SVG + '<span>Export .md</span>';
      exportBtn.addEventListener('click', (function (cid, btn) {
        return function (e) {
          e.preventDefault();
          e.stopPropagation();
          closeSelectorPopover();
          performExport(cid, 'download', btn, null);
        };
      })(cand.id, exportBtn));

      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'gdr-md-btn gdr-md-copy-btn';
      copyBtn.title = 'Copy as Markdown';
      copyBtn.setAttribute('aria-label', 'Copy as Markdown');
      copyBtn.innerHTML = COPY_ICON_SVG;
      copyBtn.addEventListener('click', (function (cid, btn) {
        return function (e) {
          e.preventDefault();
          e.stopPropagation();
          closeSelectorPopover();
          performExport(cid, 'copy', btn, null);
        };
      })(cand.id, copyBtn));

      var menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'gdr-md-btn gdr-md-dropdown-btn';
      menuBtn.title = 'Choose items (Report, Research Plan, Prompt) & images';
      menuBtn.setAttribute('aria-label', 'Choose items and image options');
      menuBtn.setAttribute('aria-haspopup', 'dialog');
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.innerHTML = CHEVRON_DOWN_SVG;
      menuBtn.addEventListener('click', (function (cid, btn) {
        return function (e) {
          e.preventDefault();
          e.stopPropagation();
          toggleSelectorPopover(btn, cid, false);
        };
      })(cand.id, menuBtn));

      group.appendChild(exportBtn);
      group.appendChild(copyBtn);
      group.appendChild(menuBtn);
      toolbar.insertBefore(group, toolbar.firstChild);
      hasVisibleToolbarButton = true;
    }

    return hasVisibleToolbarButton;
  }

  function closeOpenOverlayMenus() {
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      var backdrop = document.querySelector('.cdk-overlay-backdrop');
      if (backdrop && typeof backdrop.click === 'function') {
        backdrop.click();
      }
    } catch (_err) {
      // Ignore menu dismiss errors
    }
  }

  function syncExportMenu(candidates) {
    var hasReadyCandidate = (candidates || []).some(function (c) {
      return c && c.isReady === true && !c.isGenerating;
    });
    if (!hasReadyCandidate) {
      var staleItems = document.querySelectorAll('[data-gemini-md-exporter="menu-item"]');
      for (var s = 0; s < staleItems.length; s++) staleItems[s].remove();
      return;
    }

    var menus = Array.from(document.querySelectorAll('.cdk-overlay-container [role="menu"], .cdk-overlay-container .mat-mdc-menu-content, [role="menu"]'));
    for (var i = 0; i < menus.length; i++) {
      var menu = menus[i];
      if (menu.querySelector('[data-gemini-md-exporter="menu-item"]')) continue;

      var items = Array.from(menu.querySelectorAll('button, [role="menuitem"], export-to-docs-button'));
      var docsItem = null;
      for (var j = 0; j < items.length; j++) {
        var txt = (items[j].textContent || '').trim();
        var aria = items[j].getAttribute ? (items[j].getAttribute('aria-label') || '') : '';
        if (/export to docs/i.test(txt) || /export to docs/i.test(aria) || items[j].tagName === 'EXPORT-TO-DOCS-BUTTON') {
          docsItem = items[j];
          break;
        }
      }

      if (!docsItem) continue;

      var mdItem = document.createElement('button');
      mdItem.type = 'button';
      mdItem.setAttribute('role', 'menuitem');
      mdItem.setAttribute('data-gemini-md-exporter', 'menu-item');
      mdItem.className = 'gdr-md-menu-item';
      applyThemeClass(mdItem);
      mdItem.innerHTML = DOWNLOAD_ICON_SVG + '<span>Export to Markdown (.md)</span>';
      mdItem.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        closeOpenOverlayMenus();
        performExport(null, 'download', null, null);
      });

      if (docsItem.parentNode) {
        docsItem.parentNode.insertBefore(mdItem, docsItem.nextSibling);
      }
    }
  }

  function syncFloatingPill(candidates, hasVisibleToolbarButton) {
    var existing = document.querySelector('[data-gemini-md-exporter="floating-pill"]');
    var readyHighMed = candidates.filter(function (c) {
      return (c.confidence === 'high' || c.confidence === 'medium') && isCandidateReadyForInPageUi(c);
    });

    if (pillDismissed || hasVisibleToolbarButton || readyHighMed.length === 0) {
      if (existing) {
        if (activePopoverAnchor && existing.contains(activePopoverAnchor)) {
          closeSelectorPopover();
        }
        existing.remove();
      }
      return;
    }

    if (existing) {
      applyThemeClass(existing);
      return;
    }

    var top = readyHighMed[0];
    var pill = document.createElement('div');
    pill.setAttribute('data-gemini-md-exporter', 'floating-pill');
    applyThemeClass(pill);

    var dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'gdr-md-btn gdr-md-primary-pill';
    dlBtn.innerHTML = DOWNLOAD_ICON_SVG + '<span>Export .md</span>';
    dlBtn.addEventListener('click', function () {
      closeSelectorPopover();
      performExport(top.id, 'download', dlBtn, null);
    });

    var cpBtn = document.createElement('button');
    cpBtn.type = 'button';
    cpBtn.className = 'gdr-md-btn gdr-md-copy-btn';
    cpBtn.title = 'Copy as Markdown';
    cpBtn.innerHTML = COPY_ICON_SVG;
    cpBtn.addEventListener('click', function () {
      closeSelectorPopover();
      performExport(top.id, 'copy', cpBtn, null);
    });

    var optBtn = document.createElement('button');
    optBtn.type = 'button';
    optBtn.className = 'gdr-md-btn gdr-md-dropdown-btn';
    optBtn.title = 'Choose items (Report, Research Plan, Prompt) & images';
    optBtn.setAttribute('aria-label', 'Choose items and image options');
    optBtn.setAttribute('aria-haspopup', 'dialog');
    optBtn.setAttribute('aria-expanded', 'false');
    optBtn.innerHTML = CHEVRON_DOWN_SVG;
    optBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      toggleSelectorPopover(optBtn, top.id, true);
    });

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gdr-md-btn gdr-md-close-btn';
    closeBtn.title = 'Hide floating button for this session';
    closeBtn.setAttribute('aria-label', 'Dismiss export pill');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', function () {
      closeSelectorPopover();
      pillDismissed = true;
      pill.remove();
    });

    pill.appendChild(dlBtn);
    pill.appendChild(cpBtn);
    pill.appendChild(optBtn);
    pill.appendChild(closeBtn);
    document.body.appendChild(pill);
  }

  function syncUI() {
    if (!document.body) return;
    if (!currentSettings.showInPageButton) {
      removeInPageControls();
      return;
    }
    var candidates = detectCandidates(document);
    var hasToolbar = syncToolbarControls(candidates);
    syncExportMenu(candidates);
    syncFloatingPill(candidates, hasToolbar);
  }

  function scheduleSync() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(syncUI, 250);
  }

  function serializeCandidate(c) {
    return {
      id: c.id,
      kind: c.kind,
      label: c.label,
      confidence: c.confidence,
      title: c.title,
      displayTitle: c.displayTitle || c.title,
      wordCount: c.wordCount,
      sourceCount: c.sourceCount,
      isReady: c.isReady !== false,
      isGenerating: !!c.isGenerating,
      isResearchPlan: !!c.isResearchPlan
    };
  }

  function serializeExportItems(items) {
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

  function serializeExtractionForMessage(res) {
    if (!res || typeof res !== 'object') return res;
    var out = Object.assign({}, res);
    if (Array.isArray(out.imageAssets)) {
      out.imageAssets = out.imageAssets.map(function (a) {
        return {
          id: a.id,
          alt: a.alt,
          src: a.src,
          kind: a.kind,
          hasDataUrl: !!a.dataUrl
        };
      });
    }
    return out;
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || !msg.type) return false;
      if (sender && chrome.runtime && chrome.runtime.id && sender.id && sender.id !== chrome.runtime.id) {
        return false;
      }

      if (msg.type === 'PING') {
        sendResponse({ ok: true });
        return false;
      }

      if (msg.type === 'GET_STATUS') {
        try {
          var candidates = detectCandidates(document);
          var detected = typeof detectExportItems === 'function' ? detectExportItems(document, candidates) : { items: [] };
          var isGenerating = candidates.some(function (c) { return c.isGenerating && !c.isReady; });
          sendResponse({
            ok: true,
            candidates: candidates.map(serializeCandidate),
            availableItems: serializeExportItems(detected.items),
            isGenerating: isGenerating,
            needsOpenHint: !!candidates.needsOpenHint,
            url: location.href,
            pageTitle: document.title
          });
        } catch (err) {
          sendResponse({ ok: false, error: err && err.message ? err.message : 'Status check failed' });
        }
        return false;
      }

      if (msg.type === 'EXTRACT_REPORT') {
        loadSettings().then(function (settings) {
          currentSettings = settings;
          var opts = Object.assign({}, settings, msg.options || {});
          var res = extractReport(document, opts);
          if (opts.embedImagesNow && res && res.ok) {
            return embedReportImages(res, opts.imageMode || 'embed').then(function (embedded) {
              sendResponse(serializeExtractionForMessage(embedded));
            });
          }
          sendResponse(serializeExtractionForMessage(res));
        }).catch(function (err) {
          sendResponse({ ok: false, error: err && err.message ? err.message : 'Extraction failed' });
        });
        return true;
      }

      if (msg.type === 'TRIGGER_EXPORT') {
        loadSettings().then(function (settings) {
          currentSettings = settings;
          var opts = Object.assign({}, settings, msg.options || {}, { fromMessage: true });
          return performExport(msg.candidateId || null, 'download', null, opts);
        }).then(function (res) {
          sendResponse(serializeExtractionForMessage(res));
        }).catch(function (err) {
          sendResponse({ ok: false, error: err && err.message ? err.message : 'Export failed' });
        });
        return true;
      }

      return false;
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName === 'local' && changes[STORAGE_KEY]) {
        currentSettings = Object.assign({}, DEFAULT_SETTINGS, changes[STORAGE_KEY].newValue || {});
        if (currentSettings.imageMode && currentSettings.imageMode !== 'exclude') {
          lastActiveImageMode = currentSettings.imageMode;
        }
        syncOpenPopoverCheckboxes();
        scheduleSync();
      }
    });
  }

  function isExtensionNode(node) {
    if (!node) return false;
    var el = node.nodeType === 1 ? node : node.parentElement;
    return !!(el && el.closest && el.closest('[data-gemini-md-exporter]'));
  }

  function isOnlyExtensionMutations(mutations) {
    if (!mutations || mutations.length === 0) return false;
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (!isExtensionNode(m.target)) {
        if (m.type === 'childList') {
          var touched = Array.from(m.addedNodes || []).concat(Array.from(m.removedNodes || []));
          if (touched.length > 0 && touched.every(isExtensionNode)) {
            continue;
          }
        }
        return false;
      }
    }
    return true;
  }

  function init() {
    loadSettings().then(function (settings) {
      currentSettings = settings;
      if (currentSettings.imageMode && currentSettings.imageMode !== 'exclude') {
        lastActiveImageMode = currentSettings.imageMode;
      }
      syncUI();
    });

    if (document.body && typeof MutationObserver === 'function') {
      var observer = new MutationObserver(function (mutations) {
        if (isOnlyExtensionMutations(mutations)) return;
        scheduleSync();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-disabled', 'aria-busy', 'hidden', 'style', 'class']
      });
    }
    window.addEventListener('popstate', function () {
      closeSelectorPopover();
      scheduleSync();
    });
    document.addEventListener('click', function (e) {
      if (activePopover && !activePopover.contains(e.target) && (!activePopoverAnchor || !activePopoverAnchor.contains(e.target))) {
        closeSelectorPopover();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && activePopover) {
        closeSelectorPopover();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

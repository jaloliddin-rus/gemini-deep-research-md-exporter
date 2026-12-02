'use strict';

if (typeof importScripts === 'function') {
  importScripts('/src/shared.js');
}

var shared = globalThis.GeminiMdExporter || {};
if ((!shared.utf8ToBase64 || !shared.slugifyFilename) && typeof require === 'function') {
  try {
    shared = Object.assign({}, require('./shared.js'), shared);
  } catch (_err) {
    // Ignore in browser contexts
  }
}
var utf8ToBase64 = shared.utf8ToBase64;
var arrayBufferToBase64 = shared.arrayBufferToBase64;
var slugifyFilename = shared.slugifyFilename;

var MAX_IMAGE_BYTES = 15 * 1024 * 1024;
var IMAGE_FETCH_TIMEOUT_MS = 10000;
var MIN_CAPTURE_INTERVAL_MS = 550;

var captureQueue = Promise.resolve();
var lastCaptureTimestamp = 0;

function isGeminiUrl(url) {
  return typeof url === 'string' && /^https:\/\/gemini\.google\.com(?:\/|$|\?|#)/i.test(url);
}

function isAuthorizedSender(msgType, sender, runtimeId) {
  if (!sender || typeof sender !== 'object') return false;
  var expectedId = runtimeId || (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
  if (expectedId && sender.id !== expectedId) {
    return false;
  }

  var isExtPage = !!(
    !sender.tab &&
    typeof sender.url === 'string' &&
    expectedId &&
    sender.url.indexOf('chrome-extension://' + expectedId + '/') === 0
  );
  var isGeminiTopFrame = !!(
    sender.tab &&
    typeof sender.tab.id === 'number' &&
    sender.frameId === 0 &&
    isGeminiUrl(sender.tab.url) &&
    isGeminiUrl(sender.url)
  );
  var isGeminiAnyFrame = !!(
    sender.tab &&
    typeof sender.tab.id === 'number' &&
    isGeminiUrl(sender.tab.url)
  );

  if (msgType === 'DOWNLOAD_MARKDOWN') {
    return isExtPage || isGeminiTopFrame;
  }
  if (msgType === 'CAPTURE_VISIBLE_TAB' || msgType === 'EXTRACT_IFRAME_VISUALS') {
    return isGeminiTopFrame;
  }
  if (msgType === 'FETCH_IMAGE_DATA_URL') {
    return isGeminiAnyFrame;
  }
  return false;
}

function sanitizeDownloadFilename(rawName) {
  var base = String(rawName == null ? '' : rawName)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/^.*[\/\\]/, '')
    .trim();
  if (!base) {
    return 'Gemini Deep Research.md';
  }
  // Strip any non-.md extension like .exe/.html/.sh before slugifying so output is always a safe .md file
  var withoutBadExt = base.replace(/\.(?:md)$/i, '');
  var safe = typeof slugifyFilename === 'function'
    ? slugifyFilename(withoutBadExt)
    : (withoutBadExt.replace(/[\/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '') || 'Gemini Deep Research') + '.md';
  safe = safe.replace(/[\/\\]/g, ' ').trim();
  if (!/\.md$/i.test(safe)) {
    safe += '.md';
  }
  return safe;
}

function downloadMarkdown(filename, markdown, saveAs) {
  return new Promise(function (resolve) {
    try {
      var safeFilename = sanitizeDownloadFilename(filename);
      var b64 = utf8ToBase64(markdown || '');
      var dataUrl = 'data:text/markdown;charset=utf-8;base64,' + b64;
      chrome.downloads.download(
        {
          url: dataUrl,
          filename: safeFilename,
          saveAs: !!saveAs,
          conflictAction: 'uniquify'
        },
        function (downloadId) {
          if (chrome.runtime.lastError) {
            var errMsg = chrome.runtime.lastError.message || 'Download failed';
            var canceled = /cancel/i.test(errMsg);
            resolve({ ok: false, canceled: canceled, error: errMsg });
            return;
          }
          resolve({ ok: true, downloadId: downloadId });
        }
      );
    } catch (err) {
      resolve({ ok: false, error: err && err.message ? err.message : 'Download failed' });
    }
  });
}

function captureTabPng(windowId) {
  var task = captureQueue.then(function () {
    var now = Date.now();
    var waitMs = Math.max(0, MIN_CAPTURE_INTERVAL_MS - (now - lastCaptureTimestamp));
    return new Promise(function (resolve) {
      setTimeout(function () {
        try {
          chrome.tabs.captureVisibleTab(
            typeof windowId === 'number' ? windowId : undefined,
            { format: 'png' },
            function (dataUrl) {
              lastCaptureTimestamp = Date.now();
              if (chrome.runtime.lastError || !dataUrl) {
                var errMsg = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Tab capture failed';
                console.warn('[Gemini -> MD] captureVisibleTab failed:', errMsg);
                resolve({
                  ok: false,
                  error: errMsg
                });
                return;
              }
              resolve({ ok: true, dataUrl: dataUrl });
            }
          );
        } catch (err) {
          lastCaptureTimestamp = Date.now();
          resolve({ ok: false, error: err && err.message ? err.message : 'Tab capture failed' });
        }
      }, waitMs);
    });
  });
  captureQueue = task.catch(function () {});
  return task;
}

function executeScriptPromise(details) {
  return new Promise(function (resolve, reject) {
    chrome.scripting.executeScript(details, function (results) {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(results || []);
    });
  });
}

function extractIframeVisuals(tabId, targets) {
  if (typeof tabId !== 'number' || !Array.isArray(targets) || targets.length === 0) {
    return Promise.resolve({ ok: false, results: {}, error: 'No targets' });
  }

  return executeScriptPromise({
    target: { tabId: tabId, allFrames: true },
    files: ['src/frame-capture.js']
  })
    .then(function () {
      return executeScriptPromise({
        target: { tabId: tabId, allFrames: true },
        func: function (targetList) {
          var cap = globalThis.GeminiMdFrameCapture;
          if (!cap || typeof cap.captureFrameIfMatched !== 'function') {
            return null;
          }
          return cap.captureFrameIfMatched(targetList);
        },
        args: [targets]
      });
    })
    .then(function (frameResults) {
      var resultsById = {};
      for (var i = 0; i < frameResults.length; i++) {
        var res = frameResults[i] && frameResults[i].result;
        if (!res || !res.id) continue;
        var prev = resultsById[res.id];
        var curGood = !!(res.ok && (res.dataUrl || res.svgDataUrl));
        var prevGood = !!(prev && prev.ok && (prev.dataUrl || prev.svgDataUrl));
        if (!prev || (curGood && !prevGood)) {
          resultsById[res.id] = res;
        }
      }
      return { ok: true, results: resultsById };
    })
    .catch(function (err) {
      var errMsg = err && err.message ? err.message : 'Frame extraction failed';
      console.warn('[Gemini -> MD] extractIframeVisuals failed:', errMsg);
      return {
        ok: false,
        results: {},
        error: errMsg
      };
    });
}

function isPrivateOrLocalHost(hostname) {
  var h = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    /\.localhost$/.test(h) ||
    /\.local$/.test(h) ||
    /\.internal$/.test(h) ||
    /\.home\.arpa$/.test(h)
  ) {
    return true;
  }

  // IPv6 literals: allow only global unicast 2000::/3 (blocks ::1, ::, fc00::/7, fe80::/10, ::ffff:*)
  if (h.indexOf(':') !== -1) {
    return !/^[23][0-9a-f]{0,3}:/i.test(h);
  }

  // IPv4 dotted quad
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    var parts = h.split('.').map(function (p) { return parseInt(p, 10); });
    if (parts.some(function (n) { return isNaN(n) || n < 0 || n > 255; })) {
      return true;
    }
    var a = parts[0];
    var b = parts[1];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  // Reject single-label intranet hostnames (e.g. router, metadata, intranet)
  if (h.indexOf('.') === -1) {
    return true;
  }

  return false;
}

function validateImageUrl(rawUrl) {
  var parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_err) {
    return { ok: false, error: 'Invalid image URL' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Unsupported protocol' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL credentials are not allowed' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, error: 'Private or local host blocked' };
  }
  return { ok: true, url: parsed };
}

function isGoogleImageHost(hostname) {
  var h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  return (
    h === 'gemini.google.com' ||
    h === 'googleusercontent.com' ||
    /\.googleusercontent\.com$/.test(h) ||
    h === 'gstatic.com' ||
    /\.gstatic\.com$/.test(h)
  );
}

function sniffImageMime(bytes, contentTypeHeader) {
  if (!bytes || bytes.length === 0) return null;

  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return 'image/gif';
    }
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4D) {
      return 'image/bmp';
    }
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
      return 'image/x-icon';
    }
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    ) {
      try {
        var brand = new TextDecoder().decode(bytes.subarray(8, Math.min(16, bytes.length))).toLowerCase();
        if (brand.indexOf('avif') !== -1 || brand.indexOf('avis') !== -1) {
          return 'image/avif';
        }
      } catch (_err) {
        // Ignore decode failure
      }
    }
  }

  try {
    var head = new TextDecoder().decode(bytes.subarray(0, Math.min(512, bytes.length))).trimStart();
    if (/^<svg\b/i.test(head) || (/^<\?xml\b/i.test(head) && /<svg\b/i.test(head))) {
      var fullSample = new TextDecoder().decode(bytes.subarray(0, Math.min(8192, bytes.length)));
      if (/<script\b|<html\b/i.test(fullSample)) {
        return null;
      }
      return 'image/svg+xml';
    }
  } catch (_err) {
    // Ignore decode failure
  }

  var ct = String(contentTypeHeader || '').split(';')[0].trim().toLowerCase();
  if (/^image\/[a-z0-9.+-]+$/i.test(ct) && ct !== 'image/svg+xml') {
    return ct;
  }

  return null;
}

function fetchImageAsDataUrl(rawUrl) {
  var checked = validateImageUrl(rawUrl);
  if (!checked.ok) {
    return Promise.resolve({ ok: false, error: checked.error });
  }
  var parsed = checked.url;

  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  var timer = controller ? setTimeout(function () { controller.abort(); }, IMAGE_FETCH_TIMEOUT_MS) : null;

  var fetchOpts = {
    credentials: isGoogleImageHost(parsed.hostname) ? 'include' : 'omit'
  };
  if (controller) {
    fetchOpts.signal = controller.signal;
  }

  return fetch(parsed.href, fetchOpts)
    .then(function (resp) {
      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status);
      }
      if (resp.url) {
        var finalCheck = validateImageUrl(resp.url);
        if (!finalCheck.ok) {
          throw new Error(finalCheck.error || 'Redirected to disallowed URL');
        }
      }
      var cl = parseInt(resp.headers.get('content-length') || '0', 10);
      if (cl > MAX_IMAGE_BYTES) {
        throw new Error('Image exceeds size limit');
      }
      var contentType = resp.headers.get('content-type') || '';
      return resp.arrayBuffer().then(function (buf) {
        return { buf: buf, contentType: contentType };
      });
    })
    .then(function (res) {
      if (!res.buf || res.buf.byteLength === 0 || res.buf.byteLength > MAX_IMAGE_BYTES) {
        throw new Error('Invalid image payload size');
      }
      var bytes = new Uint8Array(res.buf);
      var mime = sniffImageMime(bytes, res.contentType);
      if (!mime) {
        throw new Error('Response is not a valid image');
      }
      var b64 = arrayBufferToBase64(bytes);
      return {
        ok: true,
        dataUrl: 'data:' + mime + ';base64,' + b64
      };
    })
    .catch(function (err) {
      return { ok: false, error: err && err.message ? err.message : 'Image fetch failed' };
    })
    .finally(function () {
      if (timer) clearTimeout(timer);
    });
}

function ensureContentScript(tabId) {
  return new Promise(function (resolve, reject) {
    chrome.tabs.sendMessage(tabId, { type: 'PING' }, function (resp) {
      if (!chrome.runtime.lastError && resp && resp.ok) {
        resolve();
        return;
      }
      chrome.scripting.insertCSS(
        { target: { tabId: tabId }, files: ['src/styles.css'] },
        function () {
          chrome.scripting.executeScript(
            {
              target: { tabId: tabId },
              files: ['src/shared.js', 'src/converter.js', 'src/extractor.js', 'src/content.js']
            },
            function () {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
              }
              resolve();
            }
          );
        }
      );
    });
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type) return false;
    if (!isAuthorizedSender(msg.type, sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: 'Unauthorized sender' });
      return false;
    }

    if (msg.type === 'DOWNLOAD_MARKDOWN') {
      downloadMarkdown(msg.filename, msg.markdown, msg.saveAs).then(sendResponse);
      return true;
    }

    if (msg.type === 'FETCH_IMAGE_DATA_URL') {
      fetchImageAsDataUrl(msg.url).then(sendResponse);
      return true;
    }

    if (msg.type === 'CAPTURE_VISIBLE_TAB') {
      var winId = sender && sender.tab ? sender.tab.windowId : undefined;
      captureTabPng(winId).then(sendResponse);
      return true;
    }

    if (msg.type === 'EXTRACT_IFRAME_VISUALS') {
      var tabId = sender && sender.tab ? sender.tab.id : null;
      extractIframeVisuals(tabId, msg.targets).then(sendResponse);
      return true;
    }

    return false;
  });
}

if (typeof chrome !== 'undefined' && chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(function (command) {
    if (command !== 'export-markdown') return;
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab || !tab.id || !isGeminiUrl(tab.url)) {
        return;
      }
      ensureContentScript(tab.id)
        .then(function () {
          chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_EXPORT', options: { fromMessage: true } });
        })
        .catch(function () {
          // Ignore tabs that disallow script injection
        });
    });
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isGeminiUrl: isGeminiUrl,
    isAuthorizedSender: isAuthorizedSender,
    sanitizeDownloadFilename: sanitizeDownloadFilename,
    isPrivateOrLocalHost: isPrivateOrLocalHost,
    validateImageUrl: validateImageUrl,
    isGoogleImageHost: isGoogleImageHost,
    sniffImageMime: sniffImageMime
  };
}

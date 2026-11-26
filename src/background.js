'use strict';

importScripts('/src/shared.js');

var shared = globalThis.GeminiMdExporter || {};
var utf8ToBase64 = shared.utf8ToBase64;
var arrayBufferToBase64 = shared.arrayBufferToBase64;

var MAX_IMAGE_BYTES = 15 * 1024 * 1024;
var IMAGE_FETCH_TIMEOUT_MS = 10000;
var MIN_CAPTURE_INTERVAL_MS = 550;

var captureQueue = Promise.resolve();
var lastCaptureTimestamp = 0;

function downloadMarkdown(filename, markdown, saveAs) {
  return new Promise(function (resolve) {
    try {
      var b64 = utf8ToBase64(markdown || '');
      var dataUrl = 'data:text/markdown;charset=utf-8;base64,' + b64;
      chrome.downloads.download(
        {
          url: dataUrl,
          filename: filename || 'Gemini Deep Research.md',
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

function isGoogleImageHost(hostname) {
  return /(?:^|\.)(?:googleusercontent\.com|google\.com|gstatic\.com)$/i.test(String(hostname || ''));
}

function sniffImageMime(bytes, contentTypeHeader) {
  var ct = String(contentTypeHeader || '').split(';')[0].trim().toLowerCase();
  if (/^image\/[a-z0-9.+-]+$/i.test(ct)) {
    return ct;
  }
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  try {
    var head = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
    if (/^<svg\b|^<\?xml\b/i.test(head)) {
      return 'image/svg+xml';
    }
  } catch (_err) {
    // Ignore decode failure
  }
  return 'image/png';
}

function fetchImageAsDataUrl(rawUrl) {
  var parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_err) {
    return Promise.resolve({ ok: false, error: 'Invalid image URL' });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return Promise.resolve({ ok: false, error: 'Unsupported protocol' });
  }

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

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return false;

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

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(function (command) {
    if (command !== 'export-markdown') return;
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab || !tab.id || !tab.url || tab.url.indexOf('https://gemini.google.com/') !== 0) {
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

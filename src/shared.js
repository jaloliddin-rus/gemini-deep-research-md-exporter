(function (root) {
  'use strict';

  var STORAGE_KEY = 'geminiMdExporterSettings';
  var SETTINGS_VERSION = 2;

  var DEFAULT_SETTINGS = Object.freeze({
    settingsVersion: SETTINGS_VERSION,
    citationStyle: 'inline',       // 'inline' | 'footnotes' | 'plain' | 'strip'
    imageMode: 'embed',            // 'embed' | 'url' | 'exclude'
    includeSources: true,          // Append ## Sources when sources exist & aren't already in body
    includeFrontmatter: false,     // Optional YAML frontmatter block
    includePrompt: false,          // Include user prompt when available
    includeResearchPlan: false,    // Include Deep Research plan when available
    includeReport: true,           // Include the report body
    saveAs: true,                  // Default ON: always ask where to save
    showInPageButton: true         // Inject Export .md controls inside Gemini UI
  });

  function sanitizeSettings(raw) {
    var hasStored = raw && typeof raw === 'object';
    var obj = hasStored ? raw : {};
    var validStyles = { inline: true, footnotes: true, plain: true, strip: true };
    var validImageModes = { embed: true, url: true, exclude: true };
    var isLegacyV1 = hasStored && (!obj.settingsVersion || obj.settingsVersion < SETTINGS_VERSION);

    var includePrompt = typeof obj.includePrompt === 'boolean' ? obj.includePrompt : DEFAULT_SETTINGS.includePrompt;
    var includeResearchPlan = typeof obj.includeResearchPlan === 'boolean' ? obj.includeResearchPlan : DEFAULT_SETTINGS.includeResearchPlan;
    var includeReport = typeof obj.includeReport === 'boolean' ? obj.includeReport : DEFAULT_SETTINGS.includeReport;
    if (!includePrompt && !includeResearchPlan && !includeReport) {
      includeReport = true;
    }

    return {
      settingsVersion: SETTINGS_VERSION,
      citationStyle: validStyles[obj.citationStyle] ? obj.citationStyle : DEFAULT_SETTINGS.citationStyle,
      imageMode: isLegacyV1
        ? DEFAULT_SETTINGS.imageMode
        : (validImageModes[obj.imageMode] ? obj.imageMode : DEFAULT_SETTINGS.imageMode),
      includeSources: typeof obj.includeSources === 'boolean' ? obj.includeSources : DEFAULT_SETTINGS.includeSources,
      includeFrontmatter: typeof obj.includeFrontmatter === 'boolean' ? obj.includeFrontmatter : DEFAULT_SETTINGS.includeFrontmatter,
      includePrompt: includePrompt,
      includeResearchPlan: includeResearchPlan,
      includeReport: includeReport,
      saveAs: isLegacyV1
        ? true
        : (typeof obj.saveAs === 'boolean' ? obj.saveAs : DEFAULT_SETTINGS.saveAs),
      showInPageButton: typeof obj.showInPageButton === 'boolean' ? obj.showInPageButton : DEFAULT_SETTINGS.showInPageButton
    };
  }

  /**
   * Loads persisted extension settings from chrome.storage.local with safe defaults.
   * @returns {Promise<object>}
   */
  function loadSettings() {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(sanitizeSettings(DEFAULT_SETTINGS));
        return;
      }
      try {
        chrome.storage.local.get([STORAGE_KEY], function (result) {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve(sanitizeSettings(DEFAULT_SETTINGS));
            return;
          }
          resolve(sanitizeSettings(result ? result[STORAGE_KEY] : null));
        });
      } catch (_err) {
        resolve(sanitizeSettings(DEFAULT_SETTINGS));
      }
    });
  }

  /**
   * Merges partial settings into chrome.storage.local and returns the full normalized settings object.
   * @param {object} partial
   * @returns {Promise<object>}
   */
  function saveSettings(partial) {
    return loadSettings().then(function (current) {
      var next = sanitizeSettings(Object.assign({}, current, partial || {}));
      return new Promise(function (resolve) {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
          resolve(next);
          return;
        }
        try {
          var payload = {};
          payload[STORAGE_KEY] = next;
          chrome.storage.local.set(payload, function () {
            resolve(next);
          });
        } catch (_err) {
          resolve(next);
        }
      });
    });
  }

  /**
   * Formats a report title into a safe, human-readable .md filename capped at 100 base characters.
   * @param {string} title
   * @param {Date|string|number} [date]
   * @returns {string}
   */
  function slugifyFilename(title, date) {
    var d = date ? new Date(date) : new Date();
    if (isNaN(d.getTime())) {
      d = new Date();
    }
    var isoDate = d.toISOString().slice(0, 10);

    var raw = typeof title === 'string' ? title.trim() : '';
    // Strip trailing .md if caller already passed a filename-like title
    raw = raw.replace(/\.md$/i, '');

    if (raw) {
      var clean = raw
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/[\/\\:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[. ]+|[. ]+$/g, '');

      if (clean.length > 100) {
        clean = clean.slice(0, 100).trim().replace(/^[. ]+|[. ]+$/g, '');
      }
      if (clean) {
        if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) {
          clean = 'Gemini ' + clean;
        }
        return clean + '.md';
      }
    }

    return 'Gemini Deep Research ' + isoDate + '.md';
  }

  /**
   * Unwraps Google redirect links (/url?q=... or /url?url=...) to the underlying http(s) target.
   * @param {string} url
   * @returns {string}
   */
  function unwrapGoogleRedirect(url) {
    if (typeof url !== 'string') {
      return '';
    }
    var trimmed = url.trim();
    if (!trimmed) {
      return '';
    }
    if (!/^https?:\/\//i.test(trimmed) && !/^\/url(?:\?|$)/i.test(trimmed)) {
      return trimmed;
    }
    try {
      var parsed = new URL(trimmed, 'https://www.google.com');
      var host = parsed.hostname.toLowerCase();
      if ((host === 'www.google.com' || host === 'google.com') && parsed.pathname === '/url') {
        var target = parsed.searchParams.get('q') || parsed.searchParams.get('url') || '';
        target = target.trim();
        if (/^https?:\/\//i.test(target)) {
          new URL(target);
          return target;
        }
      }
      return trimmed;
    } catch (_err) {
      return trimmed;
    }
  }

  /**
   * Extracts a clean domain label (without leading www.) from a URL.
   * @param {string} url
   * @returns {string}
   */
  function getDomain(url) {
    if (typeof url !== 'string' || !url.trim()) {
      return '';
    }
    try {
      var parsed = new URL(url.trim());
      return parsed.hostname.replace(/^www\./i, '');
    } catch (_err) {
      return '';
    }
  }

  /**
   * Escapes a string for safe inclusion inside double-quoted YAML frontmatter values.
   * @param {string} str
   * @returns {string}
   */
  function escapeYamlString(str) {
    return String(str == null ? '' : str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r\n|\r|\n/g, ' ')
      .trim();
  }

  /**
   * Encodes an ArrayBuffer or Uint8Array into Base64 safely in 32KB chunks.
   * @param {ArrayBuffer|Uint8Array} buffer
   * @returns {string}
   */
  function arrayBufferToBase64(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || 0);
    var chunkSize = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunkSize) {
      var slice = bytes.subarray(i, i + chunkSize);
      parts.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(parts.join(''));
  }

  /**
   * Encodes an arbitrary UTF-8 string into Base64 safely in 32KB byte chunks.
   * @param {string} str
   * @returns {string}
   */
  function utf8ToBase64(str) {
    var encoder = new TextEncoder();
    var bytes = encoder.encode(String(str == null ? '' : str));
    return arrayBufferToBase64(bytes);
  }

  /**
   * Computes word, character, heading, table, image, and source counts for UI display.
   * @param {string} markdown
   * @param {number} [sourceCount]
   * @param {number} [imageCount]
   * @returns {{ words: number, chars: number, headings: number, tables: number, images: number, sources: number }}
   */
  function computeStats(markdown, sourceCount, imageCount) {
    var text = typeof markdown === 'string' ? markdown : '';
    var trimmed = text.trim();
    var words = trimmed ? trimmed.split(/\s+/).length : 0;

    var headings = 0;
    var tables = 0;
    var countedImages = 0;
    var lines = text.split('\n');
    var inFence = false;
    var fenceChar = '';
    var fenceLen = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fenceMatch = line.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        var marker = fenceMatch[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
          inFence = false;
        }
        continue;
      }
      if (inFence) {
        continue;
      }
      if (/^#{1,6}\s+\S/.test(line)) {
        headings++;
      } else if (/^\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line)) {
        tables++;
      }
      var imgMatches = line.match(/!\[[^\]]*\]/g);
      if (imgMatches) {
        countedImages += imgMatches.length;
      }
    }

    return {
      words: words,
      chars: text.length,
      headings: headings,
      tables: tables,
      images: typeof imageCount === 'number' ? imageCount : countedImages,
      sources: Number(sourceCount) || 0
    };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    SETTINGS_VERSION: SETTINGS_VERSION,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    sanitizeSettings: sanitizeSettings,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    slugifyFilename: slugifyFilename,
    unwrapGoogleRedirect: unwrapGoogleRedirect,
    getDomain: getDomain,
    escapeYamlString: escapeYamlString,
    arrayBufferToBase64: arrayBufferToBase64,
    utf8ToBase64: utf8ToBase64,
    computeStats: computeStats
  };

  root.GeminiMdExporter = Object.assign(root.GeminiMdExporter || {}, api);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

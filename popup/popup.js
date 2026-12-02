(function () {
  'use strict';

  var shared = globalThis.GeminiMdExporter || {};
  var DEFAULT_SETTINGS = shared.DEFAULT_SETTINGS;
  var loadSettings = shared.loadSettings;
  var saveSettings = shared.saveSettings;

  var activeTabId = null;
  var currentSettings = Object.assign({}, DEFAULT_SETTINGS);
  var lastExtraction = null;
  var selectedCandidateId = null;

  var statusBadge = document.getElementById('statusBadge');
  var statsSummary = document.getElementById('statsSummary');
  var reportTitle = document.getElementById('reportTitle');
  var statusMessage = document.getElementById('statusMessage');
  var targetRow = document.getElementById('targetRow');
  var candidateSelect = document.getElementById('candidateSelect');
  var downloadBtn = document.getElementById('downloadBtn');
  var copyBtn = document.getElementById('copyBtn');
  var previewToggleBtn = document.getElementById('previewToggleBtn');
  var actionFeedback = document.getElementById('actionFeedback');
  var previewPane = document.getElementById('previewPane');
  var previewFilename = document.getElementById('previewFilename');
  var previewContent = document.getElementById('previewContent');

  var citationStyleEl = document.getElementById('citationStyle');
  var imageModeEl = document.getElementById('imageMode');
  var includeSourcesEl = document.getElementById('includeSources');
  var includeFrontmatterEl = document.getElementById('includeFrontmatter');
  var saveAsEl = document.getElementById('saveAs');
  var showInPageButtonEl = document.getElementById('showInPageButton');

  function setFeedback(text, isError) {
    if (!text) {
      actionFeedback.classList.add('hidden');
      actionFeedback.textContent = '';
      actionFeedback.classList.remove('error');
      return;
    }
    actionFeedback.textContent = text;
    actionFeedback.classList.toggle('error', !!isError);
    actionFeedback.classList.remove('hidden');
  }

  function applySettingsToForm(settings) {
    citationStyleEl.value = settings.citationStyle;
    imageModeEl.value = settings.imageMode || 'embed';
    includeSourcesEl.checked = !!settings.includeSources;
    includeFrontmatterEl.checked = !!settings.includeFrontmatter;
    saveAsEl.checked = !!settings.saveAs;
    showInPageButtonEl.checked = !!settings.showInPageButton;
  }

  function readSettingsFromForm() {
    return {
      citationStyle: citationStyleEl.value,
      imageMode: imageModeEl.value,
      includeSources: includeSourcesEl.checked,
      includeFrontmatter: includeFrontmatterEl.checked,
      saveAs: saveAsEl.checked,
      showInPageButton: showInPageButtonEl.checked
    };
  }

  function sendTabMessage(tabId, payload) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, payload, function (resp) {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    });
  }

  function injectContentScripts(tabId) {
    return new Promise(function (resolve, reject) {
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
  }

  function sendWithAutoInject(tabId, payload) {
    return sendTabMessage(tabId, payload).catch(function () {
      return injectContentScripts(tabId).then(function () {
        return sendTabMessage(tabId, payload);
      });
    });
  }

  function renderNoReport(badgeText, titleText, hintText, badgeClass) {
    lastExtraction = null;
    statusBadge.textContent = badgeText;
    statusBadge.className = 'badge ' + (badgeClass || 'badge-neutral');
    statsSummary.textContent = '';
    reportTitle.textContent = titleText;
    if (hintText) {
      statusMessage.textContent = hintText;
      statusMessage.classList.remove('hidden');
    } else {
      statusMessage.classList.add('hidden');
    }
    targetRow.classList.add('hidden');
    downloadBtn.disabled = true;
    copyBtn.disabled = true;
    previewToggleBtn.disabled = true;
    previewPane.classList.add('hidden');
  }

  function updateCandidateDropdown(candidates, activeId) {
    if (!candidates || candidates.length <= 1) {
      targetRow.classList.add('hidden');
      candidateSelect.innerHTML = '';
      return;
    }
    candidateSelect.innerHTML = '';
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      var opt = document.createElement('option');
      opt.value = c.id;
      var labelTitle = c.displayTitle || c.title;
      opt.textContent = c.label + ' — ' + labelTitle + ' (' + c.wordCount + 'w)';
      if (c.id === activeId) opt.selected = true;
      candidateSelect.appendChild(opt);
    }
    targetRow.classList.remove('hidden');
  }

  function renderExtraction(result) {
    if (!result || !result.ok) {
      renderNoReport(
        result && result.needsOpenHint ? 'Report Closed' : 'Not Detected',
        result && result.needsOpenHint ? 'Deep Research report card detected' : 'No report found',
        (result && result.error) || 'Open a Gemini Deep Research report and try again.',
        result && result.needsOpenHint ? 'badge-warn' : 'badge-neutral'
      );
      return;
    }

    lastExtraction = result;
    selectedCandidateId = result.candidate.id;

    var badgeCls = result.candidate.confidence === 'high'
      ? 'badge-high'
      : (result.candidate.confidence === 'medium' ? 'badge-medium' : 'badge-neutral');
    statusBadge.textContent = result.candidate.label;
    statusBadge.className = 'badge ' + badgeCls;

    var s = result.stats;
    var imgPart = s.images > 0 ? ' · ' + s.images + 'img' : '';
    statsSummary.textContent = s.words + 'w · ' + s.headings + 'h · ' + s.tables + 't' + imgPart + ' · ' + s.sources + 'src';
    reportTitle.textContent = result.title;

    if (result.needsOpenHint) {
      statusMessage.textContent = 'Tip: Click "Open" on the Deep Research card to extract the full report panel instead of the inline preview.';
      statusMessage.classList.remove('hidden');
    } else {
      statusMessage.classList.add('hidden');
    }

    updateCandidateDropdown(result.candidates, selectedCandidateId);

    downloadBtn.disabled = false;
    copyBtn.disabled = false;
    previewToggleBtn.disabled = false;

    previewFilename.textContent = result.filename;
    previewContent.textContent = result.markdown;
  }

  function refreshExtraction() {
    if (!activeTabId) return Promise.resolve();
    var opts = Object.assign({}, currentSettings, selectedCandidateId ? { candidateId: selectedCandidateId } : {});
    return sendWithAutoInject(activeTabId, { type: 'EXTRACT_REPORT', options: opts })
      .then(renderExtraction)
      .catch(function (err) {
        renderNoReport(
          'Unavailable',
          'Could not inspect Gemini page',
          (err && err.message) || 'Reload the Gemini tab and try again.',
          'badge-neutral'
        );
      });
  }

  function init() {
    loadSettings().then(function (settings) {
      currentSettings = settings;
      applySettingsToForm(currentSettings);

      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var tab = tabs && tabs[0];
        if (!tab || !tab.id || !tab.url || tab.url.indexOf('https://gemini.google.com/') !== 0) {
          renderNoReport(
            'Wrong Tab',
            'Open gemini.google.com',
            'Navigate to a Gemini Deep Research report at https://gemini.google.com/ to export it directly as Markdown.',
            'badge-neutral'
          );
          return;
        }
        activeTabId = tab.id;
        sendWithAutoInject(activeTabId, { type: 'GET_STATUS' })
          .then(function (status) {
            if (!status || !status.ok) {
              renderNoReport('Unavailable', 'Could not read page', status && status.error, 'badge-neutral');
              return;
            }
            if (!status.candidates || status.candidates.length === 0) {
              renderNoReport(
                status.needsOpenHint ? 'Report Closed' : 'Idle',
                status.needsOpenHint ? 'Click "Open" on Deep Research card' : 'No report detected yet',
                status.needsOpenHint
                  ? 'Click "Open" on the Deep Research card in Gemini so the full report panel is displayed.'
                  : 'Generate or open a Gemini Deep Research report on this page.',
                status.needsOpenHint ? 'badge-warn' : 'badge-neutral'
              );
              return;
            }
            selectedCandidateId = status.candidates[0].id;
            return refreshExtraction();
          })
          .catch(function (err) {
            renderNoReport(
              'Error',
              'Reload Gemini tab',
              (err && err.message) || 'Failed to connect to the active Gemini tab.',
              'badge-neutral'
            );
          });
      });
    });
  }

  candidateSelect.addEventListener('change', function () {
    selectedCandidateId = candidateSelect.value;
    setFeedback('');
    refreshExtraction();
  });

  [citationStyleEl, imageModeEl, includeSourcesEl, includeFrontmatterEl, saveAsEl, showInPageButtonEl].forEach(function (el) {
    el.addEventListener('change', function () {
      setFeedback('');
      saveSettings(readSettingsFromForm()).then(function (saved) {
        currentSettings = saved;
        refreshExtraction();
      });
    });
  });

  downloadBtn.addEventListener('click', function () {
    if (!lastExtraction || !lastExtraction.ok || !activeTabId) return;
    setFeedback('');
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Saving...';

    sendWithAutoInject(activeTabId, {
      type: 'TRIGGER_EXPORT',
      candidateId: selectedCandidateId,
      options: currentSettings
    }).then(function (resp) {
      downloadBtn.disabled = false;
      downloadBtn.textContent = 'Download .md';
      if (resp && resp.canceled) {
        setFeedback('Save canceled', false);
        return;
      }
      if (!resp || !resp.ok) {
        setFeedback('Download failed: ' + ((resp && resp.error) || 'Unknown error'), true);
        return;
      }
      setFeedback('Exported ' + (resp.filename || lastExtraction.filename), false);
    }).catch(function (err) {
      downloadBtn.disabled = false;
      downloadBtn.textContent = 'Download .md';
      setFeedback('Download failed: ' + ((err && err.message) || 'Unknown error'), true);
    });
  });

  copyBtn.addEventListener('click', function () {
    if (!lastExtraction || !lastExtraction.ok) return;
    setFeedback('');
    var hasImages = lastExtraction.imagesCount > 0 || (lastExtraction.stats && lastExtraction.stats.images > 0);
    var mdPromise;
    if (currentSettings.imageMode === 'embed' && hasImages && activeTabId) {
      copyBtn.disabled = true;
      copyBtn.textContent = 'Copying...';
      var opts = Object.assign({}, currentSettings, selectedCandidateId ? { candidateId: selectedCandidateId, embedImagesNow: true } : { embedImagesNow: true });
      mdPromise = sendWithAutoInject(activeTabId, { type: 'EXTRACT_REPORT', options: opts }).then(function (res) {
        return (res && res.ok && res.markdown) ? res.markdown : lastExtraction.markdown;
      });
    } else {
      mdPromise = Promise.resolve(lastExtraction.markdown);
    }

    mdPromise.then(function (markdownToCopy) {
      return navigator.clipboard.writeText(markdownToCopy);
    }).then(function () {
      copyBtn.disabled = false;
      copyBtn.textContent = 'Copy';
      setFeedback('Copied ' + lastExtraction.stats.words + ' words to clipboard!', false);
    }).catch(function () {
      copyBtn.disabled = false;
      copyBtn.textContent = 'Copy';
      setFeedback('Failed to copy to clipboard.', true);
    });
  });

  previewToggleBtn.addEventListener('click', function () {
    var hidden = previewPane.classList.toggle('hidden');
    previewToggleBtn.textContent = hidden ? 'Preview' : 'Hide';
  });

  init();
})();

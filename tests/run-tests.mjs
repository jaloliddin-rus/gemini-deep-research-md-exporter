import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseHTML } = require('./dom-shim.js');
const shared = require('../src/shared.js');
const converter = require('../src/converter.js');
const extractor = require('../src/extractor.js');
const frameCapture = require('../src/frame-capture.js');
const background = require('../src/background.js');

// ---------------------------------------------------------------------------
// 1. Shared utilities
// ---------------------------------------------------------------------------

test('slugifyFilename handles forbidden chars, accents, length cap, and fallback', () => {
  assert.equal(
    shared.slugifyFilename('Quantum Computing: Error Correction / 2026?'),
    'Quantum Computing Error Correction 2026.md'
  );
  assert.equal(
    shared.slugifyFilename('Café & Résumé — Deep Dive'),
    'Café & Résumé — Deep Dive.md'
  );
  const longTitle = 'a'.repeat(110) + ' extra words';
  const slug = shared.slugifyFilename(longTitle);
  assert.ok(slug.endsWith('.md'));
  assert.ok(slug.length <= 103);

  assert.equal(
    shared.slugifyFilename('   ', '2026-11-27T01:00:00Z'),
    'Gemini Deep Research 2026-11-27.md'
  );
});

test('unwrapGoogleRedirect extracts target URL and leaves normal/relative URLs intact', () => {
  assert.equal(
    shared.unwrapGoogleRedirect('https://www.google.com/url?q=https%3A%2F%2Farxiv.org%2Fabs%2F2401.0001&sa=D'),
    'https://arxiv.org/abs/2401.0001'
  );
  assert.equal(
    shared.unwrapGoogleRedirect('https://google.com/url?url=https%3A%2F%2Fnature.com%2Farticles%2Fs41586'),
    'https://nature.com/articles/s41586'
  );
  assert.equal(
    shared.unwrapGoogleRedirect('https://openai.com/research'),
    'https://openai.com/research'
  );
  assert.equal(shared.unwrapGoogleRedirect('#section-2'), '#section-2');
});

test('utf8ToBase64 encodes Unicode and 150KB+ strings cleanly', () => {
  const sample = 'Hello 世界 — مرحبا 🚀';
  const b64 = shared.utf8ToBase64(sample);
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), sample);

  const big = 'Line with Unicode Δ and emoji ✅\n'.repeat(5500);
  assert.ok(big.length > 150000);
  const bigB64 = shared.utf8ToBase64(big);
  assert.equal(Buffer.from(bigB64, 'base64').toString('utf8'), big);
});

test('escapeYamlString and computeStats ignore fenced code content', () => {
  assert.equal(shared.escapeYamlString('Quote "here"\nLine\\2'), 'Quote \\"here\\" Line\\\\2');

  const md = [
    '# Report Title',
    '',
    'Intro paragraph words here.',
    '',
    '```python',
    '# Not a heading',
    '| a | b |',
    '| --- | --- |',
    '```',
    '',
    '## Section Two',
    '',
    '| Col A | Col B |',
    '| :--- | ---: |',
    '| 1 | 2 |'
  ].join('\n');

  const stats = shared.computeStats(md, 4);
  assert.equal(stats.headings, 2);
  assert.equal(stats.tables, 1);
  assert.equal(stats.sources, 4);
  assert.ok(stats.words > 10);
});

// ---------------------------------------------------------------------------
// 2. Converter unit tests
// ---------------------------------------------------------------------------

test('converter renders headings, inline formatting with whitespace hoisting, and inline code', () => {
  const doc = parseHTML(
    '<div>' +
    '<h1>Main Heading #</h1>' +
    '<h3>Sub Heading</h3>' +
    '<p>This is<strong> bold </strong>and <em>italic</em> and <del>struck</del> with <code>x = `y`</code>.</p>' +
    '</div>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.equal(
    md,
    '# Main Heading\n\n### Sub Heading\n\nThis is **bold** and *italic* and ~~struck~~ with `` x = `y` ``.\n'
  );
});

test('converter handles code-block decoration stripping and nested triple backticks', () => {
  const doc = parseHTML(
    '<code-block>' +
    '  <div class="code-block-decoration"><span>markdown</span><button class="copy-button">Copy code</button></div>' +
    '  <pre><code class="language-markdown">Here is nested:\n```js\nconsole.log(1);\n```\nDone\n</code></pre>' +
    '</code-block>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.equal(
    md,
    '````markdown\nHere is nested:\n```js\nconsole.log(1);\n```\nDone\n````\n'
  );
});

test('converter extracts data-math and KaTeX annotations without duplicating aria-hidden katex-html', () => {
  const doc = parseHTML(
    '<div>' +
    '<p>Energy is <span class="math-inline" data-math="$E = mc^2$">E=mc2</span> and ' +
    '<span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">\\alpha + \\beta</annotation></semantics></math></span>' +
    '<span class="katex-html" aria-hidden="true">α+β</span></span>.</p>' +
    '<div class="math-block" data-math="$$\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}$$">visual fallback</div>' +
    '</div>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.ok(md.includes('Energy is $E = mc^2$ and $\\alpha + \\beta$.'));
  assert.ok(md.includes('$$\n\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\n$$'));
  assert.ok(!md.includes('α+β'));
  assert.ok(!md.includes('visual fallback'));
});

test('converter renders table-block cleanly, strips footer, escapes pipes, and normalizes columns', () => {
  const doc = parseHTML(
    '<table-block>' +
    '  <table>' +
    '    <thead><tr><th align="left">Metric</th><th align="center">Formula</th><th style="text-align: right">Value</th></tr></thead>' +
    '    <tbody>' +
    '      <tr><td>A | B</td><td><p>Line 1</p><p>Line 2</p></td><td><span class="math-inline" data-math="x^2">x2</span></td></tr>' +
    '      <tr><td>Only two cells</td><td>Second</td></tr>' +
    '    </tbody>' +
    '  </table>' +
    '  <div class="table-footer"><button class="export-sheets-button">Export to Sheets</button></div>' +
    '</table-block>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.equal(
    md,
    '| Metric | Formula | Value |\n' +
    '| :--- | :---: | ---: |\n' +
    '| A \\| B | Line 1<br>Line 2 | $x^2$ |\n' +
    '| Only two cells | Second |  |\n'
  );
  assert.ok(!md.includes('Export to Sheets'));
});

test('converter handles nested lists, start attribute, multi-paragraph items, task checkboxes, and blockquotes', () => {
  const doc = parseHTML(
    '<div>' +
    '<ol start="4">' +
    '  <li><p>First item intro.</p><p>Second paragraph inside item 4.</p>' +
    '    <ul><li><input type="checkbox" checked> Done task</li><li><input type="checkbox"> Open task</li></ul>' +
    '  </li>' +
    '  <li>Item five</li>' +
    '</ol>' +
    '<blockquote><p>Quote one.</p><p>Quote two.</p></blockquote>' +
    '</div>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.ok(md.includes('4. First item intro.\n\n   Second paragraph inside item 4.\n\n   - [x] Done task\n   - [ ] Open task'));
  assert.ok(md.includes('5. Item five'));
  assert.ok(md.includes('> Quote one.\n>\n> Quote two.'));
});

test('converter unwraps link redirects, skips tiny favicons & noise elements', () => {
  const doc = parseHTML(
    '<div>' +
    '<model-thoughts>Internal chain of thought</model-thoughts>' +
    '<div data-gemini-md-exporter="toolbar-group"><button>Export .md</button></div>' +
    '<p hidden>Hidden secret</p>' +
    '<p style="display: none">Display none</p>' +
    '<p aria-hidden="true">Screenreader hidden</p>' +
    '<p>Read <a href="https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fa(1)">Paper [PDF]</a> and ' +
    '<a href="javascript:void(0)">ignored js</a> ' +
    '<img src="https://example.com/favicon.ico" width="16" height="16" class="favicon" alt="icon">' +
    '<img src="data:image/svg+xml,<svg></svg>" alt="svg">' +
    '<img src="https://example.com/chart.png" width="600" alt="Growth Chart">' +
    '<mat-icon>content_copy</mat-icon><button>Copy</button></p>' +
    '</div>'
  );
  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild);
  assert.equal(
    md,
    'Read [Paper [PDF\\]](https://example.com/a%281%29) and ignored js ![Growth Chart](https://example.com/chart.png)\n'
  );
});

// ---------------------------------------------------------------------------
// 3. Extractor end-to-end fixture tests
// ---------------------------------------------------------------------------

test('Fixture A: deep-research-immersive-panel across all 4 citation styles, includeSources, and frontmatter', () => {
  const html = `
    <html><head><title>Google Gemini</title></head><body>
      <deep-research-immersive-panel>
        <toolbar class="extended-response-toolbar">
          <span class="title-text">Solid-State Batteries in 2026</span>
          <div class="action-buttons"><export-to-docs-button><button>Export to Docs</button></export-to-docs-button></div>
        </toolbar>
        <div class="container">
          <div class="structured-content-container">
            <h2>Executive Summary</h2>
            <p>Sulfide electrolytes exceed 10 mS/cm conductivity<source-footnote><button data-turn-source-index="0">1</button></source-footnote>, while oxide cells improve thermal safety<source-footnote><button>1, 2</button></source-footnote>.</p>
            <p>Arrhenius scaling follows <span class="math-inline" data-math="\\sigma = \\sigma_0 e^{-E_a / kT}">sigma</span>.</p>
            <table-block>
              <table>
                <thead><tr><th>Electrolyte</th><th>Conductivity</th></tr></thead>
                <tbody><tr><td>Sulfide</td><td>12 mS/cm</td></tr></tbody>
              </table>
              <div class="table-footer"><button>Export to Sheets</button></div>
            </table-block>
            <code-block>
              <div class="code-block-decoration">python<button class="copy-button">Copy</button></div>
              <pre><code>def ionic_conductivity():\n    return 12.0</code></pre>
            </code-block>
          </div>
          <deep-research-source-lists>
            <browse-web-item>
              <a href="https://www.google.com/url?q=https%3A%2F%2Fnature.com%2Farticles%2Fsolid-state-1"><span class="title">Nature Sulfide Review</span></a>
            </browse-web-item>
            <browse-web-item>
              <a href="https://ieeexplore.ieee.org/document/999"><span class="title">IEEE Oxide Safety</span></a>
            </browse-web-item>
          </deep-research-source-lists>
        </div>
      </deep-research-immersive-panel>
    </body></html>
  `;
  const doc = parseHTML(html, { url: 'https://gemini.google.com/app/abc123' });

  // 1. Inline mode (default) — verify escaped wikilink-safe [\[1\]](url) and ## Sources
  const resInline = extractor.extractReport(doc, { citationStyle: 'inline', includeSources: true, includeFrontmatter: false });
  assert.equal(resInline.ok, true);
  assert.equal(resInline.filename, 'Solid-State Batteries in 2026.md');
  assert.equal(resInline.sourcesCount, 2);
  assert.ok(resInline.markdown.startsWith('# Solid-State Batteries in 2026\n\n## Executive Summary'));
  assert.ok(resInline.markdown.includes('[\\[1\\]](https://nature.com/articles/solid-state-1)'));
  assert.ok(!resInline.markdown.includes('[[1]]('), 'Must never emit double-bracket wikilink syntax');
  assert.ok(resInline.markdown.includes('[\\[1\\]](https://nature.com/articles/solid-state-1) [\\[2\\]](https://ieeexplore.ieee.org/document/999)'));
  assert.ok(resInline.markdown.includes('## Sources\n\n1. [Nature Sulfide Review](https://nature.com/articles/solid-state-1)\n2. [IEEE Oxide Safety](https://ieeexplore.ieee.org/document/999)'));
  assert.ok(resInline.markdown.includes('```python\ndef ionic_conductivity():'));
  assert.ok(!resInline.markdown.includes('Export to Sheets'));

  // 2. Footnotes mode
  const resFoot = extractor.extractReport(doc, { citationStyle: 'footnotes', includeSources: true });
  assert.ok(resFoot.markdown.includes('conductivity[^1], while oxide cells improve thermal safety[^1][^2].'));
  assert.ok(resFoot.markdown.includes('[^1]: [Nature Sulfide Review](https://nature.com/articles/solid-state-1)'));
  assert.ok(resFoot.markdown.includes('[^2]: [IEEE Oxide Safety](https://ieeexplore.ieee.org/document/999)'));

  // 3. Plain mode + includeSources false
  const resPlain = extractor.extractReport(doc, { citationStyle: 'plain', includeSources: false });
  assert.ok(resPlain.markdown.includes('conductivity[1], while oxide cells improve thermal safety[1] [2].'));
  assert.ok(!resPlain.markdown.includes('## Sources'));

  // 4. Strip mode + YAML frontmatter true
  const resStrip = extractor.extractReport(doc, { citationStyle: 'strip', includeSources: true, includeFrontmatter: true });
  assert.ok(resStrip.markdown.startsWith('---\ntitle: "Solid-State Batteries in 2026"\nsource: "https://gemini.google.com/app/abc123"'));
  assert.ok(resStrip.markdown.includes('sources_count: 2\n---\n\n# Solid-State Batteries in 2026'));
  assert.ok(resStrip.markdown.includes('conductivity, while oxide cells improve thermal safety.'));
});

test('Fixture B: Trailing Works cited section is not duplicated in inline mode and converts cleanly in footnotes mode', () => {
  const html = `
    <deep-research-immersive-panel>
      <div class="structured-content-container">
        <h1>AI Alignment Survey</h1>
        <p>RLHF remains widespread<sup><a href="https://www.google.com/url?q=https%3A%2F%2Farxiv.org%2Fabs%2F2203.02155">[1]</a></sup>.</p>
        <h2>Works cited</h2>
        <ol>
          <li><a href="https://www.google.com/url?q=https%3A%2F%2Farxiv.org%2Fabs%2F2203.02155">Training language models to follow instructions</a></li>
        </ol>
      </div>
    </deep-research-immersive-panel>
  `;
  const doc = parseHTML(html);

  const resInline = extractor.extractReport(doc, { citationStyle: 'inline', includeSources: true });
  assert.equal(resInline.ok, true);
  assert.ok(resInline.markdown.includes('[\\[1\\]](https://arxiv.org/abs/2203.02155)'));
  assert.ok(resInline.markdown.includes('## Works cited'));
  assert.ok(!resInline.markdown.includes('## Sources'), 'Should not append duplicate ## Sources when Works cited exists');

  const resFoot = extractor.extractReport(doc, { citationStyle: 'footnotes', includeSources: true });
  assert.ok(resFoot.markdown.includes('widespread[^1].'));
  assert.ok(!resFoot.markdown.includes('## Works cited'), 'Trailing Works cited should be absorbed into footnote definitions');
  assert.ok(resFoot.markdown.includes('[^1]: [Training language models to follow instructions](https://arxiv.org/abs/2203.02155)'));
});

test('Fixture C: Canvas .immersive-editor .ProseMirror extraction', () => {
  const html = `
    <extended-response-panel>
      <toolbar class="extended-response-toolbar"><span class="panel-title">System Architecture Draft</span></toolbar>
      <div class="immersive-editor">
        <div class="ProseMirror">
          <h2>Components</h2>
          <p>Event bus connects workers.</p>
        </div>
      </div>
    </extended-response-panel>
  `;
  const doc = parseHTML(html);
  const res = extractor.extractReport(doc);
  assert.equal(res.ok, true);
  assert.equal(res.candidate.kind, 'canvas-panel');
  assert.ok(res.markdown.startsWith('# System Architecture Draft\n\n## Components\n\nEvent bus connects workers.'));
});

test('Fixture D: Inline chat extraction strips model-thoughts and prioritizes substantial response', () => {
  const html = `
    <div id="chat-history">
      <model-response>
        <message-content>
          <model-thoughts><div class="thoughts-container">Thinking step 1...</div></model-thoughts>
          <div class="markdown-main-panel">
            <h1>Historical Trade Routes</h1>
            <p>${'Silk Road trade connected East Asia and the Mediterranean across millennia. '.repeat(25)}</p>
          </div>
        </message-content>
      </model-response>
      <model-response>
        <message-content><div class="markdown"><p>Sure, let me know if you want more.</p></div></message-content>
      </model-response>
    </div>
  `;
  const doc = parseHTML(html);
  const res = extractor.extractReport(doc);
  assert.equal(res.ok, true);
  assert.equal(res.candidate.kind, 'inline-response');
  assert.equal(res.title, 'Historical Trade Routes');
  assert.ok(!res.markdown.includes('Thinking step 1'));
  assert.ok(res.markdown.includes('Silk Road trade connected East Asia'));
});

test('Fixture E: Closed Deep Research card sets needsOpenHint: true', () => {
  const html = `
    <div id="chat-history">
      <model-response>
        <immersive-entry-chip>
          <span>Deep Research Report Ready</span>
          <button>Open</button>
        </immersive-entry-chip>
      </model-response>
    </div>
  `;
  const doc = parseHTML(html);
  const candidates = extractor.detectCandidates(doc);
  assert.equal(candidates.length, 0);
  assert.equal(candidates.needsOpenHint, true);

  const res = extractor.extractReport(doc);
  assert.equal(res.ok, false);
  assert.equal(res.needsOpenHint, true);
});

test('Fixture F: Renamed container heuristic fallback detects panel via Export to Docs button', () => {
  const html = `
    <custom-future-panel>
      <header>
        <span data-test-id="report-title">Future Panel Research</span>
        <button aria-label="Export to Docs">Export to Docs</button>
      </header>
      <div class="body-wrap">
        <h2>Findings</h2>
        <p>First detailed paragraph of the renamed panel.</p>
        <p>Second detailed paragraph with evidence.</p>
      </div>
    </custom-future-panel>
  `;
  const doc = parseHTML(html);
  const res = extractor.extractReport(doc);
  assert.equal(res.ok, true);
  assert.equal(res.candidate.kind, 'export-heuristic');
  assert.equal(res.candidate.confidence, 'medium');
  assert.equal(res.title, 'Future Panel Research');
  assert.ok(res.markdown.includes('First detailed paragraph'));
});

test('Fixture G: Multi-candidate listing and targeted candidateId extraction', () => {
  const html = `
    <div id="chat-history">
      <model-response>
        <message-content><div class="markdown"><h2>Inline Summary</h2><p>Inline chat content paragraph here.</p></div></message-content>
      </model-response>
    </div>
    <deep-research-immersive-panel>
      <toolbar><span class="title-text">Full Deep Research</span></toolbar>
      <div class="structured-content-container"><p>Comprehensive panel report body.</p></div>
    </deep-research-immersive-panel>
  `;
  const doc = parseHTML(html);
  const candidates = extractor.detectCandidates(doc);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].kind, 'deep-research-panel');
  assert.equal(candidates[1].kind, 'inline-response');

  const inlinePicked = extractor.extractReport(doc, { candidateId: candidates[1].id });
  assert.equal(inlinePicked.ok, true);
  assert.equal(inlinePicked.title, 'Inline Summary');
  assert.ok(inlinePicked.markdown.includes('Inline chat content paragraph here.'));
  assert.ok(!inlinePicked.markdown.includes('Comprehensive panel report body.'));
});

// ---------------------------------------------------------------------------
// 4. Save As defaults, v1->v2 migration, and full image/chart/Shadow DOM tests
// ---------------------------------------------------------------------------

test('DEFAULT_SETTINGS enables saveAs & imageMode embed, migrates v1 settings, and arrayBufferToBase64 works', () => {
  assert.equal(shared.SETTINGS_VERSION, 2);
  assert.equal(shared.DEFAULT_SETTINGS.saveAs, true);
  assert.equal(shared.DEFAULT_SETTINGS.imageMode, 'embed');

  // Legacy v1 stored settings (had saveAs: false before v2) migrate saveAs -> true & imageMode -> 'embed'
  const migrated = shared.sanitizeSettings({
    citationStyle: 'footnotes',
    includeSources: false,
    includeFrontmatter: true,
    saveAs: false,
    showInPageButton: false
  });
  assert.equal(migrated.settingsVersion, 2);
  assert.equal(migrated.saveAs, true);
  assert.equal(migrated.imageMode, 'embed');
  assert.equal(migrated.citationStyle, 'footnotes');
  assert.equal(migrated.includeSources, false);
  assert.equal(migrated.includeFrontmatter, true);
  assert.equal(migrated.showInPageButton, false);

  // Explicit v2 user preference saveAs: false and imageMode: 'url' is respected
  const v2Custom = shared.sanitizeSettings({
    settingsVersion: 2,
    saveAs: false,
    imageMode: 'url'
  });
  assert.equal(v2Custom.saveAs, false);
  assert.equal(v2Custom.imageMode, 'url');

  // arrayBufferToBase64
  const bytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  assert.equal(shared.arrayBufferToBase64(bytes.buffer), Buffer.from(bytes).toString('base64'));
});

test('converter rescues images inside <button> wrappers, <figure>/<figcaption>, <picture>, lazy data-src, CSS bg-image, and linked images', () => {
  const doc = parseHTML(
    '<div>' +
    '  <button class="image-button" aria-label="Expand image">' +
    '    <img src="https://lh3.googleusercontent.com/chart-1.png" alt="Quarterly Revenue">' +
    '    <mat-icon>open_in_full</mat-icon><span>Expand</span>' +
    '  </button>' +
    '  <figure>' +
    '    <picture>' +
    '      <source srcset="https://cdn.example.com/pic-400.webp 400w, https://cdn.example.com/pic-1200.webp 1200w">' +
    '      <img data-src="https://cdn.example.com/pic-1200.webp" alt="">' +
    '    </picture>' +
    '    <figcaption>Figure 1: Battery energy density trend</figcaption>' +
    '  </figure>' +
    '  <div class="media-card" role="img" aria-label="Supply Chain Map" style="background-image: url(\'https://cdn.example.com/map.png\')"></div>' +
    '  <a href="https://example.com/full-report"><img src="https://cdn.example.com/thumb.png" alt="Click Chart"></a>' +
    '</div>'
  );

  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild, { imageMode: 'url' });
  assert.ok(md.includes('![Quarterly Revenue](https://lh3.googleusercontent.com/chart-1.png)'));
  assert.ok(!md.includes('Expand'), 'Overlay button text should not leak into Markdown');
  assert.ok(!md.includes('open_in_full'));
  assert.ok(md.includes('![Figure 1: Battery energy density trend](https://cdn.example.com/pic-1200.webp)'));
  assert.ok(md.includes('*Figure 1: Battery energy density trend*'));
  assert.ok(md.includes('![Supply Chain Map](https://cdn.example.com/map.png)'));
  assert.ok(md.includes('[![Click Chart](https://cdn.example.com/thumb.png)](https://example.com/full-report)'));
});

test('converter captures <canvas> charts and large <svg> diagrams while skipping small <svg> UI icons', () => {
  const doc = parseHTML(
    '<div>' +
    '  <canvas width="640" height="360" aria-label="Revenue Forecast"></canvas>' +
    '  <svg width="16" height="16" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>' +
    '  <svg class="chart" width="600" height="400" viewBox="0 0 600 400" aria-label="Architecture Diagram">' +
    '    <rect x="10" y="10" width="120" height="60"/><text x="20" y="45">API</text>' +
    '  </svg>' +
    '</div>'
  );
  const canvas = doc.querySelector('canvas');
  canvas.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

  const md = converter.htmlNodeToMarkdown(doc.body.firstElementChild, { imageMode: 'url' });
  assert.ok(md.includes('![Revenue Forecast](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)'));
  assert.ok(md.includes('![Architecture Diagram](data:image/svg+xml;base64,'));
  // Ensure only 2 images emitted (the 16x16 UI SVG was skipped)
  assert.equal((md.match(/!\[/g) || []).length, 2);
});

test('converter and extractor traverse open Shadow DOM <single-image> and sibling media in deep-research-immersive-panel', () => {
  const doc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar class="extended-response-toolbar">
        <span class="title-text">AI Chip Market 2026</span>
      </toolbar>
      <div class="container">
        <div class="structured-content-container">
          <h2>Market Overview</h2>
          <p>Demand accelerated in 2026<source-footnote><button data-turn-source-index="0">1</button></source-footnote>.</p>
        </div>
        <generated-image>
          <single-image></single-image>
        </generated-image>
        <div class="structured-content-container">
          <h2>Conclusion</h2>
          <p>Supply constraints persist.</p>
        </div>
        <deep-research-source-lists>
          <browse-web-item><a href="https://semianalysis.com/2026"><span class="title">SemiAnalysis 2026</span></a></browse-web-item>
        </deep-research-source-lists>
      </div>
    </deep-research-immersive-panel>
  `);

  const singleImage = doc.querySelector('single-image');
  const shadow = singleImage.attachShadow({ mode: 'open' });
  const btn = doc.createElement('button');
  btn.className = 'image-button';
  const img = doc.createElement('img');
  img.setAttribute('src', 'https://lh3.googleusercontent.com/ai-chip-chart.png');
  img.setAttribute('alt', 'AI Accelerator Shipments');
  btn.appendChild(img);
  shadow.appendChild(btn);

  // Embed mode (default): reference-style [image1] + definition block
  const resEmbed = extractor.extractReport(doc, { imageMode: 'embed' });
  assert.equal(resEmbed.ok, true);
  assert.equal(resEmbed.imagesCount, 1);
  assert.equal(resEmbed.stats.images, 1);
  assert.ok(resEmbed.markdown.includes('## Market Overview'));
  assert.ok(resEmbed.markdown.includes('![AI Accelerator Shipments][image1]'));
  assert.ok(resEmbed.markdown.includes('## Conclusion\n\nSupply constraints persist.'));
  assert.ok(resEmbed.markdown.includes('[image1]: <https://lh3.googleusercontent.com/ai-chip-chart.png>'));

  // Simulate background fetch resolution into base64 data URI
  const updated = extractor.applyResolvedImageDataUrls(resEmbed.markdown, {
    image1: 'data:image/png;base64,QUJDRA=='
  });
  assert.ok(updated.includes('[image1]: <data:image/png;base64,QUJDRA==>'));
  assert.ok(!updated.includes('[image1]: <https://lh3.googleusercontent.com/ai-chip-chart.png>'));

  // URL mode: inline URL without reference definition block
  const resUrl = extractor.extractReport(doc, { imageMode: 'url' });
  assert.ok(resUrl.markdown.includes('![AI Accelerator Shipments](https://lh3.googleusercontent.com/ai-chip-chart.png)'));
  assert.ok(!resUrl.markdown.includes('[image1]:'));
});

test('dom-shim enforces strict browser selector rules and :scope > combinator works', () => {
  const doc = parseHTML(
    '<deep-research-immersive-panel>' +
    '  <div class="wrapper"><div class="container">Nested</div></div>' +
    '  <div class="container">Direct</div>' +
    '</deep-research-immersive-panel>'
  );
  const panel = doc.querySelector('deep-research-immersive-panel');

  assert.throws(() => panel.querySelector('> div.container'), SyntaxError);
  assert.throws(() => panel.querySelector('> div.container, .container'), SyntaxError);

  const direct = panel.querySelector(':scope > div.container');
  assert.ok(direct);
  assert.equal(direct.textContent, 'Direct');
});

test('extractor handles inline response-element citations (1-based & 0-based) and filters out unused-sources', () => {
  const html =
    '<deep-research-immersive-panel>' +
    '  <div class="container">' +
    '    <h1 data-path-to-node="0">Global Geothermal Grid Capacity</h1>' +
    '    <p dir="ltr" data-path-to-node="4">' +
    '      <span data-path-to-node="4,0">Between 2025 and 2035, enhanced geothermal reservoirs expand across volcanic basins</span>' +
    '      <span data-path-to-node="4,1"><span><response-element class="no-md"><source-footnote><sup class="superscript" data-turn-source-index="1"></sup></source-footnote></response-element></span></span>' +
    '      <span data-path-to-node="4,2"> and integrate with regional storage grids</span>' +
    '      <span data-path-to-node="4,3"><span><response-element class="no-md"><source-footnote><sup class="superscript" data-turn-source-index="2"></sup></source-footnote></response-element></span></span>.' +
    '    </p>' +
    '    <deep-research-source-lists>' +
    '      <collapsible-button>Sources used in the report</collapsible-button>' +
    '      <div class="source-list used-sources">' +
    '        <a target="_blank" rel="noopener" data-test-id="browse-web-item-link" href="https://journal.example.org/articles/geo-101/">' +
    '          <span data-test-id="content" class="link-content">' +
    '            <div class="mat-ripple browse-item">' +
    '              <div class="domain-text">journal.example.org</div>' +
    '              <span class="cdk-visually-hidden">Opens in a new window</span>' +
    '              <div class="title-container">Deep Reservoir Fracture Mechanics</div>' +
    '            </div>' +
    '          </span>' +
    '        </a>' +
    '        <a target="_blank" rel="noopener" data-test-id="browse-web-item-link" href="https://journal.example.org/articles/geo-202/">' +
    '          <span data-test-id="content" class="link-content">' +
    '            <div class="mat-ripple browse-item">' +
    '              <div class="domain-text">journal.example.org</div>' +
    '              <span class="cdk-visually-hidden">Opens in a new window</span>' +
    '              <div class="title-container">Baseload Thermal Dispatch Models</div>' +
    '            </div>' +
    '          </span>' +
    '        </a>' +
    '      </div>' +
    '      <collapsible-button>Sources browsed but not used</collapsible-button>' +
    '      <div class="source-list unused-sources">' +
    '        <a target="_blank" rel="noopener" data-test-id="browse-web-item-link" href="https://unused.example.org/ignored-paper.pdf">' +
    '          <span data-test-id="content" class="link-content">' +
    '            <div class="mat-ripple browse-item">Ignored Unused Paper</div>' +
    '          </span>' +
    '        </a>' +
    '      </div>' +
    '    </deep-research-source-lists>' +
    '  </div>' +
    '</deep-research-immersive-panel>';

  const doc = parseHTML(html);
  const res = extractor.extractReport(doc, { citationStyle: 'inline', includeSources: true, includeFrontmatter: false });
  assert.equal(res.ok, true);
  assert.equal(res.filename, 'Global Geothermal Grid Capacity.md');
  assert.equal(res.sourcesCount, 2);

  // Citations must remain on the same paragraph line (response-element must not break <p>)
  const paraLine = res.markdown.split('\n').find((line) => line.includes('Between 2025 and 2035'));
  assert.ok(paraLine, 'Expected paragraph line to exist');
  assert.ok(paraLine.includes('https://journal.example.org/articles/geo-101/'), '1-based index 1 should stay inside paragraph');
  assert.ok(paraLine.includes('https://journal.example.org/articles/geo-202/'), '1-based index 2 should stay inside paragraph');

  // Unused sources and visually hidden screen-reader text must be excluded
  assert.ok(!res.markdown.includes('unused.example.org'));
  assert.ok(!res.markdown.includes('Ignored Unused Paper'));
  assert.ok(!res.markdown.includes('Opens in a new window'));
  assert.ok(res.markdown.includes('Deep Reservoir Fracture Mechanics'));
  assert.ok(!res.markdown.includes('journal.example.orgDeep'));

  // Verify 0-based turn-source-index still auto-shifts (+1) when 0 is present
  const docZero = parseHTML(
    html
      .replace('data-turn-source-index="1"', 'data-turn-source-index="0"')
      .replace('data-turn-source-index="2"', 'data-turn-source-index="1"')
  );
  const resZero = extractor.extractReport(docZero, { citationStyle: 'inline', includeSources: true, includeFrontmatter: false });
  assert.equal(resZero.ok, true);
  const zeroLine = resZero.markdown.split('\n').find((line) => line.includes('Between 2025 and 2035'));
  assert.ok(zeroLine.includes('https://journal.example.org/articles/geo-101/'));
  assert.ok(zeroLine.includes('https://journal.example.org/articles/geo-202/'));
});

test('extractor preserves web-preview iframe visuals inline and patches resolved PNG data URLs', () => {
  const html =
    '<deep-research-immersive-panel>' +
    '  <div class="container">' +
    '    <h1 data-path-to-node="0">Global Geothermal Grid Capacity</h1>' +
    '    <p dir="ltr" data-path-to-node="4">Comparing borehole thermal gradients with turbine output projections.</p>' +
    '    <div class="attachment-container model-assisted-ui md-has-block-component">' +
    '      <response-element class="no-md">' +
    '        <web-preview>' +
    '          <div class="container"><div><iframe title="Preview" src="https://abc123.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com" style="height: 725px;"></iframe></div></div>' +
    '          <div class="footer-row"><immersive-content-actions><thumb-up-button>Good response</thumb-up-button></immersive-content-actions></div>' +
    '        </web-preview>' +
    '      </response-element>' +
    '    </div>' +
    '    <p dir="ltr" data-path-to-node="6">This regional dispatch profile explains two key findings in grid modeling.</p>' +
    '  </div>' +
    '</deep-research-immersive-panel>';

  const doc = parseHTML(html);
  // Even if imageMode is 'url', iframe web-preview assets must emit [image1] ref + definition block so capture can patch them
  const res = extractor.extractReport(doc, { imageMode: 'url', includeFrontmatter: false, includeSources: false });
  assert.equal(res.ok, true);
  assert.equal(res.imagesCount, 1);
  assert.equal(res.imageAssets.length, 1);
  assert.equal(res.imageAssets[0].id, 'image1');
  assert.equal(res.imageAssets[0].kind, 'iframe');
  assert.ok(!res.markdown.includes('Good response'));

  const beforeIdx = res.markdown.indexOf('Comparing borehole thermal gradients');
  const imgIdx = res.markdown.indexOf('![][image1]');
  const afterIdx = res.markdown.indexOf('This regional dispatch profile');
  assert.ok(beforeIdx >= 0 && imgIdx > beforeIdx && afterIdx > imgIdx, 'Expected ![][image1] between paragraphs');
  assert.ok(res.markdown.includes('[image1]: <https://abc123.scf.usercontent.goog/gemini-code-immersive/shim.html'));

  const patched = extractor.applyResolvedImageDataUrls(res.markdown, {
    image1: 'data:image/png;base64,iVBORw0KGgo='
  });
  assert.ok(patched.includes('[image1]: <data:image/png;base64,iVBORw0KGgo=>'));
  assert.ok(!patched.includes('scf.usercontent.goog/gemini-code-immersive'));
});

// ---------------------------------------------------------------------------
// 5. Direct in-iframe visual extraction (src/frame-capture.js)
// ---------------------------------------------------------------------------

test('frameCapture normalizeFrameUrl & matchTargetForFrame match exact, path, usercontent origin, and dimension ties', () => {
  assert.equal(
    frameCapture.normalizeFrameUrl(' https://abc.scf.usercontent.goog/shim.html?origin=gemini#section1 '),
    'https://abc.scf.usercontent.goog/shim.html?origin=gemini'
  );

  const targets = [
    {
      id: 'image1',
      src: 'https://alpha001.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1',
      width: 994,
      height: 725
    },
    {
      id: 'image2',
      src: 'https://beta002.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1',
      width: 994,
      height: 1144
    },
    {
      id: 'image3',
      src: 'https://dup.scf.usercontent.goog/gemini-code-immersive/shim.html',
      width: 800,
      height: 400
    },
    {
      id: 'image4',
      src: 'https://dup.scf.usercontent.goog/gemini-code-immersive/shim.html',
      width: 900,
      height: 950
    }
  ];

  // Tier 1: exact match ignoring #hash
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'https://alpha001.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1#hash',
      994,
      725
    ).id,
    'image1'
  );

  // Tier 2: origin + pathname match when query differs
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'https://beta002.scf.usercontent.goog/gemini-code-immersive/shim.html?cache=2',
      994,
      1144
    ).id,
    'image2'
  );

  // Tier 3: unique *.usercontent.goog origin fallback when pathname differs
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'https://alpha001.scf.usercontent.goog/rendered/inner-chart.html',
      990,
      720
    ).id,
    'image1'
  );

  // Viewport dimension tiebreaker for identical URLs
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'https://dup.scf.usercontent.goog/gemini-code-immersive/shim.html',
      900,
      940
    ).id,
    'image4'
  );

  // Unrelated host returns null
  assert.equal(
    frameCapture.matchTargetForFrame(targets, 'https://example.com/chart.html', 994, 725),
    null
  );
});

test('frameCapture detectVisualStrategy & unwrapVisualDocument classify canvas, svg, mixed DOM, and nested wrapper iframe', () => {
  const canvasDoc = parseHTML('<canvas width="600" height="400"></canvas>');
  assert.equal(frameCapture.detectVisualStrategy(canvasDoc, 600, 400).strategy, 'canvas');

  const svgDoc = parseHTML('<svg viewBox="0 0 600 400"><rect width="600" height="400" /></svg>');
  assert.equal(frameCapture.detectVisualStrategy(svgDoc, 600, 400).strategy, 'svg');

  const mixedDoc = parseHTML(
    '<h2>Regional Storage Dispatch</h2>' +
    '<svg viewBox="0 0 500 300"><rect width="500" height="300" /></svg>' +
    '<div>Legend: Alpha vs Beta values across quarters Q1 to Q4</div>'
  );
  assert.equal(frameCapture.detectVisualStrategy(mixedDoc, 500, 500).strategy, 'foreign-object');

  const wrapperDoc = parseHTML('<iframe src="about:blank" width="800" height="600"></iframe>');
  const innerDoc = parseHTML('<svg viewBox="0 0 800 600"><circle cx="100" cy="100" r="80" /></svg>');
  wrapperDoc.querySelector('iframe').contentDocument = innerDoc;

  const unwrapped = frameCapture.unwrapVisualDocument(wrapperDoc);
  assert.equal(unwrapped, innerDoc);
  assert.equal(frameCapture.detectVisualStrategy(unwrapped, 800, 600).strategy, 'svg');
});

test('frameCapture buildStandaloneSvg sanitizes scripts, handlers, external hrefs, and ensures SVG metadata', () => {
  const doc = parseHTML(
    '<svg viewBox="0 0 600 400" onclick="alert(1)">' +
    '  <script>console.log("xss")</script>' +
    '  <rect x="0" y="0" width="600" height="400" onload="steal()" fill="#f8fafc" />' +
    '  <image href="https://cdn.example.com/inlined.png" x="10" y="10" width="100" height="100" />' +
    '  <image href="https://blocked.example.com/external.png" x="120" y="10" width="100" height="100" />' +
    '</svg>'
  );
  const svgEl = doc.querySelector('svg');
  const built = frameCapture.buildStandaloneSvg(svgEl, {
    doc,
    width: 600,
    height: 400,
    inlinedImageUrls: {
      'https://cdn.example.com/inlined.png': 'data:image/png;base64,AAAA'
    }
  });

  assert.ok(built);
  assert.equal(built.width, 600);
  assert.equal(built.height, 400);
  assert.ok(built.svgString.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(built.svgString.includes('viewBox="0 0 600 400"'));
  assert.ok(built.svgString.includes('width="600"'));
  assert.ok(built.svgString.includes('height="400"'));
  assert.ok(!built.svgString.includes('<script'));
  assert.ok(!built.svgString.includes('onclick='));
  assert.ok(!built.svgString.includes('onload='));
  assert.ok(built.svgString.includes('data:image/png;base64,AAAA'));
  assert.ok(!built.svgString.includes('https://blocked.example.com/external.png'));
  assert.ok(built.svgDataUrl.startsWith('data:image/svg+xml;charset=utf-8,'));
});

test('frameCapture buildForeignObjectSvg replaces canvases with snapshot imgs and strips unsafe CSS & control chars', () => {
  const doc = parseHTML(
    '<style>' +
    '  @import url("https://fonts.googleapis.com/css2?family=Inter");' +
    '  .card { color: #111827; background-image: url("https://tracker.example.com/px.png"); border: 1px solid #cbd5e1; }' +
    '</style>' +
    '<div class="card" onclick="evil()" style="padding:16px;">' +
    '  <h2>Deployment Timeline</h2>' +
    '  <script>alert(1)</script>' +
    '  <canvas width="500" height="300" style="width:500px;height:300px;"></canvas>' +
    '  <p class="legend">Turbine output &amp; grid load</p>' +
    '</div>'
  );
  // Inject an illegal XML control character into a text node
  doc.body.querySelector('h2').textContent = 'Deployment\u0007 Timeline';

  const built = frameCapture.buildForeignObjectSvg(doc, {
    width: 800,
    height: 500,
    background: '#ffffff',
    canvasSnapshots: ['data:image/png;base64,CANVASDATA']
  });

  assert.ok(built);
  assert.ok(built.svgString.includes('<foreignObject'));
  assert.ok(built.svgString.includes('xmlns="http://www.w3.org/1999/xhtml"'));
  assert.ok(built.svgString.includes('<img src="data:image/png;base64,CANVASDATA"'));
  assert.ok(built.svgString.includes('width:500px;height:300px'));
  assert.ok(!built.svgString.includes('<canvas'));
  assert.ok(!built.svgString.includes('<script'));
  assert.ok(!built.svgString.includes('onclick='));
  assert.ok(!built.svgString.includes('@import'));
  assert.ok(!built.svgString.includes('https://tracker.example.com/px.png'));
  assert.ok(!built.svgString.includes('\u0007'));
  assert.ok(built.svgString.includes('border: 1px solid #cbd5e1'));
  assert.ok(built.svgString.includes('Deployment Timeline'));
  assert.ok(built.svgString.includes('Turbine output &amp; grid load'));
});

test('frameCapture hasMeaningfulPixels rejects transparent and solid-white buffers while accepting real charts', () => {
  const w = 32;
  const h = 32;
  const size = w * h * 4;

  // All transparent
  const transparentBuf = new Uint8ClampedArray(size);
  assert.equal(frameCapture.hasMeaningfulPixels(transparentBuf, w, h), false);

  // Uniform solid white
  const whiteBuf = new Uint8ClampedArray(size);
  for (let i = 0; i < size; i += 4) {
    whiteBuf[i] = 255;
    whiteBuf[i + 1] = 255;
    whiteBuf[i + 2] = 255;
    whiteBuf[i + 3] = 255;
  }
  assert.equal(frameCapture.hasMeaningfulPixels(whiteBuf, w, h), false);

  // White background with dark chart pixels
  const chartBuf = new Uint8ClampedArray(whiteBuf);
  for (let p = 10; p < 20; p++) {
    const idx = p * 4;
    chartBuf[idx] = 25;
    chartBuf[idx + 1] = 45;
    chartBuf[idx + 2] = 180;
    chartBuf[idx + 3] = 255;
  }
  assert.equal(frameCapture.hasMeaningfulPixels(chartBuf, w, h), true);
});

test('frameCapture matches blob:https://*.scf.usercontent.goog subframes to shim.html targets 1-to-1', () => {
  const targets = [
    {
      id: 'image1',
      src: 'https://alpha001-h1000.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1',
      width: 994,
      height: 725
    },
    {
      id: 'image2',
      src: 'https://beta002-h1000.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1',
      width: 994,
      height: 1144
    },
    {
      id: 'image3',
      src: 'https://gamma003-h1000.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1',
      width: 994,
      height: 803
    }
  ];

  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'blob:https://alpha001-h1000.scf.usercontent.goog/uuid-1',
      994,
      725
    ).id,
    'image1'
  );
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'blob:https://beta002-h1000.scf.usercontent.goog/uuid-2',
      994,
      1144
    ).id,
    'image2'
  );
  assert.equal(
    frameCapture.matchTargetForFrame(
      targets,
      'blob:https://gamma003-h1000.scf.usercontent.goog/uuid-3',
      994,
      803
    ).id,
    'image3'
  );
});

test('frameCapture normalizes mislabeled data:image/png JPEG magic bytes and handles pure HTML+CSS card visuals', () => {
  const mislabeledJpeg = 'data:image/png;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  assert.equal(
    frameCapture.normalizeDataImageMime(mislabeledJpeg),
    'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/'
  );
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
  assert.equal(frameCapture.normalizeDataImageMime(validPng), validPng);

  // Embedded diagram frame shape: <h3> + <div class="image-container"><img src="data:image/png;base64,/9j/..."></div>
  const docImg = parseHTML(
    '<h3>Enhanced Geothermal Wells and Reservoir Heat Flow</h3>' +
    '<div class="image-container"><img src="' + mislabeledJpeg + '" alt="Reservoir heat flow diagram"></div>'
  );
  assert.equal(frameCapture.detectVisualStrategy(docImg, 994, 725).strategy, 'foreign-object');
  const foImg = frameCapture.buildForeignObjectSvg(docImg, { width: 994, height: 725, background: '#ffffff' });
  assert.ok(foImg.svgString.includes('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/'));
  assert.ok(!foImg.svgString.includes('data:image/png;base64,/9j/'));

  // Pure HTML + CSS visual with 0 svgs, 0 canvases, 0 imgs
  const docHtmlOnly = parseHTML(
    '<style>.swatch-high { background: #16a34a; display: inline-block; width: 12px; height: 12px; }</style>' +
    '<div class="container">' +
    '  <h1 class="chart-title">Regional Grid Model Coverage Across Peak Demand Scenarios</h1>' +
    '  <div class="legend"><span class="legend-item"><span class="swatch swatch-high"></span>Consistent detection</span></div>' +
    '</div>'
  );
  assert.equal(frameCapture.detectVisualStrategy(docHtmlOnly, 994, 803).strategy, 'foreign-object');
  const foHtml = frameCapture.buildForeignObjectSvg(docHtmlOnly, { width: 994, height: 803, background: '#ffffff' });
  assert.ok(foHtml.svgString.includes('Regional Grid Model Coverage Across Peak Demand Scenarios'));
  assert.ok(foHtml.svgString.includes('.swatch-high'));
});

// ---------------------------------------------------------------------------
// 7. Target picker UX improvements (boilerplate filtering, snippet labels, clean word counts)
// ---------------------------------------------------------------------------

test('extractor hides Deep Research completion boilerplate when panel is open, labels inline responses with snippets, and aligns wordCount', () => {
  const planParagraph = 'Research plan covering interactive terminal bridges between Claude Code and Antigravity CLI across macOS and Linux environments with detailed architecture comparisons and benchmark methodology. '.repeat(3);
  const unusedSourceNoise = Array.from({ length: 40 }, (_, i) =>
    `<browse-web-item><a href="https://example.org/unused-${i}">Unused background browsing source number ${i} with extra descriptive words</a></browse-web-item>`
  ).join('');

  const html = `
    <html><head><title>CLI Agent Interoperability - Google Gemini</title></head><body>
      <div id="chat-history">
        <model-response>
          <message-content>
            <model-thoughts><div class="thoughts-container">Internal hidden reasoning tokens that should not count toward words.</div></model-thoughts>
            <div class="markdown"><p>${planParagraph}</p></div>
          </message-content>
        </model-response>
        <model-response>
          <message-content>
            <div class="markdown"><p>I've completed your research. Feel free to ask me follow-up questions or request changes.</p></div>
          </message-content>
          <deep-research-entry-chip><span>Claude Code Antigravity CLI Bridges</span><button>Open</button></deep-research-entry-chip>
        </model-response>
      </div>
      <deep-research-immersive-panel>
        <toolbar class="extended-response-toolbar">
          <span class="title-text">Claude Code Antigravity CLI Bridges</span>
          <div class="action-buttons"><button>Contents</button><button>Share</button></div>
        </toolbar>
        <div class="container">
          <div class="structured-content-container">
            <h1>Interactive Bridges Between Claude Code and CLI</h1>
            <p>Connecting an interactive Claude Code session to Antigravity CLI requires a clean local broker protocol.</p>
          </div>
          <figure><img src="https://lh3.googleusercontent.com/diagram.png" width="600" alt="Architecture"></figure>
          <deep-research-source-lists>
            <div class="used-sources">
              <browse-web-item><a href="https://github.com/example/bridge">Bridge Repo</a></browse-web-item>
            </div>
            <div class="unused-sources">${unusedSourceNoise}</div>
          </deep-research-source-lists>
        </div>
      </deep-research-immersive-panel>
    </body></html>
  `;

  const doc = parseHTML(html, {
    url: 'https://gemini.google.com/app/4a9ac1d8fad8cad7',
    title: 'CLI Agent Interoperability - Google Gemini'
  });
  const candidates = extractor.detectCandidates(doc);

  // Only 2 candidates: the Deep Research Panel and the substantial Research Plan (21w completion boilerplate hidden)
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].kind, 'deep-research-panel');
  assert.equal(candidates[1].kind, 'inline-response');

  // Panel wordCount before extraction excludes unused sources and toolbar noise
  assert.ok(candidates[0].wordCount < 60, `Expected clean panel wordCount < 60, got ${candidates[0].wordCount}`);

  // Inline response without headings gets a snippet displayTitle instead of repeating the browser tab title
  assert.equal(candidates[1].title, 'CLI Agent Interoperability');
  assert.ok(candidates[1].displayTitle.startsWith('Research plan covering interactive terminal bridges'));
  assert.ok(candidates[1].displayTitle.endsWith('…'));
  assert.ok(candidates[1].displayTitle.length <= 55);

  // Extracted result aligns candidate wordCount with stats.words
  const res = extractor.extractReport(doc);
  assert.equal(res.ok, true);
  assert.equal(res.candidate.wordCount, res.stats.words);
  assert.equal(res.candidates[0].wordCount, res.stats.words);
  assert.equal(res.candidates[1].displayTitle, candidates[1].displayTitle);
});

// ---------------------------------------------------------------------------
// 8. Security hardening (sender validation, SSRF, MIME sniffing, filename & URL sanitization)
// ---------------------------------------------------------------------------

test('background isAuthorizedSender enforces extension ID, Gemini origin, and top-frame privileges', () => {
  const extId = 'keolnhalgajfgaoacdfooadfckgcklpl';
  const geminiTop = {
    id: extId,
    frameId: 0,
    url: 'https://gemini.google.com/app/abc123',
    tab: { id: 42, windowId: 1, url: 'https://gemini.google.com/app/abc123' }
  };
  const geminiSubframe = {
    id: extId,
    frameId: 7,
    url: 'https://abc123.scf.usercontent.goog/shim.html',
    tab: { id: 42, windowId: 1, url: 'https://gemini.google.com/app/abc123' }
  };
  const popupSender = {
    id: extId,
    url: `chrome-extension://${extId}/popup/popup.html`
  };
  const nonGeminiTab = {
    id: extId,
    frameId: 0,
    url: 'https://evil.example.com/',
    tab: { id: 99, windowId: 1, url: 'https://evil.example.com/' }
  };
  const wrongExt = {
    id: 'otherextensionid',
    frameId: 0,
    url: 'https://gemini.google.com/app/abc123',
    tab: { id: 42, windowId: 1, url: 'https://gemini.google.com/app/abc123' }
  };

  assert.equal(background.isAuthorizedSender('DOWNLOAD_MARKDOWN', geminiTop, extId), true);
  assert.equal(background.isAuthorizedSender('DOWNLOAD_MARKDOWN', popupSender, extId), true);
  assert.equal(background.isAuthorizedSender('DOWNLOAD_MARKDOWN', geminiSubframe, extId), false);
  assert.equal(background.isAuthorizedSender('DOWNLOAD_MARKDOWN', nonGeminiTab, extId), false);
  assert.equal(background.isAuthorizedSender('DOWNLOAD_MARKDOWN', wrongExt, extId), false);

  assert.equal(background.isAuthorizedSender('CAPTURE_VISIBLE_TAB', geminiTop, extId), true);
  assert.equal(background.isAuthorizedSender('CAPTURE_VISIBLE_TAB', geminiSubframe, extId), false);
  assert.equal(background.isAuthorizedSender('CAPTURE_VISIBLE_TAB', popupSender, extId), false);

  assert.equal(background.isAuthorizedSender('EXTRACT_IFRAME_VISUALS', geminiTop, extId), true);
  assert.equal(background.isAuthorizedSender('EXTRACT_IFRAME_VISUALS', geminiSubframe, extId), false);
  assert.equal(background.isAuthorizedSender('EXTRACT_IFRAME_VISUALS', nonGeminiTab, extId), false);

  assert.equal(background.isAuthorizedSender('FETCH_IMAGE_DATA_URL', geminiTop, extId), true);
  assert.equal(background.isAuthorizedSender('FETCH_IMAGE_DATA_URL', geminiSubframe, extId), true);
  assert.equal(background.isAuthorizedSender('FETCH_IMAGE_DATA_URL', nonGeminiTab, extId), false);
  assert.equal(background.isAuthorizedSender('UNKNOWN_MSG', geminiTop, extId), false);
});

test('background validateImageUrl and isPrivateOrLocalHost block SSRF/local targets and narrow Google cookie hosts', () => {
  const blockedUrls = [
    'http://localhost:8080/secret.png',
    'http://sub.localhost/a.png',
    'http://127.0.0.1:3000/img.png',
    'http://10.0.0.5/internal.png',
    'http://172.16.0.1/internal.png',
    'http://192.168.1.1/router.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:8080/a.png',
    'http://[fe80::1]/a.png',
    'http://[fc00::1]/a.png',
    'http://[::ffff:127.0.0.1]/a.png',
    'http://intranet/logo.png',
    'http://printer.local/status.png',
    'http://service.internal/img.png',
    'https://user:pass@example.com/img.png',
    'file:///etc/passwd',
    'javascript:alert(1)'
  ];
  for (const u of blockedUrls) {
    assert.equal(background.validateImageUrl(u).ok, false, `Expected blocked URL: ${u}`);
  }

  assert.equal(background.validateImageUrl('https://lh3.googleusercontent.com/chart.png').ok, true);
  assert.equal(background.validateImageUrl('https://example.com/assets/chart.png').ok, true);

  // Google cookie hosts narrowed to image/Gemini hosts only
  assert.equal(background.isGoogleImageHost('lh3.googleusercontent.com'), true);
  assert.equal(background.isGoogleImageHost('ssl.gstatic.com'), true);
  assert.equal(background.isGoogleImageHost('gemini.google.com'), true);
  assert.equal(background.isGoogleImageHost('mail.google.com'), false);
  assert.equal(background.isGoogleImageHost('drive.google.com'), false);
  assert.equal(background.isGoogleImageHost('docs.google.com'), false);
  assert.equal(background.isGoogleImageHost('evilgoogleusercontent.com'), false);
});

test('background sniffImageMime validates real images and rejects HTML/JSON/scripted SVG payloads', () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const jpegBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0]);
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const cleanSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');
  const scriptedSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const htmlPayload = new TextEncoder().encode('<!DOCTYPE html><html><body>secret token</body></html>');
  const jsonPayload = new TextEncoder().encode('{"secret":"value"}');

  assert.equal(background.sniffImageMime(pngBytes, 'application/octet-stream'), 'image/png');
  assert.equal(background.sniffImageMime(jpegBytes, ''), 'image/jpeg');
  assert.equal(background.sniffImageMime(gifBytes, ''), 'image/gif');
  assert.equal(background.sniffImageMime(webpBytes, ''), 'image/webp');
  assert.equal(background.sniffImageMime(cleanSvg, 'image/svg+xml'), 'image/svg+xml');

  assert.equal(background.sniffImageMime(scriptedSvg, 'image/svg+xml'), null);
  assert.equal(background.sniffImageMime(htmlPayload, 'text/html'), null);
  assert.equal(background.sniffImageMime(jsonPayload, 'application/json'), null);
});

test('sanitizeDownloadFilename and slugifyFilename prevent path traversal, dotfiles, and reserved names', () => {
  assert.equal(background.sanitizeDownloadFilename('../../etc/passwd'), 'passwd.md');
  assert.equal(background.sanitizeDownloadFilename('C:\\Windows\\System32\\payload.exe'), 'payload.exe.md');
  assert.equal(background.sanitizeDownloadFilename('.bashrc'), 'bashrc.md');
  assert.equal(background.sanitizeDownloadFilename('CON'), 'Gemini CON.md');
  assert.equal(background.sanitizeDownloadFilename('..'), 'Gemini Deep Research ' + new Date().toISOString().slice(0, 10) + '.md');
  assert.equal(shared.slugifyFilename('...hidden-report...'), 'hidden-report.md');
  assert.equal(shared.slugifyFilename('NUL'), 'Gemini NUL.md');
});

test('converter and frameCapture strip vbscript/data links and unsafe embedded tags', () => {
  const linkDoc = parseHTML(
    '<p><a href="vbscript:msgbox(1)">vb link</a> and <a href="data:text/html,<script>alert(1)</script>">data link</a> and <a href="https://example.com">safe</a></p>'
  );
  const md = converter.htmlNodeToMarkdown(linkDoc.body.firstElementChild);
  assert.equal(md, 'vb link and data link and [safe](https://example.com)\n');

  const iframeDoc = parseHTML(
    '<div><object data="evil.swf"></object><embed src="evil.swf"><a href="javascript:alert(1)">click</a><p>Visible chart label</p></div>'
  );
  const fo = frameCapture.buildForeignObjectSvg(iframeDoc, { width: 400, height: 200, background: '#ffffff' });
  assert.ok(!fo.svgString.includes('<object'));
  assert.ok(!fo.svgString.includes('<embed'));
  assert.ok(!fo.svgString.includes('javascript:alert'));
  assert.ok(fo.svgString.includes('Visible chart label'));
});

// ---------------------------------------------------------------------------
// 9. Image exclusion, report readiness, multi-item selection, & original SVG
// ---------------------------------------------------------------------------

test('sanitizeSettings supports imageMode exclude and item selection flags with all-false guard', () => {
  const excluded = shared.sanitizeSettings({
    settingsVersion: 2,
    imageMode: 'exclude',
    includePrompt: true,
    includeResearchPlan: true,
    includeReport: false
  });
  assert.equal(excluded.imageMode, 'exclude');
  assert.equal(excluded.includePrompt, true);
  assert.equal(excluded.includeResearchPlan, true);
  assert.equal(excluded.includeReport, false);

  // All three item flags false falls back to includeReport: true
  const allFalse = shared.sanitizeSettings({
    settingsVersion: 2,
    includePrompt: false,
    includeResearchPlan: false,
    includeReport: false
  });
  assert.equal(allFalse.includeReport, true);
  assert.equal(allFalse.includePrompt, false);
  assert.equal(allFalse.includeResearchPlan, false);
});

test('imageMode exclude strips all media, media-only figures, and image-only links while keeping prose and non-media figures', () => {
  const doc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar><span class="title-text">Clean Text Report</span></toolbar>
      <div class="container">
        <div class="structured-content-container">
          <h2>Overview</h2>
          <p>Key findings are summarized below with <a href="https://example.com/study">full reference</a>.</p>
          <button class="image-button"><img src="https://cdn.example.com/btn-img.png" alt="Button Chart"><span>Expand</span></button>
          <figure>
            <picture><img src="https://cdn.example.com/fig.png" alt="Trend"></picture>
            <figcaption>Figure 1: Orphaned caption should not appear</figcaption>
          </figure>
          <figure>
            <pre><code class="language-js">const x = 1;</code></pre>
            <figcaption>Listing 1: Code figure stays</figcaption>
          </figure>
          <canvas width="500" height="300"></canvas>
          <svg width="400" height="200" viewBox="0 0 400 200"><rect width="400" height="200" /></svg>
          <div class="media-card" role="img" style="background-image: url('https://cdn.example.com/bg.png')"></div>
          <a href="https://example.com/chart-link"><img src="https://cdn.example.com/thumb.png" alt="Thumb"></a>
          <web-preview><iframe src="https://abc.scf.usercontent.goog/gemini-code-immersive/shim.html" style="height: 500px;"></iframe></web-preview>
        </div>
        <generated-image><single-image></single-image></generated-image>
      </div>
    </deep-research-immersive-panel>
  `);
  const canvas = doc.querySelector('canvas');
  canvas.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo=';
  const singleImage = doc.querySelector('single-image');
  const shadow = singleImage.attachShadow({ mode: 'open' });
  const sImg = doc.createElement('img');
  sImg.setAttribute('src', 'https://lh3.googleusercontent.com/shadow.png');
  sImg.setAttribute('alt', 'Shadow Visual');
  shadow.appendChild(sImg);

  const res = extractor.extractReport(doc, { imageMode: 'exclude', includeSources: false });
  assert.equal(res.ok, true);
  assert.equal(res.imagesCount, 0);
  assert.equal(res.imageAssets.length, 0);
  assert.equal(res.stats.images, 0);
  assert.ok(!res.markdown.includes('!['), 'Must not emit any markdown image tokens');
  assert.ok(!res.markdown.includes('[image1]:'), 'Must not emit image reference definitions');
  assert.ok(!res.markdown.includes('Orphaned caption'), 'Must skip media-only figure caption');
  assert.ok(!res.markdown.includes('https://example.com/chart-link'), 'Must skip image-only anchor fallback');
  assert.ok(res.markdown.includes('[full reference](https://example.com/study)'), 'Must keep normal links');
  assert.ok(res.markdown.includes('const x = 1;'), 'Must keep non-media figure code');
  assert.ok(res.markdown.includes('*Listing 1: Code figure stays*'), 'Must keep non-media figure caption');
});

test('assessPanelReadiness and detectCandidates withhold readiness while researching, loading, disabled, or streaming', () => {
  // 1. Progress bar / spinner / aria-busy -> not ready, generating
  const loadingDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar><span class="title-text">Battery Research</span></toolbar>
      <div class="structured-content-container">
        <mat-progress-bar role="progressbar"></mat-progress-bar>
        <p>Researching 18 websites and analyzing results...</p>
      </div>
    </deep-research-immersive-panel>
  `);
  const loadingCands = extractor.detectCandidates(loadingDoc);
  assert.equal(loadingCands.length, 1);
  assert.equal(loadingCands[0].isReady, false);
  assert.equal(loadingCands[0].isGenerating, true);

  // 2. Disabled export button -> not ready
  const disabledExportDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar>
        <span class="title-text">Battery Research</span>
        <div class="action-buttons"><button aria-label="Share & export" aria-disabled="true">Share &amp; export</button></div>
      </toolbar>
      <div class="structured-content-container"><p>Streaming first paragraph of report...</p></div>
    </deep-research-immersive-panel>
  `);
  const disabledCands = extractor.detectCandidates(disabledExportDoc);
  assert.equal(disabledCands[0].isReady, false);
  assert.equal(disabledCands[0].isGenerating, true);

  // 3. Pre-report confirmation widget / Start research inside panel -> not ready
  const prePlanDoc = parseHTML(`
    <deep-research-immersive-panel>
      <deep-research-confirmation-widget>
        <p>Step 1: Search papers. Step 2: Compare benchmarks.</p>
        <button>Edit plan</button>
        <button>Start research</button>
      </deep-research-confirmation-widget>
    </deep-research-immersive-panel>
  `);
  const prePlanCands = extractor.detectCandidates(prePlanDoc);
  assert.equal(prePlanCands[0].isReady, false);

  // 4. Page-level Stop button when panel has no enabled export button -> not ready
  const streamingDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar><span class="title-text">Streaming Report</span></toolbar>
      <div class="structured-content-container"><p>First streaming paragraph...</p></div>
    </deep-research-immersive-panel>
    <div class="input-area"><button aria-label="Stop response">Stop</button></div>
  `);
  const streamingCands = extractor.detectCandidates(streamingDoc);
  assert.equal(streamingCands[0].isReady, false);
  assert.equal(streamingCands[0].isGenerating, true);

  // 5. Page-level Stop button WITH enabled export button (follow-up chat streaming while report is already finished) -> ready
  const followUpDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar>
        <span class="title-text">Finished Report</span>
        <div class="action-buttons"><button aria-label="Share & export">Share &amp; export</button></div>
      </toolbar>
      <div class="structured-content-container"><h2>Summary</h2><p>Complete report body.</p></div>
    </deep-research-immersive-panel>
    <div class="input-area"><button aria-label="Stop response">Stop</button></div>
  `);
  const followUpCands = extractor.detectCandidates(followUpDoc);
  assert.equal(followUpCands[0].isReady, true);
  assert.equal(followUpCands[0].isGenerating, false);

  // 6. Thoughts-only panel (0 clean report words) -> not ready
  const thoughtsOnlyDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar><span class="title-text">Deep Research</span></toolbar>
      <div class="container"><model-thoughts><p>Searching sources...</p></model-thoughts></div>
    </deep-research-immersive-panel>
  `);
  const thoughtsCands = extractor.detectCandidates(thoughtsOnlyDoc);
  assert.equal(thoughtsCands.length, 1);
  assert.equal(thoughtsCands[0].isReady, false);
  assert.equal(thoughtsCands[0].isGenerating, true);

  // 7. Localized non-English completed panel -> ready
  const localizedDoc = parseHTML(`
    <deep-research-immersive-panel>
      <toolbar>
        <span class="title-text">Итоговый отчёт</span>
        <div class="action-buttons"><button aria-label="Поделиться и экспортировать"><mat-icon>share</mat-icon></button></div>
      </toolbar>
      <div class="structured-content-container"><h2>Выводы</h2><p>Подробный анализ завершён.</p></div>
    </deep-research-immersive-panel>
  `);
  const localizedCands = extractor.detectCandidates(localizedDoc);
  assert.equal(localizedCands[0].isReady, true);
  assert.equal(localizedCands[0].isGenerating, false);
});

test('detectExportItems and extractReport support Prompt, Research Plan, and Report individually and combined', () => {
  const html = `
    <html><head><title>Quantum Networking - Google Gemini</title></head><body>
      <div id="chat-history">
        <user-query>
          <span class="cdk-visually-hidden">You said</span>
          <user-query-content>
            <div class="query-text">
              <p class="query-text-line">Compare quantum repeater architectures for long-distance entanglement in 2026.</p>
            </div>
          </user-query-content>
          <button aria-label="Edit prompt">Edit</button>
        </user-query>
        <model-response>
          <deep-research-confirmation-widget>
            <h2>Research Plan</h2>
            <ol>
              <li>Survey memory-based and all-photonic quantum repeaters</li>
              <li>Compare fidelity and entanglement distribution rates</li>
            </ol>
            <div class="confirmation-buttons"><button>Edit plan</button><button>Start research</button></div>
          </deep-research-confirmation-widget>
        </model-response>
      </div>
      <deep-research-immersive-panel>
        <toolbar class="extended-response-toolbar">
          <span class="title-text">Quantum Repeater Architectures 2026</span>
          <div class="action-buttons"><button aria-label="Share & export">Share &amp; export</button></div>
        </toolbar>
        <div class="container">
          <div class="structured-content-container">
            <h1>Quantum Repeater Architectures 2026</h1>
            <h2>Executive Summary</h2>
            <p>Second-generation error-corrected repeaters reduce photon loss<source-footnote><button data-turn-source-index="0">1</button></source-footnote>.</p>
          </div>
          <deep-research-source-lists>
            <browse-web-item><a href="https://arxiv.org/abs/2601.12345">Quantum Repeater Review 2026</a></browse-web-item>
          </deep-research-source-lists>
        </div>
      </deep-research-immersive-panel>
    </body></html>
  `;
  const doc = parseHTML(html);

  const detected = extractor.detectExportItems(doc);
  assert.ok(detected.byKind.report);
  assert.ok(detected.byKind['research-plan']);
  assert.ok(detected.byKind.prompt);

  // 1. Prompt only
  const promptOnly = extractor.extractReport(doc, {
    includePrompt: true,
    includeResearchPlan: false,
    includeReport: false
  });
  assert.equal(promptOnly.ok, true);
  assert.deepEqual(promptOnly.includedItems, ['prompt']);
  assert.equal(promptOnly.markdown.trim(), 'Compare quantum repeater architectures for long-distance entanglement in 2026.');
  assert.ok(!promptOnly.markdown.includes('You said'));
  assert.ok(!promptOnly.markdown.includes('Edit'));

  // 2. Research plan only
  const planOnly = extractor.extractReport(doc, {
    includePrompt: false,
    includeResearchPlan: true,
    includeReport: false
  });
  assert.equal(planOnly.ok, true);
  assert.deepEqual(planOnly.includedItems, ['research-plan']);
  assert.ok(planOnly.markdown.includes('Survey memory-based and all-photonic quantum repeaters'));
  assert.ok(!planOnly.markdown.includes('Start research'));
  assert.ok(!planOnly.markdown.includes('Edit plan'));

  // 3. Combined Prompt + Research Plan + Report
  const combined = extractor.extractReport(doc, {
    includePrompt: true,
    includeResearchPlan: true,
    includeReport: true,
    citationStyle: 'inline',
    includeSources: true
  });
  assert.equal(combined.ok, true);
  assert.deepEqual(combined.includedItems, ['prompt', 'research-plan', 'report']);
  assert.ok(combined.markdown.startsWith('# Quantum Repeater Architectures 2026\n\n## Prompt\n\nCompare quantum repeater architectures'));
  assert.ok(combined.markdown.includes('\n\n---\n\n## Research Plan\n\n1. Survey memory-based'));
  // Should not duplicate ## Research Plan or # Quantum Repeater Architectures 2026
  assert.equal((combined.markdown.match(/## Research Plan/g) || []).length, 1);
  assert.equal((combined.markdown.match(/# Quantum Repeater Architectures 2026/g) || []).length, 1);
  assert.ok(combined.markdown.includes('\n\n---\n\n## Report\n\n## Executive Summary'));
  assert.ok(combined.markdown.includes('## Sources\n\n1. [Quantum Repeater Review 2026](https://arxiv.org/abs/2601.12345)'));

  // 4. Pre-report stage (only Prompt + Research Plan exist)
  const preDoc = parseHTML(`
    <div id="chat-history">
      <user-query><div class="query-text"><p>Analyze solid-state battery supply chains.</p></div></user-query>
      <model-response>
        <deep-research-confirmation-widget>
          <ol><li>Map lithium refining capacity</li><li>Assess cathode bottlenecks</li></ol>
          <button>Start research</button>
        </deep-research-confirmation-widget>
      </model-response>
    </div>
  `);
  const preDetected = extractor.detectExportItems(preDoc);
  assert.ok(preDetected.byKind.prompt);
  assert.ok(preDetected.byKind['research-plan']);
  assert.equal(preDetected.byKind.report, undefined);

  const preCombined = extractor.extractReport(preDoc, {
    includePrompt: true,
    includeResearchPlan: true,
    includeReport: false
  });
  assert.equal(preCombined.ok, true);
  assert.deepEqual(preCombined.includedItems, ['prompt', 'research-plan']);
  assert.ok(preCombined.markdown.includes('## Prompt\n\nAnalyze solid-state battery supply chains.'));
  assert.ok(preCombined.markdown.includes('## Research Plan\n\n1. Map lithium refining capacity'));
});

test('original SVG preservation: converter sanitizes inline SVGs & normalizes svg data URIs; frameCapture returns base64 SVG directly', async () => {
  // 1. Converter in-page <svg> sanitization and base64 preservation + URL-encoded <img src="data:image/svg+xml,...">
  const rawInlineSvgImg = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg width="300" height="150" onclick="evil()"><script>alert(1)</script><rect width="300" height="150" fill="#1a73e8"/></svg>'
  );
  const convDoc = parseHTML(
    '<div>' +
    '  <svg class="chart" width="400" height="240" viewBox="0 0 400 240" onclick="xss()" aria-label="Vector Chart">' +
    '    <script>alert(1)</script>' +
    '    <rect x="0" y="0" width="400" height="240" fill="#fff" onload="bad()"/>' +
    '    <circle cx="200" cy="120" r="60" fill="#1a73e8"/>' +
    '  </svg>' +
    '  <img src="' + rawInlineSvgImg + '" width="300" height="150" alt="Inline SVG Img">' +
    '</div>'
  );
  const md = converter.htmlNodeToMarkdown(convDoc.body.firstElementChild, { imageMode: 'url' });
  const matches = Array.from(md.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g));
  assert.equal(matches.length, 2, 'Both SVG elements should emit base64 SVG data URIs');
  for (const m of matches) {
    const decoded = Buffer.from(m[1], 'base64').toString('utf8');
    assert.ok(decoded.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(!decoded.includes('<script'));
    assert.ok(!decoded.includes('onclick='));
    assert.ok(!decoded.includes('onload='));
  }

  // 2. frameCapture buildStandaloneSvg returns valid svgBase64DataUrl & injects background rect when needed
  const svgDoc = parseHTML('<svg viewBox="0 0 500 300"><circle cx="250" cy="150" r="80" fill="#16a34a"/></svg>');
  const svgEl = svgDoc.querySelector('svg');
  assert.equal(frameCapture.hasSvgVisualContent(svgEl), true);
  assert.equal(frameCapture.detectVisualStrategy(svgDoc, 1000, 800).strategy, 'svg');

  const built = frameCapture.buildStandaloneSvg(svgEl, {
    doc: svgDoc,
    width: 500,
    height: 300,
    background: '#ffffff'
  });
  assert.ok(built.svgBase64DataUrl.startsWith('data:image/svg+xml;base64,'));
  const decodedStandalone = Buffer.from(built.svgBase64DataUrl.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
  assert.ok(decodedStandalone.includes('data-gdr-bg="1"'));
  assert.ok(decodedStandalone.includes('fill="#ffffff"'));
  assert.ok(decodedStandalone.includes('<circle'));

  // Empty SVG rejected by hasSvgVisualContent
  const emptySvgDoc = parseHTML('<svg viewBox="0 0 500 300"><defs></defs></svg>');
  assert.equal(frameCapture.hasSvgVisualContent(emptySvgDoc.querySelector('svg')), false);

  // 3. captureFrameIfMatched preserves original SVG as data:image/svg+xml;base64,... without PNG rasterization
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  try {
    globalThis.window = {
      top: {},
      location: { href: 'https://chart001.scf.usercontent.goog/gemini-code-immersive/shim.html' },
      innerWidth: 500,
      innerHeight: 300
    };
    globalThis.document = svgDoc;

    const captured = await frameCapture.captureFrameIfMatched([
      {
        id: 'image1',
        src: 'https://chart001.scf.usercontent.goog/gemini-code-immersive/shim.html',
        width: 500,
        height: 300,
        backgroundColor: '#ffffff'
      }
    ]);
    assert.ok(captured);
    assert.equal(captured.ok, true);
    assert.equal(captured.strategy, 'svg');
    assert.ok(captured.dataUrl.startsWith('data:image/svg+xml;base64,'), 'Iframe SVG must stay original SVG base64');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test('detectExportItems marks outer Research Plan inline turn with isResearchPlan: true and aligns report wordCount', () => {
  const doc = parseHTML(`
    <html><head><title>GameSir Analysis - Google Gemini</title></head><body>
      <div id="chat-history">
        <user-query><div class="query-text"><p>Analyze GameSir Connect with Apex Legends on PC.</p></div></user-query>
        <model-response>
          <message-content>
            <p>I've put together a research plan. If you need to edit it, let me know.</p>
            <deep-research-confirmation-widget>
              <ol>
                <li>Investigate firmware settings and deadzones</li>
                <li>Review ALGS hardware rules and EA Javelin updates</li>
              </ol>
              <button>Start research</button>
            </deep-research-confirmation-widget>
          </message-content>
        </model-response>
      </div>
      <deep-research-immersive-panel>
        <toolbar><span class="title-text">GameSir Connect Apex PC Analysis</span></toolbar>
        <div class="container">
          <div class="structured-content-container">
            <h2>Summary</h2>
            <p>Firmware tuning shapes stick output before Windows reads XInput packets<source-footnote><button data-turn-source-index="0">1</button></source-footnote>.</p>
          </div>
          <deep-research-source-lists>
            <browse-web-item><a href="https://example.com/gamepadla">Gamepadla Independent Latency Benchmark Report</a></browse-web-item>
          </deep-research-source-lists>
        </div>
      </deep-research-immersive-panel>
    </body></html>
  `);

  const res = extractor.extractReport(doc, { includeSources: true });
  assert.equal(res.ok, true);
  assert.equal(res.candidates.length, 2);
  assert.equal(res.candidates[0].kind, 'deep-research-panel');
  assert.equal(res.candidates[0].isResearchPlan, false);
  assert.equal(res.candidates[1].kind, 'inline-response');
  assert.equal(res.candidates[1].isResearchPlan, true, 'Outer research plan turn must be flagged isResearchPlan so Target deduplicates it');

  const reportItem = res.availableItems.find((it) => it.kind === 'report');
  assert.ok(reportItem);
  assert.equal(reportItem.wordCount, res.stats.words, 'Report chip wordCount should match extracted stats.words');
});

test('frameCapture buildForeignObjectSvg avoids freezing width/height/grid-template-rows on text elements while preserving empty box sizes & authored inline styles', () => {
  const doc = parseHTML(
    '<div class="grid">' +
    '  <button class="pill">All Events (10)</button>' +
    '  <span class="swatch"></span>' +
    '  <div class="bar" style="width: 72%">61.44 steps</div>' +
    '</div>'
  );

  const mockComputed = new Map();
  mockComputed.set(doc.querySelector('.grid'), {
    display: 'grid',
    'grid-template-columns': '200px 200px',
    'grid-template-rows': '40px',
    width: '400px',
    height: '40px'
  });
  mockComputed.set(doc.querySelector('.pill'), {
    display: 'inline-flex',
    color: 'rgb(255, 255, 255)',
    width: '108px',
    height: '30px',
    position: 'static',
    top: 'auto'
  });
  mockComputed.set(doc.querySelector('.swatch'), {
    display: 'inline-block',
    'background-color': 'rgb(22, 163, 74)',
    width: '12px',
    height: '12px'
  });
  mockComputed.set(doc.querySelector('.bar'), {
    display: 'flex',
    'background-color': 'rgb(37, 99, 235)',
    width: '320px',
    height: '24px'
  });

  doc.defaultView.getComputedStyle = (el) => {
    const map = mockComputed.get(el) || {};
    return {
      display: map.display || '',
      visibility: '',
      backgroundColor: map['background-color'] || '',
      getPropertyValue: (prop) => map[prop] || ''
    };
  };

  const built = frameCapture.buildForeignObjectSvg(doc, {
    width: 600,
    height: 300,
    background: '#111111'
  });
  assert.ok(built);

  // Extract individual element tags from serialized SVG
  const pillTag = built.svgString.match(/<button[^>]*class="pill"[^>]*>/)?.[0] || '';
  const gridTag = built.svgString.match(/<div[^>]*class="grid"[^>]*>/)?.[0] || '';
  const swatchTag = built.svgString.match(/<span[^>]*class="swatch"[^>]*>/)?.[0] || '';
  const barTag = built.svgString.match(/<div[^>]*class="bar"[^>]*>/)?.[0] || '';

  assert.ok(pillTag && !/(?:^|[;"])width:/i.test(pillTag) && !/(?:^|[;"])height:/i.test(pillTag), 'Text pill must not freeze computed width/height: ' + pillTag);
  assert.ok(gridTag && !gridTag.includes('grid-template-rows:'), 'Grid must not freeze grid-template-rows: ' + gridTag);
  assert.ok(gridTag.includes('grid-template-columns:200px 200px'), 'Grid columns should be preserved');
  assert.ok(swatchTag.includes('width:12px') && swatchTag.includes('height:12px'), 'Empty visual swatch must keep computed width/height: ' + swatchTag);
  assert.ok(barTag.includes('width: 72%') && !barTag.includes('width:320px'), 'Authored inline width on text bar must be preserved without frozen pixel override: ' + barTag);
});

test('live Gemini Research Plan widget with hide-from-message-actions extracts cleanly standalone and combined while normal exports still skip hide-from-message-actions', () => {
  const html = `
    <html><head><title>Google Gemini</title></head><body>
      <div id="chat-history">
        <user-query>
          <div class="query-text"><p>Analyze GameSir Connect with Apex Legends on PC.</p></div>
        </user-query>
        <model-response>
          <deep-research-confirmation-widget class="lm-enabled ng-star-inserted">
            <div hide-from-message-actions="" class="container lm-enabled hide-from-message-actions ng-star-inserted">
              <div aria-level="3" role="heading" data-test-id="title" class="gds-body-l"> GameSir Connect Apex PC Analysis </div>
              <div data-test-id="research-steps" class="research-steps ng-star-inserted">
                <div class="research-step ng-star-inserted">
                  <div class="research-step-title gds-body-m">
                    <gem-icon fonticonname="select_window_2" size="large" aria-label="The plan has 3 steps, 1st step">
                      <mat-icon role="img" aria-hidden="true">select_window_2</mat-icon>
                    </gem-icon>
                    <div>Research Websites</div>
                  </div>
                  <div class="research-step-description-wrapper gds-body-s">
                    <div class="research-step-description ng-star-inserted">
                      <span>(1) Reconstruct the 2026 PC controller software controversy timeline:
   (a) Document the December 2026 controversy sparked by Eric "Snip3down" Wrona.
   (b) Trace the mid-2026 GameSir G7 Pro RC Filter controversy on PC.
(2) Establish PC-only hardware, firmware, and software baselines for GameSir Connect:
   (a) Verify official specifications and firmware update history.</span>
                    </div>
                  </div>
                </div>
                <div class="research-step ng-star-inserted">
                  <div class="research-step-title gds-body-m">
                    <gem-icon fonticonname="analytics"><mat-icon aria-hidden="true">analytics</mat-icon></gem-icon>
                    <div>Analyze Results</div>
                  </div>
                </div>
                <div class="research-step ng-star-inserted">
                  <div class="research-step-title gds-body-m">
                    <gem-icon fonticonname="description"><mat-icon aria-hidden="true">description</mat-icon></gem-icon>
                    <div>Create Report</div>
                  </div>
                  <div class="research-step-description"><span>Ready in a few mins</span></div>
                </div>
              </div>
              <div class="footer"><span>Ready in a few mins</span><div class="confirmation-buttons"><button>Edit plan</button><button>Start research</button></div></div>
            </div>
          </deep-research-confirmation-widget>
        </model-response>
      </div>
      <deep-research-immersive-panel>
        <toolbar class="extended-response-toolbar">
          <span class="title-text">GameSir Connect Apex PC Analysis</span>
          <div class="action-buttons"><button aria-label="Share & export">Share &amp; export</button></div>
        </toolbar>
        <div class="container">
          <div class="structured-content-container">
            <h1>GameSir Connect Apex PC Analysis</h1>
            <h2>Executive Summary</h2>
            <p>Firmware tuning shapes stick output before Windows reads XInput packets.</p>
          </div>
        </div>
      </deep-research-immersive-panel>
    </body></html>
  `;
  const doc = parseHTML(html);

  // 1. Standalone Research Plan export
  const planOnly = extractor.extractReport(doc, {
    includePrompt: false,
    includeResearchPlan: true,
    includeReport: false
  });
  assert.equal(planOnly.ok, true);
  assert.deepEqual(planOnly.includedItems, ['research-plan']);
  assert.equal(planOnly.filename, 'GameSir Connect Apex PC Analysis - Research Plan.md');
  assert.ok(planOnly.markdown.startsWith('# GameSir Connect Apex PC Analysis\n\n### Research Websites\n\n'));
  assert.ok(planOnly.markdown.includes('- (1) Reconstruct the 2026 PC controller software controversy timeline:'));
  assert.ok(planOnly.markdown.includes('  - (a) Document the December 2026 controversy sparked by Eric "Snip3down" Wrona.'));
  assert.ok(planOnly.markdown.includes('  - (b) Trace the mid-2026 GameSir G7 Pro RC Filter controversy on PC.'));
  assert.ok(planOnly.markdown.includes('- (2) Establish PC-only hardware, firmware, and software baselines for GameSir Connect:'));
  assert.ok(planOnly.markdown.includes('  - (a) Verify official specifications and firmware update history.'));
  assert.ok(!planOnly.markdown.includes('Analyze Results'), 'Empty boilerplate step should be omitted');
  assert.ok(!planOnly.markdown.includes('Create Report'), 'ETA-only boilerplate step should be omitted');
  assert.ok(!planOnly.markdown.includes('Ready in a few mins'), 'Widget footer ETA text should be omitted');
  assert.ok(!planOnly.markdown.includes('select_window_2'));
  assert.ok(!planOnly.markdown.includes('Start research'));

  // 2. Combined Prompt + Research Plan + Report export
  const combined = extractor.extractReport(doc, {
    includePrompt: true,
    includeResearchPlan: true,
    includeReport: true
  });
  assert.equal(combined.ok, true);
  assert.deepEqual(combined.includedItems, ['prompt', 'research-plan', 'report']);
  assert.ok(combined.markdown.startsWith('# GameSir Connect Apex PC Analysis\n\n## Prompt\n\nAnalyze GameSir Connect with Apex Legends on PC.'));
  assert.ok(combined.markdown.includes('\n\n---\n\n## Research Plan\n\n### Research Websites\n\n- (1) Reconstruct'));
  assert.ok(!combined.markdown.includes('Analyze Results'));
  assert.ok(!combined.markdown.includes('Create Report'));
  assert.ok(!combined.markdown.includes('Ready in a few mins'));
  assert.ok(combined.markdown.includes('\n\n---\n\n## Report\n\n## Executive Summary'));
  assert.equal((combined.markdown.match(/GameSir Connect Apex PC Analysis/g) || []).length, 1, 'Title should only appear once at top H1');

  // 3. A second step WITH a real description is preserved
  const multiStepDoc = parseHTML(`
    <deep-research-confirmation-widget>
      <div class="container hide-from-message-actions">
        <div data-test-id="research-steps" class="research-steps">
          <div class="research-step">
            <div class="research-step-title"><div>Research Websites</div></div>
            <div class="research-step-description"><span>(1) Gather primary benchmark data.</span></div>
          </div>
          <div class="research-step">
            <div class="research-step-title"><div>Analyze Results</div></div>
            <div class="research-step-description"><span>Cross-check latency percentiles and firmware changelogs.</span></div>
          </div>
        </div>
      </div>
    </deep-research-confirmation-widget>
  `);
  const multiStepRes = extractor.extractReport(multiStepDoc, {
    includePrompt: false,
    includeResearchPlan: true,
    includeReport: false
  });
  assert.equal(multiStepRes.ok, true);
  assert.ok(multiStepRes.markdown.includes('### Research Websites'));
  assert.ok(multiStepRes.markdown.includes('### Analyze Results\n\nCross-check latency percentiles and firmware changelogs.'));

  // 4. Default htmlNodeToMarkdown still skips .hide-from-message-actions blocks
  const normalDoc = parseHTML('<div><p>Visible answer.</p><div class="hide-from-message-actions"><p>Hidden widget chrome</p></div></div>');
  const normalMd = converter.htmlNodeToMarkdown(normalDoc.body.firstElementChild);
  assert.equal(normalMd, 'Visible answer.\n');
});

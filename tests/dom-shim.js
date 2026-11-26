'use strict';

var ELEMENT_NODE = 1;
var TEXT_NODE = 3;
var DOCUMENT_NODE = 9;
var DOCUMENT_FRAGMENT_NODE = 11;

var VOID_TAGS = new Set([
  'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT',
  'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR'
]);

var NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ndash: '–',
  mdash: '—'
};

function decodeEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (full, entity) {
    if (entity[0] === '#') {
      var code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (!isNaN(code)) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity)
      ? NAMED_ENTITIES[entity]
      : full;
  });
}

function parseStyleString(styleStr) {
  var map = {};
  var decls = String(styleStr || '').split(';');
  for (var i = 0; i < decls.length; i++) {
    var part = decls[i].trim();
    if (!part) continue;
    var colon = part.indexOf(':');
    if (colon === -1) continue;
    var key = part.slice(0, colon).trim().toLowerCase();
    var val = part.slice(colon + 1).trim();
    var camel = key.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
    map[camel] = val;
    map[key] = val;
  }
  return map;
}

class ShimNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument || null;
    this.parentNode = null;
    this.childNodes = [];
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === ELEMENT_NODE ? this.parentNode : null;
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get children() {
    return this.childNodes.filter(function (c) { return c.nodeType === ELEMENT_NODE; });
  }

  get firstElementChild() {
    for (var i = 0; i < this.childNodes.length; i++) {
      if (this.childNodes[i].nodeType === ELEMENT_NODE) return this.childNodes[i];
    }
    return null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    var idx = this.parentNode.childNodes.indexOf(this);
    return idx !== -1 ? (this.parentNode.childNodes[idx + 1] || null) : null;
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    var siblings = this.parentNode.childNodes;
    var idx = siblings.indexOf(this);
    if (idx === -1) return null;
    for (var i = idx + 1; i < siblings.length; i++) {
      if (siblings[i].nodeType === ELEMENT_NODE) return siblings[i];
    }
    return null;
  }

  get previousElementSibling() {
    if (!this.parentNode) return null;
    var siblings = this.parentNode.childNodes;
    var idx = siblings.indexOf(this);
    if (idx === -1) return null;
    for (var i = idx - 1; i >= 0; i--) {
      if (siblings[i].nodeType === ELEMENT_NODE) return siblings[i];
    }
    return null;
  }

  appendChild(child) {
    if (!child) return child;
    if (child.nodeType === DOCUMENT_FRAGMENT_NODE) {
      var kids = child.childNodes.slice();
      for (var i = 0; i < kids.length; i++) {
        this.appendChild(kids[i]);
      }
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument || (this.nodeType === DOCUMENT_NODE ? this : null);
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    var idx = this.childNodes.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    newNode.parentNode = this;
    newNode.ownerDocument = this.ownerDocument || (this.nodeType === DOCUMENT_NODE ? this : null);
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild(child) {
    var idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other) {
    var cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class ShimText extends ShimNode {
  constructor(text, ownerDocument) {
    super(TEXT_NODE, ownerDocument);
    this.nodeName = '#text';
    this.textContent = String(text || '');
  }

  cloneNode() {
    return new ShimText(this.textContent, this.ownerDocument);
  }
}

class ShimElement extends ShimNode {
  constructor(tagName, ownerDocument) {
    super(ELEMENT_NODE, ownerDocument);
    this.tagName = String(tagName || '').toUpperCase();
    this.nodeName = this.tagName;
    this._attrs = new Map();
    this._style = null;
  }

  setAttribute(name, value) {
    var key = String(name).toLowerCase();
    this._attrs.set(key, String(value == null ? '' : value));
    if (key === 'style') {
      this._style = parseStyleString(value);
    }
  }

  getAttribute(name) {
    var key = String(name).toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }

  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }

  removeAttribute(name) {
    var key = String(name).toLowerCase();
    this._attrs.delete(key);
    if (key === 'style') this._style = null;
  }

  get attributes() {
    var out = [];
    this._attrs.forEach(function (val, key) {
      out.push({ name: key, value: val });
    });
    return out;
  }

  get id() {
    return this.getAttribute('id') || '';
  }

  set id(v) {
    this.setAttribute('id', v);
  }

  get className() {
    return this.getAttribute('class') || '';
  }

  set className(v) {
    this.setAttribute('class', v);
  }

  get classList() {
    var self = this;
    function list() {
      return self.className.trim() ? self.className.trim().split(/\s+/) : [];
    }
    return {
      contains: function (cls) { return list().indexOf(cls) !== -1; },
      add: function (cls) {
        var arr = list();
        if (arr.indexOf(cls) === -1) {
          arr.push(cls);
          self.className = arr.join(' ');
        }
      },
      remove: function (cls) {
        self.className = list().filter(function (c) { return c !== cls; }).join(' ');
      },
      toggle: function (cls, force) {
        var has = list().indexOf(cls) !== -1;
        var shouldAdd = force !== undefined ? !!force : !has;
        if (shouldAdd && !has) this.add(cls);
        else if (!shouldAdd && has) this.remove(cls);
        return shouldAdd;
      }
    };
  }

  get hidden() {
    return this.hasAttribute('hidden');
  }

  set hidden(v) {
    if (v) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }

  get checked() {
    return this.hasAttribute('checked');
  }

  set checked(v) {
    if (v) this.setAttribute('checked', '');
    else this.removeAttribute('checked');
  }

  get style() {
    if (!this._style) {
      this._style = parseStyleString(this.getAttribute('style') || '');
    }
    return this._style;
  }

  get textContent() {
    var out = '';
    for (var i = 0; i < this.childNodes.length; i++) {
      var c = this.childNodes[i];
      if (c.nodeType === TEXT_NODE || c.nodeType === ELEMENT_NODE) {
        out += c.textContent;
      }
    }
    return out;
  }

  set textContent(v) {
    this.childNodes = [];
    if (v != null && v !== '') {
      this.appendChild(new ShimText(String(v), this.ownerDocument));
    }
  }

  get innerText() {
    return this.textContent;
  }

  get outerHTML() {
    var attrs = '';
    this._attrs.forEach(function (val, key) {
      var escaped = String(val)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      attrs += ' ' + key + '="' + escaped + '"';
    });
    var tag = this.tagName.toLowerCase();
    if (VOID_TAGS.has(this.tagName)) {
      return '<' + tag + attrs + '>';
    }
    var inner = '';
    for (var i = 0; i < this.childNodes.length; i++) {
      var c = this.childNodes[i];
      if (c.nodeType === TEXT_NODE) {
        inner += String(c.textContent || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      } else if (c.nodeType === ELEMENT_NODE) {
        inner += c.outerHTML;
      }
    }
    return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
  }

  attachShadow() {
    if (!this.shadowRoot) {
      this.shadowRoot = new ShimDocumentFragment(this.ownerDocument);
      this.shadowRoot.host = this;
      this.shadowRoot.querySelector = (sel) => queryFirst(this.shadowRoot, sel);
      this.shadowRoot.querySelectorAll = (sel) => queryAll(this.shadowRoot, sel);
    }
    return this.shadowRoot;
  }

  cloneNode(deep) {
    var copy = new ShimElement(this.tagName, this.ownerDocument);
    this._attrs.forEach(function (val, key) {
      copy.setAttribute(key, val);
    });
    if (deep) {
      for (var i = 0; i < this.childNodes.length; i++) {
        copy.appendChild(this.childNodes[i].cloneNode(true));
      }
    }
    return copy;
  }

  matches(selector) {
    return matchesSelectorList(this, selector);
  }

  closest(selector) {
    var cur = this;
    while (cur && cur.nodeType === ELEMENT_NODE) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector) {
    return queryFirst(this, selector);
  }

  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
}

class ShimDocumentFragment extends ShimNode {
  constructor(ownerDocument) {
    super(DOCUMENT_FRAGMENT_NODE, ownerDocument);
    this.nodeName = '#document-fragment';
  }
}

class ShimDocument extends ShimNode {
  constructor(html, options) {
    super(DOCUMENT_NODE, null);
    this.ownerDocument = this;
    var opts = options || {};
    this.location = { href: opts.url || 'https://gemini.google.com/app' };
    this.title = opts.title || 'Google Gemini';
    this._selection = opts.selection || null;
    this.defaultView = {
      getSelection: () => this._selection,
      getComputedStyle: (el) => ({
        display: (el && el.style && el.style.display) || '',
        visibility: (el && el.style && el.style.visibility) || ''
      })
    };

    if (html) {
      parseIntoRoot(html, this, this);
      // Match browser DOMParser HTML wrapping when snippet lacks <html>/<body>
      if (!this.querySelector('body')) {
        var htmlEl = this.querySelector('html') || new ShimElement('html', this);
        var bodyEl = new ShimElement('body', this);
        var kids = (htmlEl.parentNode === this ? htmlEl.childNodes : this.childNodes).slice();
        for (var i = 0; i < kids.length; i++) {
          if (kids[i] !== htmlEl && kids[i].tagName !== 'HEAD') {
            bodyEl.appendChild(kids[i]);
          }
        }
        if (htmlEl.parentNode !== this) {
          this.appendChild(htmlEl);
        }
        htmlEl.appendChild(bodyEl);
      }
    }
  }

  get documentElement() {
    for (var i = 0; i < this.childNodes.length; i++) {
      if (this.childNodes[i].nodeType === ELEMENT_NODE && this.childNodes[i].tagName === 'HTML') {
        return this.childNodes[i];
      }
    }
    return this.firstElementChild;
  }

  get body() {
    return this.querySelector('body') || this.documentElement || this.firstElementChild;
  }

  createElement(tag) {
    return new ShimElement(tag, this);
  }

  createTextNode(text) {
    return new ShimText(text, this);
  }

  createDocumentFragment() {
    return new ShimDocumentFragment(this);
  }

  querySelector(selector) {
    return queryFirst(this, selector);
  }

  querySelectorAll(selector) {
    return queryAll(this, selector);
  }
}

function splitTopLevel(input, delimiterChar) {
  var out = [];
  var cur = '';
  var bracketDepth = 0;
  var parenDepth = 0;
  var quote = '';

  for (var i = 0; i < input.length; i++) {
    var ch = input[i];
    if (quote) {
      cur += ch;
      if (ch === quote && input[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);

    if (ch === delimiterChar && bracketDepth === 0 && parenDepth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function tokenizeComplexSelector(sel) {
  var tokens = [];
  var i = 0;
  var s = sel.trim();

  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;

    if (s[i] === '>') {
      tokens.push('>');
      i++;
      continue;
    }

    var part = '';
    var bracketDepth = 0;
    var parenDepth = 0;
    var quote = '';

    while (i < s.length) {
      var ch = s[i];
      if (quote) {
        part += ch;
        if (ch === quote && s[i - 1] !== '\\') quote = '';
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        part += ch;
        i++;
        continue;
      }
      if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);

      if (bracketDepth === 0 && parenDepth === 0 && (/\s/.test(ch) || ch === '>')) {
        break;
      }
      part += ch;
      i++;
    }
    if (part) tokens.push(part);
  }
  return tokens;
}

function matchesCompound(el, compound, scopeRoot) {
  if (!el || el.nodeType !== ELEMENT_NODE) return false;
  var s = compound.trim();
  if (!s) return false;
  var i = 0;

  // Optional tag or *
  var tagMatch = s.match(/^(\*|[a-zA-Z_][a-zA-Z0-9_-]*)/);
  if (tagMatch) {
    var wantTag = tagMatch[1];
    if (wantTag !== '*' && el.tagName.toLowerCase() !== wantTag.toLowerCase()) {
      return false;
    }
    i += wantTag.length;
  }

  while (i < s.length) {
    var ch = s[i];
    if (ch === '#') {
      i++;
      var idName = '';
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) idName += s[i++];
      if (el.id !== idName) return false;
    } else if (ch === '.') {
      i++;
      var clsName = '';
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) clsName += s[i++];
      if (!el.classList.contains(clsName)) return false;
    } else if (ch === '[') {
      i++;
      var closeBracket = -1;
      var q = '';
      for (var j = i; j < s.length; j++) {
        if (q) {
          if (s[j] === q && s[j - 1] !== '\\') q = '';
        } else if (s[j] === '"' || s[j] === "'") {
          q = s[j];
        } else if (s[j] === ']') {
          closeBracket = j;
          break;
        }
      }
      if (closeBracket === -1) return false;
      var attrExpr = s.slice(i, closeBracket).trim();
      i = closeBracket + 1;

      var opMatch = attrExpr.match(/^([a-zA-Z0-9_:-]+)\s*(\*=|\^=|\$=|=)\s*(.+)$/);
      if (!opMatch) {
        if (!el.hasAttribute(attrExpr)) return false;
      } else {
        var attrName = opMatch[1];
        var op = opMatch[2];
        var rawVal = opMatch[3].trim();
        var flagI = false;
        if (/\s+i$/i.test(rawVal)) {
          flagI = true;
          rawVal = rawVal.replace(/\s+i$/i, '').trim();
        }
        if ((rawVal[0] === '"' && rawVal[rawVal.length - 1] === '"') || (rawVal[0] === "'" && rawVal[rawVal.length - 1] === "'")) {
          rawVal = rawVal.slice(1, -1);
        }
        var actual = el.getAttribute(attrName);
        if (actual == null) return false;
        var a = flagI ? actual.toLowerCase() : actual;
        var b = flagI ? rawVal.toLowerCase() : rawVal;
        if (op === '=' && a !== b) return false;
        if (op === '*=' && a.indexOf(b) === -1) return false;
        if (op === '^=' && a.indexOf(b) !== 0) return false;
        if (op === '$=' && a.slice(-b.length) !== b) return false;
      }
    } else if (s.slice(i, i + 6) === ':scope') {
      i += 6;
      if (el !== scopeRoot) return false;
    } else if (s.slice(i, i + 5) === ':not(') {
      i += 5;
      var depth = 1;
      var start = i;
      while (i < s.length && depth > 0) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
        if (depth > 0) i++;
      }
      var innerSel = s.slice(start, i);
      if (s[i] === ')') i++;
      if (matchesSelectorList(el, innerSel, scopeRoot)) return false;
    } else {
      return false;
    }
  }

  return true;
}

function validateSelectorList(selectorList) {
  var raw = String(selectorList || '');
  var parts = splitTopLevel(raw, ',');
  if (parts.length === 0) {
    throw new SyntaxError("Failed to execute 'querySelector' on 'Element': '" + raw + "' is not a valid selector.");
  }
  for (var i = 0; i < parts.length; i++) {
    var tokens = tokenizeComplexSelector(parts[i]);
    if (tokens.length === 0 || tokens[0] === '>' || tokens[tokens.length - 1] === '>') {
      throw new SyntaxError("Failed to execute 'querySelector' on 'Element': '" + raw + "' is not a valid selector.");
    }
    for (var j = 1; j < tokens.length; j++) {
      if (tokens[j] === '>' && tokens[j - 1] === '>') {
        throw new SyntaxError("Failed to execute 'querySelector' on 'Element': '" + raw + "' is not a valid selector.");
      }
    }
  }
}

function matchesComplex(el, complexSel, scopeRoot) {
  var tokens = tokenizeComplexSelector(complexSel);
  if (tokens.length === 0) return false;

  var last = tokens[tokens.length - 1];
  if (!matchesCompound(el, last, scopeRoot)) return false;

  if (tokens.length === 1) {
    return true;
  }

  var idx = tokens.length - 2;
  var cur = el;
  while (idx >= 0) {
    var tok = tokens[idx];
    if (tok === '>') {
      idx--;
      var parentCompound = tokens[idx];
      cur = cur.parentElement || (cur.parentNode === scopeRoot ? scopeRoot : null);
      if (!cur || !matchesCompound(cur, parentCompound, scopeRoot)) return false;
      idx--;
    } else {
      // Descendant combinator
      var anc = cur.parentElement || (cur.parentNode === scopeRoot ? scopeRoot : null);
      var matched = null;
      while (anc) {
        if (matchesCompound(anc, tok, scopeRoot)) {
          matched = anc;
          break;
        }
        anc = anc.parentElement || (anc.parentNode === scopeRoot ? scopeRoot : null);
      }
      if (!matched) return false;
      cur = matched;
      idx--;
    }
  }

  return true;
}

function matchesSelectorList(el, selectorList, scopeRoot) {
  validateSelectorList(selectorList);
  var parts = splitTopLevel(String(selectorList || ''), ',');
  for (var i = 0; i < parts.length; i++) {
    if (matchesComplex(el, parts[i], scopeRoot)) return true;
  }
  return false;
}

function walkElements(root, fn) {
  var children = root.childNodes || [];
  for (var i = 0; i < children.length; i++) {
    var c = children[i];
    if (c.nodeType === ELEMENT_NODE) {
      fn(c);
      walkElements(c, fn);
    }
  }
}

function queryAll(root, selectorList) {
  validateSelectorList(selectorList);
  var out = [];
  walkElements(root, function (el) {
    if (matchesSelectorList(el, selectorList, root)) {
      out.push(el);
    }
  });
  return out;
}

function queryFirst(root, selectorList) {
  validateSelectorList(selectorList);
  var found = null;
  function visit(node) {
    var children = node.childNodes || [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.nodeType === ELEMENT_NODE) {
        if (matchesSelectorList(c, selectorList, root)) {
          found = c;
          return true;
        }
        if (visit(c)) return true;
      }
    }
    return false;
  }
  visit(root);
  return found;
}

function parseAttributes(attrStr, el) {
  var re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  var m;
  while ((m = re.exec(attrStr)) !== null) {
    var name = m[1];
    var val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    el.setAttribute(name, decodeEntities(val));
  }
}

function parseIntoRoot(html, rootNode, doc) {
  var s = String(html || '');
  var i = 0;
  var stack = [rootNode];

  function current() {
    return stack[stack.length - 1];
  }

  while (i < s.length) {
    var lt = s.indexOf('<', i);
    if (lt === -1) {
      var tail = decodeEntities(s.slice(i));
      if (tail) current().appendChild(new ShimText(tail, doc));
      break;
    }

    if (lt > i) {
      var txt = decodeEntities(s.slice(i, lt));
      if (txt) current().appendChild(new ShimText(txt, doc));
    }

    // Comment <!-- ... -->
    if (s.slice(lt, lt + 4) === '<!--') {
      var endComment = s.indexOf('-->', lt + 4);
      i = endComment === -1 ? s.length : endComment + 3;
      continue;
    }

    // Doctype or processing instruction
    if (s.slice(lt, lt + 2) === '<!' || s.slice(lt, lt + 2) === '<?') {
      var endDecl = s.indexOf('>', lt + 2);
      i = endDecl === -1 ? s.length : endDecl + 1;
      continue;
    }

    // Closing tag </tag>
    if (s[lt + 1] === '/') {
      var endClose = s.indexOf('>', lt + 2);
      if (endClose === -1) {
        i = s.length;
        break;
      }
      var closeTag = s.slice(lt + 2, endClose).trim().toUpperCase();
      for (var k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tagName === closeTag) {
          stack.length = k;
          break;
        }
      }
      i = endClose + 1;
      continue;
    }

    // Opening tag <tag ...> (respect quoted attributes containing '>')
    var gt = -1;
    var quote = '';
    for (var pos = lt + 1; pos < s.length; pos++) {
      var ch = s[pos];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = pos;
        break;
      }
    }
    if (gt === -1) {
      i = s.length;
      break;
    }

    var rawTagBody = s.slice(lt + 1, gt);
    var selfClosing = rawTagBody.endsWith('/');
    if (selfClosing) {
      rawTagBody = rawTagBody.slice(0, -1);
    }

    var tagNameMatch = rawTagBody.match(/^\s*([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!tagNameMatch) {
      current().appendChild(new ShimText('<', doc));
      i = lt + 1;
      continue;
    }

    var tagName = tagNameMatch[1];
    var upperTag = tagName.toUpperCase();
    var attrPart = rawTagBody.slice(tagNameMatch[0].length);

    var el = new ShimElement(tagName, doc);
    parseAttributes(attrPart, el);
    current().appendChild(el);
    i = gt + 1;

    if (upperTag === 'SCRIPT' || upperTag === 'STYLE') {
      var closePattern = new RegExp('</' + tagName + '\\s*>', 'i');
      var rest = s.slice(i);
      var mEnd = closePattern.exec(rest);
      if (mEnd) {
        var rawText = rest.slice(0, mEnd.index);
        if (rawText) el.appendChild(new ShimText(rawText, doc));
        i += mEnd.index + mEnd[0].length;
      } else {
        if (rest) el.appendChild(new ShimText(rest, doc));
        i = s.length;
      }
      continue;
    }

    if (!selfClosing && !VOID_TAGS.has(upperTag)) {
      stack.push(el);
    }
  }
}

function parseHTML(html, options) {
  return new ShimDocument(html, options);
}

module.exports = {
  parseHTML: parseHTML,
  ShimDocument: ShimDocument,
  ShimElement: ShimElement,
  ShimText: ShimText
};

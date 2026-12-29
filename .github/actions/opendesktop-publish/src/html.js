// Minimal HTML helpers: entity decoding and a form serializer that follows
// the browser's FormData rules closely enough to round-trip the product edit
// form of ocs-webserver (opendesktop.org, store.kde.org, pling.com, ...).
// No dependencies on purpose: the action runs without npm install.

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•',
  middot: '·', rarr: '→', larr: '←', euro: '€', times: '×',
};

export function decodeEntities(s) {
  if (!s || s.indexOf('&') === -1) return s ?? '';
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
  });
}

/** Parses the attributes of a start tag body such as `input type="text" name=a disabled`. */
export function parseAttributes(tagBody) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  // Skip the tag name.
  const body = tagBody.replace(/^\s*[^\s>/]+/, '');
  let m;
  while ((m = re.exec(body)) !== null) {
    const name = m[1].toLowerCase();
    if (name in attrs) continue; // first occurrence wins, as in browsers
    const raw = m[2] ?? m[3] ?? m[4];
    attrs[name] = raw === undefined ? '' : decodeEntities(raw);
  }
  return attrs;
}

/**
 * Tokenizes the document into the tags relevant for forms. Comments,
 * <script> and <style> bodies are skipped so their contents can't be
 * mistaken for markup.
 */
function* tokens(html) {
  const re = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)(form|input|select|option|optgroup|textarea|button)\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (!m[3]) continue;
    const tag = m[3].toLowerCase();
    const closing = m[2] === '/';
    const tok = { tag, closing, attrs: closing ? {} : parseAttributes(tag + m[4]), start: m.index, end: re.lastIndex };
    if (!closing && tag === 'textarea') {
      const close = html.toLowerCase().indexOf('</textarea', re.lastIndex);
      const stop = close === -1 ? html.length : close;
      let text = html.slice(re.lastIndex, stop);
      if (text.startsWith('\r\n')) text = text.slice(2);
      else if (text.startsWith('\n')) text = text.slice(1);
      tok.text = decodeEntities(text);
      re.lastIndex = close === -1 ? html.length : html.indexOf('>', close) + 1;
    }
    yield tok;
  }
}

/**
 * Returns every form in the document with its controls in document order.
 * Like the HTML parser, a <form> start tag inside an open form is ignored, and
 * controls with a form="id" attribute are associated with that form.
 */
export function parseForms(html) {
  const forms = [];
  let current = null;
  let select = null;
  let option = null;
  const finishOption = (end) => {
    if (option && select) {
      if (option.value === undefined) {
        option.value = decodeEntities(html.slice(option.textStart, end).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
      }
      select.options.push(option);
    }
    option = null;
  };
  const orphans = [];
  for (const t of tokens(html)) {
    if (t.tag === 'form') {
      if (t.closing) { current = null; continue; }
      if (current) continue;
      current = { attrs: t.attrs, controls: [] };
      forms.push(current);
      continue;
    }
    if (t.tag === 'option' || t.tag === 'optgroup') {
      if (t.tag === 'option') {
        finishOption(t.start);
        if (!t.closing && select) {
          option = { value: t.attrs.value, selected: 'selected' in t.attrs, disabled: 'disabled' in t.attrs, textStart: t.end };
        }
      } else {
        finishOption(t.start);
      }
      continue;
    }
    if (t.tag === 'select' && t.closing) {
      finishOption(t.start);
      select = null;
      continue;
    }
    if (t.closing) continue;
    const control = { tag: t.tag, attrs: t.attrs };
    if (t.tag === 'textarea') control.text = t.text;
    if (t.tag === 'select') { control.options = []; select = control; }
    if (t.attrs.form) orphans.push(control);
    else if (current) current.controls.push(control);
  }
  for (const c of orphans) {
    const f = forms.find((x) => x.attrs.id === c.attrs.form);
    if (f) f.controls.push(c);
  }
  return forms;
}

/** Finds the first form that has a control with the given name, or the given id. */
export function findForm(html, { id, hasField } = {}) {
  const forms = parseForms(html);
  return forms.find((f) => (id && f.attrs.id === id) || (hasField && f.controls.some((c) => c.attrs.name === hasField))) ?? null;
}

/**
 * Builds the entry list a browser would submit for this form (no submitter).
 * Returns [{ name, value }] and, for file inputs, { name, file: true }.
 */
export function formEntries(form) {
  const out = [];
  for (const c of form.controls) {
    const name = c.attrs.name;
    if (!name || 'disabled' in c.attrs) continue;
    if (c.tag === 'button') continue;
    if (c.tag === 'textarea') { out.push({ name, value: c.text ?? '' }); continue; }
    if (c.tag === 'select') {
      const opts = c.options.filter((o) => !o.disabled);
      let chosen = opts.filter((o) => o.selected);
      if (!('multiple' in c.attrs)) {
        if (chosen.length > 1) chosen = [chosen[chosen.length - 1]];
        if (chosen.length === 0 && opts.length) chosen = [opts[0]];
      }
      for (const o of chosen) out.push({ name, value: o.value ?? '' });
      continue;
    }
    const type = (c.attrs.type || 'text').toLowerCase();
    if (['submit', 'image', 'reset', 'button'].includes(type)) continue;
    if (type === 'checkbox' || type === 'radio') {
      if ('checked' in c.attrs) out.push({ name, value: c.attrs.value ?? 'on' });
      continue;
    }
    if (type === 'file') { out.push({ name, file: true }); continue; }
    out.push({ name, value: c.attrs.value ?? '' });
  }
  return out;
}

/** Reads a data-* attribute value from the first element that has it. */
export function dataAttribute(html, name) {
  const re = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const m = html.match(re);
  return m ? decodeEntities(m[2] ?? m[3]) : null;
}

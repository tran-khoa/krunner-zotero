// Parses the `files` and `urls` inputs. Each line is a path/glob or URL,
// optionally followed by options for that line:
//
//   dist/*.AppImage   package-type=appimage architecture=x86_64
//   dist/*.deb        package-type=debian description="Debian and Ubuntu"
//   !dist/*-debug.*
//   https://example.org/app.tar.gz  name=app.tar.gz package-type=source
//
// Options set here override the step-wide inputs of the same name.

import { TAG_INPUTS, preResolve } from './tags.js';

export const LINE_OPTIONS = ['version', 'description', 'name', 'ocs-compatible', ...TAG_INPUTS];

export class EntryError extends Error {
  constructor(message) { super(message); this.name = 'EntryError'; }
}

/** Splits a line on whitespace; "double" or 'single' quotes group, \" escapes. */
export function tokenize(line) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) { cur += line[++i]; continue; }
      if (c === quote) { quote = null; continue; }
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  if (quote) throw new EntryError(`unclosed quote in: ${line}`);
  if (has || cur) out.push(cur);
  return out;
}

function parseBoolOption(v, where) {
  const s = v.toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(s)) return true;
  if (['false', 'no', '0', 'off'].includes(s)) return false;
  throw new EntryError(`${where}: ocs-compatible must be true or false, got "${v}"`);
}

/**
 * @param {string} text the input
 * @param {'files'|'urls'} kind
 * @returns {{ entries: Array<{target: string, options: object}>, excludes: string[] }}
 */
export function parseEntries(text, kind) {
  const entries = [];
  const excludes = [];
  const lines = String(text ?? '').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  for (const line of lines) {
    const tokens = tokenize(line);
    if (!tokens.length) continue;
    const [target, ...rest] = tokens;
    if (kind === 'files' && target.startsWith('!')) {
      if (rest.length) throw new EntryError(`files: an exclusion takes no options: ${line}`);
      excludes.push(target.slice(1));
      continue;
    }
    if (kind === 'urls') {
      let ok = false;
      try { ok = ['http:', 'https:'].includes(new URL(target).protocol); } catch { /* not a URL */ }
      if (!ok) throw new EntryError(`urls: not an http(s) URL: "${target}"`);
    }
    const options = { tags: {} };
    for (const tok of rest) {
      const eq = tok.indexOf('=');
      if (eq <= 0) throw new EntryError(`${kind}: expected key=value after "${target}", got "${tok}"`);
      const key = tok.slice(0, eq).toLowerCase();
      const value = tok.slice(eq + 1);
      if (!LINE_OPTIONS.includes(key)) throw new EntryError(`${kind}: unknown option "${key}" (known: ${LINE_OPTIONS.join(', ')})`);
      if (TAG_INPUTS.includes(key)) options.tags[key] = preResolve(key, value);
      else if (key === 'ocs-compatible') options.ocsCompatible = parseBoolOption(value, kind);
      else if (key === 'description') {
        if (value.length > 140) throw new EntryError(`${kind}: description of "${target}" is ${value.length} characters; the site keeps at most 140`);
        options.description = value;
      } else options[key] = value;
    }
    entries.push({ target, options });
  }
  return { entries, excludes };
}

/** Line options over step-wide defaults; a tag kind set on the line replaces the default for that kind. */
export function mergeOptions(defaults, options) {
  return {
    version: options.version ?? defaults.version ?? null,
    description: options.description ?? defaults.description ?? null,
    name: options.name ?? null,
    ocsCompatible: options.ocsCompatible ?? defaults.ocsCompatible ?? null,
    tags: { ...defaults.tags, ...options.tags },
  };
}

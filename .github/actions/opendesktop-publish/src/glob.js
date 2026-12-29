// Small glob for the `files` input: *, ?, ** and [..]; no dependencies.

import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const MAGIC = /[*?[]/;

export function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end === -1) { re += '\\['; continue; }
      let cls = pattern.slice(i + 1, end);
      if (cls[0] === '!') cls = '^' + cls.slice(1);
      re += `[${cls.replace(/\\/g, '\\\\')}]`;
      i = end;
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function walk(dir, out, rel = '') {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules') continue;
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(join(dir, ent.name), out, r);
    else if (ent.isFile()) out.push(r);
  }
}

/** Expands one pattern to absolute file paths (sorted). */
export function expand(pattern, cwd = process.cwd()) {
  const p = pattern.replace(/\\/g, '/');
  if (!MAGIC.test(p)) {
    const abs = resolve(cwd, p);
    return existsSync(abs) && statSync(abs).isFile() ? [abs] : [];
  }
  const parts = p.split('/');
  const base = [];
  while (parts.length && !MAGIC.test(parts[0])) base.push(parts.shift());
  const root = resolve(cwd, base.join('/') || '.');
  if (!existsSync(root)) return [];
  const files = [];
  walk(root, files);
  const re = globToRegExp(parts.join('/'));
  return files.filter((f) => re.test(f)).sort().map((f) => join(root, f.split('/').join(sep)));
}

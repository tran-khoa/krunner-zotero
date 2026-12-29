// Release mode: takes a GitHub release and turns it into files to publish,
// a version and a changelog. Assets are filtered to what fits a Linux store,
// and each one's package type and architecture are read from its name.

import { createWriteStream, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { globToRegExp } from './glob.js';
import { preResolve } from './tags.js';

export class ReleaseError extends Error {
  constructor(message) { super(message); this.name = 'ReleaseError'; }
}

/** Package types by file name ending, most specific first. */
const TYPES = [
  [/\.appimage$/i, 'appimage', 'AppImage'],
  [/\.flatpak(ref)?$/i, 'flatpak', 'Flatpak bundle'],
  [/\.snap$/i, 'snap', 'Snap package'],
  [/\.deb$/i, 'debian', 'Debian/Ubuntu package'],
  [/\.(suse|opensuse)[^/]*\.rpm$/i, 'opensuse', 'openSUSE package'],
  [/\.rpm$/i, 'redhat', 'Fedora/RHEL package'],
  [/\.pkg\.tar\.(zst|xz|gz)$/i, 'arch', 'Arch Linux package'],
  [/\.plasmoid$/i, null, 'Plasma widget'],
  [/\.(kwinscript|kwinswitcher|knsrc)$/i, null, 'KDE add-on'],
  [/\.(tar\.gz|tgz|tar\.xz|tar\.bz2|tar\.zst|zip)$/i, 'source', 'Source code'],
];

/** Files that are never a download for a Linux store. */
const SKIP = [
  /\.(dmg|pkg|exe|msi|msix|appx|apk|aab|ipa)$/i,
  /\.(blockmap|zsync|sha(1|256|512)(sum)?|md5|sig|asc|minisig|pem|crt|sbom|spdx|intoto\.jsonl)$/i,
  /\.(ya?ml|json|txt|md|html?)$/i,
  /(^|[-_.])(mac|macos|osx|darwin|win|win32|win64|windows)([-_.]|$)/i,
  /(^|[-_.])(sha256sums|checksums?)([-_.]|$)/i,
];

const ARCHES = [
  [/(^|[-_.])(x86[-_]64|amd64|x64)([-_.]|$)/i, 'x86_64'],
  [/(^|[-_.])(aarch64|arm64)([-_.]|$)/i, 'arm64'],
];

/**
 * Classifies a release asset by its name. Returns null for assets that don't
 * belong on a Linux store, else { tags, label }.
 */
export function classifyAsset(name) {
  if (SKIP.some((re) => re.test(name))) return null;
  const type = TYPES.find(([re]) => re.test(name));
  if (!type) return null;
  const arch = ARCHES.find(([re]) => re.test(name))?.[1] ?? null;
  // An archive with an architecture in its name is a binary build, not source.
  const isSource = type[1] === 'source';
  const tags = {};
  if (type[1] && !(isSource && arch)) tags['package-type'] = preResolve('package-type', type[1]).map((t) => ({ ...t, auto: true }));
  if (arch) tags.architecture = preResolve('architecture', arch).map((t) => ({ ...t, auto: true }));
  const label = isSource && arch ? 'Binary archive' : type[2];
  return { tags, label: arch ? `${label}, ${arch}` : label };
}

/** Which release to use: "auto" means the tag that triggered the run, else the latest release. */
export function releaseRef(value, env = process.env) {
  const v = String(value ?? '').trim();
  if (v && v !== 'auto') return v;
  if (env.GITHUB_EVENT_PATH) {
    try {
      const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
      if (ev?.release?.tag_name) return ev.release.tag_name;
    } catch { /* no event file */ }
  }
  if (env.GITHUB_REF?.startsWith('refs/tags/')) return env.GITHUB_REF.slice('refs/tags/'.length);
  return 'latest';
}

export class GitHubReleases {
  constructor({ token, repository, apiUrl = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
    if (!repository || !/^[^/]+\/[^/]+$/.test(repository)) throw new ReleaseError(`repository must be owner/name, got "${repository}"`);
    this.token = token;
    this.repository = repository;
    this.api = apiUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
  }

  headers(accept = 'application/vnd.github+json') {
    return { Accept: accept, 'User-Agent': 'opendesktop-publish-action', 'X-GitHub-Api-Version': '2022-11-28', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) };
  }

  async get(ref) {
    const path = ref === 'latest' ? 'releases/latest' : `releases/tags/${encodeURIComponent(ref)}`;
    const res = await this.fetch(`${this.api}/repos/${this.repository}/${path}`, { headers: this.headers() });
    if (res.status === 404) throw new ReleaseError(ref === 'latest' ? `${this.repository} has no published release` : `${this.repository} has no release ${ref}`);
    if (!res.ok) throw new ReleaseError(`reading the release ${ref} of ${this.repository} failed: HTTP ${res.status}`);
    return res.json();
  }

  async download(asset, dir) {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, asset.name);
    const res = await this.fetch(asset.url, { headers: this.headers('application/octet-stream'), redirect: 'follow' });
    if (!res.ok || !res.body) throw new ReleaseError(`downloading ${asset.name} failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(path));
    return path;
  }
}

/**
 * Picks the assets to publish.
 * @param {Array<{name: string}>} assets
 * @param {{entries: Array<{target: string, options: object}>, excludes: string[]}} selection
 *   parsed release-assets input; empty means every asset classifyAsset accepts
 * @returns {Array<{asset, options}>}
 */
export function selectAssets(assets, selection) {
  const excluded = (name) => selection.excludes.some((x) => globToRegExp(x).test(name));
  const out = [];
  if (!selection.entries.length) {
    for (const a of assets) {
      if (excluded(a.name)) continue;
      const c = classifyAsset(a.name);
      if (c) out.push({ asset: a, options: { tags: {} }, detected: c });
    }
    return out;
  }
  const taken = new Set();
  for (const e of selection.entries) {
    const re = globToRegExp(e.target);
    const hits = assets.filter((a) => re.test(a.name) && !excluded(a.name));
    if (!hits.length) throw new ReleaseError(`release-assets: no asset matches "${e.target}" (assets: ${assets.map((a) => a.name).join(', ') || 'none'})`);
    for (const a of hits) {
      if (taken.has(a.name)) continue;
      taken.add(a.name);
      out.push({ asset: a, options: e.options, detected: classifyAsset(a.name) ?? { tags: {}, label: null } });
    }
  }
  return out;
}

// Turns the action inputs into a validated config. Pure apart from reading a
// changelog file, so it is easy to test.

import { readFileSync } from 'node:fs';
import { TAG_INPUTS, preResolve } from './tags.js';
import { parseEntries, mergeOptions, EntryError } from './entries.js';

export const ARCHIVE_MODES = ['none', 'replaced', 'same-name', 'matching', 'all'];
export const ARCHIVE_METHODS = ['delete', 'ocs-incompatible'];
export const DEFAULT_USER_AGENT = 'opendesktop-publish-action/1 (+https://github.com/LabyStudio/opendesktop-publish)';

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

export function parseBool(value, name, fallback = false) {
  if (value == null || String(value).trim() === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(v)) return true;
  if (['false', 'no', '0', 'off'].includes(v)) return false;
  throw new ConfigError(`${name} must be true or false, got "${value}"`);
}

/** Accepts 2384175, "2384175" or a product URL such as https://store.kde.org/p/2384175/. */
export function parseProductId(value) {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d+)$/) || s.match(/\/p\/(\d+)/);
  if (!m) throw new ConfigError(`product-id must be a number or a product URL, got "${s}"`);
  return m[1];
}

/**
 * @param {(name: string) => string} input reads an input by its action.yml name
 */
export function readConfig(input) {
  const get = (n) => (input(n) ?? '').toString();
  const productId = parseProductId(get('product-id'));
  const username = get('username').trim();
  const password = get('password');
  const dryRun = parseBool(get('dry-run'), 'dry-run');
  if (!dryRun && (!username || !password)) {
    throw new ConfigError('username and password are required (pass them from repository secrets), unless dry-run is true');
  }

  let baseUrl = get('base-url').trim() || 'https://www.opendesktop.org';
  try { baseUrl = new URL(baseUrl).origin; } catch { throw new ConfigError(`base-url is not a URL: "${baseUrl}"`); }

  const version = get('version').trim().replace(/^v(?=\d)/, '') || null;

  const fileDescription = get('file-description').trim() || null;
  if (fileDescription && fileDescription.length > 140) {
    throw new ConfigError(`file-description is ${fileDescription.length} characters; the site keeps at most 140`);
  }
  const ocsRaw = get('ocs-compatible').trim();
  const tags = {};
  for (const kind of TAG_INPUTS) {
    const wanted = preResolve(kind, get(kind));
    if (wanted.length) tags[kind] = wanted;
  }
  const defaults = {
    version: get('file-version').trim() || version,
    description: fileDescription,
    ocsCompatible: ocsRaw === '' ? null : parseBool(ocsRaw, 'ocs-compatible'),
    tags,
  };

  let files, urls, releaseAssets;
  try {
    files = parseEntries(get('files'), 'files');
    urls = parseEntries(get('urls'), 'urls');
    releaseAssets = parseEntries(get('release-assets'), 'files');
  } catch (e) {
    if (e instanceof EntryError) throw new ConfigError(e.message);
    throw e;
  }
  if (files.excludes.length && !files.entries.length) throw new ConfigError('files has only exclusions (!pattern) and nothing to upload');
  const linkName = get('link-name').trim();
  if (linkName) {
    if (urls.entries.length !== 1) throw new ConfigError('link-name needs exactly one entry in urls (or use name= on each line)');
    urls.entries[0].options.name ??= linkName;
  }
  const fileEntries = files.entries.map((e) => ({ pattern: e.target, ...mergeOptions(defaults, e.options) }));
  const linkEntries = urls.entries.map((e) => ({ url: e.target, ...mergeOptions(defaults, e.options) }));
  const release = get('release').trim() || null;
  if (!release && (releaseAssets.entries.length || releaseAssets.excludes.length)) throw new ConfigError('release-assets needs release');
  const releaseNotes = parseBool(get('release-notes'), 'release-notes', true);
  const repository = get('repository').trim() || process.env.GITHUB_REPOSITORY || null;
  if (release && !repository) throw new ConfigError('release needs repository (owner/name); GITHUB_REPOSITORY is not set');
  const hasNewFiles = fileEntries.length > 0 || linkEntries.length > 0 || !!release;

  const archivePrevious = (get('archive-previous').trim() || 'none').toLowerCase();
  if (archivePrevious === 'true') throw new ConfigError(`archive-previous takes ${ARCHIVE_MODES.join(', ')} (not true)`);
  if (!ARCHIVE_MODES.includes(archivePrevious)) throw new ConfigError(`archive-previous must be one of ${ARCHIVE_MODES.join(', ')}, got "${archivePrevious}"`);
  const patternRaw = get('archive-pattern').trim();
  let archivePattern = null;
  if (archivePrevious === 'matching') {
    if (!patternRaw) throw new ConfigError('archive-previous: matching needs archive-pattern (a regular expression for file names)');
    try { archivePattern = new RegExp(patternRaw); } catch (e) { throw new ConfigError(`archive-pattern is not a valid regular expression: ${e.message}`); }
  } else if (patternRaw) {
    throw new ConfigError('archive-pattern is only used with archive-previous: matching');
  }
  if (!hasNewFiles && ['replaced', 'same-name'].includes(archivePrevious)) {
    throw new ConfigError(`archive-previous: ${archivePrevious} needs files or urls`);
  }
  const archiveMethod = (get('archive-method').trim() || 'delete').toLowerCase();
  if (!ARCHIVE_METHODS.includes(archiveMethod)) throw new ConfigError(`archive-method must be one of ${ARCHIVE_METHODS.join(', ')}, got "${archiveMethod}"`);

  let changelogText = get('changelog');
  const changelogFile = get('changelog-file').trim();
  if (changelogFile) {
    if (changelogText.trim()) throw new ConfigError('set changelog or changelog-file, not both');
    try { changelogText = readFileSync(changelogFile, 'utf8'); } catch (e) { throw new ConfigError(`changelog-file: ${e.message}`); }
  }
  changelogText = changelogText.trim() || null;
  const changelogTitle = get('changelog-title').trim() || version;
  if (changelogText && !changelogTitle && !release) throw new ConfigError('changelog needs changelog-title or version');

  if (!hasNewFiles && (Object.keys(tags).length || fileDescription || get('file-version').trim() || ocsRaw)) {
    throw new ConfigError('file-version, file-description, ocs-compatible and the tag inputs apply to new files: set files or urls');
  }
  if (!hasNewFiles && !version && !changelogText && archivePrevious === 'none') {
    throw new ConfigError('nothing to do: set release, files, urls, version, changelog or archive-previous');
  }

  const userAgent = get('user-agent').trim() || DEFAULT_USER_AGENT;
  if (/mozilla|chrome|safari|curl\//i.test(userAgent)) {
    throw new ConfigError('user-agent must name the tool; the site challenges browser agents and blocks curl\'s');
  }

  return {
    productId, username, password, dryRun, baseUrl, userAgent, version,
    fileEntries, linkEntries, excludes: files.excludes, defaults,
    release, releaseAssets, releaseNotes, repository, githubToken: get('github-token').trim() || process.env.GITHUB_TOKEN || null,
    skipExisting: parseBool(get('skip-existing'), 'skip-existing', true),
    archivePrevious, archivePattern, archiveMethod,
    changelogTitle: changelogText ? changelogTitle : (get('changelog-title').trim() || null), changelogText,
    summary: parseBool(get('summary'), 'summary', true),
  };
}

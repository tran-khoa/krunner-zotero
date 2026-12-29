// The publishing run: sign in, add the new files, tag them, archive the old
// ones, write the changelog, set the product version. New files go up before
// anything is archived, so the product is never left without a download.

import { basename, relative, join } from 'node:path';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { OpenDesktop, PublishError } from './opendesktop.js';
import { Session } from './session.js';
import { expand, globToRegExp } from './glob.js';
import { normalizeGroups, resolveTags } from './tags.js';
import { mergeOptions } from './entries.js';
import { GitHubReleases, releaseRef, selectAssets } from './release.js';

/**
 * The store rewrites file names on upload (x86_64 becomes x86-64), so names
 * are compared by this key: lower case, runs of other characters as "-".
 */
export function nameKey(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, '-');
}

/** A name key with its version numbers blanked: app-2.5.5-x86_64.AppImage -> app-#-x#-#.appimage. */
export function nameWithoutVersion(name) {
  return nameKey(name).replace(/v?\d+(?:[.-]\d+)*/g, '#');
}

/** Picks the previous files to archive. */
export function selectArchive(previous, { mode, pattern, newNames, keepIds }) {
  const candidates = previous.filter((f) => !keepIds.has(String(f.id)));
  switch (mode) {
    case 'all': return candidates;
    case 'same-name': {
      const wanted = new Set(newNames.map(nameKey));
      return candidates.filter((f) => wanted.has(nameKey(f.name)));
    }
    case 'replaced': {
      const wanted = new Set(newNames.map(nameWithoutVersion));
      return candidates.filter((f) => wanted.has(nameWithoutVersion(f.name)));
    }
    case 'matching': return candidates.filter((f) => pattern.test(f.name ?? ''));
    default: return [];
  }
}

/** Expands the file entries into concrete files with their options. */
export function resolveFiles(entries, excludes, cwd) {
  const excludeRes = excludes.map((x) => {
    const re = globToRegExp(x.replace(/\\/g, '/').replace(/^\.\//, ''));
    return (rel) => re.test(rel) || (!x.includes('/') && re.test(rel.split('/').pop()));
  });
  const out = [];
  const seen = new Map();
  for (const e of entries) {
    const hits = expand(e.pattern, cwd).filter((p) => {
      const rel = relative(cwd, p).split('\\').join('/');
      return !excludeRes.some((test) => test(rel));
    });
    if (!hits.length) throw new PublishError(`files: nothing matches "${e.pattern}"`);
    if (hits.length > 1 && e.name) throw new PublishError(`files: name=${e.name} is set on "${e.pattern}", which matches ${hits.length} files`);
    for (const path of hits) {
      if (seen.has(path)) {
        if (seen.get(path) === e.pattern) continue;
        throw new PublishError(`files: ${relative(cwd, path)} matches both "${seen.get(path)}" and "${e.pattern}"; exclude it from one of them`);
      }
      seen.set(path, e.pattern);
      out.push({ ...e, path, size: statSync(path).size, name: e.name || basename(path), display: relative(cwd, path) });
    }
  }
  return out;
}

const describeTags = (tags) => Object.entries(tags).map(([k, w]) => `${k}=${w.map((x) => x.id ?? x.wanted).join(',')}`).join(' ');

function isSameLink(file, url) {
  const t = String(file.tags ?? '');
  return t.includes(`link##${encodeURIComponent(url)}`) || t.includes(`link##${url}`);
}

/**
 * Turns a GitHub release into file items, plus its version and notes.
 * Assets are downloaded only when they are uploaded (item.fetch).
 */
async function releaseItems(cfg, { fetchImpl, log }) {
  const gh = new GitHubReleases({ token: cfg.githubToken, repository: cfg.repository, fetchImpl });
  const rel = await gh.get(releaseRef(cfg.release));
  if (rel.draft) throw new PublishError(`release ${rel.tag_name} is a draft`);
  const assets = rel.assets ?? [];
  log(`GitHub release ${rel.tag_name} of ${cfg.repository}: ${assets.length} asset(s)`);
  const version = String(rel.tag_name).replace(/^v(?=\d)/, '');
  const picked = selectAssets(assets, cfg.releaseAssets);
  const skipped = assets.filter((a) => !picked.some((p) => p.asset.name === a.name)).map((a) => a.name);
  if (skipped.length) log(`not published (not a Linux download, or excluded): ${skipped.join(', ')}`);
  const dir = join(process.env.RUNNER_TEMP || tmpdir(), `opendesktop-publish-${process.pid}`);
  const items = picked.map(({ asset, options, detected }) => {
    const merged = mergeOptions({ ...cfg.defaults, version: cfg.defaults.version ?? version }, options);
    // Detected tags fill in only the kinds nobody set explicitly.
    const autoTags = Object.fromEntries(Object.entries(detected.tags).filter(([k]) => !merged.tags[k]));
    return {
      ...merged,
      kind: 'file',
      name: merged.name || asset.name,
      display: asset.name,
      size: asset.size,
      autoTags,
      description: merged.description ?? detected.label,
      fetch: async () => { log(`downloading ${asset.name} from the release`); return gh.download(asset, dir); },
    };
  });
  return { items, version, notes: cfg.releaseNotes ? (rel.body ?? '').trim() || null : null, tag: rel.tag_name };
}

/** Resolves explicit tags strictly and detected tags leniently. */
function planTags(items, groups, log, warn) {
  const anyExplicit = items.some((i) => Object.keys(i.tags).length);
  if (groups.length === 0) {
    const msg = 'this product\'s category has no file tags (package type, architecture, ...): tags are not set';
    if (anyExplicit) warn(msg); else log(msg);
    return;
  }
  for (const i of items) {
    const plan = resolveTags(i.tags, groups);
    for (const [kind, wanted] of Object.entries(i.autoTags ?? {})) {
      try {
        for (const t of resolveTags({ [kind]: wanted }, groups)) {
          if (!plan.some((p) => p.groupId === t.groupId)) plan.push(t);
        }
      } catch {
        log(`${i.name}: detected ${kind} "${wanted.map((w) => w.wanted).join(',')}" is not offered by this category; not set`);
      }
    }
    i.tagPlan = plan;
  }
}

/**
 * @param {ReturnType<import('./config.js').readConfig>} cfg
 * @param {object} [o]
 * @param {typeof fetch} [o.fetchImpl] for the store
 * @param {typeof fetch} [o.githubFetch] for the GitHub API
 * @param {(msg: string) => void} [o.log]
 * @param {(msg: string) => void} [o.warn]
 * @param {string} [o.cwd]
 */
export async function publish(cfg, { fetchImpl, githubFetch, log = console.log, warn = (m) => log(`warning: ${m}`), cwd = process.cwd() } = {}) {
  const result = {
    productUrl: `${cfg.baseUrl}/p/${cfg.productId}/`,
    title: null, dryRun: cfg.dryRun, offline: false, release: null,
    files: [], archived: [], changelog: null,
    previousVersion: null, version: null, planned: [],
  };

  const items = resolveFiles(cfg.fileEntries, cfg.excludes, cwd).map((f) => ({ kind: 'file', ...f }));
  let version = cfg.version;
  let changelogText = cfg.changelogText;
  let changelogTitle = cfg.changelogTitle;
  if (cfg.release) {
    const r = await releaseItems(cfg, { fetchImpl: githubFetch ?? globalThis.fetch, log });
    result.release = r.tag;
    version ??= r.version;
    if (!changelogText && r.notes) changelogText = r.notes;
    for (const ri of r.items) {
      if (items.some((i) => nameKey(i.name) === nameKey(ri.name))) throw new PublishError(`${ri.name} is both in files and in the release; leave it out of one`);
      items.push(ri);
    }
  }
  changelogTitle ??= version;
  if (changelogText && !changelogTitle) throw new PublishError('the changelog entry needs a title: set changelog-title or version');
  items.push(...cfg.linkEntries.map((l) => ({ kind: 'link', ...l })));
  const names = new Map();
  for (const i of items.filter((x) => x.kind === 'file')) {
    if (names.has(nameKey(i.name))) throw new PublishError(`two files would be named ${i.name} on the store`);
    names.set(nameKey(i.name), i);
  }
  for (const i of items) {
    const tags = describeTags({ ...i.autoTags, ...i.tags });
    log(i.kind === 'file'
      ? `file: ${i.display} (${i.size} bytes)${i.name !== basename(i.display) ? ` as ${i.name}` : ''}${tags ? `  ${tags}` : ''}`
      : `link: ${i.url}${tags ? `  ${tags}` : ''}`);
  }

  if (cfg.dryRun && (!cfg.username || !cfg.password)) {
    result.offline = true;
    log('dry run without credentials: the inputs are valid; nothing was sent to the store');
    if (cfg.archivePrevious !== 'none') log(`would archive previous files: ${cfg.archivePrevious} (${cfg.archiveMethod})`);
    if (changelogText) log(`would save the changelog entry "${changelogTitle}"`);
    if (version) log(`would set the product version to ${version}`);
    return result;
  }

  const session = new Session({ userAgent: cfg.userAgent, fetchImpl, log });
  const od = new OpenDesktop({ session, baseUrl: cfg.baseUrl, productId: cfg.productId, dryRun: cfg.dryRun, log });

  log(`signing in to ${cfg.baseUrl}`);
  await od.login(cfg.username, cfg.password);
  const ctx = await od.openProduct();
  result.title = ctx.title;
  result.previousVersion = ctx.version;
  log(`product ${cfg.productId}: "${ctx.title ?? '?'}", version ${ctx.version || '(none)'}`);

  const previous = await od.listFiles();
  log(`files on the product: ${previous.length ? previous.map((f) => `${f.name} (${f.id})`).join(', ') : 'none'}`);

  // Resolve every tag before anything is uploaded, so a typo fails early.
  if (items.some((i) => Object.keys(i.tags).length || Object.keys(i.autoTags ?? {}).length)) {
    planTags(items, normalizeGroups(await od.tagGroups()), log, warn);
  }

  const kept = new Set();
  for (const i of items) {
    const existing = cfg.skipExisting && previous.find((f) => (i.kind === 'file'
      ? nameKey(f.name) === nameKey(i.name) && String(f.size) === String(i.size)
      : (i.name ? nameKey(f.name) === nameKey(i.name) : true) && isSameLink(f, i.url)));
    let file;
    let action;
    if (existing) {
      file = existing;
      action = 'kept';
      kept.add(String(existing.id));
      log(`${i.name ?? i.url} is already on the product (${existing.id}): not uploaded again`);
    } else if (i.kind === 'file') {
      const path = i.path ?? (cfg.dryRun ? `(release asset) ${i.name}` : await i.fetch());
      log(`uploading ${i.name}`);
      file = await od.uploadFile(path, i.name);
      action = 'uploaded';
    } else {
      log(`adding the link ${i.url}`);
      file = await od.addLink(i.url, { filename: i.name ?? undefined, description: i.description ?? undefined });
      action = 'linked';
    }
    await od.updateFile(file.id, { version: i.version ?? undefined, description: i.description ?? undefined, ocsCompatible: i.ocsCompatible ?? undefined });
    for (const t of i.tagPlan ?? []) await od.setFileTags(file.id, t.groupId, t.tagIds, t.multi);
    result.files.push({
      id: String(file.id), name: file.name ?? i.name ?? i.url, action,
      version: i.version, tags: (i.tagPlan ?? []).map((t) => `${t.groupName}: ${t.tagNames.join(', ')}`),
    });
  }

  const toArchive = selectArchive(previous, {
    mode: cfg.archivePrevious,
    pattern: cfg.archivePattern,
    newNames: result.files.map((f) => f.name),
    keepIds: new Set([...kept, ...result.files.map((f) => f.id)]),
  });
  for (const f of toArchive) {
    log(`${cfg.dryRun ? 'would archive' : 'archiving'} ${f.name} (${f.id})`);
    await od.archiveFile(f.id, cfg.archiveMethod);
    result.archived.push({ id: String(f.id), name: f.name });
  }

  if (changelogText) {
    const how = await od.saveChangelog(changelogTitle, changelogText);
    result.changelog = { title: changelogTitle, how };
    log(`changelog entry "${changelogTitle}" ${cfg.dryRun ? `would be ${how}` : how}`);
  }

  if (version) {
    const r = await od.setProductVersion(version);
    result.version = { from: r.previous, to: version, changed: r.changed };
    log(r.changed ? `product version ${r.previous || '(none)'} -> ${version}${cfg.dryRun ? ' (dry run: not saved)' : ''}` : `product version already ${version}`);
  }

  result.planned = od.planned;
  log(cfg.dryRun ? `dry run done: ${od.planned.length} change(s) not sent` : `published: ${result.productUrl}`);
  return result;
}

/** Markdown for $GITHUB_STEP_SUMMARY. */
export function summaryMarkdown(r) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [`### ${r.dryRun ? 'Dry run: ' : ''}[${esc(r.title ?? `Product ${r.productUrl}`)}](${r.productUrl})`, ''];
  if (r.release) lines.push(`From the GitHub release ${esc(r.release)}.`, '');
  if (r.offline) { lines.push('Inputs checked; nothing was sent (dry run without credentials).'); return lines.join('\n') + '\n'; }
  if (r.files.length) {
    lines.push('| File | | Version | Tags |', '|---|---|---|---|');
    for (const f of r.files) lines.push(`| ${esc(f.name)} | ${f.action} | ${esc(f.version ?? '')} | ${esc(f.tags.join('; '))} |`);
    lines.push('');
  }
  if (r.archived.length) lines.push(`Archived: ${r.archived.map((f) => esc(f.name)).join(', ')}`, '');
  if (r.changelog) lines.push(`Changelog entry "${esc(r.changelog.title)}" ${r.changelog.how}.`, '');
  if (r.version) lines.push(r.version.changed ? `Version ${esc(r.version.from || '(none)')} → ${esc(r.version.to)}.` : `Version already ${esc(r.version.to)}.`, '');
  if (r.dryRun) lines.push(`${r.planned.length} change(s) not sent (dry run).`, '');
  return lines.join('\n') + '\n';
}

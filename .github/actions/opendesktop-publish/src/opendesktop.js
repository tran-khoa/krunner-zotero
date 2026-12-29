// Client for the product edit endpoints of ocs-webserver, the software behind
// opendesktop.org, store.kde.org, pling.com, appimagehub.com, gnome-look.org
// and the other opendesktop stores. All stores share one account and one
// backend: product pages redirect to www.opendesktop.org.
//
// There is no write API: the OCS v1 API (api.opendesktop.org/ocs/v1) is read
// only and the file server API needs a server-side secret. So this client
// signs in like the web form does and calls the same AJAX endpoints as the
// product edit page. Every endpoint it uses is read from the edit page
// itself (data-*-uri attributes) or from the upload ticket the store issues,
// so small changes on the site are picked up and big ones fail loudly.

import { findForm, formEntries, dataAttribute } from './html.js';

export class PublishError extends Error {
  constructor(message) { super(message); this.name = 'PublishError'; }
}

const AJAX = { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/javascript, */*; q=0.01' };

/** Flattens the file server's file object into form fields for addpploadfile. */
export function fileFields(file) {
  return Object.entries(file).map(([k, v]) => [k, v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)]);
}

export function looksLikeLoginPage(html, url) {
  return /\/login(\/|$)/.test(new URL(url).pathname) ||
    (/name=["']password["']/i.test(html) && /name=["']email["']/i.test(html) && !/add-product-form/.test(html));
}

/** Parses the edit page into the endpoints and ids needed to publish. */
export function parseEditPage(html, { baseUrl, productId, url }) {
  const abs = (u) => (u ? new URL(u.replace(/@@project_id@@/gi, productId), baseUrl).toString() : null);
  const form = findForm(html, { id: 'add-product-form' }) ?? findForm(html, { hasField: 'version' });
  const entries = form ? formEntries(form) : [];
  const value = (name) => entries.find((e) => e.name === name)?.value ?? null;
  const ctx = {
    editUrl: url,
    formAction: form ? new URL(form.attrs.action || url, url).toString() : null,
    formEntries: entries,
    version: value('version'),
    title: value('title'),
    categoryId: value('project_category_id'),
    collectionId: dataAttribute(html, 'data-ppload-collection-id') || null,
    addFileUri: abs(dataAttribute(html, 'data-addpploadfile-uri')),
    updateFileUri: abs(dataAttribute(html, 'data-updatepploadfile-uri')),
    deleteFileUri: abs(dataAttribute(html, 'data-deletepploadfile-uri')),
    updateFileTagUri: abs(dataAttribute(html, 'data-updatefiletag-uri')),
    uploadTicketUri: abs(dataAttribute(html, 'data-uploadticket-uri')),
  };
  return ctx;
}

export class OpenDesktop {
  /**
   * @param {object} o
   * @param {import('./session.js').Session} o.session
   * @param {string} o.baseUrl e.g. https://www.opendesktop.org
   * @param {string|number} o.productId
   * @param {boolean} [o.dryRun] skip every request that changes something
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ session, baseUrl = 'https://www.opendesktop.org', productId, dryRun = false, log = () => {} }) {
    this.http = session;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.productId = String(productId);
    this.dryRun = dryRun;
    this.log = log;
    this.ctx = null;
    this.planned = []; // write requests skipped in dry-run mode
    this.fakeIds = 0;
    // The edit page sets this cookie from JavaScript for every visitor; without
    // it some pages show an age notice instead of their content.
    this.http.jar.set(new URL(this.baseUrl).hostname, 'verified', '1');
  }

  url(path) { return new URL(path, this.baseUrl + '/').toString(); }

  /** A write request: sent, or recorded and answered with `fake` in dry-run mode. */
  async write(step, req, fake) {
    if (this.dryRun) {
      this.planned.push({ step, method: req.method ?? 'POST', url: req.url, fields: (req.body?.fields ?? []).map(([k, v]) => [k, v && typeof v === 'object' ? (v.path ? `@${v.path}` : '<empty file>') : v]) });
      this.log(`[dry-run] would ${step}: ${req.method ?? 'POST'} ${new URL(req.url).pathname}`);
      return fake;
    }
    const res = await this.http.request({ method: 'POST', ...req });
    if (res.status >= 400) {
      let reason = '';
      try { reason = JSON.parse(res.text).error_text ?? ''; } catch { /* not JSON */ }
      throw new PublishError(`${step} failed: HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
    }
    return res;
  }

  async login(username, password) {
    const loginUrl = this.url('/login/');
    const page = await this.http.request({ url: loginUrl });
    if (page.status === 403) throw new PublishError('the sign-in page refused this client (HTTP 403): the site may block this User-Agent');
    const form = findForm(page.text, { hasField: 'password' });
    if (!form) throw new PublishError('sign-in form not found on /login/: the site changed?');
    const fields = formEntries(form)
      .filter((e) => !e.file && e.name !== 'email' && e.name !== 'password')
      .map((e) => [e.name, e.value]);
    fields.push(['email', username], ['password', password]);
    const action = form.attrs.action ? new URL(form.attrs.action, page.url).toString() : page.url;
    const res = await this.http.request({ method: 'POST', url: action, headers: { Referer: page.url }, body: { type: 'form', fields } });
    if (res.status >= 400) throw new PublishError(`sign-in failed: HTTP ${res.status}`);
    if (/incorrect login|wrong (password|e-?mail)|invalid (login|credentials)/i.test(res.text)) {
      throw new PublishError('sign-in failed: wrong e-mail/username or password');
    }
    // Whether it worked shows on the edit page (it redirects to /login/ if not).
  }

  async openProduct() {
    const res = await this.http.request({ url: this.url(`/p/${this.productId}/edit`) });
    if (res.status === 404) throw new PublishError(`product ${this.productId} not found`);
    if (res.status >= 400) throw new PublishError(`reading the edit page failed: HTTP ${res.status}`);
    if (looksLikeLoginPage(res.text, res.url)) {
      throw new PublishError('not signed in: the edit page redirected to the sign-in page (wrong credentials, or the account needs a manual sign-in once?)');
    }
    const ctx = parseEditPage(res.text, { baseUrl: this.baseUrl, productId: this.productId, url: res.url });
    if (!ctx.formAction) throw new PublishError(`the edit page of ${this.productId} has no product form: not your product, or the site changed?`);
    this.ctx = ctx;
    return ctx;
  }

  requireCtx(...keys) {
    if (!this.ctx) throw new Error('openProduct() first');
    const missing = keys.filter((k) => !this.ctx[k]);
    if (missing.length) throw new PublishError(`the edit page has no ${missing.join(', ')}: the site changed?`);
  }

  /** Active files of the product (what the product page offers). */
  async listFiles({ all = false } = {}) {
    if (!this.ctx.collectionId) return [];
    const q = new URLSearchParams({ format: 'json', collection_id: this.ctx.collectionId, perpage: '1000', ...(all ? { status: 'all', ignore_status_code: '1' } : { status: 'active', ignore_status_code: '0' }) });
    const res = await this.http.request({ url: this.url(`/p/${this.productId}/getfilesajax?${q}`), headers: { ...AJAX, Referer: this.ctx.editUrl } });
    const data = res.json();
    if (data.status !== 'success') throw new PublishError(`listing the files failed: status "${data.status ?? '?'}"`);
    return (data.files ?? []).filter((f) => all || String(f.active ?? '1') === '1');
  }

  /**
   * Asks the store for an upload ticket: a short-lived signed file server URL
   * plus the ids that have to be sent along with the file.
   */
  async uploadTicket(name) {
    const res = await this.write(`request an upload ticket for ${name}`, { url: this.ctx.uploadTicketUri, headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields: [['file_id', '']] } },
      { fake: { url: this.url('/dry-run-upload'), method: 'post', client_id: 'dry-run', owner_id: 'dry-run', collection_id: this.ctx.collectionId } });
    const ticket = res.fake ?? res.json();
    const missing = ['url', 'method', 'client_id', 'owner_id'].filter((k) => !ticket?.[k]);
    if (missing.length) throw new PublishError(`the upload ticket for ${name} has no ${missing.join(', ')}${ticket?.error_text ? `: ${ticket.error_text}` : ': the site changed?'}`);
    const url = new URL(ticket.url, this.baseUrl);
    if (url.protocol !== 'https:') throw new PublishError(`the upload ticket for ${name} has no https URL`);
    return { ...ticket, url: url.toString() };
  }

  /** Uploads a file to the file server and registers it with the product. Returns the file object. */
  async uploadFile(path, filename) {
    this.requireCtx('uploadTicketUri', 'addFileUri');
    const name = filename || path.split('/').pop();
    const ticket = await this.uploadTicket(name);
    const fields = [
      ['client_id', ticket.client_id],
      ['format', 'json'],
      ['owner_id', ticket.owner_id],
      ...(ticket.collection_id ? [['collection_id', ticket.collection_id]] : []),
      ['method', ticket.method],
      ['file', { path, filename: name }],
    ];
    const fakeId = `dry-run-${++this.fakeIds}`;
    const up = await this.write(`upload ${name}`, { url: ticket.url, body: { type: 'multipart', fields }, timeoutMs: 30 * 60_000 },
      { fake: { status: 'success', file: { id: fakeId, name, collection_id: this.ctx.collectionId || 'dry-run' } } });
    const upData = up.fake ?? up.json();
    if (upData.status !== 'success' || !upData.file) throw new PublishError(`uploading ${name} failed: status "${upData.status ?? '?'}"`);
    if (!this.ctx.collectionId && upData.file.collection_id) this.ctx.collectionId = String(upData.file.collection_id);

    const reg = await this.write(`register ${name}`, { url: this.ctx.addFileUri, headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields: fileFields(upData.file) } },
      { fake: { status: 'ok', file: upData.file } });
    const regData = reg.fake ?? reg.json();
    if (regData.status !== 'ok') throw new PublishError(`registering ${name} failed: status "${regData.status ?? '?'}"${regData.error_text ? `: ${regData.error_text}` : ''}`);
    const file = regData.file ?? upData.file;
    if (!file.id) throw new PublishError(`registering ${name} returned no file id`);
    return file;
  }

  /** Adds an external download link (the "add an URL here" button). Returns the file object. */
  async addLink(link, { filename, description } = {}) {
    const fields = [['project_id', this.productId], ['u', link]];
    if (filename) fields.push(['fn', filename]);
    if (description) fields.push(['fd', description]);
    const fakeId = `dry-run-${++this.fakeIds}`;
    const res = await this.write(`add link ${link}`, { url: this.url('/file/link/'), headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields } },
      { fake: { file: { id: fakeId, name: filename || link.split('/').pop(), collection_id: this.ctx.collectionId || 'dry-run' } } });
    const data = res.fake ?? res.json();
    const file = data?.file;
    if (!file?.id) throw new PublishError(`adding the link ${link} failed: the site rejected the URL`);
    if (!this.ctx.collectionId && file.collection_id) this.ctx.collectionId = String(file.collection_id);
    return file;
  }

  /** Sets a file's version, description and/or "OCS compatible" flag. */
  async updateFile(fileId, { version, description, ocsCompatible } = {}) {
    this.requireCtx('updateFileUri');
    const fields = [['file_id', fileId]];
    if (version != null) fields.push(['file_version', version]);
    if (description != null) fields.push(['file_description', description]);
    if (ocsCompatible != null) fields.push(['ocs_compatible', ocsCompatible ? '1' : '0']);
    if (fields.length === 1) return;
    const res = await this.write(`update file ${fileId}`, { url: this.ctx.updateFileUri, headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields } }, { fake: { status: 'ok' } });
    const data = res.fake ?? res.json();
    if (data.status !== 'ok') throw new PublishError(`updating file ${fileId} failed: status "${data.status ?? '?'}"${data.error_text ? `: ${data.error_text}` : ''}`);
  }

  /** The file tag groups (package type, architecture, ...) of the product's category. */
  async tagGroups(fileId) {
    if (!this.ctx.categoryId) return [];
    const q = new URLSearchParams({ project_cat_id: this.ctx.categoryId, ...(fileId && !String(fileId).startsWith('dry-run') ? { file_id: String(fileId) } : {}) });
    const res = await this.http.request({ url: this.url(`/p/${this.productId}/gettaggroupsforcatajax?${q}`), headers: { ...AJAX, Referer: this.ctx.editUrl } });
    if (res.status >= 400) throw new PublishError(`reading the file tag groups failed: HTTP ${res.status}`);
    return res.json();
  }

  /** Sets the tags of one tag group for a file (replaces that group's tags). */
  async setFileTags(fileId, groupId, tagIds, multi) {
    this.requireCtx('updateFileTagUri');
    const fields = [['file_id', fileId], ['tag_group_id', groupId]];
    if (multi) for (const t of tagIds) fields.push(['tag_id[]', t]);
    else fields.push(['tag_id', tagIds[0] ?? '']);
    const res = await this.write(`tag file ${fileId} (group ${groupId})`, { url: this.ctx.updateFileTagUri, headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields } }, { fake: { status: 'ok' } });
    const data = res.fake ?? res.json();
    if (data.status !== 'ok') throw new PublishError(`tagging file ${fileId} failed: status "${data.status ?? '?'}"`);
  }

  /**
   * Archives a file. "delete" is the edit page's delete button: the file
   * leaves the product page, the site keeps it archived with its download
   * count. "ocs-incompatible" unticks "OCS compatible": the file stays on the
   * product page but apps (Get New Stuff, Discover) stop offering it.
   */
  async archiveFile(fileId, method = 'delete') {
    if (method === 'ocs-incompatible') return this.updateFile(fileId, { ocsCompatible: false });
    this.requireCtx('deleteFileUri');
    const res = await this.write(`archive file ${fileId}`, { url: this.ctx.deleteFileUri, headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields: [['file_id', fileId]] } }, { fake: { status: 'ok' } });
    const data = res.fake ?? res.json();
    if (data.status !== 'ok') throw new PublishError(`archiving file ${fileId} failed: status "${data.status ?? '?'}"${data.error_text ? `: ${data.error_text}` : ''}`);
  }

  /** Adds a changelog entry, or replaces the text of the entry with the same title. */
  async saveChangelog(title, text) {
    const q = new URLSearchParams({ format: 'json', ignore_status_code: '1' });
    const list = await this.http.request({ url: this.url(`/p/${this.productId}/getupdatesajax?${q}`), headers: { ...AJAX, Referer: this.ctx.editUrl } });
    const data = list.json();
    if (data.status !== 'success') throw new PublishError(`reading the changelog failed: status "${data.status ?? '?'}"`);
    const existing = (data.updates ?? []).find((u) => (u.raw_title ?? u.title) === title);
    const fields = [['title', title], ['text', text], ['update_id', existing?.project_update_id ?? '']];
    const res = await this.write(`${existing ? 'update' : 'add'} changelog "${title}"`, { url: this.url(`/p/${this.productId}/saveupdateajax`), headers: { ...AJAX, Referer: this.ctx.editUrl }, body: { type: 'form', fields } }, { fake: { status: 'success' } });
    const saved = res.fake ?? res.json();
    if (saved.status !== 'success') throw new PublishError(`saving the changelog failed: status "${saved.status ?? '?'}"`);
    return existing ? 'updated' : 'added';
  }

  /**
   * Sets the product's Version field. The edit page saves that field only
   * together with the whole product form, so the form goes back exactly as a
   * browser would send it, with only the version changed, and is read back
   * to check that nothing else changed.
   */
  async setProductVersion(version) {
    const before = await this.openProduct();
    if (before.version === version) return { changed: false, previous: before.version };
    const fields = before.formEntries.filter((e) => !e.file).map((e) => [e.name, e.name === 'version' ? version : e.value]);
    if (!fields.some(([k]) => k === 'version')) throw new PublishError('the product form has no version field: the site changed?');
    const res = await this.write(`set product version ${before.version ?? '(none)'} -> ${version}`, { url: before.formAction, headers: { Referer: before.editUrl }, body: { type: 'multipart', fields } }, { fake: true });
    if (this.dryRun) return { changed: true, previous: before.version };
    if (res.status >= 400) throw new PublishError(`saving the product failed: HTTP ${res.status}`);
    const after = await this.openProduct();
    if (after.version !== version) {
      throw new PublishError(`saving the product version failed: the edit page still shows "${after.version}" (the form was rejected?)`);
    }
    const strip = (c) => c.formEntries.filter((e) => !e.file && e.name !== 'version').map((e) => `${e.name}=${e.value}`);
    const a = strip(before), b = strip(after);
    const changed = [...new Set([...a.filter((x) => !b.includes(x)), ...b.filter((x) => !a.includes(x))].map((x) => x.split('=')[0]))];
    if (changed.length) throw new PublishError(`saving the product version also changed: ${changed.join(', ')}. Check the edit page.`);
    return { changed: true, previous: before.version };
  }
}

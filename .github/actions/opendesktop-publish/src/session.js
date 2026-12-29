// A tiny HTTP session on top of fetch: a cookie jar, manual redirects (so
// cookies set on a redirect are kept), retries for transient errors, and a
// fixed, honest User-Agent.

import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';

export class HttpError extends Error {
  constructor(message, { status, url } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

export class CookieJar {
  constructor() { this.cookies = new Map(); }

  /** Stores cookies from a response; domain scoping is kept simple (one site family). */
  store(url, headers) {
    const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    const host = new URL(url).hostname;
    for (const line of list) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let domain = host;
      let expired = false;
      for (const a of attrs) {
        const [k, v = ''] = a.split('=');
        const key = k.trim().toLowerCase();
        if (key === 'domain' && v.trim()) domain = v.trim().replace(/^\./, '').toLowerCase();
        if (key === 'max-age' && Number(v) <= 0) expired = true;
        if (key === 'expires' && Date.parse(v) < Date.now()) expired = true;
      }
      const id = `${domain}\t${name}`;
      if (expired || value === '' || value === 'deleted') this.cookies.delete(id);
      else this.cookies.set(id, { domain, name, value });
    }
  }

  set(domain, name, value) { this.cookies.set(`${domain}\t${name}`, { domain, name, value }); }

  header(url) {
    const host = new URL(url).hostname;
    const parts = [];
    for (const c of this.cookies.values()) {
      if (host === c.domain || host.endsWith(`.${c.domain}`)) parts.push(`${c.name}=${c.value}`);
    }
    return parts.join('; ');
  }
}

/**
 * Body helpers. A request body is described as data so tests and the dry-run
 * mode can inspect it without sending anything:
 *   { type: 'form', fields: [[name, value], ...] }            urlencoded
 *   { type: 'multipart', fields: [[name, value | {path} | {empty:true}], ...] }
 */
export async function encodeBody(body) {
  if (!body) return undefined;
  if (body.type === 'form') {
    const p = new URLSearchParams();
    for (const [k, v] of body.fields) p.append(k, v == null ? '' : String(v));
    return p;
  }
  if (body.type === 'multipart') {
    const fd = new FormData();
    for (const [k, v] of body.fields) {
      if (v && typeof v === 'object' && v.path) {
        fd.append(k, await openAsBlob(v.path, { type: v.contentType || 'application/octet-stream' }), v.filename || basename(v.path));
      } else if (v && typeof v === 'object' && v.empty) {
        // What a browser sends for a file input with nothing chosen.
        fd.append(k, new File([], '', { type: 'application/octet-stream' }));
      } else {
        fd.append(k, v == null ? '' : String(v));
      }
    }
    return fd;
  }
  throw new Error(`unknown body type ${body.type}`);
}

export class Session {
  constructor({ userAgent, fetchImpl = globalThis.fetch, retries = 2, timeoutMs = 60_000, log = () => {} } = {}) {
    if (!userAgent) throw new Error('userAgent is required');
    this.userAgent = userAgent;
    this.fetch = fetchImpl;
    this.retries = retries;
    this.timeoutMs = timeoutMs;
    this.log = log;
    this.jar = new CookieJar();
  }

  /**
   * Sends a request and follows redirects. Returns
   * { status, url, headers, text, json() }. Never throws for HTTP status
   * codes; callers decide what counts as success.
   */
  async request({ method = 'GET', url, headers = {}, body, timeoutMs, maxRedirects = 10 }) {
    let currentUrl = url;
    let currentMethod = method;
    let currentBody = body;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const res = await this.#send(currentMethod, currentUrl, headers, currentBody, timeoutMs);
      this.jar.store(currentUrl, res.headers);
      const loc = res.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
        await res.arrayBuffer().catch(() => {});
        currentUrl = new URL(loc, currentUrl).toString();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod !== 'GET' && currentMethod !== 'HEAD')) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        continue;
      }
      const text = await res.text();
      return {
        status: res.status,
        url: currentUrl,
        headers: res.headers,
        text,
        json() {
          try { return JSON.parse(text); } catch { throw new HttpError(`expected JSON from ${new URL(currentUrl).pathname} (HTTP ${res.status})`, { status: res.status, url: currentUrl }); }
        },
      };
    }
    throw new HttpError(`too many redirects for ${url}`, { url });
  }

  async #send(method, url, headers, body, timeoutMs) {
    let lastErr;
    // Only idempotent requests are retried; a repeated POST could upload twice.
    const attempts = method === 'GET' ? this.retries + 1 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        const h = { 'User-Agent': this.userAgent, ...headers };
        const cookie = this.jar.header(url);
        if (cookie) h.Cookie = cookie;
        const res = await this.fetch(url, {
          method,
          headers: h,
          body: await encodeBody(body),
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
        });
        if (method === 'GET' && res.status >= 500 && i < attempts - 1) {
          lastErr = new HttpError(`HTTP ${res.status}`, { status: res.status, url });
          await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
          continue;
        }
        return res;
      } catch (e) {
        lastErr = e;
        if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      }
    }
    throw lastErr;
  }
}

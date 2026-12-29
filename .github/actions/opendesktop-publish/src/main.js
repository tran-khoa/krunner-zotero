// GitHub Actions entry point. Reads inputs from INPUT_* variables and writes
// outputs to $GITHUB_OUTPUT, so it needs no npm packages at run time.

import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readConfig, ConfigError } from './config.js';
import { publish, summaryMarkdown } from './publish.js';

export function input(name) {
  return process.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '';
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  const v = String(value);
  if (!file) { console.log(`output ${name}=${v}`); return; }
  const delim = `ghadelim_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delim}\n${v}\n${delim}\n`);
}

function mask(value) {
  if (value && process.env.GITHUB_ACTIONS) console.log(`::add-mask::${value}`);
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

async function main() {
  mask(input('password'));
  let cfg;
  try {
    cfg = readConfig(input);
  } catch (e) {
    if (e instanceof ConfigError) { console.log(`::error title=opendesktop-publish::${esc(e.message)}`); process.exitCode = 1; return; }
    throw e;
  }
  try {
    const r = await publish(cfg, { warn: (m) => console.log(`::warning title=opendesktop-publish::${esc(m)}`) });
    setOutput('product-url', r.productUrl);
    setOutput('file-ids', JSON.stringify(r.files.map((f) => f.id)));
    setOutput('files', JSON.stringify(r.files.map(({ id, name, action }) => ({ id, name, action }))));
    setOutput('archived-file-ids', JSON.stringify(r.archived.map((f) => f.id)));
    setOutput('previous-version', r.previousVersion ?? '');
    if (cfg.summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(r));
  } catch (e) {
    // Messages never contain the password or cookies; stack traces stay out of the log.
    console.log(`::error title=opendesktop-publish::${esc(e.message)}`);
    if (process.env.RUNNER_DEBUG) console.log(e.stack);
    process.exitCode = 1;
  }
}

await main();

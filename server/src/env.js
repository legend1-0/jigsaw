// Load server/.env ourselves (instead of node --env-file) so Windows quirks
// don't silently switch payments off: a UTF-8/UTF-16 byte-order mark, CRLF
// line endings, quotes, spaces around "=". Never prints values.

import fs from 'node:fs';

/** Parse .env text into an object. */
export function parseEnv(text) {
  const out = {};
  const clean = text.replace(/^﻿/, '').replace(/\u0000/g, ''); // BOM, and UTF-16 zero bytes
  for (const raw of clean.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim().replace(/^export\s+/, '');
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

/** Load the file into process.env (existing non-empty values win). Returns a short report. */
export function loadEnvFile(path) {
  let text;
  try {
    const buf = fs.readFileSync(path);
    // UTF-16 LE with BOM (what Windows PowerShell's `>` writes).
    text = buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
  } catch {
    return { found: false, keys: [] };
  }
  const vars = parseEnv(text);
  for (const [k, v] of Object.entries(vars)) if (!process.env[k]) process.env[k] = v;
  return { found: true, keys: Object.keys(vars) };
}

/** Human explanation of why payments are off, without revealing the key. */
export function explainBachsKey(report, key) {
  if (!report.found) return 'no server/.env file found';
  if (!report.keys.includes('BACHS_API_KEY')) return `.env has no BACHS_API_KEY line (found: ${report.keys.join(', ') || 'nothing readable'})`;
  if (!key) return 'BACHS_API_KEY in .env is empty';
  if (!/^sk_(sandbox|live)_/.test(key)) return `BACHS_API_KEY does not start with sk_sandbox_ or sk_live_ (starts with "${key.slice(0, 4)}…")`;
  return null;
}

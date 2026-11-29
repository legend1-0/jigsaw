import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, loadEnvFile, explainBachsKey } from '../src/env.js';

test('parses BOM, CRLF, quotes, comments and spaces', () => {
  const v = parseEnv('﻿BACHS_API_KEY = "sk_sandbox_abc"\r\n# comment\r\nPUBLIC_URL=\r\nexport X=1\r\n');
  assert.deepEqual(v, { BACHS_API_KEY: 'sk_sandbox_abc', PUBLIC_URL: '', X: '1' });
});

test('reads a UTF-16 file written by Windows PowerShell', () => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'env-')), '.env');
  fs.writeFileSync(p, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ZZ_TEST_KEY=hello\r\n', 'utf16le')]));
  const r = loadEnvFile(p);
  assert.ok(r.found);
  assert.equal(process.env.ZZ_TEST_KEY, 'hello');
});

test('explains why payments are off without leaking the key', () => {
  assert.match(explainBachsKey({ found: false, keys: [] }, ''), /no server\/.env/);
  assert.match(explainBachsKey({ found: true, keys: ['OTHER'] }, ''), /no BACHS_API_KEY/);
  assert.match(explainBachsKey({ found: true, keys: ['BACHS_API_KEY'] }, ''), /empty/);
  const msg = explainBachsKey({ found: true, keys: ['BACHS_API_KEY'] }, 'pk_secret_value_123');
  assert.match(msg, /does not start/);
  assert.ok(!msg.includes('secret_value'));
  assert.equal(explainBachsKey({ found: true, keys: ['BACHS_API_KEY'] }, 'sk_sandbox_x'), null);
});

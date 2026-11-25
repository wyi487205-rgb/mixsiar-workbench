import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../server/index.mjs';
import { findRscriptCandidates, rEnvironment } from '../server/runtime.mjs';
import { defaultConfig, example } from '../shared/model.mjs';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mixsiar-test-'));
  const dataDir = join(directory, 'jobs');
  const staticDirectory = join(directory, 'static');
  const settings = { dataDir, staticDirectory, checkRuntime: false, executable: process.execPath, environment: process.env, ...options };
  let app;
  t.after(async () => {
    try { await app?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  async function start() {
    app = await createApplication(settings);
    await once(app.server.listen(0, '127.0.0.1'), 'listening');
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    return { app, request: (route, init) => fetch(origin + route, init) };
  }
  return { directory, dataDir, staticDirectory, settings, start };
}

function jsonRequest(method, value, headers = {}) {
  return { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) };
}

function stubRscript(t, script) {
  const spawn = childProcess.spawn;
  let worker;
  t.mock.method(childProcess, 'spawn', (executable, args, options) => {
    if (executable !== process.execPath || args[0] !== '--vanilla') return spawn(executable, args, options);
    const child = spawn(executable, ['-e', script, ...args.slice(1)], options);
    if (args[2]) worker = child;
    return child;
  });
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  return () => worker;
}

function submit(request, input = example, key = 'sample-request-0001') {
  return request('/api/jobs', jsonRequest('POST', input, { 'Idempotency-Key': key }));
}

async function completedJob(request, id) {
  const deadline = Date.now() + 3000;
  do {
    const response = await request(`/api/jobs/${id}`);
    assert.equal(response.status, 200);
    const job = await response.json();
    if (job.finishedAt) return job;
    await delay(15);
  } while (Date.now() < deadline);
  assert.fail(`Job ${id} did not finish`);
}

test('static files serve JavaScript modules with a browser-compatible MIME type', async t => {
  const { staticDirectory, start } = await fixture(t);
  await mkdir(staticDirectory);
  const files = {
    'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'app.mjs': 'text/javascript; charset=utf-8',
    'theme.css': 'text/css; charset=utf-8', 'icon.svg': 'image/svg+xml', 'font.woff2': 'font/woff2',
    'dataset.json': 'application/json; charset=utf-8', 'table.csv': 'text/csv; charset=utf-8', 'guide.md': 'text/markdown; charset=utf-8',
    'chart.pdf': 'application/pdf', 'session.txt': 'text/plain; charset=utf-8', 'run.log': 'text/plain; charset=utf-8',
  };
  for (const file of Object.keys(files)) await writeFile(join(staticDirectory, file), `fixture ${file}`);
  const { request } = await start();
  for (const [file, mime] of Object.entries(files)) {
    const response = await request(file === 'index.html' ? '/' : `/${file}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mime, file);
    assert.equal(await response.text(), `fixture ${file}`);
  }
  const head = await request('/app.mjs', { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), files['app.mjs']);
  assert.equal(await head.text(), '');
  for (const path of ['/%ZZ', '/%C3%28']) {
    const response = await request(path);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: '请求路径编码无效。' });
  }
});

test('draft GET and PUT retain the newest snapshot across requests', async t => {
  const { start } = await fixture(t);
  const { request } = await start();
  const initial = await request('/api/draft');
  assert.equal(initial.status, 200);
  assert.equal(await initial.json(), null);
  const draft = { updatedAt: 2, selected: 'field', drafts: { field: {
    isotopes: 'd13C,d15N', config: Object.fromEntries(Object.entries(defaultConfig).map(([key, value]) => [key, String(value)])),
    tables: example.tables,
  } } };
  const saved = await request('/api/draft', jsonRequest('PUT', draft));
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { saved: true });
  for (const updatedAt of [1, 2]) {
    const stale = await request('/api/draft', jsonRequest('PUT', { ...draft, updatedAt }));
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /较新的草稿/);
  }
  const invalid = await request('/api/draft', jsonRequest('PUT', { ...draft, selected: 'missing' }));
  assert.equal(invalid.status, 422);
  await invalid.json();
  assert.deepEqual(await (await request('/api/draft')).json(), draft);
});

test('submitting a job is idempotent, and its actual artifacts and log are available over HTTP', async t => {
  const worker = stubRscript(t, `
    const { writeFileSync } = require('node:fs');
    process.stdin.once('data', () => {
      writeFileSync('result.json', JSON.stringify({ summary: [{ mean: 0.5 }] }));
      writeFileSync('isospace.pdf', '%PDF single');
      writeFileSync('isospace_1_2.pdf', '%PDF pair');
      writeFileSync('isospace_1_5.pdf', '%PDF excluded');
      process.stdout.write('开始模型\\n完成\\n');
      process.stdin.pause();
    });
  `);
  const { dataDir, start } = await fixture(t);
  const { request } = await start();
  const response = await submit(request);
  assert.equal(response.status, 202);
  const { id, duplicate, key, hash } = await response.json();
  assert.equal(duplicate, false);
  assert.equal(key, undefined);
  assert.equal(hash, undefined);
  const route = `/api/jobs/${id}`;
  const log = await request(`${route}/log`);
  assert.equal(log.status, 200);
  assert.deepEqual(await log.json(), { exists: false, text: '', truncated: false, bytes: 0 });
  const resultBefore = await request(`${route}/result`);
  assert.equal(resultBefore.status, 409);
  await resultBefore.json();
  assert.deepEqual(await (await request(`${route}/input`)).json(), example);

  const repeated = await submit(request);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json().then(({ id, duplicate }) => ({ id, duplicate })), { id, duplicate: true });
  const conflict = await submit(request, { ...example, config: { ...defaultConfig, seed: 2 } });
  assert.equal(conflict.status, 409);
  await conflict.json();
  const invalid = await submit(request, { ...example, config: { ...defaultConfig, burn: 1 } });
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).errors[0].field, 'burn');
  const missing = await request('/api/jobs/00000000-0000-4000-8000-000000000000/log');
  assert.equal(missing.status, 404);
  await missing.json();

  worker().stdin.end('start');
  const job = await completedJob(request, id);
  assert.equal(job.status, 'succeeded', job.error);
  assert.deepEqual(job.result, { summary: [{ mean: 0.5 }] });
  assert.deepEqual(await (await request(`${route}/result`)).json(), job.result);
  assert.deepEqual(job.artifacts, ['config.json', 'discrimination.csv', 'input.json', 'isospace.pdf', 'isospace_1_2.pdf', 'mixture.csv', 'result.json', 'run.log', 'source.csv']);
  assert.equal((await (await request('/api/jobs')).json())[0].artifacts, undefined);

  for (const [file, content] of [['isospace.pdf', '%PDF single'], ['isospace_1_2.pdf', '%PDF pair'], ['run.log', '开始模型\n完成\n']]) {
    const download = await request(`${route}/files/${file}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), `attachment; filename="${file}"`);
    assert.equal(await download.text(), content);
  }
  for (const file of ['trace_global.pdf', 'isospace_1_5.pdf', 'status.json']) {
    const missingArtifact = await request(`${route}/files/${file}`);
    assert.equal(missingArtifact.status, 404);
    await missingArtifact.json();
  }
  assert.deepEqual(await (await request(`${route}/log`)).json(), { exists: true, text: '开始模型\n完成\n', truncated: false, bytes: 20 });

  const tail = 'y'.repeat(65535) + '\n';
  const path = join(dataDir, id, 'run.log');
  await writeFile(path, 'discarded\n' + tail);
  assert.deepEqual(await (await request(`${route}/log`)).json(), { exists: true, text: tail, truncated: true, bytes: 65536 });
  const utf8Tail = '中'.repeat(21845);
  await writeFile(path, 'discarded\n开' + utf8Tail);
  assert.deepEqual(await (await request(`${route}/log`)).json(), { exists: true, text: utf8Tail, truncated: true, bytes: 65535 });
});

test('job logs retry transient errors and keep writing after a permanent error', { timeout: 5000 }, async t => {
  const worker = stubRscript(t, `
    const { writeFileSync } = require('node:fs');
    process.stdout.write('retry\\n');
    process.stderr.write('discard\\n');
    process.stdin.once('data', () => {
      writeFileSync('result.json', JSON.stringify({ summary: [{ mean: 0.5 }] }));
      process.stdout.write('later\\n');
      process.stdin.pause();
    });
  `);
  const appendFile = fs.appendFile;
  const transient = ['EBUSY', 'EPERM', 'EACCES'];
  const { promise: retried, resolve: resolveRetry } = Promise.withResolvers();
  t.mock.method(fs, 'appendFile', async (path, value) => {
    const code = value === 'retry\n' ? transient.shift() : value === 'discard\n' ? 'EIO' : undefined;
    if (code) throw Object.assign(new Error(code), { code });
    await appendFile(path, value);
    if (value === 'retry\n') resolveRetry();
  });
  syncBuiltinESMExports();
  const { promise: warned, resolve: resolveWarning } = Promise.withResolvers();
  const warning = t.mock.method(console, 'warn', (...args) => resolveWarning(args));
  const { start } = await fixture(t);
  const { request } = await start();
  const response = await submit(request);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const [[message, error]] = await Promise.all([warned, retried]);
  assert.match(message, new RegExp(id));
  assert.equal(error.code, 'EIO');
  worker().stdin.end('finish');

  const job = await completedJob(request, id);
  assert.equal(job.status, 'succeeded', job.error);
  assert.equal(warning.mock.callCount(), 1);
  assert.deepEqual(await (await request(`/api/jobs/${id}/log`)).json(), {
    exists: true, text: 'retry\nlater\n', truncated: false, bytes: 12,
  });
});

for (const [label, content] of [['empty', ''], ['corrupt', '123 stale'], ['zero PID', '0'], ['out-of-range PID', '999999999999'], ['dead PID', '2147483647']]) {
  test(`startup recovers a lock with ${label} content and rejects a live owner`, async t => {
    const { dataDir, settings, start } = await fixture(t);
    await mkdir(dataDir);
    const lock = join(dataDir, '.server.lock');
    await writeFile(lock, content);
    const { app, request } = await start();
    assert.equal(await readFile(lock, 'utf8'), String(process.pid));
    assert.deepEqual(await (await request('/api/jobs')).json(), []);
    await writeFile(lock, ` ${process.pid}\n`);
    await assert.rejects(createApplication(settings), /任务目录已被另一个服务使用/);
    assert.equal(await readFile(lock, 'utf8'), ` ${process.pid}\n`);
    await app.close();
    await assert.rejects(readFile(lock), { code: 'ENOENT' });
  });
}

test('an empty or corrupt lock has one owner when several servers start together', async t => {
  for (const content of ['', 'corrupt']) {
    const { dataDir, settings } = await fixture(t);
    await mkdir(dataDir);
    await writeFile(join(dataDir, '.server.lock'), content);
    const starts = await Promise.allSettled(Array.from({ length: 8 }, () => createApplication(settings)));
    const owners = starts.filter(result => result.status === 'fulfilled');
    try {
      assert.equal(owners.length, 1);
      for (const loser of starts.filter(result => result.status === 'rejected')) {
        assert.match(loser.reason.message, /任务目录已被另一个服务使用/);
      }
    } finally {
      await Promise.all(owners.map(({ value }) => value.close()));
    }
  }
});

test('startup skips a corrupt status file and still recovers other job records', async t => {
  const { dataDir, start } = await fixture(t);
  const corrupt = '00000000-0000-4000-8000-000000000001';
  const healthy = '00000000-0000-4000-8000-000000000002';
  for (const id of [corrupt, healthy]) await mkdir(join(dataDir, id), { recursive: true });
  await writeFile(join(dataDir, corrupt, 'status.json'), '{ incomplete');
  await writeFile(join(dataDir, healthy, 'status.json'), JSON.stringify({ id: healthy, status: 'running', createdAt: '2026-11-24T20:00:00.000Z' }));
  const warning = t.mock.method(console, 'warn', () => {});
  const { request } = await start();
  const [job] = await (await request('/api/jobs')).json();
  assert.equal(job.id, healthy);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /服务器曾中断/);
  const missing = await request(`/api/jobs/${corrupt}`);
  assert.equal(missing.status, 404);
  await missing.json();
  assert.equal(warning.mock.callCount(), 1);
  assert.match(warning.mock.calls[0].arguments[0], new RegExp(corrupt));
});

test('getRuntimeStatus returns the same cached check as health and reflects runtime updates', async t => {
  stubRscript(t, `console.log(JSON.stringify({ ok: true, sampling: 'passed' }));`);
  const { start } = await fixture(t);
  const { app, request } = await start();
  const initial = app.getRuntimeStatus();
  assert.equal(app.getRuntimeStatus(), initial);
  assert.equal((await initial).ok, false);
  assert.deepEqual((await (await request('/api/health')).json()).runtime, await initial);
  const checked = app.setRuntime({ executable: process.execPath, environment: process.env });
  const updated = app.getRuntimeStatus();
  assert.notEqual(updated, initial);
  assert.equal(app.getRuntimeStatus(), updated);
  assert.deepEqual(await updated, { ok: true, sampling: 'passed', executable: process.execPath });
  assert.deepEqual(await checked, await updated);
  assert.deepEqual((await (await request('/api/health')).json()).runtime, await updated);
});

test('Windows runtime discovery finds private R versions and appends private libraries', { skip: process.platform !== 'win32' }, async t => {
  const { directory } = await fixture(t);
  const appData = join(directory, 'roaming');
  const practice = join(directory, 'local', 'IsotopePractice');
  const managed = join(appData, 'MixSIAR Workbench');
  const library = join(managed, 'r-library');
  const runtimeDirectory = join(directory, 'worker');
  const explicitLibrary = join(directory, 'explicit-library');
  const environmentLibrary = join(directory, 'environment-library');
  const override = join(directory, 'custom', 'Rscript.exe');
  const variables = { APPDATA: appData, LOCALAPPDATA: dirname(practice), ProgramFiles: join(directory, 'programs'),
    RSCRIPT: override, R_LIBS_USER: environmentLibrary, JAGS_HOME: '' };
  const previous = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    t.mock.restoreAll(); syncBuiltinESMExports();
  });
  Object.assign(process.env, variables);
  t.mock.method(childProcess, 'execFileSync', () => '');
  syncBuiltinESMExports();

  const older = join(managed, 'runtime', 'R-4.5.9', 'bin', 'Rscript.exe');
  const newer = join(managed, 'runtime', 'R-4.5.10', 'bin', 'Rscript.exe');
  for (const file of [older, newer]) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '');
  }
  await mkdir(join(managed, 'runtime', 'R-4.6.0'), { recursive: true });
  for (const version of ['4.5', '4.6']) await mkdir(join(library, version), { recursive: true });
  await writeFile(join(library, 'README'), 'ignored');

  assert.deepEqual(findRscriptCandidates(), [override, newer, older, 'Rscript']);
  delete process.env.RSCRIPT;
  assert.deepEqual(findRscriptCandidates(), [newer, older, 'Rscript']);
  assert.deepEqual(rEnvironment({ runtimeDirectory, library: explicitLibrary }).R_LIBS_USER.split(delimiter), [
    explicitLibrary, join(runtimeDirectory, 'library'), environmentLibrary, join(practice, 'R-library'), library, join(library, '4.6'), join(library, '4.5'),
  ]);
  assert.equal(rEnvironment({ runtimeDirectory, library: explicitLibrary, isolated: true }).R_LIBS_USER, explicitLibrary);
});

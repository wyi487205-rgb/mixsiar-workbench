import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PassThrough } from 'node:stream';
import { createApplication } from '../server/index.mjs';
import { runProcess } from '../desktop/setup-runtime.mjs';
import { handleJsonRpcMessage } from '../server/mcp-bridge.mjs';
import { findRscriptCandidates, rEnvironment } from '../server/runtime.mjs';
import { crc32 } from '../server/zip.mjs';
import { defaultConfig, example, normalize } from '../shared/model.mjs';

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

async function completedJob(request, id, timeout = 3000) {
  const deadline = Date.now() + timeout;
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

test('legacy /api/draft GET is read-only compatible and PUT returns 410', async t => {
  const { start } = await fixture(t);
  const { request } = await start();
  const initial = await request('/api/draft');
  assert.equal(initial.status, 200);
  const body = await initial.json();
  assert.equal(body.migrated, true);
  assert.deepEqual(body.items.map(item => item.sourceType), ['builtin-carbon']);

  const putRes = await request('/api/draft', jsonRequest('PUT', { updatedAt: 2 }));
  assert.equal(putRes.status, 410);
  assert.match((await putRes.json()).error, /\/api\/datasets/);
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
  assert.deepEqual(await (await request(`${route}/input`)).json(), { ...example, datasetId: null, notes: '' });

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

test('a single observation runs with process error only and reports the actual monitored parameters', {
  skip: process.env.MIXSIAR_BROWSER_TESTS !== '1',
}, async t => {
  const { start } = await fixture(t, { executable: findRscriptCandidates()[0], environment: rEnvironment() });
  const { request } = await start();
  const input = structuredClone(example);
  input.tables.mixture.splice(2);
  const response = await submit(request, input);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const job = await completedJob(request, id, 60000);
  assert.equal(job.status, 'succeeded', job.error);
  const model = await (await request(`/api/jobs/${id}/files/model.jags`)).text();
  assert.match(model, /Process only/);
  assert.doesNotMatch(model, /resid\.prop/);
  const { parameters, diagnostics, convergence } = job.result;
  assert.equal(parameters.error, 'process');
  assert.equal(convergence.monitoredParameters, diagnostics.length);
  assert.deepEqual(diagnostics.map(row => row.parameter).sort(),
    ['deviance', 'loglik', 'p.global[1]', 'p.global[2]', 'p.global[3]']);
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

function parseZipEntries(buffer) {
  const eocdOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, 'EOCD signature missing');
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const out = [];
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(buffer.readUInt32LE(ptr), 0x02014b50, 'Central directory signature');
    const flags = buffer.readUInt16LE(ptr + 8);
    assert.equal(flags & 0x0800, 0x0800, 'UTF-8 filename flag should be set');
    const expectedCrc = buffer.readUInt32LE(ptr + 16);
    const size = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, 'Local header signature');
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buffer.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data), expectedCrc, `CRC32 mismatch for ${name}`);
    out.push({ name, data });
  }
  return out;
}

test('datasets migrate once from legacy draft, support CRUD/409/empty-restart, and restore builtins', async t => {
  const { dataDir, settings } = await fixture(t);
  await mkdir(dataDir, { recursive: true });
  const legacyDraft = {
    updatedAt: 1700000000000,
    selected: 'imported',
    drafts: {
      carbon: {
        isotopes: 'd13C, d15N',
        config: Object.fromEntries(Object.entries(defaultConfig).map(([k, v]) => [k, String(v)])),
        tables: example.tables,
      },
      imported: {
        name: '遗留导入样本',
        isotopes: 'd15N',
        config: { ...Object.fromEntries(Object.entries(defaultConfig).map(([k, v]) => [k, String(v)])), seed: '42' },
        tables: {
          mixture: [['Sample', 'd15N'], ['M1', 5.1], ['M2', 6.2]],
          sources: [['Source', 'Meand15N', 'SDd15N', 'n'], ['S1', 2, 0.5, 10], ['S2', 9, 0.7, 12]],
          discrimination: [['Source', 'Meand15N', 'SDd15N'], ['S1', 0, 0], ['S2', 0, 0]],
        },
      },
    },
  };
  await writeFile(join(dataDir, 'workbench-draft.json'), JSON.stringify(legacyDraft));

  let app = await createApplication(settings);
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  let origin = `http://127.0.0.1:${app.server.address().port}`;
  let req = (route, init) => fetch(origin + route, init);

  // Backup workbench-draft.json must still exist
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'workbench-draft.json'), 'utf8')), legacyDraft);

  const listRes = await (await req('/api/datasets')).json();
  assert.deepEqual(listRes.items.map(i => i.sourceType).sort(), ['builtin-carbon', 'imported']);
  const importedMeta = listRes.items.find(i => i.sourceType === 'imported');
  assert.equal(importedMeta.name, '遗留导入样本');
  assert.equal(listRes.selectedId, importedMeta.id);

  // Create custom dataset
  const createdRes = await req('/api/datasets', jsonRequest('POST', {
    name: '新实验数据集',
    isotopes: ['d13C', 'd15N'],
    tables: example.tables,
    config: defaultConfig,
    notes: '# 备注\n测试说明',
    select: true,
  }));
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.equal(created.revision, 1);

  // Update with expectedRevision and trigger 409 on stale revision
  const updatedRes = await req(`/api/datasets/${created.id}`, jsonRequest('PUT', {
    expectedRevision: 1,
    name: '新实验数据集 v2',
    notes: '# 备注\n已更新',
  }));
  assert.equal(updatedRes.status, 200);
  const updated = await updatedRes.json();
  assert.equal(updated.revision, 2);

  const conflictRes = await req(`/api/datasets/${created.id}`, jsonRequest('PUT', {
    expectedRevision: 1,
    name: '冲突名称',
  }));
  assert.equal(conflictRes.status, 409);
  const conflictBody = await conflictRes.json();
  assert.equal(conflictBody.currentRevision, 2);
  assert.equal(conflictBody.dataset.name, '新实验数据集 v2');

  // Duplicate dataset
  const dupRes = await req(`/api/datasets/${created.id}/duplicate`, jsonRequest('POST', {}));
  assert.equal(dupRes.status, 201);
  const dup = await dupRes.json();
  assert.notEqual(dup.id, created.id);
  assert.equal(dup.sourceType, 'custom');
  assert.equal(dup.notes, '# 备注\n已更新');

  // Delete ALL datasets
  const allAfterDup = await (await req('/api/datasets')).json();
  for (const item of allAfterDup.items) {
    const del = await req(`/api/datasets/${item.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  }
  const emptyList = await (await req('/api/datasets')).json();
  assert.equal(emptyList.items.length, 0);
  assert.equal(emptyList.selectedId, null);

  // Restart server on same dataDir -> must stay empty!
  await app.close();
  app = await createApplication(settings);
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  origin = `http://127.0.0.1:${app.server.address().port}`;
  req = (route, init) => fetch(origin + route, init);

  const afterRestart = await (await req('/api/datasets')).json();
  assert.equal(afterRestart.items.length, 0);
  assert.equal(afterRestart.selectedId, null);

  // Restoring the teaching example preserves the user's custom dataset.
  const customAfter = await (await req('/api/datasets', jsonRequest('POST', {
    name: '用户保留集', isotopes: ['d13C'], tables: example.tables, select: true,
  }))).json();
  const restoreRes = await (await req('/api/datasets/restore-builtins', { method: 'POST' })).json();
  assert.equal(restoreRes.restored.length, 1);
  assert.deepEqual(restoreRes.items.map(i => i.sourceType).sort(), ['builtin-carbon', 'custom']);
  assert.ok(restoreRes.items.some(i => i.id === customAfter.id));

  const changes = await (await req('/api/changes')).json();
  assert.ok(changes.changeSeq > 0);
  assert.ok(changes.datasetsSeq > 0);
  assert.equal(changes.selectedDatasetId, customAfter.id);

  await app.close();
});

test('jobs reject active deletion, enforce read locks, tombstone idempotency keys, and export valid UTF-8 ZIP', async t => {
  const worker = stubRscript(t, `
    const { writeFileSync } = require('node:fs');
    process.stdin.once('data', () => {
      writeFileSync('result.json', JSON.stringify({ summary: [{ mean: 0.42 }] }));
      writeFileSync('isospace.pdf', '%PDF-1.4');
      process.stdout.write('done\\n');
      process.stdin.pause();
    });
  `);
  const { dataDir, start } = await fixture(t);
  const { app, request } = await start();

  const submitRes = await submit(request, { ...example, datasetName: '龙岗测试', notes: '# 说明\n测试笔记' }, 'delete-export-key-0001');
  assert.equal(submitRes.status, 202);
  const { id } = await submitRes.json();

  // Active job cannot be deleted
  const activeDel = await request(`/api/jobs/${id}`, { method: 'DELETE' });
  assert.equal(activeDel.status, 409);

  while (!worker()) await delay(5);
  worker().stdin.end('go');
  const doneJob = await completedJob(request, id);
  assert.equal(doneJob.status, 'succeeded');
  assert.ok(doneJob.artifacts.includes('notes.md'));

  // Export ZIP and verify CRC32 + UTF-8 filenames + manifest.json + notes.md
  const exportRes = await request(`/api/jobs/${id}/export`);
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get('content-type'), 'application/zip');
  const zipBuf = Buffer.from(await exportRes.arrayBuffer());
  const entries = parseZipEntries(zipBuf);
  const entryNames = entries.map(e => e.name);
  for (const expectedName of ['input.json', 'config.json', 'mixture.csv', 'source.csv', 'discrimination.csv', 'result.json', 'run.log', 'notes.md', 'isospace.pdf', 'manifest.json']) {
    assert.ok(entryNames.includes(expectedName), `Missing ${expectedName} in ZIP`);
  }
  const manifest = JSON.parse(entries.find(e => e.name === 'manifest.json').data.toString('utf8'));
  assert.equal(manifest.jobId, id);
  assert.equal(manifest.datasetName, '龙岗测试');
  assert.equal(entries.find(e => e.name === 'notes.md').data.toString('utf8'), '# 说明\n测试笔记');

  // Read lock prevents deletion while active
  let deleteWhileLockedStatus;
  await app.jobs.withReadLock(id, async () => {
    const res = await request(`/api/jobs/${id}`, { method: 'DELETE' });
    deleteWhileLockedStatus = res.status;
  });
  assert.equal(deleteWhileLockedStatus, 409);

  // Terminal delete succeeds and cleans directory
  const deleting = app.jobs.delete(id);
  await assert.rejects(app.jobs.withReadLock(id, () => assert.fail('read entered a deleting job')), { status: 409 });
  await assert.rejects(app.jobs.delete(id), { status: 409 });
  assert.deepEqual(await deleting, { deleted: true, id });
  assert.equal((await request(`/api/jobs/${id}`)).status, 404);
  await assert.rejects(readFile(join(dataDir, id, 'status.json')), { code: 'ENOENT' });

  // Tombstone recognizes deleted idempotency key
  const replaySame = await submit(request, { ...example, datasetName: '龙岗测试', notes: '# 说明\n测试笔记' }, 'delete-export-key-0001');
  assert.equal(replaySame.status, 410);
  const replayDiff = await submit(request, { ...example, config: { ...defaultConfig, seed: 99 } }, 'delete-export-key-0001');
  assert.equal(replayDiff.status, 409);
});

test('AI takeover enforces token lifecycle, isolates desktop token & R env, and bridges MCP 2025-11-25 stdio', async t => {
  const worker = stubRscript(t, `
    const { writeFileSync } = require('node:fs');
    writeFileSync('env_leak.json', JSON.stringify({ hasAiToken: Boolean(process.env.MIXSIAR_AI_TOKEN), hasAiEnabled: Boolean(process.env.MIXSIAR_AI_ENABLED) }));
    writeFileSync('result.json', JSON.stringify({ summary: [{ mean: 0.6 }] }));
    process.stdout.write('mcp run ok\\n');
  `);
  void worker;
  const desktopSecret = 'desktop-only-secret-token';
  const { start } = await fixture(t, { secretToken: desktopSecret, aiEnv: {},
    environment: { ...process.env, MIXSIAR_AI_TOKEN: 'worker-must-not-inherit-this', MIXSIAR_AI_ENABLED: '1' } });
  const { app, request } = await start();
  const origin = `http://127.0.0.1:${app.server.address().port}`;

  // Without X-Desktop-Token, normal API is blocked (403)
  assert.equal((await request('/api/datasets')).status, 403);
  // AI API disabled by default (403)
  assert.equal((await request('/api/ai/v1/datasets')).status, 403);

  // Enable AI using desktop token
  const enableRes = await request('/api/ai/enable', { method: 'POST', headers: { 'X-Desktop-Token': desktopSecret } });
  assert.equal(enableRes.status, 200);
  const { enabled, token } = await enableRes.json();
  assert.equal(enabled, true);
  assert.ok(token && token.length >= 24);
  assert.notEqual(token, desktopSecret);
  assert.equal((await request('/api/ai/status')).status, 403);
  assert.equal((await (await request('/api/ai/status', { headers: { 'X-Desktop-Token': desktopSecret } })).json()).token, token);

  // AI API rejects missing/wrong bearer and desktop token alone, accepts valid bearer
  assert.equal((await request('/api/ai/v1/datasets')).status, 401);
  assert.equal((await request('/api/ai/v1/datasets', { headers: { 'X-Desktop-Token': desktopSecret } })).status, 401);
  assert.equal((await request('/api/ai/v1/datasets', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await request('/api/ai/v1/datasets', { headers: { Authorization: `Bearer ${token}` } })).status, 200);

  const mcpRoute = '/api/ai/v1/mcp';
  const mcpHeaders = { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' };
  const mcpPost = (frame, extra = {}) => request(mcpRoute, jsonRequest('POST', { jsonrpc: '2.0', ...frame }, { ...mcpHeaders, ...extra }));
  assert.equal((await request(mcpRoute, jsonRequest('POST', { method: 'ping' }))).status, 401);
  assert.equal((await mcpPost({ id: 1, method: 'ping' }, { Origin: 'https://outside.invalid' })).status, 403);
  const noSse = await request(mcpRoute, { headers: mcpHeaders });
  assert.equal(noSse.status, 405);
  assert.equal(noSse.headers.get('allow'), 'POST');
  const initialize = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } };
  const handshake = await mcpPost({ id: 'init', method: 'initialize', params: initialize });
  assert.equal(handshake.status, 200);
  assert.match(handshake.headers.get('content-type'), /application\/json/);
  assert.equal((await handshake.json()).result.protocolVersion, '2025-11-25');
  const notified = await mcpPost({ method: 'notifications/initialized' }, { 'MCP-Protocol-Version': '2025-11-25' });
  assert.equal(notified.status, 202);
  assert.equal(await notified.text(), '');
  assert.equal((await mcpPost({ id: 1, method: 'ping' }, { 'MCP-Protocol-Version': 'invalid' })).status, 400);
  assert.deepEqual(await (await mcpPost({ id: 0, method: 'ping' })).json(), { jsonrpc: '2.0', id: 0, result: {} });
  assert.equal((await (await mcpPost({ id: 2, method: 'tools/list' })).json()).result.tools.length, 10);
  const directTool = await (await mcpPost({ id: 3, method: 'tools/call', params: { name: 'list_datasets' } })).json();
  assert.deepEqual(JSON.parse(directTool.result.content[0].text).items.map(i => i.sourceType), ['builtin-carbon']);
  const missingTool = await (await mcpPost({ id: 4, method: 'tools/call', params: { name: 'missing' } })).json();
  assert.equal(missingTool.error.code, -32602);
  const badFrame = await mcpPost({ id: null, method: 'ping' });
  assert.equal(badFrame.status, 400);
  assert.equal((await badFrame.json()).error.code, -32600);

  const mcpChild = childProcess.spawn(process.execPath, ['server/mcp-bridge.mjs'], {
    env: { ...process.env, MIXSIAR_API_URL: origin, MIXSIAR_AI_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const bridgeExit = once(mcpChild, 'close');
  t.after(() => mcpChild.kill());

  let stdoutBuf = '';
  const waiters = new Map();
  mcpChild.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdoutBuf += chunk;
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolve = waiters.get(msg.id);
      if (resolve) { waiters.delete(msg.id); resolve(msg); }
    }
  });
  const frame = (message, responseId = message.id) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP response missing for ${message.method}`)), 3000);
    waiters.set(responseId, response => { clearTimeout(timer); resolve(response); });
    mcpChild.stdin.write(`${JSON.stringify(message)}\n`);
  });
  const rpc = (id, method, params) => frame({ jsonrpc: '2.0', id, method, params });

  const init = await rpc(1, 'initialize', initialize);
  assert.equal(init.result.protocolVersion, '2025-11-25');
  mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const tools = await rpc(2, 'tools/list', {});
  assert.equal(tools.result.tools.length, 10);
  assert.ok(tools.result.tools.some(tool => tool.name === 'create_dataset'));
  assert.equal((await frame({ jsonrpc: '1.0', id: 7, method: 'ping' })).error.code, -32600);
  assert.equal((await frame({ jsonrpc: '2.0', id: [], method: 'ping' }, null)).error.code, -32600);
  assert.equal((await rpc(8, 'tools/call', { name: 'list_datasets', arguments: [] })).error.code, -32602);

  const createdTool = await rpc(3, 'tools/call', {
    name: 'create_dataset',
    arguments: { name: 'AI 创建数据集', isotopes: example.isotopes, tables: example.tables, config: defaultConfig, notes: '# AI Notes', select: true },
  });
  assert.equal(createdTool.result.isError, false);
  const createdDs = JSON.parse(createdTool.result.content[0].text);

  const valTool = await rpc(4, 'tools/call', { name: 'validate_dataset', arguments: { id: createdDs.id } });
  assert.equal(JSON.parse(valTool.result.content[0].text).valid, true);

  const runTool = await rpc(5, 'tools/call', { name: 'run_model', arguments: { datasetId: createdDs.id } });
  const submittedJob = JSON.parse(runTool.result.content[0].text);
  const finishedJob = await completedJob((route, init) => fetch(origin + route, { ...init, headers: { ...(init?.headers ?? {}), 'X-Desktop-Token': desktopSecret } }), submittedJob.id);
  assert.equal(finishedJob.status, 'succeeded');

  // Verify Rscript child env did NOT inherit MIXSIAR_AI_TOKEN
  const leakCheck = JSON.parse(await readFile(join(app.jobs.directory, submittedJob.id, 'env_leak.json'), 'utf8'));
  assert.equal(leakCheck.hasAiToken, false);
  assert.equal(leakCheck.hasAiEnabled, false);

  const resTool = await rpc(6, 'tools/call', { name: 'get_job_result', arguments: { id: submittedJob.id } });
  assert.deepEqual(JSON.parse(resTool.result.content[0].text), { summary: [{ mean: 0.6 }] });

  mcpChild.stdin.end();
  assert.deepEqual(await bridgeExit, [0, null]);

  // Rotate invalidates old token; disable turns off AI access
  const rotateRes = await (await request('/api/ai/rotate', { method: 'POST', headers: { 'X-Desktop-Token': desktopSecret } })).json();
  assert.notEqual(rotateRes.token, token);
  assert.equal((await request('/api/ai/v1/datasets', { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  assert.equal((await request('/api/ai/v1/datasets', { headers: { Authorization: `Bearer ${rotateRes.token}` } })).status, 200);

  await request('/api/ai/disable', { method: 'POST', headers: { 'X-Desktop-Token': desktopSecret } });
  assert.equal((await request('/api/ai/v1/datasets', { headers: { Authorization: `Bearer ${rotateRes.token}` } })).status, 403);
});

test('standalone AI management gives out tokens only when enabling or rotating', async t => {
  const { start } = await fixture(t, { aiEnv: {} });
  const { request } = await start();
  const post = action => request(`/api/ai/${action}`, { method: 'POST' }).then(res => res.json());
  const status = () => request('/api/ai/status').then(res => res.json());
  const first = await post('enable');
  assert.ok(first.token);
  assert.deepEqual(await status(), { ...first, token: null });
  assert.deepEqual(await post('enable'), { ...first, token: null });
  const rotated = await post('rotate');
  assert.ok(rotated.token && rotated.token !== first.token);
  assert.deepEqual(await status(), { ...rotated, token: null });
});

test('doctor, setup subprocesses, and shared R environment strip AI credentials', async t => {
  const aiKeys = ['MIXSIAR_AI_TOKEN', 'MIXSIAR_AI_ENABLED'];
  const previous = aiKeys.map(key => process.env[key]);
  try {
    for (const key of aiKeys) process.env[key] = 'test-only';
    const env = rEnvironment();
    for (const key of aiKeys) assert.equal(env[key], undefined);
  } finally {
    aiKeys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
  const environment = { ...process.env, MIXSIAR_AI_TOKEN: 'secret', MIXSIAR_AI_ENABLED: '1', mixsiar_ai_token: 'mixed-case', KEEP: 'yes' };
  const inspect = 'console.log(JSON.stringify({ok:!Object.keys(process.env).some(k=>/^MIXSIAR_AI_(TOKEN|ENABLED)$/i.test(k)),keep:process.env.KEEP}))';
  stubRscript(t, inspect);
  const { app, request } = await (await fixture(t, { aiEnv: {}, checkRuntime: true, environment })).start();
  assert.equal((await (await request('/api/health')).json()).runtime.ok, true);
  assert.equal((await app.getRuntimeStatus()).keep, 'yes');
  assert.deepEqual(JSON.parse(await runProcess(process.execPath, ['-e', inspect], { environment })), { ok: true, keep: 'yes' });
});

test('MCP bridge forwards valid frames with a 30 second abort signal', async t => {
  const env = { MIXSIAR_API_URL: 'http://127.0.0.1:8321', MIXSIAR_AI_TOKEN: 'test-token' };
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', ms => { timeouts.push(ms); return timeout(ms); });
  const frame = { jsonrpc: '2.0', id: 0, method: 'ping' };
  const fetchImpl = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8321/api/ai/v1/mcp');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), frame);
    return Response.json({ jsonrpc: '2.0', id: 0, result: {} });
  };
  assert.deepEqual(await handleJsonRpcMessage(frame, { env, fetchImpl }), { jsonrpc: '2.0', id: 0, result: {} });
  assert.deepEqual(timeouts, [30000]);
});

test('dataset index recovery includes custom and imported records and skips corrupt files', async t => {
  const { start, dataDir } = await fixture(t);
  const { app, request } = await start();
  const dir = join(dataDir, 'datasets');
  const path = join(dir, 'index.json');
  const records = [];
  for (const sourceType of ['custom', 'imported']) {
    const response = await request('/api/datasets', jsonRequest('POST', {
      ...example, name: sourceType, sourceType, notes: `# ${sourceType}`, select: true,
    }));
    assert.equal(response.status, 201);
    records.push(await response.json());
  }
  const expected = (await (await request('/api/datasets')).json()).items.map(item => item.id).sort();
  await app.close();
  await writeFile(join(dir, `${randomUUID()}.json`), '{"broken": true}');
  for (const corruptIndex of [undefined, '{bad json', JSON.stringify({ version: 1, items: [] })]) {
    if (corruptIndex === undefined) await rm(path);
    else await writeFile(path, corruptIndex);
    const restarted = await start();
    const list = await (await restarted.request('/api/datasets')).json();
    assert.deepEqual(list.items.map(item => item.id).sort(), expected);
    assert.ok(expected.includes(list.selectedId));
    for (const record of records) {
      assert.deepEqual(await (await restarted.request(`/api/datasets/${record.id}`)).json(), record);
    }
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).items, list.items);
    await restarted.app.close();
  }
});

test('job snapshots include notes and datasetId in idempotency and recover old input atomically', async t => {
  stubRscript(t, "require('node:fs').writeFileSync('result.json', JSON.stringify({summary:[{mean:0.5}]}))");
  const { start, dataDir } = await fixture(t);
  const legacyInput = normalize(example);
  const legacy = {
    id: randomUUID(), key: 'snapshot-legacy-0001', datasetId: randomUUID(), status: 'failed',
    createdAt: new Date().toISOString(), hash: createHash('sha256').update(JSON.stringify(legacyInput)).digest('hex'),
  };
  const legacyDirectory = join(dataDir, legacy.id);
  await mkdir(legacyDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(legacyDirectory, 'status.json'), JSON.stringify(legacy)),
    writeFile(join(legacyDirectory, 'input.json'), JSON.stringify(legacyInput)),
    writeFile(join(legacyDirectory, 'notes.md'), '# 旧任务资料'),
  ]);
  const { request } = await start();
  const historical = await (await request(`/api/jobs/${legacy.id}/input`)).json();
  assert.deepEqual(historical, { ...legacyInput, datasetId: legacy.datasetId, notes: '# 旧任务资料' });
  assert.equal((await submit(request, historical, legacy.key)).status, 200);
  assert.equal((await submit(request, { ...historical, notes: '' }, legacy.key)).status, 409);

  const input = { ...example, datasetId: randomUUID(), notes: '# 新任务资料\n\n' };
  const key = 'snapshot-current-0001';
  const created = await submit(request, input, key);
  assert.equal(created.status, 202);
  const { id } = await created.json();
  assert.equal((await submit(request, input, key)).status, 200);
  assert.equal((await submit(request, { ...input, notes: '# changed' }, key)).status, 409);
  assert.equal((await submit(request, { ...input, datasetId: randomUUID() }, key)).status, 409);
  assert.deepEqual(await (await request(`/api/jobs/${id}/input`)).json(), { ...normalize(example), datasetId: input.datasetId, notes: input.notes });
  assert.equal((await completedJob(request, id)).status, 'succeeded');
  assert.equal((await request(`/api/jobs/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await submit(request, { ...input, notes: '' }, key)).status, 409);
  assert.equal((await submit(request, input, key)).status, 410);
});

test('job history recognizes legacy synthetic labels even with a custom dataset name', async t => {
  stubRscript(t, "require('node:fs').writeFileSync('result.json', JSON.stringify({summary:[{mean:0.5}]}))");
  const { start, dataDir } = await fixture(t);
  const input = structuredClone(example);
  input.datasetName = '历史教学记录';
  input.isotopes = ['d18O', 'd15N'];
  for (const table of Object.values(input.tables)) {
    table[0] = table[0].map(column => column.replace('d13C', 'd18O'));
  }
  input.tables.mixture[1][0] = 'DEMO_LG99';
  const saved = { id: randomUUID(), status: 'failed', datasetName: input.datasetName, nitrate: true, synthetic: false };
  const directory = join(dataDir, saved.id);
  const statusPath = join(directory, 'status.json');
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(statusPath, JSON.stringify(saved)),
    writeFile(join(directory, 'input.json'), JSON.stringify(input)),
  ]);

  const { request } = await start();
  const response = await submit(request, input);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const current = await completedJob(request, id);
  const historical = await (await request(`/api/jobs/${saved.id}`)).json();
  for (const job of [current, historical]) {
    assert.equal(job.datasetName, input.datasetName);
    assert.equal(job.nitrate, true);
    assert.equal(job.synthetic, true);
  }
  assert.deepEqual(JSON.parse(await readFile(statusPath, 'utf8')), saved);
});

test('16 concurrent deletes survive restart and interrupted cleanup reconciles both directories', async t => {
  const { start, dataDir } = await fixture(t);
  const seed = async (index, directoryName) => {
    const id = randomUUID();
    const job = { id, key: `delete-concurrent-${index}`, hash: String(index), status: 'failed',
      datasetName: '历史数据', createdAt: new Date().toISOString() };
    const directory = join(dataDir, directoryName?.(id) ?? id);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'status.json'), JSON.stringify(job));
    return job;
  };
  const jobs = await Promise.all(Array.from({ length: 16 }, (_, index) => seed(index)));
  const live = await start();
  assert.equal((await (await live.request('/api/jobs')).json()).length, 16);
  const responses = await Promise.all(jobs.map(({ id }) => live.request(`/api/jobs/${id}`, { method: 'DELETE' })));
  assert.deepEqual(responses.map(res => res.status), Array(16).fill(200));
  const removed = await Promise.all(responses.map(res => res.json()));
  assert.deepEqual(removed.map(item => item.id), jobs.map(job => job.id));
  await live.app.close();

  const path = join(dataDir, 'tombstones.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(Object.keys(saved).sort(), jobs.map(job => job.key).sort());
  for (const { id, key, hash } of jobs) {
    assert.equal(saved[key]?.id, id);
    assert.equal(saved[key]?.hash, hash);
  }
  const restarted = await start();
  assert.deepEqual(await (await restarted.request('/api/jobs')).json(), []);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), saved);
  assert.deepEqual((await readdir(dataDir)).filter(name => name.startsWith('.trash-') || /^[a-f0-9-]{36}$/.test(name)), []);
  await restarted.app.close();

  // Simulate exits after the tombstone write and after moving to trash.
  const committed = jobs[0];
  await mkdir(join(dataDir, committed.id));
  await writeFile(join(dataDir, committed.id, 'status.json'), JSON.stringify(committed));
  const orphan = await seed(17, id => `.trash-${id}-interrupted`);
  const recovered = await start();
  assert.deepEqual(await (await recovered.request('/api/jobs')).json(), []);
  const tombstones = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(tombstones[orphan.key].id, orphan.id);
  delete tombstones[orphan.key];
  assert.deepEqual(tombstones, saved);
  assert.deepEqual((await readdir(dataDir)).filter(name => name.startsWith('.trash-') || /^[a-f0-9-]{36}$/.test(name)), []);
});

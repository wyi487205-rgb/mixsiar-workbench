import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApplication } from '../server/index.mjs';

const run = promisify(execFile);

// Run with MIXSIAR_BROWSER_TESTS=1 after building, with agent-browser and R/JAGS available.
test('workbench preserves local Markdown, supports keyboard menus, and keeps the real model result workbook mounted', {
  skip: process.env.MIXSIAR_BROWSER_TESTS !== '1',
  timeout: 120000,
}, async () => {
  const agent = process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser';
  const { stdout } = await run(agent, ['session', 'id', '--scope', 'worktree', '--prefix', 'task']);
  const session = `${stdout.trim()}-test-${process.pid}`;
  const browser = async (...args) => {
    const { stdout } = await run(agent, ['--session', session, '--json', ...args], { timeout: 45000 });
    const response = JSON.parse(stdout);
    assert.equal(response.success, true, response.error);
    return response.data;
  };
  const evaluate = async (code) => (await browser('eval', '-b', Buffer.from(code).toString('base64'))).result;
  const wait = (condition) => browser('wait', '--fn', condition);
  const click = selector => browser('click', selector);
  const press = key => browser('press', key);
  const dataDir = await mkdtemp(join(tmpdir(), 'mixsiar-browser-test-'));
  let app;
  try {
    app = await createApplication({ dataDir, aiEnv: {} });
    await once(app.server.listen(0, '127.0.0.1'), 'listening');
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const request = (url, method = 'GET', value) => fetch(origin + url, {
      method,
      ...(value === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }),
    });
    const datasets = () => request('/api/datasets').then(res => res.json());
    assert.equal((await app.getRuntimeStatus()).ok, true);
    await browser('open', origin);
    await wait("document.querySelector('#input-sheet-slot [role=tab]')?.textContent.trim() === '混合样本'");
    const initial = await datasets();
    assert.deepEqual(initial.items.map(item => item.sourceType), ['builtin-carbon']);
    const initialData = await (await request(`/api/datasets/${initial.selectedId}`)).json();
    assert.equal((await request('/api/datasets', 'POST', {
      ...initialData, name: '浏览器测试数据集', sourceType: 'custom', select: false,
    })).status, 201);

    await click('#ai-button');
    await wait("document.querySelector('#ai-dialog').open");
    await click('#ai-toggle-btn');
    await wait("!document.querySelector('#ai-token-row').hidden");
    await evaluate("window.mcpConfig = () => JSON.parse(document.querySelector('#ai-mcp-config').textContent).mcpServers['mixsiar-workbench']");
    assert.deepEqual(await evaluate("({ type: mcpConfig().type, url: mcpConfig().url, bearer: /^Bearer [a-f0-9]{48}$/.test(mcpConfig().headers.Authorization) })"), {
      type: 'http', url: `${origin}/api/ai/v1/mcp`, bearer: true,
    });
    await browser('select', '#ai-mcp-transport', 'stdio');
    assert.equal(await evaluate("mcpConfig().command === 'node' && mcpConfig().args[0].endsWith('mcp-bridge.mjs')"), true);
    assert.equal(await evaluate("document.querySelector('#ai-agent-prompt').textContent.includes('list_datasets')"), true);
    await press('Escape');

    await click('#dataset');
    await press('ArrowDown');
    const highlighted = await evaluate("document.querySelector('.custom-select-row.is-highlighted')?.dataset.id");
    assert.ok(highlighted && highlighted !== (await datasets()).selectedId);
    await press('Shift+F10');
    assert.equal(await evaluate("document.activeElement.getAttribute('role')"), 'menuitem');
    await press('ArrowDown');
    assert.equal(await evaluate("document.activeElement.dataset.actionIdx"), '1');
    await press('End');
    assert.equal(await evaluate("document.activeElement.dataset.actionIdx"), '2');
    await press('Escape');
    assert.equal(await evaluate("document.activeElement.matches('.custom-select-search')"), true);
    await press('ContextMenu');
    assert.equal(await evaluate("document.activeElement.getAttribute('role')"), 'menuitem');
    await press('Enter');
    await wait("document.querySelector('#rename-dialog').open");
    const target = (await datasets()).items.find(item => item.id === highlighted);
    assert.equal(await evaluate("document.querySelector('#rename-input').value"), target.name);
    await press('Escape');

    const id = (await datasets()).selectedId;
    const original = await (await request(`/api/datasets/${id}`)).json();
    const notes = '# 本地新正文\n\n原样保留。';
    await click('#notes-button');
    await click('#notes-tab-edit');
    await browser('fill', '#notes-textarea', notes);
    assert.equal((await request(`/api/datasets/${id}`, 'PUT', { expectedRevision: original.revision, notes: '# 服务端新版' })).status, 200);
    await click('#notes-save-btn');
    await wait("document.querySelector('#notes-edit-status').textContent.includes('保存冲突')");
    await click('#notes-dialog button[autofocus]');
    await click('#conflict-save-as-btn');
    await wait("document.querySelector('#draft-status').textContent.includes('已另存为')");
    const copied = await (await request(`/api/datasets/${(await datasets()).selectedId}`)).json();
    assert.notEqual(copied.id, id);
    assert.equal(copied.notes, notes);
    assert.equal((await (await request(`/api/datasets/${id}`)).json()).notes, '# 服务端新版');

    // The prior 409 is intentional. Check console and page errors for the core model flow.
    await browser('console', '--clear');
    await click('#run-button');
    await wait("document.querySelector('#stage-tab-run').getAttribute('aria-selected') === 'true'");
    await wait("document.querySelector('#stage-run').innerText.includes('真实采样已完成')");
    const [job] = await (await request('/api/jobs')).json();
    assert.equal(job.status, 'succeeded');
    const snapshot = await (await request(`/api/jobs/${job.id}/input`)).json();
    assert.equal(snapshot.notes, notes);
    assert.equal(snapshot.datasetId, copied.id);
    await click('#stage-tab-results');
    await click('#result-subtab-sheet');
    await wait("document.querySelector('#result-sheet-slot [role=tab]')?.textContent.trim() === '来源贡献'");
    await evaluate(`(() => {
      window.resultTabs = document.querySelector('#result-sheet-slot [role=tablist]');
      window.datasetReads = [];
      window.jobReads = [];
      const fetchOriginal = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        if (typeof args[0] === 'string' && args[0].startsWith('/api/datasets')) window.datasetReads.push(args[0]);
        if (typeof args[0] === 'string' && args[0].startsWith('/api/jobs/')) window.jobReads.push(args[0]);
        return response;
      };
    })()`);
    assert.equal((await request('/api/datasets', 'POST', { ...copied, name: '外部新数据集', select: false })).status, 201);
    await wait('window.datasetReads.includes("/api/datasets")');
    assert.deepEqual(await evaluate('window.datasetReads'), ['/api/datasets']);
    assert.equal(await evaluate("window.resultTabs === document.querySelector('#result-sheet-slot [role=tablist]')"), true);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#result-sheet-slot [role=tab]')].map(tab => tab.textContent.trim())"),
      ['来源贡献', '收敛诊断', '运行参数']);
    assert.equal((await request(`/api/datasets/${copied.id}`, 'PUT', { expectedRevision: copied.revision, config: { ...copied.config, seed: 42 } })).status, 200);
    await wait("document.querySelector('#seed').value === '42'");
    assert.equal(await evaluate("window.resultTabs === document.querySelector('#result-sheet-slot [role=tablist]')"), true);
    await click('#stage-tab-config');
    await wait("document.querySelector('#input-sheet-slot [role=tab]')?.textContent.trim() === '混合样本'");
    assert.equal(await evaluate("document.querySelector('#seed').value"), '42');

    await click('#stage-tab-results');
    await click('#result-job-select');
    await press('Shift+F10');
    await press('Enter');
    await wait("document.querySelector('#draft-status').textContent.includes('复制输入为新数据集')");
    const fromHistory = await (await request(`/api/datasets/${(await datasets()).selectedId}`)).json();
    assert.equal(fromHistory.notes, notes);
    assert.equal(fromHistory.config.seed, snapshot.config.seed);
    assert.deepEqual(await evaluate(`window.jobReads.filter(path => path.startsWith('/api/jobs/${job.id}/') )`), [`/api/jobs/${job.id}/input`]);
    assert.deepEqual((await browser('errors')).errors, []);
    assert.deepEqual((await browser('console')).messages.filter(message => message.type === 'error' || message.level === 'error'), []);
  } finally {
    try { await browser('close'); }
    finally {
      try { await app?.close(); }
      finally { await rm(dataDir, { recursive: true, force: true }); }
    }
  }
});

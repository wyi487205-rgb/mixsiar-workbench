import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AiController, handleMcpMessage } from './ai.mjs';
import { invalidMcpFrame, MCP_PROTOCOL_VERSION, mcpError } from './mcp-bridge.mjs';
import { Datasets } from './datasets.mjs';
import { Jobs, isAllowedArtifact, validId } from './jobs.mjs';
import { doctor, projectRoot } from './runtime.mjs';
import { createZip } from './zip.mjs';
import { validate, normalize } from '../shared/model.mjs';

const json = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8',
};

async function body(req, limit = 2) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit * 1024 * 1024) throw Object.assign(new Error(`提交数据超过 ${limit} MB 限制。`), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error('请求内容不是有效 JSON。'), { status: 400 }); }
}

const isLoopbackAddr = (addr) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

export async function createApplication({
  dataDir = resolve(projectRoot, 'data', 'jobs'),
  dev = false,
  executable,
  timeout,
  checkRuntime = true,
  runtimeDirectory = join(projectRoot, 'r'),
  staticDirectory = join(projectRoot, 'dist'),
  environment,
  secretToken,
  onAiStateChange,
  aiEnv = process.env,
} = {}) {
  let changeSeq = 0;
  const bumpChange = () => { changeSeq += 1; };

  const jobs = new Jobs(dataDir, { executable, timeout, runtimeDirectory, environment, onChange: bumpChange });
  await jobs.init();

  const datasets = new Datasets(dataDir, { onChange: bumpChange });
  try {
    await datasets.init();
  } catch (error) {
    await jobs.close();
    throw error;
  }

  const ai = new AiController({ onStateChange: onAiStateChange, env: aiEnv });
  if (ai.enabled) await onAiStateChange?.({ enabled: true, enabledAt: ai.enabledAt });

  let runtimeStatus = checkRuntime ? doctor({ executable, runtimeDirectory, environment }) : Promise.resolve({ ok: false, error: '测试中跳过环境检查。' });
  let acceptingJobs = true;
  const vite = dev ? await (await import('vite')).createServer({ server: { middlewareMode: true, watch: { ignored: ['**/data/**', '**/r/library/**'] } }, appType: 'spa' }) : null;
  let submissions = Promise.resolve();
  const draftPath = join(dataDir, 'workbench-draft.json');
  const readDraft = () => readFile(draftPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

  async function submitJobPayload(input, key, { datasetId, notes } = {}) {
    const errors = validate(input);
    if (!acceptingJobs) throw Object.assign(new Error('正在准备运行环境，请等待安装向导完成。'), { status: 503 });
    if (closing) throw Object.assign(new Error('程序正在关闭，请重新启动后提交。'), { status: 503 });
    if (errors.length) throw Object.assign(new Error('请修正输入数据。'), { status: 422, errors });
    const snapshot = normalize(input);
    if (input.datasetName !== undefined) {
      if (typeof input.datasetName !== 'string' || !input.datasetName.trim() || input.datasetName.length > 200) {
        throw Object.assign(new Error('数据集名称须为 1–200 个字符。'), { status: 422 });
      }
      snapshot.datasetName = input.datasetName.trim();
    }
    let resolvedNotes = typeof notes === 'string' ? notes : (typeof input.notes === 'string' ? input.notes : undefined);
    const resolvedDatasetId = validId(datasetId) ? datasetId : (validId(input.datasetId) ? input.datasetId : undefined);
    if (resolvedNotes === undefined && resolvedDatasetId) {
      const ds = await datasets.get(resolvedDatasetId);
      if (ds?.notes) resolvedNotes = ds.notes;
    }
    const pending = submissions.then(() => jobs.submit(snapshot, key, { datasetId: resolvedDatasetId, notes: resolvedNotes }));
    submissions = pending.catch(() => {});
    return pending;
  }

  async function aiApi(method, pathname, readPayload) {
    const reply = (status, data) => ({ status, data });
    if (pathname === '/api/ai/v1/datasets' && method === 'GET') {
      return reply(200, datasets.list());
    }
    if (pathname === '/api/ai/v1/datasets' && method === 'POST') {
      const payload = await readPayload(10);
      return reply(201, await datasets.create(payload, { select: Boolean(payload?.select) }));
    }
    const aiDsMatch = pathname.match(/^\/api\/ai\/v1\/datasets\/([^/]+)(?:\/(select|validate))?$/);
    if (aiDsMatch) {
      const [, id, action] = aiDsMatch;
      if (!validId(id)) return reply(404, { error: '未找到该数据集。' });
      if (!action && method === 'GET') {
        const ds = await datasets.get(id);
        return ds ? reply(200, ds) : reply(404, { error: '未找到该数据集。' });
      }
      if (!action && method === 'PUT') {
        const payload = await readPayload(10);
        return reply(200, await datasets.update(id, payload));
      }
      if (action === 'select' && method === 'POST') {
        return reply(200, await datasets.select(id));
      }
      if (action === 'validate' && method === 'POST') {
        const ds = await datasets.get(id);
        if (!ds) return reply(404, { error: '未找到该数据集。' });
        const errors = validate(ds);
        return reply(200, { valid: errors.length === 0, errors, revision: ds.revision });
      }
    }
    if (pathname === '/api/ai/v1/jobs' && method === 'GET') {
      return reply(200, await Promise.all([...jobs.items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => jobs.view(j))));
    }
    if (pathname === '/api/ai/v1/jobs' && method === 'POST') {
      const payload = await readPayload(2);
      const datasetId = payload?.datasetId;
      if (!validId(datasetId)) return reply(422, { error: '缺少有效 datasetId。' });
      const ds = await datasets.get(datasetId);
      if (!ds) return reply(404, { error: '未找到指定数据集。' });
      const key = typeof payload.idempotencyKey === 'string' && /^[a-zA-Z0-9-]{16,128}$/.test(payload.idempotencyKey)
        ? payload.idempotencyKey
        : randomUUID();
      const { job, duplicate } = await submitJobPayload({
        isotopes: ds.isotopes,
        tables: ds.tables,
        config: ds.config,
        datasetName: ds.name,
      }, key, { datasetId: ds.id, notes: ds.notes });
      return reply(duplicate ? 200 : 202, { ...await jobs.view(job), duplicate });
    }
    const aiJobMatch = pathname.match(/^\/api\/ai\/v1\/jobs\/([^/]+)(?:\/(result))?$/);
    if (aiJobMatch && method === 'GET') {
      const [, id, action] = aiJobMatch;
      const job = validId(id) && jobs.items.get(id);
      if (!job) return reply(404, { error: '未找到该任务。' });
      if (action === 'result') {
        if (job.status !== 'succeeded') return reply(409, { error: '任务尚未成功完成。', status: job.status });
        return reply(200, await jobs.withReadLock(id, async () => JSON.parse(await readFile(join(dataDir, id, 'result.json'), 'utf8'))));
      }
      return reply(200, await jobs.withReadLock(id, async () => {
        const view = await jobs.view(job);
        const entries = await readdir(join(dataDir, id), { withFileTypes: true });
        view.artifacts = entries.filter(e => e.isFile() && isAllowedArtifact(e.name)).map(e => e.name).sort();
        view.log = await jobs.readLog(id);
        return view;
      }));
    }
    return reply(404, { error: 'AI 接口不存在。' });
  }

  let closing = false, closePromise;
  const server = createServer(async (req, res) => {
    try {
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '') || !isLoopbackAddr(req.socket?.remoteAddress)) {
        return json(res, 403, { error: '仅允许本机访问。' });
      }
      const local = new URL(`http://${req.headers.host}`);
      const url = new URL(req.url, local);
      if (url.origin !== local.origin || (req.headers.origin && req.headers.origin !== local.origin)) {
        return json(res, 403, { error: '拒绝跨站请求。' });
      }

      const pathname = decodeURIComponent(url.pathname);
      const isAiApi = pathname === '/api/ai/v1' || pathname.startsWith('/api/ai/v1/');

      if (isAiApi) {
        const auth = ai.verifyBearer(req.headers.authorization);
        if (!auth.ok) return json(res, auth.status, { error: auth.error });

        if (pathname === '/api/ai/v1/mcp') {
          const version = req.headers['mcp-protocol-version'];
          if (version && version !== MCP_PROTOCOL_VERSION) {
            return json(res, 400, mcpError(-32600, 'Unsupported MCP protocol version'));
          }
          if (req.method !== 'POST') {
            res.writeHead(405, { Allow: 'POST', 'Cache-Control': 'no-store' });
            res.end();
            return;
          }
          if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
            return json(res, 415, mcpError(-32600, 'Use application/json'));
          }
          let frame;
          try { frame = await body(req, 10); }
          catch (error) {
            return json(res, error.status || 400, mcpError(error.status === 400 ? -32700 : -32600, error.message));
          }
          const invalid = invalidMcpFrame(frame);
          if (invalid) return json(res, 400, invalid);
          const response = await handleMcpMessage(frame, async (method, route, payload) => {
            const { status, data } = await aiApi(method, route, () => payload);
            if (status >= 400) throw new Error(data.error);
            return data;
          });
          if (response) return json(res, 200, response);
          res.writeHead(202, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }

        const { status, data } = await aiApi(req.method, pathname, limit => {
          if (!req.headers['content-type']?.startsWith('application/json')) {
            throw Object.assign(new Error('请使用 application/json。'), { status: 415 });
          }
          return body(req, limit);
        });
        return json(res, status, data);
      }

      if (secretToken && (pathname === '/api' || pathname.startsWith('/api/')) && req.headers['x-desktop-token'] !== secretToken) {
        return json(res, 403, { error: '此接口仅供当前桌面程序访问。' });
      }

      if (pathname === '/api/health' && req.method === 'GET') {
        return json(res, 200, { ok: true, runtime: await runtimeStatus, univer: '1.5.0', aiEnabled: ai.enabled });
      }
      if (pathname === '/api/changes' && req.method === 'GET') {
        return json(res, 200, {
          changeSeq,
          datasetsSeq: datasets.index.datasetsSeq,
          jobsSeq: jobs.jobsSeq,
          selectedDatasetId: datasets.index.selectedId,
        });
      }

      // AI control endpoints (desktop-token protected)
      if (pathname === '/api/ai/status' && req.method === 'GET') return json(res, 200, ai.status({ includeToken: Boolean(secretToken) }));
      if (pathname === '/api/ai/enable' && req.method === 'POST') return json(res, 200, ai.enabled && !secretToken ? ai.status() : await ai.enable());
      if (pathname === '/api/ai/rotate' && req.method === 'POST') return json(res, 200, await ai.rotate());
      if (pathname === '/api/ai/disable' && req.method === 'POST') return json(res, 200, await ai.disable());

      // Legacy /api/draft compatibility
      if (pathname === '/api/draft' && req.method === 'GET') {
        const legacy = await readDraft();
        return json(res, 200, {
          migrated: true,
          ...datasets.list(),
          ...(legacy ? { legacyDraft: legacy } : {}),
        });
      }
      if (pathname === '/api/draft' && req.method === 'PUT') {
        return json(res, 410, { error: '草稿接口已升级至 /api/datasets。' });
      }

      // Dataset REST API
      if (pathname === '/api/datasets' && req.method === 'GET') {
        return json(res, 200, datasets.list());
      }
      if (pathname === '/api/datasets' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json。' });
        const payload = await body(req, 10);
        return json(res, 201, await datasets.create(payload, { select: Boolean(payload?.select) }));
      }
      if (pathname === '/api/datasets/selected' && req.method === 'PUT') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json。' });
        const payload = await body(req, 1);
        return json(res, 200, await datasets.select(payload?.id ?? null));
      }
      if (pathname === '/api/datasets/restore-builtins' && req.method === 'POST') {
        return json(res, 200, await datasets.restoreBuiltins());
      }
      const dsMatch = pathname.match(/^\/api\/datasets\/([^/]+)(?:\/(duplicate))?$/);
      if (dsMatch) {
        const [, id, action] = dsMatch;
        if (!validId(id)) return json(res, 404, { error: '未找到该数据集。' });
        if (!action && req.method === 'GET') {
          const ds = await datasets.get(id);
          return ds ? json(res, 200, ds) : json(res, 404, { error: '未找到该数据集。' });
        }
        if (!action && req.method === 'PUT') {
          if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json。' });
          if (closing) return json(res, 503, { error: '程序正在关闭。' });
          const payload = await body(req, 10);
          return json(res, 200, await datasets.update(id, payload));
        }
        if (!action && req.method === 'DELETE') {
          return json(res, 200, await datasets.delete(id));
        }
        if (action === 'duplicate' && req.method === 'POST') {
          const payload = req.headers['content-type']?.startsWith('application/json') ? await body(req, 1) : {};
          return json(res, 201, await datasets.duplicate(id, { name: payload?.name, select: Boolean(payload?.select) }));
        }
      }

      // Jobs REST API
      if (pathname === '/api/jobs' && req.method === 'GET') {
        return json(res, 200, await Promise.all([...jobs.items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => jobs.view(j))));
      }
      if (pathname === '/api/jobs' && req.method === 'POST') {
        if (!acceptingJobs) return json(res, 503, { error: '正在安装或验证运行环境，请等待安装向导完成后再运行。' });
        if (closing) return json(res, 503, { error: '程序正在关闭，请重新启动后提交。' });
        if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json 提交。' });
        const input = await body(req);
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,128}$/.test(key)) {
          return json(res, 400, { error: '缺少有效 Idempotency-Key（16–128位字母、数字或短横线）。' });
        }
        const { job, duplicate } = await submitJobPayload(input, key);
        return json(res, duplicate ? 200 : 202, { ...await jobs.view(job), duplicate });
      }
      const match = pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(input|result|log|export|files)(?:\/([^/]+))?)?$/);
      if (match && req.method === 'DELETE' && !match[2]) {
        const [, id] = match;
        if (!validId(id)) return json(res, 404, { error: '未找到该任务。' });
        return json(res, 200, await jobs.delete(id));
      }
      if (match && req.method === 'GET') {
        const [, id, action, file] = match;
        const job = validId(id) && jobs.items.get(id);
        if (!job) return json(res, 404, { error: '未找到该任务。' });
        if (!action) return json(res, 200, await jobs.withReadLock(id, () => jobs.view(job, true)));
        if (action === 'input') {
          return json(res, 200, await jobs.readInput(id));
        }
        if (action === 'log' && !file) return json(res, 200, await jobs.withReadLock(id, () => jobs.readLog(id)));
        if (action === 'result') {
          if (job.status !== 'succeeded') return json(res, 409, { error: '任务尚未成功完成。' });
          return json(res, 200, await jobs.withReadLock(id, async () => JSON.parse(await readFile(join(dataDir, id, 'result.json'), 'utf8'))));
        }
        if (action === 'export' && !file) {
          const zipBuffer = await jobs.withReadLock(id, async () => {
            const jobDir = join(dataDir, id);
            const entries = await readdir(jobDir, { withFileTypes: true }).catch(() => []);
            const files = entries.filter(e => e.isFile() && isAllowedArtifact(e.name)).map(e => e.name).sort();
            const zipEntries = [];
            for (const name of files) {
              const full = join(jobDir, name);
              const [data, st] = await Promise.all([readFile(full), stat(full)]);
              zipEntries.push({ name, data, mtime: st.mtime });
            }
            const manifest = {
              jobId: job.id,
              datasetId: job.datasetId ?? null,
              datasetName: job.datasetName,
              status: job.status,
              createdAt: job.createdAt,
              startedAt: job.startedAt ?? null,
              finishedAt: job.finishedAt ?? null,
              exportedAt: new Date().toISOString(),
              files,
            };
            zipEntries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2), mtime: new Date() });
            return createZip(zipEntries);
          });
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="mixsiar-job-${id.slice(0, 8)}.zip"`,
            'Cache-Control': 'no-store',
          });
          res.end(zipBuffer);
          return;
        }
        if (action !== 'files' || !isAllowedArtifact(file)) return json(res, 404, { error: '文件不可下载。' });
        const bytes = await jobs.withReadLock(id, () => readFile(join(dataDir, id, file)));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${file}"` });
        res.end(bytes);
        return;
      }

      if (pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在。' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: '不支持此请求方式。' });
      if (vite) { vite.middlewares(req, res); return; }
      const root = resolve(staticDirectory);
      let filename = resolve(root, `.${pathname}`);
      if (filename !== root && !filename.startsWith(root + sep)) return json(res, 403, { error: '无效路径。' });
      if (pathname === '/') filename = join(root, 'index.html');
      if (!(await stat(filename)).isFile()) return json(res, 404, { error: '资源不存在。' });
      res.writeHead(200, { 'Content-Type': mime[extname(filename)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : await readFile(filename));
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof URIError) return json(res, 400, { error: '请求路径编码无效。' });
      const extra = error.errors ? { errors: error.errors }
        : error.currentRevision !== undefined ? { currentRevision: error.currentRevision, dataset: error.dataset }
        : {};
      json(res, error.status || (error.code === 'ENOENT' ? 404 : 500), {
        error: error.code === 'ENOENT' ? '文件不存在；请确认已构建前端或任务已生成该文件。' : error.message,
        ...extra,
      });
    }
  });
  server.requestTimeout = 30000;
  return {
    server,
    jobs,
    datasets,
    ai,
    getRuntimeStatus: () => runtimeStatus,
    setAcceptingJobs(value) { acceptingJobs = value; return submissions; },
    async setRuntime(options) {
      if (jobs.active || jobs.queue.length) throw new Error('请等待当前模型任务完成。');
      jobs.executable = options.executable; jobs.environment = options.environment;
      runtimeStatus = doctor({ ...options, runtimeDirectory });
      return runtimeStatus;
    },
    close: () => {
      if (!closePromise) {
        closing = true;
        closePromise = (async () => {
          await submissions;
          await jobs.close();
          await vite?.close();
          await new Promise((done) => server.close(done));
        })();
      }
      return closePromise;
    },
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const app = await createApplication({ dev: process.argv.includes('--dev') });
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, '127.0.0.1', () => console.log(`MixSIAR 工作台 http://127.0.0.1:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}

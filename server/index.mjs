import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Jobs, isAllowedArtifact, validId, writeJson } from './jobs.mjs';
import { doctor, projectRoot } from './runtime.mjs';
import { validate, normalize, defaultConfig, sheetNames } from '../shared/model.mjs';

const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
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
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw Object.assign(new Error('请求内容不是有效 JSON。'), { status: 400 }); }
}

const draftKeys = ['carbon', 'nitrate', 'field', 'imported'];
function validDraft(value) {
  return Number.isSafeInteger(value?.updatedAt) && value.updatedAt > 0 && draftKeys.includes(value.selected) &&
    value.drafts && Object.hasOwn(value.drafts, value.selected) && Object.entries(value.drafts).every(([key, draft]) =>
      draftKeys.includes(key) && typeof draft?.isotopes === 'string' &&
      (draft.name === undefined || (typeof draft.name === 'string' && draft.name.trim() && draft.name.length <= 200)) &&
      Object.keys(defaultConfig).every(name => typeof draft.config?.[name] === 'string') &&
      Object.keys(sheetNames).every(name => Array.isArray(draft.tables?.[name]) && draft.tables[name].every(row =>
        Array.isArray(row) && row.every(cell => cell === null || typeof cell === 'string' || Number.isFinite(cell)))));
}

export async function createApplication({ dataDir = resolve(projectRoot, 'data', 'jobs'), dev = false, executable, timeout, checkRuntime = true, runtimeDirectory = join(projectRoot, 'r'), staticDirectory = join(projectRoot, 'dist'), environment, secretToken } = {}) {
  const jobs = new Jobs(dataDir, { executable, timeout, runtimeDirectory, environment }); await jobs.init();
  let runtimeStatus = checkRuntime ? doctor({ executable, runtimeDirectory, environment }) : Promise.resolve({ ok: false, error: '测试中跳过环境检查。' });
  let acceptingJobs = true;
  const vite = dev ? await (await import('vite')).createServer({ server: { middlewareMode: true, watch: { ignored: ['**/data/**', '**/r/library/**'] } }, appType: 'spa' }) : null;
  let submissions = Promise.resolve();
  const draftPath = join(dataDir, 'workbench-draft.json');
  let draftWrites = Promise.resolve();
  const readDraft = () => readFile(draftPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  let closing = false, closePromise;
  const server = createServer(async (req, res) => {
    try {
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '')) return json(res, 403, { error: '仅允许本机访问。' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.headers.origin && req.headers.origin !== url.origin) return json(res, 403, { error: '拒绝跨站请求。' });
      if (secretToken && (url.pathname === '/api' || url.pathname.startsWith('/api/')) && req.headers['x-desktop-token'] !== secretToken) return json(res, 403, { error: '此接口仅供当前桌面程序访问。' });
      const pathname = decodeURIComponent(url.pathname);
      if (url.pathname === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, runtime: await runtimeStatus, univer: '1.5.0' });
      if (url.pathname === '/api/draft' && req.method === 'GET') {
        await draftWrites;
        return json(res, 200, await readDraft());
      }
      if (url.pathname === '/api/draft' && req.method === 'PUT') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json 保存草稿。' });
        const draft = await body(req, 10);
        if (!validDraft(draft)) return json(res, 422, { error: '草稿结构无效。' });
        if (closing) return json(res, 503, { error: '程序正在关闭。' });
        const saved = draftWrites.then(async () => {
          const previous = await readDraft();
          if (previous?.updatedAt >= draft.updatedAt) return false;
          await writeJson(draftPath, draft);
          return true;
        });
        draftWrites = saved.catch(() => {});
        return await saved ? json(res, 200, { saved: true }) : json(res, 409, { error: '已有较新的草稿。' });
      }
      if (url.pathname === '/api/jobs' && req.method === 'GET') return json(res, 200, await Promise.all([...jobs.items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => jobs.view(j))));
      if (url.pathname === '/api/jobs' && req.method === 'POST') {
        if (!acceptingJobs) return json(res, 503, { error: '正在安装或验证运行环境，请等待安装向导完成后再运行。' });
        if (closing) return json(res, 503, { error: '程序正在关闭，请重新启动后提交。' });
        if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 application/json 提交。' });
        const input = await body(req); const errors = validate(input);
        if (!acceptingJobs) return json(res, 503, { error: '正在准备运行环境，请等待安装向导完成。' });
        if (closing) return json(res, 503, { error: '程序正在关闭，请重新启动后提交。' });
        if (errors.length) return json(res, 422, { error: '请修正输入数据。', errors });
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,128}$/.test(key)) return json(res, 400, { error: '缺少有效 Idempotency-Key（16–128位字母、数字或短横线）。' });
        const snapshot = normalize(input);
        if (input.datasetName !== undefined) {
          if (typeof input.datasetName !== 'string' || !input.datasetName.trim() || input.datasetName.length > 200) return json(res, 422, { error: '数据集名称须为 1–200 个字符。' });
          snapshot.datasetName = input.datasetName.trim();
        }
        const pending = submissions.then(() => jobs.submit(snapshot, key));
        submissions = pending.catch(() => {});
        const { job, duplicate } = await pending;
        return json(res, duplicate ? 200 : 202, { ...await jobs.view(job), duplicate });
      }
      const match = url.pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(input|result|log|files)(?:\/([^/]+))?)?$/);
      if (match && req.method === 'GET') {
        const [, id, action, file] = match;
        const job = validId(id) && jobs.items.get(id);
        if (!job) return json(res, 404, { error: '未找到该任务。' });
        if (!action) return json(res, 200, await jobs.view(job, true));
        if (action === 'input') return json(res, 200, JSON.parse(await readFile(join(dataDir, id, 'input.json'), 'utf8')));
        if (action === 'log' && !file) return json(res, 200, await jobs.readLog(id));
        if (action === 'result') {
          if (job.status !== 'succeeded') return json(res, 409, { error: '任务尚未成功完成。' });
          return json(res, 200, JSON.parse(await readFile(join(dataDir, id, 'result.json'), 'utf8')));
        }
        if (action !== 'files' || !isAllowedArtifact(file)) return json(res, 404, { error: '文件不可下载。' });
        const bytes = await readFile(join(dataDir, id, file));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${file}"` }); res.end(bytes); return;
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在。' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: '不支持此请求方式。' });
      if (vite) { vite.middlewares(req, res); return; }
      const root = resolve(staticDirectory);
      let filename = resolve(root, `.${pathname}`);
      if (filename !== root && !filename.startsWith(root + sep)) return json(res, 403, { error: '无效路径。' });
      if (url.pathname === '/') filename = join(root, 'index.html');
      if (!(await stat(filename)).isFile()) return json(res, 404, { error: '资源不存在。' });
      res.writeHead(200, { 'Content-Type': mime[extname(filename)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : await readFile(filename));
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof URIError) return json(res, 400, { error: '请求路径编码无效。' });
      json(res, error.status || (error.code === 'ENOENT' ? 404 : 500), { error: error.code === 'ENOENT' ? '文件不存在；请确认已构建前端或任务已生成该文件。' : error.message });
    }
  });
  server.requestTimeout = 30000;
  return { server, jobs,
    getRuntimeStatus: () => runtimeStatus,
    setAcceptingJobs(value) { acceptingJobs = value; return submissions; },
    async setRuntime(options) {
      if (jobs.active || jobs.queue.length) throw new Error('请等待当前模型任务完成。');
      jobs.executable = options.executable; jobs.environment = options.environment;
      runtimeStatus = doctor({ ...options, runtimeDirectory });
      return runtimeStatus;
    }, close: () => {
    if (!closePromise) {
      closing = true;
      closePromise = (async () => { await submissions; await draftWrites; await jobs.close(); await vite?.close(); await new Promise((done) => server.close(done)); })();
    }
    return closePromise;
  } };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const app = await createApplication({ dev: process.argv.includes('--dev') });
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, '127.0.0.1', () => console.log(`MixSIAR 工作台 http://127.0.0.1:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}

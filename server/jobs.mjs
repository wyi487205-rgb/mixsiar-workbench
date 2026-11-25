import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile, appendFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findRscript, projectRoot, rEnvironment } from './runtime.mjs';
import { example } from '../shared/model.mjs';

export const validId = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const csv = (table) => table.map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\n') + '\n';
const artifactNames = new Set([
  'input.json', 'config.json', 'mixture.csv', 'source.csv', 'discrimination.csv', 'result.json', 'run.log', 'model.jags',
  'fit.rds', 'sessionInfo.txt', 'posterior_summary.csv', 'diagnostics.csv', 'trace_global.pdf', 'run_parameters.json',
  'source_mapping.csv', 'model_mixture.csv', 'model_source.csv', 'model_discrimination.csv',
]);
export const isAllowedArtifact = (file) => artifactNames.has(file) || /^isospace(?:_[1-4]_[1-4])?\.pdf$/.test(file);
const sameFile = (a, b) => b && a.dev === b.dev && a.ino === b.ino;
const lockInUse = () => new Error('该任务目录已被另一个服务使用。请先关闭原服务；不要同时启动多个实例。');

// Windows file watchers/antivirus can briefly hold a file open.
async function retryFileOperation(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
      await delay(40 * (attempt + 1));
    }
  }
}

export async function writeJson(path, value) {
  await writeFile(`${path}.tmp`, JSON.stringify(value, null, 2));
  await retryFileOperation(() => rename(`${path}.tmp`, path));
}

function describeInput(input) {
  const isotopes = input.isotopes;
  const nitrate = isotopes.join(',') === 'd15N,d18O' || isotopes.join(',') === 'd18O,d15N';
  const standardExample = JSON.stringify(input.tables) === JSON.stringify(example.tables);
  const markedSynthetic = Object.values(input.tables).some(table => table.slice(1).some(row => /^SYNTHETIC_/i.test(row[0])));
  const datasetName = input.datasetName ?? (standardExample ? '碳氮双同位素 · 教学示例'
    : nitrate && markedSynthetic ? '硝酸盐双同位素 · 教学示例' : `历史数据 · ${isotopes.join(', ')}`);
  return { datasetName, nitrate, synthetic: standardExample || markedSynthetic || /教学示例|人工示例/.test(datasetName) };
}

export class Jobs {
  constructor(directory, { executable = findRscript(), timeout = 3600000, runtimeDirectory = join(projectRoot, 'r'), environment = rEnvironment({ runtimeDirectory }) } = {}) {
    this.directory = directory; this.executable = executable; this.timeout = timeout;
    this.runtimeDirectory = runtimeDirectory; this.environment = environment;
    this.items = new Map(); this.queue = []; this.active = null; this.closed = false;
  }
  async init() {
    await mkdir(this.directory, { recursive: true });
    this.lockPath = join(this.directory, '.server.lock');
    this.lock = await retryFileOperation(() => this.#acquireLock());
    try {
      await this.lock.writeFile(String(process.pid));
      await this.lock.sync();
      const owned = await this.lock.stat();
      if (!sameFile(owned, statSync(this.lockPath, { throwIfNoEntry: false }))) throw lockInUse();
      await this.#loadJobs();
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async #acquireLock() {
    try { return await open(this.lockPath, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    try {
      let observed = statSync(this.lockPath, { bigint: true });
      let raw = readFileSync(this.lockPath, 'utf8').trim();
      if (!raw) {
        // Another server may have opened the file and still be writing its PID.
        await delay(40);
        const current = statSync(this.lockPath, { bigint: true });
        if (!sameFile(observed, current)) throw lockInUse();
        observed = current;
        raw = readFileSync(this.lockPath, 'utf8').trim();
      }
      const pid = Number(raw);
      if (/^\d+$/.test(raw) && pid > 0 && pid <= 0x7fffffff) {
        let alive = true;
        try { process.kill(pid, 0); }
        catch (error) { alive = error.code !== 'ESRCH'; }
        if (alive) throw lockInUse();
      }
      // Recheck the file and remove it without yielding to another local initializer.
      const current = statSync(this.lockPath, { bigint: true });
      if (!sameFile(observed, current) || observed.size !== current.size || observed.mtimeNs !== current.mtimeNs) throw lockInUse();
      unlinkSync(this.lockPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try { return await open(this.lockPath, 'wx'); }
    catch (error) { throw error.code === 'EEXIST' ? lockInUse() : error; }
  }
  async #loadJobs() {
    for (const id of await readdir(this.directory)) {
      if (!validId(id)) continue;
      const raw = await readFile(join(this.directory, id, 'status.json'), 'utf8').catch(() => 'null');
      let job;
      try { job = JSON.parse(raw); }
      catch (error) { console.warn(`无法读取任务 ${id} 的状态：`, error); continue; }
      if (!job || job.id !== id) continue;
      if (!job.datasetName) {
        try { Object.assign(job, describeInput(JSON.parse(await readFile(join(this.directory, id, 'input.json'), 'utf8')))); }
        catch { job.datasetName = '早期运行记录'; }
      }
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'failed'; job.error = '服务器曾中断。该任务已终止，请重新提交运行。'; job.finishedAt = new Date().toISOString();
        await this.save(job);
      }
      this.items.set(id, job);
    }
  }
  async save(job) {
    await writeJson(join(this.directory, job.id, 'status.json'), job);
  }
  async submit(input, key) {
    if (this.closed) throw Object.assign(new Error('服务正在关闭，请重新启动后提交。'), { status: 503 });
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const existing = [...this.items.values()].find((j) => j.key === key);
    if (existing) {
      if (existing.hash !== hash) throw Object.assign(new Error('相同幂等键不能用于不同输入，请重新发起任务。'), { status: 409 });
      return { job: existing, duplicate: true };
    }
    if (this.queue.length >= 30) throw Object.assign(new Error('任务队列已满，请稍后再试。'), { status: 429 });
    const job = { id: randomUUID(), status: 'queued', createdAt: new Date().toISOString(), key, hash, ...describeInput(input) };
    const dir = join(this.directory, job.id);
    await mkdir(dir);
    await writeFile(join(dir, 'input.json'), JSON.stringify(input, null, 2));
    await writeFile(join(dir, 'config.json'), JSON.stringify({ isotopes: input.isotopes, seed: input.config.seed,
      mcmc: { chainLength: input.config.iterations, burn: input.config.burn, thin: input.config.thin, chains: input.config.chains } }, null, 2));
    for (const [sheet, name] of [['mixture', 'mixture.csv'], ['sources', 'source.csv'], ['discrimination', 'discrimination.csv']]) await writeFile(join(dir, name), csv(input.tables[sheet]));
    await this.save(job);
    this.items.set(job.id, job); this.queue.push(job);
    // Submit is serialized by the HTTP handler; execution starts after its durable snapshot exists.
    void this.pump();
    return { job, duplicate: false };
  }
  async view(job, includeResult = false) {
    const { key, hash, ...view } = job;
    if (includeResult) {
      const directory = join(this.directory, job.id);
      if (job.status === 'succeeded') view.result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'));
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      view.artifacts = entries.filter(entry => entry.isFile() && isAllowedArtifact(entry.name)).map(entry => entry.name).sort();
    }
    return view;
  }
  async readLog(id, maxBytes = 65536) {
    let file;
    try { file = await open(join(this.directory, id, 'run.log'), 'r'); }
    catch (error) {
      if (error.code === 'ENOENT') return { exists: false, text: '', truncated: false, bytes: 0 };
      throw error;
    }
    try {
      const { size } = await file.stat();
      const offset = Math.max(0, size - maxBytes);
      const buffer = Buffer.alloc(size - offset);
      let end = 0;
      while (end < buffer.length) {
        const { bytesRead } = await file.read(buffer, end, buffer.length - end, offset + end);
        if (!bytesRead) break;
        end += bytesRead;
      }
      let start = 0;
      // A truncated tail may start halfway through a UTF-8 character.
      if (offset > 0) while (start < end && (buffer[start] & 0xc0) === 0x80) start++;
      return { exists: true, text: buffer.toString('utf8', start, end), truncated: offset > 0, bytes: end - start };
    } finally {
      await file.close();
    }
  }
  async pump() {
    if (this.active || this.closed) return;
    const job = this.queue.shift();
    if (!job) return;
    this.active = { job, child: null };
    try {
      job.status = 'running'; job.startedAt = new Date().toISOString(); await this.save(job);
      if (this.closed) throw new Error('服务器已关闭，任务被终止。');
      await this.run(job);
      const result = JSON.parse(await readFile(join(this.directory, job.id, 'result.json'), 'utf8'));
      if (!Array.isArray(result.summary) || !result.summary.length || result.summary.some((x) => !Number.isFinite(x.mean) || x.mean < 0 || x.mean > 1)) throw new Error('模型未生成有效的后验结果，请查看任务日志。');
      job.status = 'succeeded';
    } catch (error) {
      job.status = 'failed'; job.error = `模型执行失败：${error.message}`.slice(-4000);
    } finally {
      job.finishedAt = new Date().toISOString();
      await this.save(job).catch((error) => console.error('无法保存任务状态', error));
      this.active = null; void this.pump();
    }
  }
  run(job) {
    const dir = join(this.directory, job.id);
    const logPath = join(dir, 'run.log');
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, ['--vanilla', join(this.runtimeDirectory, 'worker.R'), dir], { cwd: dir, env: this.environment, windowsHide: true });
      this.active.child = child;
      let tail = '', timedOut = false;
      let logWrites = Promise.resolve();
      const capture = (text) => {
        tail = (tail + text).slice(-3000);
        logWrites = logWrites.then(() => retryFileOperation(() => appendFile(logPath, text)))
          .catch(error => console.warn(`无法写入任务 ${job.id} 的日志：`, error));
      };
      child.stdout.setEncoding('utf8').on('data', capture);
      child.stderr.setEncoding('utf8').on('data', capture);
      const timer = setTimeout(() => { timedOut = true; this.stopChild(child); }, this.timeout);
      child.on('error', (error) => { clearTimeout(timer); reject(new Error(`无法启动 Rscript：${error.message}。请检查 R/JAGS 设置，开发模式可运行 pnpm run doctor。`)); });
      child.on('close', async (code) => {
        clearTimeout(timer);
        await logWrites;
        if (timedOut) reject(new Error('计算超过1小时限制，进程已终止。请调整采样参数后重试。'));
        else if (this.closed) reject(new Error('服务器已关闭，任务被终止。'));
        else if (code !== 0) reject(new Error(`Rscript 退出码 ${code}。${tail}`));
        else resolve();
      });
    });
  }
  stopChild(child) {
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else child.kill('SIGTERM');
  }
  async close() {
    if (!this.closePromise) this.closePromise = (async () => {
      this.closed = true;
      if (this.active?.child) this.stopChild(this.active.child);
      try {
        for (const job of this.queue.splice(0)) {
          job.status = 'failed'; job.error = '程序已关闭，等待中的任务未执行，请重新提交。'; job.finishedAt = new Date().toISOString();
          await this.save(job);
        }
        while (this.active) await new Promise((done) => setTimeout(done, 20));
      } finally {
        if (this.lock) {
          const owned = await this.lock.stat().finally(() => this.lock.close());
          try {
            if (sameFile(owned, statSync(this.lockPath, { throwIfNoEntry: false }))) unlinkSync(this.lockPath);
          } catch {}
        }
      }
    })();
    return this.closePromise;
  }
}

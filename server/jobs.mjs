import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile, appendFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findRscript, projectRoot, rEnvironment, rChildEnvironment } from './runtime.mjs';
import { example, hasSyntheticLabels } from '../shared/model.mjs';

export const validId = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const csv = (table) => table.map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\n') + '\n';
const artifactNames = new Set([
  'input.json', 'config.json', 'mixture.csv', 'source.csv', 'discrimination.csv', 'result.json', 'run.log', 'model.jags',
  'fit.rds', 'sessionInfo.txt', 'posterior_summary.csv', 'diagnostics.csv', 'trace_global.pdf', 'run_parameters.json',
  'source_mapping.csv', 'model_mixture.csv', 'model_source.csv', 'model_discrimination.csv', 'notes.md',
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
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2));
    await retryFileOperation(() => rename(temporary, path));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

const inputHash = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const notFound = () => Object.assign(new Error('未找到该任务。'), { status: 404 });
const deletingJob = () => Object.assign(new Error('该任务正在删除。'), { status: 409 });

function describeInput(input) {
  const isotopes = input.isotopes;
  const nitrate = isotopes.join(',') === 'd15N,d18O' || isotopes.join(',') === 'd18O,d15N';
  const standardExample = JSON.stringify(input.tables) === JSON.stringify(example.tables);
  const markedSynthetic = hasSyntheticLabels(input.tables);
  const datasetName = input.datasetName ?? (standardExample ? '碳氮双同位素 · 教学示例'
    : nitrate && markedSynthetic ? '硝酸盐双同位素 · 教学示例' : `历史数据 · ${isotopes.join(', ')}`);
  return { datasetName, nitrate, synthetic: standardExample || markedSynthetic || /教学示例|人工示例/.test(datasetName) };
}

export class Jobs {
  constructor(directory, { executable = findRscript(), timeout = 3600000, runtimeDirectory = join(projectRoot, 'r'), environment = rEnvironment({ runtimeDirectory }), onChange } = {}) {
    this.directory = directory; this.executable = executable; this.timeout = timeout;
    this.runtimeDirectory = runtimeDirectory; this.environment = environment;
    this.onChange = onChange;
    this.items = new Map(); this.queue = []; this.active = null; this.closed = false;
    this.readLocks = new Map(); this.tombstones = new Map(); this.jobsSeq = 0;
    this.deleting = new Set(); this.deleteQueue = Promise.resolve();
  }
  #bumpSeq() {
    this.jobsSeq += 1;
    this.onChange?.();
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
    this.tombstonesPath = join(this.directory, 'tombstones.json');
    const legacyPath = join(this.directory, '.deleted-jobs.json');
    let recovered = false;
    try {
      const savedTombstones = JSON.parse(await readFile(this.tombstonesPath, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        recovered = true;
        return readFile(legacyPath, 'utf8');
      }));
      if (savedTombstones && typeof savedTombstones === 'object') {
        for (const [k, v] of Object.entries(savedTombstones)) {
          if (validId(v?.id) && typeof v.hash === 'string') this.tombstones.set(k, v);
        }
      }
    } catch (error) {
      recovered = false;
      if (error.code !== 'ENOENT') console.warn('无法读取已删除任务标记：', error);
    }
    const entries = await readdir(this.directory, { withFileTypes: true });
    const trash = entries.filter(entry => entry.isDirectory() && entry.name.startsWith('.trash-'));
    for (const { name } of trash) {
      const id = name.slice(7, 43);
      if (!validId(id)) continue;
      const job = await this.#readStatus(name);
      if (job?.id === id && job.key && typeof job.hash === 'string' && !this.tombstones.has(job.key)) {
        this.tombstones.set(job.key, { id, hash: job.hash, deletedAt: new Date().toISOString() });
        recovered = true;
      }
    }
    if (recovered) await writeJson(this.tombstonesPath, Object.fromEntries(this.tombstones));
    const deletedIds = new Set([...this.tombstones.values()].map(entry => entry.id));
    for (const { name: id } of entries.filter(entry => entry.isDirectory())) {
      if (id.startsWith('.trash-') || deletedIds.has(id)) {
        await this.#removeDeletedDirectory(join(this.directory, id));
        continue;
      }
      if (!validId(id)) continue;
      const job = await this.#readStatus(id);
      if (!job || job.id !== id) continue;
      if (!job.datasetName || (job.nitrate && !job.synthetic)) {
        try {
          const input = JSON.parse(await readFile(join(this.directory, id, 'input.json'), 'utf8'));
          if (!job.datasetName) Object.assign(job, describeInput(input));
          else if (hasSyntheticLabels(input.tables)) job.synthetic = true;
        } catch {
          if (!job.datasetName) job.datasetName = '早期运行记录';
        }
      }
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'failed'; job.error = '服务器曾中断。该任务已终止，请重新提交运行。'; job.finishedAt = new Date().toISOString();
        await this.save(job);
      }
      this.items.set(id, job);
    }
  }
  async #readStatus(id) {
    try { return JSON.parse(await readFile(join(this.directory, id, 'status.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') console.warn(`无法读取任务 ${id} 的状态：`, error);
      return null;
    }
  }
  async #removeDeletedDirectory(directory) {
    await retryFileOperation(() => rm(directory, { recursive: true, force: true }))
      .catch(error => console.warn('无法清理已删除任务目录：', error));
  }
  async save(job) {
    await writeJson(join(this.directory, job.id, 'status.json'), job);
  }
  async withReadLock(id, fn) {
    if (this.deleting.has(id)) throw deletingJob();
    if (!this.items.has(id)) throw notFound();
    this.readLocks.set(id, (this.readLocks.get(id) ?? 0) + 1);
    try { return await fn(); }
    finally {
      const next = (this.readLocks.get(id) ?? 1) - 1;
      if (next <= 0) this.readLocks.delete(id);
      else this.readLocks.set(id, next);
    }
  }
  readInput(id) {
    return this.withReadLock(id, async () => {
      const directory = join(this.directory, id);
      const input = JSON.parse(await readFile(join(directory, 'input.json'), 'utf8'));
      const notes = input.notes ?? await readFile(join(directory, 'notes.md'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return { ...input, datasetId: input.datasetId ?? this.items.get(id).datasetId ?? null, notes };
    });
  }
  async submit(input, key, { datasetId, notes } = {}) {
    if (this.closed) throw Object.assign(new Error('服务正在关闭，请重新启动后提交。'), { status: 503 });
    const snapshot = { ...input, datasetId: datasetId ?? null, notes: notes ?? '' };
    const hash = inputHash(snapshot);
    const deleted = this.tombstones.get(key);
    if (deleted) {
      if (deleted.hash !== hash && deleted.hash !== inputHash(input)) throw Object.assign(new Error('相同幂等键不能用于不同输入，请重新发起任务。'), { status: 409 });
      throw Object.assign(new Error('该幂等键对应的任务已被删除，请使用新的幂等键重新发起任务。'), { status: 410 });
    }
    const existing = [...this.items.values()].find((j) => j.key === key);
    if (existing) {
      if (this.deleting.has(existing.id)) throw deletingJob();
      if (existing.hash !== hash &&
        (existing.hash !== inputHash(input) || inputHash(await this.readInput(existing.id)) !== hash)) {
        throw Object.assign(new Error('相同幂等键不能用于不同输入，请重新发起任务。'), { status: 409 });
      }
      return { job: existing, duplicate: true };
    }
    if (this.queue.length >= 30) throw Object.assign(new Error('任务队列已满，请稍后再试。'), { status: 429 });
    const job = {
      id: randomUUID(), status: 'queued', createdAt: new Date().toISOString(), key, hash,
      ...(datasetId ? { datasetId } : {}), ...describeInput(input),
    };
    const dir = join(this.directory, job.id);
    await mkdir(dir);
    await writeFile(join(dir, 'input.json'), JSON.stringify(snapshot, null, 2));
    await writeFile(join(dir, 'config.json'), JSON.stringify({ isotopes: input.isotopes, seed: input.config.seed,
      mcmc: { chainLength: input.config.iterations, burn: input.config.burn, thin: input.config.thin, chains: input.config.chains } }, null, 2));
    for (const [sheet, name] of [['mixture', 'mixture.csv'], ['sources', 'source.csv'], ['discrimination', 'discrimination.csv']]) await writeFile(join(dir, name), csv(input.tables[sheet]));
    if (typeof notes === 'string' && notes.trim()) await writeFile(join(dir, 'notes.md'), notes, 'utf8');
    await this.save(job);
    this.items.set(job.id, job); this.queue.push(job);
    this.#bumpSeq();
    // Submit is serialized by the HTTP handler; execution starts after its durable snapshot exists.
    void this.pump();
    return { job, duplicate: false };
  }
  async delete(id) {
    if (this.closed) throw Object.assign(new Error('服务正在关闭。'), { status: 503 });
    const job = this.items.get(id);
    if (!job) throw notFound();
    if (!['succeeded', 'failed'].includes(job.status) || this.active?.job?.id === id) {
      throw Object.assign(new Error('运行中或排队中的任务不能删除。'), { status: 409 });
    }
    if (this.deleting.has(id)) throw deletingJob();
    if ((this.readLocks.get(id) ?? 0) > 0) {
      throw Object.assign(new Error('该任务正在导出或复制，请稍后再试。'), { status: 409 });
    }
    this.deleting.add(id);
    const pending = this.deleteQueue.then(() => this.#deleteJob(job));
    this.deleteQueue = pending.catch(() => {});
    try { return await pending; }
    finally { this.deleting.delete(id); }
  }
  async #deleteJob(job) {
    const { id, key, hash } = job;
    const directory = join(this.directory, id);
    const trash = join(this.directory, `.trash-${id}-${randomUUID()}`);
    // The tombstone is the durable commit point. Startup finishes any interrupted cleanup.
    if (key) {
      const entry = { id, hash, deletedAt: new Date().toISOString() };
      const next = new Map(this.tombstones).set(key, entry);
      await writeJson(this.tombstonesPath, Object.fromEntries(next));
      this.tombstones.set(key, entry);
    }
    try {
      await retryFileOperation(() => rename(directory, trash));
    } catch (error) {
      if (error.code !== 'ENOENT' && !key) throw error;
      if (error.code !== 'ENOENT') await this.#removeDeletedDirectory(directory);
    }
    this.items.delete(id);
    this.#bumpSeq();
    await this.#removeDeletedDirectory(trash);
    return { deleted: true, id };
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
      this.#bumpSeq();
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
      this.#bumpSeq();
      this.active = null; void this.pump();
    }
  }
  run(job) {
    const dir = join(this.directory, job.id);
    const logPath = join(dir, 'run.log');
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, ['--vanilla', join(this.runtimeDirectory, 'worker.R'), dir], { cwd: dir, env: rChildEnvironment(this.environment), windowsHide: true });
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
        await this.deleteQueue;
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

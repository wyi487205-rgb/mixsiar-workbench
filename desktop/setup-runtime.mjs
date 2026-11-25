import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, delimiter, isAbsolute } from 'node:path';
import { release } from 'node:os';
import { runtimeCatalog } from './runtime-catalog.mjs';
import { findRscriptCandidates, findJagsHome, rEnvironment, rChildEnvironment, doctor } from '../server/runtime.mjs';

export function compatibleR(text) {
  const match = text.trim().match(/(?:^|\n)(4)\.(5|6)\.\d+\|x86_64(?:$|\r?\n)/);
  return match ? `${match[1]}.${match[2]}` : null;
}
export async function downloadInstaller(item, directory, report, request = fetch) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${item.name}-${item.version}.exe`);
  const valid = async file => createHash(item.algorithm).update(await readFile(file)).digest('hex') === item.hash;
  if (existsSync(path) && await valid(path)) { report('下载', `${item.name} 已有校验通过的安装缓存。`); return path; }
  const response = await request(item.url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`下载 ${item.name} 失败（HTTP ${response.status}）。请检查网络后重试；不要使用不明来源安装器。`);
  const temporary = `${path}.part`; await unlink(temporary).catch(() => {});
  const { open } = await import('node:fs/promises'); const file = await open(temporary, 'w');
  const hash = createHash(item.algorithm); let bytes = 0, last = 0;
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 200 * 1024 * 1024) throw new Error('安装器超过200MB上限，已停止下载。');
      await file.writeFile(chunk); hash.update(chunk);
      if (bytes - last > 1024 * 1024) { report('下载', `${item.name} 已下载 ${(bytes / 1048576).toFixed(1)} MB。`); last = bytes; }
    }
    if (hash.digest('hex') !== item.hash) throw new Error(`${item.name} 安装器校验失败，可能下载到了网页或文件已变化。未执行安装；请重试或联系维护者。`);
  } catch (error) { await file.close(); await unlink(temporary).catch(() => {}); throw error; }
  await file.close(); await rename(temporary, path); return path;
}
export function runProcess(executable, args, { environment = process.env, timeout = 30 * 60 * 1000, output = () => {}, onChild = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env: rChildEnvironment(environment), windowsHide: true }); onChild(child);
    let text = '', timedOut = false;
    const capture = chunk => { text = (text + chunk.toString()).slice(-10000); output(chunk); };
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); timedOut ? reject(new Error('步骤执行超时。请查看安装日志；第三方安装器可能仍在运行，请先检查后再重试。')) : code === 0 ? resolve(text) : reject(new Error(`退出码 ${code}。${text}`)); });
  });
}
export async function findJags() { return findJagsHome(); }
export async function prepareRuntime({ directory, runtimeDirectory, values, report, output, onChild,
  run = runProcess, download = downloadInstaller, candidates = findRscriptCandidates(), platform = process.platform, arch = process.arch, osRelease = release() }) {
  if (platform !== 'win32' || arch !== 'x64' || Number(osRelease.split('.')[2]) < 22000) throw new Error('一键安装目前仅支持 Windows 11 x64（build 22000及以上）。其他系统请使用独立安装流程。');
  const cache = join(directory, 'downloads'), managed = join(directory, 'runtime');
  const options = { output, onChild, environment: rEnvironment({ runtimeDirectory, isolated: true }) };
  let executable, series;
  report('检测 R', '检测指定路径、本应用安装目录、Windows 注册表及 PATH；复用64位 R 4.5/4.6。');
  for (const candidate of [...new Set([values.rscript, join(managed, 'R-4.5.3', 'bin', 'Rscript.exe'), ...candidates].filter(Boolean))]) {
    try {
      const metadata = await run(candidate, ['--vanilla', join(runtimeDirectory, 'probe.R')], { ...options, timeout: 30000 });
      const version = compatibleR(metadata);
      if (version) { executable = isAbsolute(candidate) ? candidate : (await run(candidate, ['--vanilla', join(runtimeDirectory, 'probe.R'), 'executable'], options)).trim(); series = version; break; }
    } catch {}
  }
  if (!executable) {
    report('安装 R', '未找到兼容的 R，下载固定版本并安装到应用用户目录。不会卸载原有 R。');
    const file = await download({ name: 'R', ...runtimeCatalog.R }, cache, report);
    const destination = join(managed, 'R-4.5.3');
    await run(file, ['/CURRENTUSER', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/MERGETASKS=!desktopicon,!quicklaunchicon,!recordversion,!associate', `/DIR=${destination}`], options);
    executable = join(destination, 'bin', 'Rscript.exe');
    series = compatibleR(await run(executable, ['--vanilla', join(runtimeDirectory, 'probe.R')], { ...options, timeout: 30000 }));
    if (!series) throw new Error('R 安装后版本/架构不兼容。请查看安装日志并重新运行向导。');
  }
  const library = join(directory, 'r-library', series); await mkdir(library, { recursive: true });
  let environment = rEnvironment({ runtimeDirectory, library: [library, values.rLibrary].filter(Boolean).join(delimiter), isolated: executable === join(managed, 'R-4.5.3', 'bin', 'Rscript.exe') });
  // A successful real probe is stronger than a directory guess; it also finds custom JAGS installations.
  let health = await doctor({ executable, runtimeDirectory, environment });
  if (health.ok) {
    report('R / JAGS / R包', '已通过真实依赖检查，正在保存兼容包到统一私有库，不运行组件安装器。');
  }
  report('复用 R 包', '将项目需要的同R次版本或已加载验证兼容的包复用到私有库；不会更改原包库。');
  await run(executable, ['--vanilla', join(runtimeDirectory, 'reuse-library.R'), library], { ...options, environment });
  // Repair in an R-minor-specific library instead of mixing native packages from another R.
  environment = rEnvironment({ runtimeDirectory, library, isolated: true });
  let jags = await findJags();
  const managedJags = join(managed, 'JAGS-4.3.2');
  if (!jags && existsSync(join(managedJags, 'x64', 'bin', 'libjags-4.dll'))) jags = managedJags;
  if (!health.ok && !jags) {
    report('安装 JAGS', '下载 JAGS 并安装到当前Windows用户目录。如 Windows 弹出授权窗口，请核对 JAGS 后允许；取消可稍后重试。');
    const file = await download({ name: 'JAGS', ...runtimeCatalog.JAGS }, cache, report);
    const script = join(directory, 'install-jags.ps1');
    await writeFile(script, 'param([string]$Installer,[string]$Target)\ntry { $p=Start-Process -FilePath $Installer -ArgumentList @("/S","/CurrentUser") -Wait -PassThru -WindowStyle Hidden -ErrorAction Stop; exit $p.ExitCode } catch { Write-Error $_; exit 1 }\n');
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, file, managedJags], options);
    jags = await findJags() || managedJags;
    if (!existsSync(join(jags, 'x64', 'bin', 'libjags-4.dll'))) throw new Error('未找到安装后的 JAGS。可能取消了系统授权；请重新运行向导，或安装官方 JAGS 4.3.2 后重试。');
  }
  if (jags) environment = { ...environment, JAGS_HOME: jags, PATH: `${join(jags, 'x64', 'bin')}${delimiter}${environment.PATH || ''}` };
  health = await doctor({ executable, runtimeDirectory, environment });
  if (!health.ok) {
    report('安装 R 包', '只补齐缺失或无法加载的 R 包，MixSIAR 固定为3.1.12。此步骤可能需要数分钟。');
    await run(executable, ['--vanilla', join(runtimeDirectory, 'install.R'), library], { ...options, environment });
  } else report('R 包', '现有依赖和 JAGS 微型采样检查通过，无需安装 R 包。');
  report('环境验证', '加载依赖并实际调用 JAGS 微型采样。');
  health = await doctor({ executable, runtimeDirectory, environment });
  if (!health.ok) throw new Error(`环境检查未通过：${health.error}。请查看日志并确认网络、JAGS授权和路径。`);
  return { executable, environment, settings: { rscript: executable, rLibrary: library }, health, jags };
}

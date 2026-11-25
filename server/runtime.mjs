import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const workbenchAppData = () => process.platform === 'win32' && process.env.APPDATA && join(process.env.APPDATA, 'MixSIAR Workbench');

function sortedSubdirectories(directory) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return [];
    throw error;
  }
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

export function rChildEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !['MIXSIAR_AI_TOKEN', 'MIXSIAR_AI_ENABLED'].includes(key.toUpperCase())));
}

export function rEnvironment({ runtimeDirectory = join(projectRoot, 'r'), library, isolated = false } = {}) {
  const practice = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'IsotopePractice');
  const libs = (isolated ? [library] : [library, join(runtimeDirectory, 'library'), process.env.R_LIBS_USER, practice && join(practice, 'R-library')]).filter(Boolean);
  const appData = workbenchAppData();
  if (!isolated && appData) {
    const privateLibrary = join(appData, 'r-library');
    libs.push(privateLibrary, ...sortedSubdirectories(privateLibrary).map(name => join(privateLibrary, name)));
  }
  const jags = findJagsHome();
  const baseEnv = rChildEnvironment();
  return { ...baseEnv, MIXSIAR_ISOLATED_LIBRARY: isolated ? '1' : '0', ...(isolated ? { R_LIBS: '', R_LIBS_SITE: '' } : {}), ...(jags ? { JAGS_HOME: jags, PATH: `${join(jags, 'x64', 'bin')}${delimiter}${baseEnv.PATH || ''}` } : {}), R_LIBS_USER: libs.join(delimiter), LC_ALL: process.platform === 'win32' ? 'English_United States.utf8' : (baseEnv.LC_ALL || 'C.UTF-8') };
}
export function findJagsHome() {
  if (process.platform !== 'win32') return null;
  const candidates = [process.env.JAGS_HOME];
  for (const key of ['HKCU\\Software\\JAGS', 'HKLM\\Software\\JAGS']) {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/s', '/v', 'InstallDir', '/reg:64'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      candidates.push(...[...output.matchAll(/InstallDir\s+REG_SZ\s+(.+)/g)].map(m => m[1].trim()));
    } catch {}
  }
  for (const root of [process.env.LOCALAPPDATA, process.env.ProgramFiles].filter(Boolean)) {
    const directory = join(root, 'JAGS');
    if (existsSync(directory)) candidates.push(...readdirSync(directory).sort().reverse().map(name => join(directory, name)));
  }
  return candidates.find(path => {
    const version = path && path.match(/JAGS-4\.(\d+)\.(\d+)/i);
    return version && (Number(version[1]) > 3 || (Number(version[1]) === 3 && Number(version[2]) >= 2)) && existsSync(join(path, 'x64', 'bin', 'libjags-4.dll'));
  }) || null;
}
export function findRscript() {
  return findRscriptCandidates()[0];
}
export function findRscriptCandidates() {
  const candidates = [];
  if (process.env.RSCRIPT) candidates.push(process.env.RSCRIPT);
  if (process.platform === 'win32') {
    const appData = workbenchAppData();
    const roots = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'IsotopePractice'),
      appData && join(appData, 'runtime'), process.env.ProgramFiles && join(process.env.ProgramFiles, 'R')];
    for (const root of roots.filter(Boolean)) {
      for (const dir of sortedSubdirectories(root).filter(name => name.startsWith('R-'))) {
        const candidate = join(root, dir, 'bin', 'Rscript.exe');
        if (existsSync(candidate)) candidates.push(candidate);
      }
    }
  }
  if (process.platform === 'win32') for (const key of ['HKCU\\Software\\R-core\\R', 'HKLM\\Software\\R-core\\R']) {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/s', '/v', 'InstallPath'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      for (const match of output.matchAll(/InstallPath\s+REG_SZ\s+(.+)/g)) {
        const candidate = join(match[1].trim(), 'bin', 'Rscript.exe');
        if (existsSync(candidate)) candidates.push(candidate);
      }
    } catch {}
  }
  return [...new Set([...candidates, 'Rscript'])];
}
export function doctor({ executable = findRscript(), runtimeDirectory = join(projectRoot, 'r'), environment = rEnvironment({ runtimeDirectory }) } = {}) {
  return new Promise((resolve) => {
    const child = spawn(executable, ['--vanilla', join(runtimeDirectory, 'doctor.R')], { env: rChildEnvironment(environment), windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); resolve({ ok: false, error: 'R 环境检查超时。', executable }); }, 30000);
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, error: error.message, executable }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try { resolve({ ...JSON.parse(out), executable }); }
      catch { resolve({ ok: false, error: (err || out || `Rscript exit ${code}`).slice(-3000), executable }); }
    });
  });
}

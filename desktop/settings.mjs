import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';

export const defaultSettings = { rscript: '', rLibrary: '' };
export async function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('设置必须为 JSON 对象。');
  const settings = {};
  for (const key of Object.keys(defaultSettings)) {
    if (typeof value[key] !== 'string') throw new Error(`${key} 必须是文本；自动发现请留空。`);
    const path = value[key].trim();
    if (path && (!isAbsolute(path) || /[\r\n\0]/.test(path))) throw new Error(`${key} 必须是绝对路径，不能包含控制字符。`);
    if (path) {
      const info = await stat(path).catch(() => null);
      if (key === 'rscript' && (!info?.isFile() || !/^Rscript(?:\.exe)?$/i.test(basename(path)))) throw new Error('请选择实际存在的 Rscript.exe 文件。');
      if (key === 'rLibrary' && !info?.isDirectory()) throw new Error('R 包库必须是实际存在的文件夹。');
    }
    settings[key] = path;
  }
  return settings;
}
export async function readSettings(directory) {
  const path = join(directory, 'settings.json');
  await mkdir(directory, { recursive: true });
  if (!existsSync(path)) { await writeFile(path, JSON.stringify(defaultSettings, null, 2)); return { ...defaultSettings }; }
  const settings = JSON.parse(await readFile(path, 'utf8'));
  // Keep missing executable paths visible/editable in Settings after R was moved.
  if (!settings || typeof settings.rscript !== 'string' || typeof settings.rLibrary !== 'string') throw new Error('settings.json 结构无效，请在环境设置中重新保存。');
  return { rscript: settings.rscript, rLibrary: settings.rLibrary };
}
export async function saveSettings(directory, value) {
  const settings = await validateSettings(value);
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'settings.json');
  await writeFile(`${path}.tmp`, JSON.stringify(settings, null, 2));
  await rename(`${path}.tmp`, path);
  return settings;
}

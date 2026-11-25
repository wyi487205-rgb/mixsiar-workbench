import { execFileSync } from 'node:child_process';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const assets = join(dist, 'assets');
const sharedOut = join(dist, 'shared');

await rm(dist, { recursive: true, force: true });
await mkdir(assets, { recursive: true });
await mkdir(sharedOut, { recursive: true });

await cp(join(root, 'index.html'), join(dist, 'index.html'));
await cp(join(root, 'shared', 'theme.css'), join(assets, 'theme.css'));
for (const entry of await readdir(join(root, 'shared'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.mjs')) {
    await cp(join(root, 'shared', entry.name), join(sharedOut, entry.name));
  }
}
await cp(join(root, 'src', 'style.css'), join(assets, 'style.css'));

for (const entry of await readdir(join(root, 'src'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.mjs')) {
    await cp(join(root, 'src', entry.name), join(assets, entry.name));
  }
}

const vendorPath = join('vendor', 'univer', 'assets');
let vendorAssets = join(root, vendorPath);
if (!existsSync(vendorAssets)) {
  try {
    const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    vendorAssets = join(dirname(gitDir), vendorPath);
  } catch {} // Source archives can omit both Git metadata and vendor assets.
}
if (existsSync(vendorAssets)) {
  await cp(vendorAssets, assets, { recursive: true });
}

const longgangOut = join(root, 'outputs', 'longgang-nitrate-isotopes');
if (existsSync(longgangOut)) {
  await cp(longgangOut, join(assets, 'longgang-nitrate-isotopes'), { recursive: true });
}

console.log('Built frontend into', dist);

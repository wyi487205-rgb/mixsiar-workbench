import { cp, mkdir, rm } from 'node:fs/promises';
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
await cp(join(root, 'shared', 'model.mjs'), join(sharedOut, 'model.mjs'));
await cp(join(root, 'shared', 'data-files.mjs'), join(sharedOut, 'data-files.mjs'));
await cp(join(root, 'src', 'style.css'), join(assets, 'style.css'));

for (const entry of ['main.mjs', 'longgang-demo.mjs']) {
  if (existsSync(join(root, 'src', entry))) {
    await cp(join(root, 'src', entry), join(assets, entry));
  }
}

const vendorAssets = join(root, 'vendor', 'univer', 'assets');
if (existsSync(vendorAssets)) {
  await cp(vendorAssets, assets, { recursive: true });
}

const longgangOut = join(root, 'outputs', 'longgang-nitrate-isotopes');
if (existsSync(longgangOut)) {
  await cp(longgangOut, join(assets, 'longgang-nitrate-isotopes'), { recursive: true });
}

console.log('Built frontend into', dist);

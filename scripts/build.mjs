import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: { 'univer-sheets': join(root, 'scripts', 'univer-entry.mjs') },
  outdir: assets,
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
  metafile: true,
});

const bundledPackages = new Set();
for (const output of Object.values(metafile.outputs)) {
  for (const input of Object.keys(output.inputs)) {
    const packageRoot = input.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if (packageRoot) bundledPackages.add(packageRoot);
  }
}
const upstreamLicenses = {
  '@univerjs/protocol': 'Univer-Apache-2.0.txt',
  'franc-min': 'franc-MIT.txt',
  'react-remove-scroll-bar': 'react-remove-scroll-bar-MIT.txt',
};
const notices = [];
for (const packageRoot of [...bundledPackages].sort()) {
  const directory = join(root, packageRoot);
  const { name, version } = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const files = await readdir(directory);
  const licenseFiles = files.filter(file => /^(licen[cs]e|notice|copying|copyright)([._-]|$)/i.test(file));
  let texts = await Promise.all(licenseFiles.map(file => readFile(join(directory, file), 'utf8')));
  if (texts.length === 0) {
    const upstream = upstreamLicenses[name];
    if (upstream) {
      texts = [await readFile(join(root, 'licenses', upstream), 'utf8')];
    } else {
      const readmeFile = files.find(file => /^readme\.md$/i.test(file));
      const readme = readmeFile && await readFile(join(directory, readmeFile), 'utf8');
      const license = readme && readme.match(/^#+\s+licen[cs]e\s*$[\s\S]*/im)?.[0];
      if (!license) throw new Error(`Missing license notice for ${name}@${version}`);
      texts = [license];
    }
  }
  notices.push(`=== ${name}@${version} ===\n\n${texts.map(body => body.trim()).join('\n\n')}`);
}
await writeFile(join(dist, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'), 'utf8');

const longgangOut = join(root, 'outputs', 'longgang-nitrate-isotopes');
if (existsSync(longgangOut)) {
  await cp(longgangOut, join(assets, 'longgang-nitrate-isotopes'), { recursive: true });
}

console.log('Built frontend into', dist);

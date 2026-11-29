import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';

const source = new URL('../public/', import.meta.url);
const output = new URL('../.demo-build/justmail/', import.meta.url);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of await readdir(source)) {
  if (['manifest.webmanifest', 'sw.js', 'transport.js'].includes(file)) continue;
  await cp(new URL(file, source), new URL(file, output), { recursive: true });
}
await cp(new URL('../demo/', import.meta.url), output, { recursive: true, force: true });
const index = new URL('index.html', output);
const html = await readFile(index, 'utf8');
await writeFile(index, html.replace(/^.*rel="manifest".*\n/m, ''));

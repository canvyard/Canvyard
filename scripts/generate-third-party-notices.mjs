import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const target = join(root, 'THIRD_PARTY_NOTICES.md');
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const manifest = (directory) => JSON.parse(read(join(directory, 'package.json')));
const licenseName = /^(?:(?:licen[cs]es?|copying)(?:[-_ ][a-z0-9._ -]+)?|[a-z0-9-]+\.licen[cs]e)(?:\.(?:txt|md|rst|html))?$/i;
const noticeName = /^(?:notices?|copyright(?:notice)?|third[-_ ]?party[-_ ]?(?:notices?|licen[cs]es?))(?:\.(?:txt|md|rst|html))?$/i;

function insideRoot(path) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

function resolvePackage(directory, name) {
  const localRequire = createRequire(join(directory, 'package.json'));
  try {
    const candidate = realpathSync(join(localRequire.resolve(`${name}/package.json`), '..'));
    if (insideRoot(candidate)) return candidate;
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
  }

  // Some packages export an entry point but do not expose package.json.
  for (const searchPath of localRequire.resolve.paths(name) ?? []) {
    const candidate = join(searchPath, name);
    if (!insideRoot(candidate) || !existsSync(join(candidate, 'package.json'))) continue;
    const resolved = realpathSync(candidate);
    if (insideRoot(resolved)) return resolved;
  }
  return undefined;
}

function noticeFiles(directory, prefix = '') {
  const files = [];
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      files.push(...noticeFiles(directory, relative));
    } else if (entry.isFile() && (noticeName.test(entry.name) || licenseName.test(entry.name))) {
      files.push(relative);
    }
  }
  return files.sort();
}

function bundledNames(directory) {
  const modules = join(directory, 'node_modules');
  if (!existsSync(modules)) return [];
  return readdirSync(modules, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') || !entry.isDirectory()) return [];
    if (!entry.name.startsWith('@')) return [entry.name];
    return readdirSync(join(modules, entry.name)).map((name) => `${entry.name}/${name}`);
  }).filter((name) => existsSync(join(modules, name, 'package.json')));
}

const workspaces = [
  root,
  ...['apps', 'packages'].flatMap((parent) =>
    readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(root, parent, entry.name, 'package.json')))
      .map((entry) => realpathSync(join(root, parent, entry.name)))),
];
const queue = [...workspaces];
const visited = new Set();
const packages = new Map();
const problems = new Set();

while (queue.length) {
  const directory = queue.pop();
  if (visited.has(directory)) continue;
  visited.add(directory);
  const pkg = manifest(directory);
  const id = `${pkg.name}@${pkg.version}`;
  const workspace = workspaces.includes(directory);
  if (!workspace) {
    const records = packages.get(id) ?? [];
    records.push({ directory, pkg });
    packages.set(id, records);
  }

  const dependencies = {
    ...pkg.peerDependencies,
    ...pkg.dependencies,
    ...(workspace ? pkg.devDependencies : {}),
    ...pkg.optionalDependencies,
  };
  if (!workspace) {
    for (const name of bundledNames(directory)) dependencies[name] ??= '*';
  }
  for (const name of Object.keys(dependencies)) {
    const resolved = resolvePackage(directory, name);
    if (resolved) queue.push(resolved);
    else if (!Object.hasOwn(pkg.optionalDependencies ?? {}, name) &&
        !(pkg.peerDependenciesMeta?.[name]?.optional && !Object.hasOwn(pkg.dependencies ?? {}, name))) {
      problems.add(`${id} requires ${name}, which is missing from the install`);
    }
  }
}

function mitNotice(owner) {
  return `MIT License

Copyright (c) ${owner}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}

function licenseFallback(id, directory, pkg) {
  // The platform-specific esbuild binary is published without a duplicate
  // license file. Its manifest identifies the same upstream repository.
  if (pkg.name.startsWith('@esbuild/') && pkg.license === 'MIT' &&
      pkg.repository?.url?.includes('github.com/evanw/esbuild')) {
    const parent = packages.get(`esbuild@${pkg.version}`)?.[0];
    const filename = parent && readdirSync(parent.directory).sort().find((name) => licenseName.test(name));
    if (filename) {
      return {
        source: `MIT notice from the same upstream release, esbuild@${pkg.version}.`,
        text: read(join(parent.directory, filename)),
      };
    }
  }
  if (id === 'abstract-logging@2.0.1' &&
      read(join(directory, 'Readme.md')).includes('http://jsumners.mit-license.org/')) {
    return {
      source: 'MIT notice linked from the package README. James Sumners identifies himself as the copyright holder using the same license URL in his [GW2Spidy repository](https://github.com/jsumners/node-gw2spidy#license).',
      text: mitNotice('James Sumners'),
    };
  }
  if (id === 'dlv@1.1.3' && pkg.license === 'MIT' && pkg.repository === 'developit/dlv' &&
      pkg.author?.startsWith('Jason Miller ') &&
      read(join(directory, 'README.md')).includes('oss.ninja/mit/developit')) {
    return {
      source: 'MIT notice linked from the package README, with the copyright holder identified by the package manifest. [Upstream README](https://github.com/developit/dlv#license)',
      text: mitNotice('Jason Miller (https://jasonformat.com/)'),
    };
  }
  if (id === 'react-compiler-runtime@1.0.0') {
    const react = resolvePackage(directory, 'react');
    const header = read(join(directory, 'dist/index.js')).slice(0, 1000);
    if (react && header.includes('Meta Platforms, Inc. and affiliates') &&
        header.includes('MIT license')) {
      return {
        source: 'MIT notice from the upstream React project, as identified by the runtime source header.',
        text: read(join(react, 'LICENSE')),
      };
    }
  }
}

function block(text) {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${fence}text\n${text.endsWith('\n') ? text : `${text}\n`}${fence}`;
}

const sections = [];
for (const id of [...packages.keys()].sort()) {
  const files = new Map();
  const licenses = new Set();
  for (const { directory, pkg } of packages.get(id)) {
    if (typeof pkg.license !== 'string' || !pkg.license.trim()) {
      problems.add(`${id} has no declared license`);
    }
    licenses.add(pkg.license);
    const notices = noticeFiles(directory).map((file) => ({ file, text: read(join(directory, file)) }));
    if (!notices.some(({ file, text }) =>
      !file.includes('/') && (licenseName.test(file) || file === 'CopyrightNotice.txt') && text.trim())) {
      const fallback = licenseFallback(id, directory, pkg);
      if (fallback) notices.push({ file: 'Upstream license', ...fallback });
      else problems.add(`${id} has no license text`);
    }
    for (const notice of notices) files.set(JSON.stringify(notice), notice);
  }
  const lines = [`## ${id}`, `Declared license: ${[...licenses].sort().join(', ')}`];
  if (id.startsWith('better-sqlite3@')) {
    const [instance] = packages.get(id);
    const file = 'deps/sqlite3/sqlite3.c';
    const sqlite = join(instance.directory, file);
    if (existsSync(sqlite)) {
      const copyright = read(sqlite).match(/^\*\* The author disclaims copyright[^\n]*\n(?:\*\*[^\n]*\n){5}/m);
      if (copyright) {
        files.set(file, {
          file,
          source: 'Public-domain dedication in the bundled SQLite amalgamation. [SQLite copyright](https://sqlite.org/copyright.html)',
          text: copyright[0].replace(/^\*\* ?/gm, ''),
        });
      }
    }
  }
  for (const { file, text, source } of [...files.values()].sort((a, b) => (a.file < b.file ? -1 : Number(a.file > b.file)))) {
    lines.push(`### ${file}`);
    if (source) lines.push(source);
    lines.push(block(text));
  }
  sections.push(lines.join('\n\n'));
}

if (problems.size) throw new Error([...problems].sort().join('\n'));

const introduction = `# Canvyard third-party notices

This inventory covers third-party packages reachable from Canvyard's installed workspace dependencies, including development and build dependencies. These packages and components retain their own licenses. Package license declarations appear alongside the applicable license and notice files.

The inventory reflects the packages present in the install used to generate it. Optional packages for other platforms and the package manager's own installation are outside this inventory. If you redistribute an install or a build for a different platform, generate notices from that install.

Generated by \`node scripts/generate-third-party-notices.mjs\`.`;
const vendored = [
  '## Tailwind CSS 4.3.5 theme colors',
  'Canvyard adapts the Tailwind CSS 4.3.5 default color palette in `apps/web/tailwind-colors.cjs`. [Upstream Tailwind CSS license](https://github.com/tailwindlabs/tailwindcss/blob/v4.3.5/LICENSE)',
  block(mitNotice('Tailwind Labs, Inc.')),
  '## Shantell Sans',
  'The locally hosted canvas font in `apps/web/public/fonts/ShantellSans.ttf` comes from [Google Fonts](https://github.com/google/fonts/tree/main/ofl/shantellsans). It is licensed under the SIL Open Font License 1.1. The accompanying license is also shipped at `/fonts/OFL.txt`.',
  block(read(join(root, 'apps/web/public/fonts/OFL.txt'))),
].join('\n\n');
const output = [introduction, vendored, ...sections].join('\n\n') + '\n';

switch (process.argv.slice(2).join(' ')) {
  case '':
    writeFileSync(target, output);
    break;
  case '--check':
    if (!existsSync(target) || read(target) !== output) {
      throw new Error('THIRD_PARTY_NOTICES.md is out of date for this install. Run node scripts/generate-third-party-notices.mjs.');
    }
    break;
  default:
    throw new Error('Usage: node scripts/generate-third-party-notices.mjs [--check]');
}

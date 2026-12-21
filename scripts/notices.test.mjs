import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const generator = new URL('./generate-third-party-notices.mjs', import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'canvyard-notices-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));

  function write(path, content) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  function manifest(path, content) {
    write(join(path, 'package.json'), JSON.stringify({ version: '1.0.0', ...content }));
  }

  mkdirSync(join(root, 'scripts'));
  copyFileSync(generator, join(root, 'scripts/generate-third-party-notices.mjs'));
  mkdirSync(join(root, 'packages'));
  manifest('.', { name: 'canvyard' });
  for (const workspace of ['daemon', 'web']) {
    manifest(`apps/${workspace}`, {
      name: `@canvyard/${workspace}`,
      dependencies: { 'fixture-icons': '1.0.0' },
      optionalDependencies: { 'fixture-absent-native': '1.0.0' },
    });
  }
  const fontLicense = 'SIL Open Font License 1.1\n\nFixture font permission terms.';
  write('apps/web/public/fonts/OFL.txt', fontLicense);

  manifest('node_modules/fixture-icons', {
    name: 'fixture-icons',
    license: 'ISC',
    exports: { '.': './index.js' },
  });
  const primary = 'ISC License\n\nCopyright (c) Example Icons contributors\n\nFixture primary permission terms.';
  const feather = 'MIT License\n\nCopyright (c) Example Feather contributors\n\nFixture Feather permission terms.';
  write('node_modules/fixture-icons/LICENSE', `${primary}\n\n${feather}\n`);
  write('node_modules/fixture-icons/vendor/component/LICENSE.txt', 'Fixture nested component permission terms.\n');
  write('node_modules/fixture-icons/index.js', 'throw new Error("Package code must never execute")');

  // Like stale pnpm store entries, this package exists but has no dependency edge.
  manifest('node_modules/.pnpm/fixture-unreachable', { name: 'fixture-unreachable' });

  return {
    write,
    run: (...args) => spawnSync(process.execPath, ['scripts/generate-third-party-notices.mjs', ...args], {
      cwd: root,
      encoding: 'utf8',
    }),
    notices: () => readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'),
    removePrimary: () => rmSync(join(root, 'node_modules/fixture-icons/LICENSE')),
    primary,
    feather,
    fontLicense,
  };
}

test('retains full primary and nested notices for a shared dependency with exports', (t) => {
  const project = fixture(t);
  const generation = project.run();
  assert.equal(generation.status, 0, generation.stderr);

  const notices = project.notices();
  assert.ok(notices.startsWith('# Canvyard third-party notices\n'));
  assert.equal([...notices.matchAll(/^## fixture-icons@1\.0\.0$/gm)].length, 1);
  assert.ok(notices.includes(`${project.primary}\n\n${project.feather}\n`));
  assert.ok(notices.includes(project.fontLicense));
  assert.ok(notices.includes('### vendor/component/LICENSE.txt'));
  assert.ok(notices.includes('Fixture nested component permission terms.'));
  assert.doesNotMatch(notices, /fixture-unreachable|fixture-absent-native/);

  const check = project.run('--check');
  assert.equal(check.status, 0, check.stderr);
});

test('fails when a package lacks its primary license text', (t) => {
  const project = fixture(t);
  project.removePrimary();

  const generation = project.run();
  assert.equal(generation.status, 1, generation.stderr);
  assert.match(generation.stderr, /fixture-icons@1\.0\.0 has no license text/);
});

test('--check fails on stale output and preserves it for inspection', (t) => {
  const project = fixture(t);
  const generation = project.run();
  assert.equal(generation.status, 0, generation.stderr);
  const staleNotice = 'Stale fixture output\n';
  project.write('THIRD_PARTY_NOTICES.md', staleNotice);

  const check = project.run('--check');
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stderr, /THIRD_PARTY_NOTICES\.md is out of date/);
  assert.equal(project.notices(), staleNotice);
});

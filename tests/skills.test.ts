import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { manageSkills, preflightSkills } from '../src/skills/manage.js';
import { parseTargets, targetPaths } from '../src/skills/targets.js';
import { temporary, context, capture } from './helpers.js';
import { createCli } from '../src/cli/program.js';
import type { PublicError } from '../src/result.js';

test('Target paths use platform roots and Devin overrides, and IDs are strict', () => {
  const config = { ...context('/home/test'), platform: 'linux' as const };
  assert.deepEqual(targetPaths(['codex', 'opencode', 'devin'], config), [
    { target: 'codex', path: '/home/test/.codex/skills/unisearch' },
    { target: 'opencode', path: '/home/test/.config/opencode/skills/unisearch' },
    { target: 'devin', path: '/home/test/.config/devin/skills/unisearch' },
  ]);
  for (const value of ['', 'codex,', 'codex,codex', 'Codex', 'windsurf', ' codex'])
    assert.throws(() => parseTargets(value), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(parseTargets('codex,devin'), ['codex', 'devin']);
  assert.equal(
    targetPaths(['devin'], { ...config, env: { XDG_CONFIG_HOME: '/xdg' } })[0].path,
    '/xdg/devin/skills/unisearch',
  );
  assert.equal(
    targetPaths(['devin'], { ...config, env: { XDG_CONFIG_HOME: 'relative' } })[0].path,
    '/home/test/.config/devin/skills/unisearch',
  );
  const windows = {
    ...config,
    platform: 'win32' as const,
    cwd: 'C:\\work',
    home: () => 'C:\\Users\\test',
  };
  assert.deepEqual(targetPaths(['codex', 'devin'], windows), [
    { target: 'codex', path: 'C:\\Users\\test\\.codex\\skills\\unisearch' },
    { target: 'devin', path: 'C:\\Users\\test\\AppData\\Roaming\\devin\\skills\\unisearch' },
  ]);
  assert.equal(
    targetPaths(['devin'], { ...windows, env: { APPDATA: 'D:\\Roaming' } })[0].path,
    'D:\\Roaming\\devin\\skills\\unisearch',
  );
});

test('Complete copies compare bytes, directories and types; update does not create absent targets', async (t) => {
  const root = temporary(t),
    source = join(root, 'source');
  await fs.mkdir(join(source, 'references'), { recursive: true });
  await fs.writeFile(join(source, 'SKILL.md'), 'skill\n');
  await fs.writeFile(join(source, 'references', 'a.md'), 'reference');
  const targets = targetPaths(['codex', 'claude'], context(root, {}));
  assert.equal((await manageSkills('update', targets, 'en', undefined, source)).exitCode, 5);
  assert.equal((await manageSkills('install', targets, 'en', undefined, source)).exitCode, 0);
  const before = await fs.stat(join(targets[0].path, 'SKILL.md'));
  assert.equal(
    (await manageSkills('install', targets, 'en', undefined, source)).result.data?.targets[0].state,
    'unchanged',
  );
  assert.equal((await fs.stat(join(targets[0].path, 'SKILL.md'))).mtimeMs, before.mtimeMs);
  await fs.writeFile(join(targets[0].path, 'SKILL.md'), 'skill\r\n');
  await fs.rm(join(targets[0].path, 'references'), { recursive: true });
  await fs.mkdir(join(targets[0].path, 'extra'));
  const status = await manageSkills('status', targets, 'en', undefined, source);
  assert.deepEqual(status.result.data?.targets[0].differences, {
    missing: ['references'],
    modified: ['SKILL.md'],
    extra: ['extra'],
  });
  assert.equal(
    (await manageSkills('update', targets, 'en', undefined, source)).result.data?.targets[0].state,
    'updated',
  );
  assert.equal(
    (await manageSkills('status', targets, 'en', undefined, source)).result.data?.targets[0].state,
    'current',
  );
  assert.equal(
    (await manageSkills('remove', targets, 'en', undefined, '/missing-source')).exitCode,
    0,
  );
  assert.equal(
    (await manageSkills('remove', targets, 'en')).result.data?.targets[0].state,
    'absent',
  );
});

test('Root and internal links never modify external targets; parent links are supported', async (t) => {
  const root = temporary(t),
    source = join(root, 'source'),
    outside = join(root, 'outside');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'SKILL.md'), 'skill');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'sentinel'), 'untouched');
  const [target] = targetPaths(['codex'], context(root, {}));
  await fs.mkdir(join(root, '.codex'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(outside, join(root, '.codex', 'skills'), linkType);
  await fs.symlink(outside, target.path, linkType);
  const status = await manageSkills('status', [target], 'en', undefined, source);
  assert.equal(status.result.data?.targets[0].state, 'different');
  assert.ok(status.result.data?.targets[0].differences);
  await manageSkills('install', [target], 'en', undefined, source);
  assert.equal((await fs.lstat(target.path)).isDirectory(), true);
  await fs.symlink(outside, join(target.path, 'external'), linkType);
  await manageSkills('remove', [target], 'en');
  assert.equal(await fs.readFile(join(outside, 'sentinel'), 'utf8'), 'untouched');
});

test('Status compares the contents behind a root skill symlink', async (t) => {
  const root = temporary(t),
    source = join(root, 'source'),
    outside = join(root, 'outside');
  await fs.mkdir(source);
  await fs.mkdir(outside);
  await fs.writeFile(join(source, 'SKILL.md'), 'skill');
  await fs.writeFile(join(outside, 'SKILL.md'), 'skill');
  const [target] = targetPaths(['codex'], context(root, {}));
  await fs.mkdir(join(root, '.codex', 'skills'), { recursive: true });
  await fs.symlink(outside, target.path, process.platform === 'win32' ? 'junction' : 'dir');
  const result = await manageSkills('status', [target], 'en', undefined, source);
  assert.equal(result.result.data?.targets[0].state, 'current');
  assert.equal(result.result.data?.targets[0].differences, undefined);
  assert.equal((await fs.lstat(target.path)).isSymbolicLink(), true);
  const update = await manageSkills('update', [target], 'en', undefined, source);
  assert.equal(update.result.data?.targets[0].state, 'unchanged');
  assert.equal((await fs.lstat(target.path)).isSymbolicLink(), true);
});

test('Independent failures, cancellation, source validation and overlap preflight', async (t) => {
  const root = temporary(t),
    source = join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'SKILL.md'), 'skill');
  const targets = targetPaths(['codex', 'claude'], context(root, {}));
  await fs.mkdir(join(root, '.codex', 'skills'), { recursive: true });
  await fs.writeFile(targets[0].path, 'not a skill');
  const result = await manageSkills('install', targets, 'en', undefined, source);
  assert.equal(result.exitCode, 6);
  assert.equal(result.result.data?.targets[0].changed, false);
  assert.equal(result.result.data?.targets[1].state, 'installed');
  const abort = new AbortController();
  abort.abort();
  const cancelled = await manageSkills('remove', targets, 'en', abort.signal);
  assert.equal(cancelled.exitCode, 130);
  assert.ok(cancelled.result.data?.targets.every((item) => item.state === 'not_started'));
  await assert.rejects(preflightSkills(targets, source, join(targets[1].path, 'config.json')), {
    code: 'INVALID_ARGUMENT',
  });
  await fs.symlink(
    targets[1].path,
    join(source, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(manageSkills('install', targets, 'en', undefined, source), {
    code: 'FILE_IO_ERROR',
  });
});

test('Failed removal reports the error and prevents copying an update', async (t) => {
  const root = await fs.realpath(temporary(t));
  const source = join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'SKILL.md'), 'new');
  const [target] = targetPaths(['codex'], context(root));
  const skill = join(target.path, 'SKILL.md');
  await fs.mkdir(target.path, { recursive: true });
  await fs.writeFile(skill, 'old');

  const rm = fs.rm;
  t.mock.method(fs, 'rm', async (...args: Parameters<typeof fs.rm>) => {
    if (args[0] === target.path) throw Object.assign(new Error(), { code: 'EACCES' });
    return rm(...args);
  });

  for (const action of ['update', 'remove'] as const) {
    const result = await manageSkills(action, [target], 'en', undefined, source);
    const item = result.result.data?.targets[0];
    assert.equal(result.exitCode, 5);
    assert.ok(item);
    assert.equal(item.state, 'failed');
    assert.equal(item.changed, 'unknown');
    const problem = item.error as PublicError;
    assert.equal(problem.code, 'FILE_IO_ERROR');
    assert.deepEqual(problem.details, {
      path: target.path,
      operation: 'remove',
      system_code: 'EACCES',
    });
    assert.equal(await fs.readFile(skill, 'utf8'), 'old');
  }
});

test('A failed update reports the partial copy and install can rebuild it', async (t) => {
  const root = await fs.realpath(temporary(t));
  const source = join(root, 'source');
  await fs.mkdir(join(source, 'references'), { recursive: true });
  await fs.writeFile(join(source, 'SKILL.md'), 'new');
  await fs.writeFile(join(source, 'references', 'a.md'), 'reference');
  const [target] = targetPaths(['codex'], context(root));
  const skill = join(target.path, 'SKILL.md');
  const local = join(target.path, 'local.md');
  const reference = join(target.path, 'references', 'a.md');
  await fs.mkdir(target.path, { recursive: true });
  await fs.writeFile(skill, 'old');
  await fs.writeFile(local, 'local edit');

  const writeFile = fs.writeFile;
  const writing = t.mock.method(
    fs,
    'writeFile',
    async (...args: Parameters<typeof fs.writeFile>) => {
      if (args[0] === reference) throw Object.assign(new Error(), { code: 'EIO' });
      return writeFile(...args);
    },
  );
  const result = await manageSkills('update', [target], 'en', undefined, source);
  writing.mock.restore();

  const item = result.result.data?.targets[0];
  assert.equal(result.exitCode, 5);
  assert.ok(item);
  assert.equal(item.state, 'failed');
  assert.equal(item.changed, true);
  const problem = item.error as PublicError;
  assert.equal(problem.code, 'FILE_IO_ERROR');
  assert.deepEqual(problem.details, {
    path: target.path,
    operation: 'write',
    system_code: 'EIO',
  });
  assert.equal(await fs.readFile(skill, 'utf8'), 'new');
  await assert.rejects(fs.stat(local), { code: 'ENOENT' });
  await assert.rejects(fs.stat(reference), { code: 'ENOENT' });

  assert.equal((await manageSkills('install', [target], 'en', undefined, source)).exitCode, 0);
  assert.equal(await fs.readFile(reference, 'utf8'), 'reference');
  const status = await manageSkills('status', [target], 'en', undefined, source);
  assert.equal(status.result.data?.targets[0].state, 'current');
});

test('Cancellation during replacement finishes current target and does not start the next', async (t) => {
  const root = await fs.realpath(temporary(t)),
    source = join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'SKILL.md'), 'new');
  const targets = targetPaths(['codex', 'claude'], context(root, {}));
  await manageSkills('install', targets, 'en', undefined, source);
  for (const target of targets) await fs.writeFile(join(target.path, 'SKILL.md'), 'old');
  const abort = new AbortController(),
    rm = fs.rm;
  t.mock.method(fs, 'rm', async (...args: Parameters<typeof fs.rm>) => {
    await rm(...args);
    if (args[0] === targets[0].path) abort.abort();
  });
  const result = await manageSkills('update', targets, 'en', abort.signal, source);
  assert.equal(result.exitCode, 130);
  assert.deepEqual(
    result.result.data?.targets.map((item) => item.state),
    ['updated', 'not_started'],
  );
  assert.equal(await fs.readFile(join(targets[0].path, 'SKILL.md'), 'utf8'), 'new');
  assert.equal(await fs.readFile(join(targets[1].path, 'SKILL.md'), 'utf8'), 'old');
});

test('Skill CLI requires explicit targets for installation and changes their files', async (t) => {
  const root = temporary(t);
  const config = context(root, { UNISEARCH_LANG: 'en' });
  const run = async (args: string[]) => {
    const channels = capture();
    const exit = await createCli('test', { config, channels }).run(args);
    return { exit, channels };
  };
  const missing = await run(['skills', 'install']);
  assert.equal(missing.exit, 2);
  const [target, absent] = targetPaths(['codex', 'claude'], config);
  const installed = await run(['skills', 'install', '--targets', 'codex']);
  assert.equal(installed.exit, 0);
  assert.ok((await fs.stat(join(target.path, 'SKILL.md'))).isFile());
  assert.ok(installed.channels.out.replace(/\r?\n\s*/g, '').includes(target.path));
  const status = await run(['skills', 'status', '--targets', 'codex,claude']);
  assert.equal(status.exit, 0);
  const [codex, claude] = stripVTControlCharacters(status.channels.out).trimEnd().split('\n');
  assert.match(codex, /^\[✓ [^\]]+\] +Codex: /);
  assert.match(claude, /^\[– [^\]]+\] +Claude Code: /);
  assert.ok(codex.endsWith(target.path));
  assert.ok(claude.endsWith(absent.path));
  assert.equal(codex.indexOf('Codex:'), claude.indexOf('Claude Code:'));
  assert.equal((await run(['skills', 'remove', '--targets', 'codex'])).exit, 0);
  await assert.rejects(fs.stat(target.path), { code: 'ENOENT' });
});

test('Unexpected read failures stop subsequent Skill targets', async (t) => {
  const root = await fs.realpath(temporary(t)),
    source = join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(join(source, 'SKILL.md'), 'skill');
  const targets = targetPaths(['codex', 'claude'], context(root));
  const lstat = fs.lstat;
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    if (args[0] === targets[0].path) throw new TypeError('fixture programming failure');
    return lstat(...args);
  });
  const result = await manageSkills('install', targets, 'en', undefined, source);
  assert.equal(result.exitCode, 5);
  assert.equal(result.result.error?.code, 'INTERNAL_ERROR');
  assert.equal(result.result.data?.targets[1].state, 'not_started');
});

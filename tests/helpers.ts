import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { parser } from '@lezer/markdown';
import type { Channels } from '../src/output/index.js';
import type { ConfigContext } from '../src/config/path.js';

export function interruptedResponse(status: number, retryAfter: string): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.error(Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }));
    },
  });
  return new Response(body, { status, headers: { 'Retry-After': retryAfter } });
}

export function markdownNodes(source: string, ...types: string[]): string[] {
  const matches: string[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (types.includes(node.name)) matches.push(source.slice(node.from, node.to));
    },
  });
  return matches;
}

function removeDirectory(path: string): void {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) removeDirectory(child);
    else unlinkSync(child);
  }
  rmdirSync(path);
}

export function temporary(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'unisearch-test-'));
  t.after(() => removeDirectory(path));
  return path;
}

export function context(path: string, env: NodeJS.ProcessEnv = {}): ConfigContext {
  return { cwd: path, env, home: () => path, platform: process.platform };
}

export function capture(): Channels & { out: string; err: string } {
  return {
    out: '',
    err: '',
    async stdout(value) {
      this.out += value;
    },
    async stderr(value) {
      this.err += value;
    },
  };
}

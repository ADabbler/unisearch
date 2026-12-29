import { isUtf8 } from 'node:buffer';
import { buffer } from 'node:stream/consumers';
import type { Command } from 'commander';
import { AppError, fileError } from '../errors.js';

async function readStdin(): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await buffer(process.stdin);
  } catch (error) {
    throw fileError(error, 'stdin', 'read');
  }
  if (!isUtf8(bytes)) throw new AppError('INVALID_ARGUMENT', 'stdinEncoding');
  const input = bytes.toString('utf8').trim();
  if (!input) throw new AppError('INVALID_ARGUMENT', 'stdinEmpty');
  return input;
}

export async function resolveStdin(command: Command): Promise<void> {
  for (const [index, argument] of command.registeredArguments.entries()) {
    const name = argument.name();
    if (name !== 'QUERY' && name !== 'URL') continue;
    const value: string | string[] | undefined = command.processedArgs[index];
    if (Array.isArray(value)) {
      const position = value.indexOf('-');
      if (position === -1) continue;
      if (value.lastIndexOf('-') !== position)
        throw new AppError('INVALID_ARGUMENT', 'stdinRepeated');
      const urls = (await readStdin())
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      command.processedArgs[index] = [
        ...value.slice(0, position),
        ...urls,
        ...value.slice(position + 1),
      ];
    } else if (value === '-') {
      const input = await readStdin();
      if (name === 'URL' && /[\r\n]/.test(input))
        throw new AppError('INVALID_ARGUMENT', 'stdinSingleUrl');
      command.processedArgs[index] = input;
    }
  }
}

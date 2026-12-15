import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dataDir } from '../../../src/server/config/paths.js';

const original = process.env.HERMES_SENDER_DATA_DIR;
afterEach(() => {
  if (original === undefined) delete process.env.HERMES_SENDER_DATA_DIR;
  else process.env.HERMES_SENDER_DATA_DIR = original;
});

describe('dataDir', () => {
  it('honours HERMES_SENDER_DATA_DIR', () => {
    process.env.HERMES_SENDER_DATA_DIR = '/some/where';
    expect(dataDir()).toBe(resolve('/some/where'));
  });
  it('defaults to a hermes-sender folder', () => {
    delete process.env.HERMES_SENDER_DATA_DIR;
    expect(dataDir()).toMatch(/hermes-sender$/);
  });
});

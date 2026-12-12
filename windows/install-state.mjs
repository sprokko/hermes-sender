import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const root = process.argv[2];
const version = process.argv[3];
if (!root || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid installer arguments');

const statePath = join(root, 'current.json');
let previous = null;
let rejected = [];
if (existsSync(statePath)) {
  const old = JSON.parse(readFileSync(statePath, 'utf8'));
  previous = old.current === version ? old.previous ?? null : old.current ?? null;
  rejected = Array.isArray(old.rejected) ? old.rejected.filter((entry) => entry !== version) : [];
}
const temporary = `${statePath}.${process.pid}.tmp`;
writeFileSync(temporary, JSON.stringify({ current: version, previous, rejected }));
renameSync(temporary, statePath);

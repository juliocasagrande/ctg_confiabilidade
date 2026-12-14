import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function readPiPointsSeed(): string[][] {
  const filename = resolve(__dirname, '../../../shared/pi_points_seed.json');
  return JSON.parse(readFileSync(filename, 'utf8')).points;
}

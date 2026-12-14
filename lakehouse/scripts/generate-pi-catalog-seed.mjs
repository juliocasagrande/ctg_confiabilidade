import { readFileSync, writeFileSync } from 'node:fs';

const { bootstrap } = JSON.parse(readFileSync(
  new URL('../shared/pi_points_seed.json', import.meta.url), 'utf8'
));
const batches = ['-- Gerado por lakehouse/scripts/generate-pi-catalog-seed.mjs', 'BEGIN;'];

for (const [index, { label, insert, conflict, rows }] of bootstrap.entries()) {
  batches.push(`\n-- ${index + 1}. ${label}`);
  for (let offset = 0; offset < rows.length; offset += 100) {
    const values = rows.slice(offset, offset + 100).map((row) => `(${row.join(', ')})`);
    batches.push(`${insert}\n${values.join(',\n')}\n${conflict};`);
  }
}

batches.push('\nCOMMIT;', '');
const sql = batches.join('\n');
if (process.argv.includes('--stdout')) {
  process.stdout.write(sql);
} else {
  writeFileSync(new URL('../database/03-pi-catalog-seed.sql', import.meta.url), sql, 'utf8');
}

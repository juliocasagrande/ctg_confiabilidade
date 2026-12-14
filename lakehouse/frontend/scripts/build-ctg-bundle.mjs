import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..', '..');
const TARGET_DIR = path.join(REPO_ROOT, 'public', 'lakehouse');

console.log('Compilando Lakehouse Frontend para integração em ctg_confiabilidade...');

execSync('npx tsc --noEmit && npx vite build', {
  cwd: FRONTEND_DIR,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_BASE_PATH: '/lakehouse/',
    VITE_API_URL: '/lakehouse-api',
    VITE_HOST_MODE: 'ctg',
  },
});

const DIST_DIR = path.join(FRONTEND_DIR, 'dist');
const indexFile = path.join(DIST_DIR, 'index.html');
const indexHtml = fs.readFileSync(indexFile, 'utf8').replace(/\r\n/g, '\n');
fs.writeFileSync(indexFile, indexHtml, 'utf8');

fs.rmSync(TARGET_DIR, { recursive: true, force: true });
fs.mkdirSync(TARGET_DIR, { recursive: true });
fs.cpSync(DIST_DIR, TARGET_DIR, { recursive: true });

console.log(`Bundle pronto para migração em: ${TARGET_DIR}`);

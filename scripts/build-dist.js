const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const target = path.join(root, 'dist');
const entries = [
  'server.js',
  'package.json',
  'package-lock.json',
  '.env.example',
  '.env.production.example',
  'Dockerfile',
  'docker-compose.yml',
  '.dockerignore',
  'backend',
  'public',
  'docs',
  'scripts',
  'node_modules'
];

for (const entry of entries) {
  if (!fs.existsSync(path.join(root, entry))) {
    throw new Error(`Arquivo ou pasta ausente: ${entry}. Instale as dependências antes de gerar o pacote.`);
  }
}
// Não sobrescrever uma distribuição que possa conter configuração do servidor.
if (fs.existsSync(target)) throw new Error('A pasta dist já existe. Renomeie-a antes de gerar outro pacote.');
fs.mkdirSync(target);
for (const entry of entries) {
  fs.cpSync(path.join(root, entry), path.join(target, entry), { recursive: true });
}
// O coletor AF SDK roda como serviço separado. Não distribuir venv, bancos ou históricos locais.
const piSource = path.join(root, 'Ajustes', 'pi_ug_realtime');
if (fs.existsSync(piSource)) {
  const piTarget = path.join(target, 'Ajustes', 'pi_ug_realtime');
  fs.mkdirSync(piTarget, { recursive: true });
  for (const file of ['monitor.py', 'dashboard.py', 'inventory.csv', 'requirements.txt']) {
    fs.copyFileSync(path.join(piSource, file), path.join(piTarget, file));
  }
}
if (fs.existsSync(path.join(root, 'data'))) {
  fs.cpSync(path.join(root, 'data'), path.join(target, 'data'), { recursive: true });
}
fs.copyFileSync(path.join(root, 'docs', 'DEPLOY.md'), path.join(target, 'LEIA-ME-DEPLOY.md'));
console.log('dist criada com aplicação, dependências e guia LEIA-ME-DEPLOY.md. Configure o .env no servidor.');

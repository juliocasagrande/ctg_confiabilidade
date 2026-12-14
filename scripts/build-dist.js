const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const target = path.join(root, 'dist');
const entries = [
  'server.js',
  'package.json',
  'package-lock.json',
  '.env.example',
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
const piDirectory = path.join('services', 'pi-ug-realtime');
const piTarget = path.join(target, piDirectory);
fs.mkdirSync(piTarget, { recursive: true });
for (const file of ['monitor.py', 'dashboard.py', 'inventory.csv', 'requirements.txt', 'web']) {
  fs.cpSync(path.join(root, piDirectory, file), path.join(piTarget, file), { recursive: true });
}
if (fs.existsSync(path.join(root, 'data'))) {
  fs.cpSync(path.join(root, 'data'), path.join(target, 'data'), { recursive: true });
}
fs.copyFileSync(path.join(root, 'docs', 'DEPLOY.md'), path.join(target, 'LEIA-ME-DEPLOY.md'));
console.log('dist criada com aplicação, dependências e guia LEIA-ME-DEPLOY.md. Configure o .env no servidor.');

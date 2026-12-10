const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parse } = require('dotenv');

const root = path.resolve(__dirname, '..');
const backend = path.join(root, 'backend');
const ingestion = path.join(root, 'ingestion');
const apiEntry = path.join(backend, 'dist', 'server.js');
const python = path.join(ingestion, '.venv', 'Scripts', 'python.exe');
const collectorEntry = path.join(ingestion, 'src', 'generator.py');
const lakehouseConfig = parse(readFileSync(path.join(root, '.env')));
const engine = process.env.LAKEHOUSE_DATABASE_ENGINE ?? lakehouseConfig.LAKEHOUSE_DATABASE_ENGINE;
let collectorEnvironment = process.env;
if (engine?.trim().toLowerCase() === 'sqlserver') {
  const appConfig = parse(readFileSync(path.join(root, '..', '.env')));
  const sqlConfig = Object.fromEntries(Object.entries(appConfig).filter(([key]) => key.startsWith('SQL_')));
  collectorEnvironment = { ...sqlConfig, ...process.env };
}

for (const file of [apiEntry, python, collectorEntry]) {
  if (!existsSync(file)) {
    throw new Error(`Arquivo necessário para iniciar o Lakehouse: ${file}`);
  }
}

const workers = [
  { name: 'API', command: process.execPath, args: [apiEntry], cwd: backend },
  {
    name: 'Coletor PI', command: python, args: ['-u', collectorEntry],
    cwd: path.dirname(collectorEntry), env: collectorEnvironment
  }
];
let stopping = false;
let stopTimeout;

function start(worker) {
  const child = spawn(worker.command, worker.args, {
    cwd: worker.cwd,
    env: worker.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  worker.child = child;
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  child.once('spawn', () => console.log(`[Lakehouse] ${worker.name} iniciado (PID ${child.pid})`));
  child.once('error', (error) => console.error(`[Lakehouse] ${worker.name}: ${error.message}`));
  child.once('close', (code, signal) => {
    worker.child = undefined;
    if (stopping) {
      if (workers.every(entry => !entry.child)) clearTimeout(stopTimeout);
      return;
    }
    console.error(`[Lakehouse] ${worker.name} encerrou (${signal ?? code}). Reiniciando em 5 s.`);
    worker.retry = setTimeout(() => start(worker), 5000);
  });
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  for (const worker of workers) {
    clearTimeout(worker.retry);
    // With NSSM, Ctrl+C reaches the shared console, including both workers.
    if (process.platform !== 'win32' || signal !== 'SIGINT') worker.child?.kill(signal);
  }
  if (workers.some(worker => worker.child)) {
    stopTimeout = setTimeout(() => {
      for (const worker of workers) worker.child?.kill('SIGKILL');
    }, 15000);
  }
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
workers.forEach(start);

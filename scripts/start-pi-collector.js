'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolvePiRealtimeDirectory } = require('../backend/services/piRealtimePaths');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });

const base = resolvePiRealtimeDirectory(path.resolve(__dirname, '..'));
const python = process.env.PI_REALTIME_PYTHON || 'python';
const collectorScript = path.resolve(__dirname, '../backend/scripts/piCollector.py');
const extraArgs = process.argv.slice(2);

let shuttingDown = false;
let currentChild = null;
let restartTimer = null;

function launchCollector() {
  if (shuttingDown) return;
  const child = spawn(python, ['-u', collectorScript, '--base', base, ...extraArgs], {
    cwd: base,
    windowsHide: true,
    stdio: 'inherit'
  });
  currentChild = child;
  child.on('error', (error) => {
    console.error('Não foi possível iniciar o coletor PI:', error.code || error.message);
    if (!shuttingDown) {
      restartTimer = setTimeout(launchCollector, 10000);
    }
  });
  child.on('exit', (code) => {
    if (currentChild === child) currentChild = null;
    if (shuttingDown) {
      process.exitCode = code || 0;
      return;
    }
    console.warn(`Coletor PI encerrado (código ${code ?? 'n/d'}); reiniciando em 10 s...`);
    restartTimer = setTimeout(launchCollector, 10000);
  });
}

function shutdown(signal) {
  shuttingDown = true;
  clearTimeout(restartTimer);
  if (currentChild) currentChild.kill(signal);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

launchCollector();

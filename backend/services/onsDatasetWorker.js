'use strict';

const { readFile, writeFile } = require('node:fs/promises');
const { parentPort, workerData } = require('node:worker_threads');
const { computeOnsDatasetFromParquets, readStochasticOnsHours } = require('./onsSyncService');

async function load({ action, dataDir, snapPath, tmp }) {
  switch (action) {
    case 'read':
      return JSON.parse(await readFile(snapPath, 'utf8'));
    case 'stochastic':
      return readStochasticOnsHours(dataDir);
    case 'prepare': {
      const dataset = await computeOnsDatasetFromParquets(dataDir);
      await writeFile(tmp, JSON.stringify(dataset), 'utf8');
      return dataset;
    }
    default:
      throw new Error('Ação inválida para o worker ONS.');
  }
}

load(workerData).then(
  (value) => parentPort.postMessage({ value }),
  ({ message, code }) => parentPort.postMessage({ error: { message, code } })
);

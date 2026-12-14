'use strict';

const fs = require('node:fs');
const path = require('node:path');

function resolvePiRealtimeDirectory(root) {
  if (process.env.PI_REALTIME_DIR) return path.resolve(process.env.PI_REALTIME_DIR);

  const current = path.join(root, 'services', 'pi-ug-realtime');
  const previous = path.join(root, 'Ajustes', 'pi_ug_realtime');
  // Keep using the existing history until the collector is moved offline.
  if (fs.existsSync(path.join(previous, 'events.sqlite')) || !fs.existsSync(current)) {
    return previous;
  }
  return current;
}

module.exports = { resolvePiRealtimeDirectory };

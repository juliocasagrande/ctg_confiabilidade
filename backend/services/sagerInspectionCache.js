'use strict';

const { randomUUID } = require('node:crypto');
const { serialize, deserialize } = require('node:v8');

const TTL_MS = 10 * 60 * 1000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 8;
const inspections = new Map();
let retainedBytes = 0;

function removeInspection(id) {
  const entry = inspections.get(id);
  if (!entry) return;
  inspections.delete(id);
  clearTimeout(entry.timer);
  retainedBytes -= entry.bytes.length;
}

function storeInspection(scope, parsed) {
  if (process.env.ENG_SAGER_INSPECTION_CACHE === 'false') return null;
  const bytes = serialize(parsed);
  if (bytes.length > MAX_BYTES / 2) return null;

  while (inspections.size >= MAX_ENTRIES || retainedBytes + bytes.length > MAX_BYTES) {
    removeInspection(inspections.keys().next().value);
  }
  const id = randomUUID();
  const expiresAt = Date.now() + TTL_MS;
  const timer = setTimeout(() => removeInspection(id), TTL_MS);
  timer.unref();
  inspections.set(id, { scope, bytes, expiresAt, timer });
  retainedBytes += bytes.length;
  return id;
}

function getInspection(id, scope) {
  if (typeof id !== 'string' || id.length !== 36) return null;
  const entry = inspections.get(id);
  if (!entry || entry.scope !== scope) return null;
  if (entry.expiresAt <= Date.now()) {
    removeInspection(id);
    return null;
  }
  return deserialize(entry.bytes);
}

module.exports = { storeInspection, getInspection };

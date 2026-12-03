'use strict';
const { isIP } = require('node:net');
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** O cabeçalho só é confiável quando o IIS local o sobrescreve explicitamente. */
function clientAddress(request, trustIis = process.env.ENG_TRUST_IIS_PROXY === 'true') {
  const remote = String(request.socket?.remoteAddress || 'unknown');
  const forwarded = String(request.headers?.['x-eng-client-ip'] || '').trim();
  return trustIis && LOOPBACK.has(remote) && isIP(forwarded) ? forwarded : remote;
}

function createRateLimiter({ maxBuckets = 10000, now = Date.now } = {}) {
  const buckets = new Map();
  return (request, rule) => {
    if (!rule) return true;
    const subject = request.auth?.id ? `user:${request.auth.id}` : `ip:${clientAddress(request)}`;
    const key = `${rule.pattern.source}:${subject}`;
    const time = now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= time) {
      if (buckets.size >= maxBuckets) {
        for (const [name, value] of buckets) if (value.resetAt <= time) buckets.delete(name);
        if (!buckets.has(key) && buckets.size >= maxBuckets) return false;
      }
      bucket = { count: 0, resetAt: time + rule.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    return bucket.count <= rule.limit;
  };
}
module.exports = { clientAddress, createRateLimiter };

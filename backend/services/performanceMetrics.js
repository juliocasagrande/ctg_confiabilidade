'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { tracingChannel } = require('node:diagnostics_channel');
const { createHistogram, monitorEventLoopDelay, performance } = require('node:perf_hooks');

const enabled = process.env.ENG_PERF_METRICS === 'true';
const context = new AsyncLocalStorage();
const latency = new Map();
const cacheEvents = new Map();
const traffic = new Map();
const API_ROUTE = /^\/api\/(auth\/(?:session|photo)|executive|dashboard|uhes|forecast(?:\/(?:chart-data|sager\/(?:inspect|preview)))?|planning(?:\/(?:cascade|horimetro))?|fid-simulator|availability|failure-analysis|failure-bank|forced-outages|maintenance-indicators|ug-realtime|settings|lakehouse)(?:\/|$)/;
const DEFAULT_INTERVAL_MS = 60000;
let monitorTimer;

function record(timing, elapsedMs) {
  let histogram = latency.get(timing);
  if (!histogram) {
    histogram = createHistogram();
    latency.set(timing, histogram);
  }
  histogram.record(Math.max(1, Math.round(elapsedMs * 1000)));
}

function summarize(histogram, scale) {
  const percentile = (p) => Math.round(histogram.percentile(p) * 100 / scale) / 100;
  return { count: histogram.count, p50Ms: percentile(50), p95Ms: percentile(95), p99Ms: percentile(99) };
}

function watchRequest(request, response, handle) {
  if (!enabled) return handle();
  const pathname = String(request.url).split('?')[0];
  const name = pathname.match(API_ROUTE)?.[1] || (pathname.startsWith('/api/') ? 'other_api' : 'page_or_asset');
  const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) ? request.method : 'OTHER';
  const route = method + ' ' + name;
  const started = performance.now();
  const finish = (aborted) => {
    response.removeListener('finish', done);
    response.removeListener('close', closed);
    record(route + ' http', performance.now() - started);
    const counters = traffic.get(route) || { responses: 0, errors: 0, aborted: 0, bodyBytes: 0 };
    counters.responses++;
    if (aborted) counters.aborted++;
    else if (response.statusCode >= 400) counters.errors++;
    if (!aborted && method !== 'HEAD') counters.bodyBytes += Number(response.getHeader('Content-Length')) || 0;
    traffic.set(route, counters);
  };
  const done = () => finish(false);
  const closed = () => finish(true);
  response.once('finish', done);
  response.once('close', closed);
  return context.run(route, handle);
}

function measureStage(stage, operation) {
  const route = context.getStore();
  if (!route) return operation();
  const started = performance.now();
  return Promise.resolve().then(operation).finally(() => record(route + ' ' + stage, performance.now() - started));
}

function recordCache(name, event) {
  if (!enabled || !name) return;
  const counts = cacheEvents.get(name) || {};
  counts[event] = (counts[event] || 0) + 1;
  cacheEvents.set(name, counts);
}

function subscribeSql(name, stage) {
  if (typeof tracingChannel !== 'function') return;
  const starts = new WeakMap();
  tracingChannel(name).subscribe({
    start(details) {
      const statement = details.command;
      let timing = stage;
      if (stage === 'sql_query' && typeof statement === 'string') {
        if (statement.includes('FROM dbo.ENG_SESSOES_REVOGADAS r')) timing = 'session_sql';
        if (statement.includes('FROM dbo.ENG_ACESSO_PERMISSOES_GRUPO WHERE employeeId=@user')) timing = 'rbac_sql';
      }
      starts.set(details, { route: context.getStore() || 'background', timing, at: performance.now() });
    },
    asyncStart(details) {
      const start = starts.get(details);
      if (!start) return;
      starts.delete(details);
      record(start.route + ' ' + start.timing, performance.now() - start.at);
    }
  });
}

function startPerformanceMetrics() {
  if (!enabled || monitorTimer) return;
  subscribeSql('mssql:pool:acquire', 'pool_wait');
  subscribeSql('mssql:query', 'sql_query');
  subscribeSql('mssql:batch', 'sql_batch');
  subscribeSql('mssql:execute', 'sql_execute');
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const configured = Number(process.env.ENG_PERF_INTERVAL_MS);
  const interval = Number.isFinite(configured) ? Math.max(10000, Math.min(600000, configured)) : DEFAULT_INTERVAL_MS;
  monitorTimer = setInterval(() => {
    console.log(JSON.stringify({
      event: 'engineering_performance',
      intervalMs: interval,
      latency: Object.fromEntries([...latency].map(([name, histogram]) => [name, summarize(histogram, 1000)])),
      traffic: Object.fromEntries(traffic),
      caches: Object.fromEntries(cacheEvents),
      eventLoop: summarize(delay, 1000000)
    }));
    latency.clear();
    cacheEvents.clear();
    traffic.clear();
    delay.reset();
  }, interval);
  monitorTimer.unref();
}

module.exports = { watchRequest, measureStage, recordCache, startPerformanceMetrics };

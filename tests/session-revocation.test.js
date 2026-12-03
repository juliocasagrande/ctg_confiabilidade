'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const key = new TextEncoder().encode('synthetic-key-0123456789-abcdef-987654321');
const user = { employeeId: 123, name: 'Synthetic', email: 'synthetic@invalid.test', isAdmin: false, ssoEnabled: true, blocked: false, employeeActive: true };

async function harness(state = {}) {
  const joseLib = await import('jose');
  const revoked = state.revoked || new Map();
  const filename = path.resolve(__dirname, '../backend/services/authService.js');
  const context = {
    module: { exports: {} }, TextEncoder, joseLib,
    require(name) {
      if (name === 'node:crypto') return require(name);
      if (name === '../config/auth') return { getAuthConfig: () => ({ sessionSecretKey: key, sessionDurationHours: 1 }) };
      if (name === '../repositories/authRepository') return {
        findCurrentSessionUser: async (_employeeId, jti) => revoked.has(jti) ? null : { ...user, ...state.user },
        revokeStoredSession: async (jti, expiresAt) => {
          if (state.writeFailure) throw new Error('synthetic storage failure');
          revoked.set(jti, expiresAt.getTime());
        }
      };
      throw new Error('Unexpected dependency ' + name);
    }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\ngetJose = async () => joseLib;', context, { filename });
  return { ...context.module.exports, revoked, joseLib };
}

test('logout survives process recreation and applies to another running instance', async () => {
  const revoked = new Map();
  const first = await harness({ revoked });
  const second = await harness({ revoked });
  const token = await first.createSessionToken({ id: '123', name: 'Synthetic', email: user.email });
  assert.equal((await first.verifySessionToken(token)).id, '123');
  assert.equal((await second.verifySessionToken(token)).id, '123');
  await first.revokeSessionToken(token);
  assert.equal(await first.verifySessionToken(token), null);
  assert.equal(await second.verifySessionToken(token), null);
  assert.equal(await (await harness({ revoked })).verifySessionToken(token), null);
  await first.revokeSessionToken(token);
  assert.equal(revoked.size, 1);
  const fresh = await second.createSessionToken({ id: '123', name: 'Synthetic', email: user.email });
  assert.equal((await second.verifySessionToken(fresh)).id, '123');
});

test('logout storage errors are reported; invalid tokens never enter storage', async () => {
  const app = await harness({ writeFailure: true });
  const token = await app.createSessionToken({ id: '123' });
  await assert.rejects(app.revokeSessionToken(token), { statusCode: 503 });
  await app.revokeSessionToken(token + 'tampered');
  assert.equal(app.revoked.size, 0);
  const expired = await new app.joseLib.SignJWT({}).setProtectedHeader({ alg: 'HS256' })
    .setSubject('123').setIssuer('ctg-dashboard').setAudience('ctg-dashboard-session')
    .setJti('00000000-0000-4000-8000-000000000001').setExpirationTime(1).sign(key);
  assert.equal(await app.verifySessionToken(expired), null);
  await app.revokeSessionToken(expired);
});

test('user blocking and token JTI validation remain enforced', async () => {
  const app = await harness({ user: { blocked: true } });
  const token = await app.createSessionToken({ id: '123' });
  assert.equal(await app.verifySessionToken(token), null);
  const normal = await harness();
  for (const jti of [undefined, 'not-a-session-id']) {
    let builder = new normal.joseLib.SignJWT({}).setProtectedHeader({ alg: 'HS256' })
      .setSubject('123').setIssuer('ctg-dashboard').setAudience('ctg-dashboard-session').setExpirationTime('1h');
    if (jti) builder = builder.setJti(jti);
    assert.equal(await normal.verifySessionToken(await builder.sign(key)), null);
  }
});

test('session revocation is checked in the existing parameterized user query', async () => {
  const filename = path.resolve(__dirname, '../backend/repositories/authRepository.js');
  const calls = [];
  const sql = { BigInt: 'BigInt', UniqueIdentifier: 'UUID', DateTime2: 'DateTime2' };
  const pool = { request() { const call = { inputs: {}, query: '' }; calls.push(call); return {
    input(name, _type, value) { call.inputs[name] = value; return this; },
    async query(query) { call.query = query; return { recordset: [] }; }
  }; }};
  const context = { module: { exports: {} }, require: () => ({ getPool: async () => pool, sql }) };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context);
  const jti = '00000000-0000-4000-8000-000000000001';
  await context.module.exports.findCurrentSessionUser('123', jti);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].inputs.sessionId, jti);
  assert.match(calls[0].query, /NOT EXISTS[\s\S]*ENG_SESSOES_REVOGADAS/);
  assert.ok(!calls[0].query.includes(jti));
  await context.module.exports.revokeStoredSession(jti, new Date());
  assert.match(calls[1].query, /UPDLOCK, HOLDLOCK/);
});

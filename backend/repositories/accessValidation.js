const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function bigintId(value, field) {
  const key = String(value ?? '');
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(key) || BigInt(key) > 9223372036854775807n) {
    throw fail(`Identificador inválido (${field}).`);
  }
  return key;
}

function intId(value, field) {
  const id = Number(bigintId(value, field));
  if (id > 2147483647) throw fail(`Identificador inválido (${field}).`);
  return id;
}

module.exports = { fail, bigintId, intId };

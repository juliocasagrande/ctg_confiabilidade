'use strict';

/** Cancela só a consulta exclusiva da requisição HTTP. Leituras compartilhadas mantêm seus consumidores. */
async function queryRead(request, statement, signal) {
  if (!signal) return request.query(statement);
  signal.throwIfAborted();
  const cancel = () => request.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await request.query(statement);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}


module.exports = { queryRead };

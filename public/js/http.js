/** Recupera consultas interrompidas por falhas transitórias de conexão. */
export async function fetchWithRetry(endpoint, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const delays = method === 'GET' || method === 'HEAD' ? [400, 1000] : [];

  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(endpoint, options);
    } catch (cause) {
      if (options.signal?.aborted || cause.name === 'AbortError') throw cause;
      if (!(cause instanceof TypeError)) throw cause;
      console.warn(`Falha de conexão: ${method} ${endpoint} (tentativa ${attempt + 1}).`, cause);
      if (attempt >= delays.length) {
        throw new Error(`Não foi possível conectar ao servidor em ${endpoint}. Tente novamente.`, { cause });
      }
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

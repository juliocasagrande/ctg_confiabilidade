const DEFAULT_JSON_BODY_BYTES = 512 * 1024;
const MAX_JSON_BODY_BYTES = 14 * 1024 * 1024;

/** Lê um corpo JSON com limite configurável por rota (padrão 512 KB; 14 MB para fotos/Excel/cenários). */
async function readJsonBody(request, maxBytes = DEFAULT_JSON_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const limitLabel = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`;
      const error = new Error(`O conteúdo enviado ultrapassa o limite de ${limitLabel}.`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Objeto JSON obrigatório.');
    return body;
  } catch {
    const error = new Error('O corpo da requisição deve conter um JSON válido.');
    error.statusCode = 400;
    throw error;
  }
}

async function withResponseSignal(response, load) {
  if (typeof response.once !== 'function') return load();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (response.destroyed) return;
  response.once?.('close', abort);
  try {
    const result = await load(controller.signal);
    if (!controller.signal.aborted) return result;
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    response.removeListener?.('close', abort);
  }
}
module.exports = { readJsonBody, withResponseSignal, MAX_JSON_BODY_BYTES };

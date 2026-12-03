'use strict';
const zlib = require('node:zlib');
let active = 0;
const MAX_ACTIVE_COMPRESSIONS = 4;

/** Respeita q=0 e prefere Brotli quando as prioridades são iguais. */
function negotiateEncoding(request) {
  const accepted = new Map(String(request?.headers?.['accept-encoding'] || '').toLowerCase()
    .split(',').map(part => {
      const [name, ...parameters] = part.trim().split(';');
      const quality = parameters.map(value => value.trim()).find(value => value.startsWith('q='));
      const q = quality === undefined ? 1 : Number(quality.slice(2));
      return [name, Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0];
    }));
  const quality = name => accepted.get(name) ?? accepted.get('*') ?? 0;
  const br = quality('br');
  const gzip = quality('gzip');
  if (br > 0 && br >= gzip) return 'br';
  return gzip > 0 ? 'gzip' : null;
}

/** Sem fila ilimitada: sob carga, o chamador envia o conteúdo original. */
function compressBuffer(buffer, encoding, isStatic = false) {
  if (!['br', 'gzip'].includes(encoding) || active >= MAX_ACTIVE_COMPRESSIONS) return Promise.resolve(null);
  active += 1;
  return new Promise(resolve => {
    const done = (error, compressed) => {
      active -= 1;
      resolve(error || compressed.length >= buffer.length ? null : compressed);
    };
    try {
      if (encoding === 'br') {
        zlib.brotliCompress(buffer, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: isStatic ? 5 : 4 }
        }, done);
      } else {
        zlib.gzip(buffer, { level: isStatic ? 6 : 5 }, done);
      }
    } catch {
      active -= 1;
      resolve(null);
    }
  });
}

module.exports = { negotiateEncoding, compressBuffer };

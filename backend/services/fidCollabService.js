/**
 * Serviço de colaboração em tempo real para cenários do Simulador FID.
 * - Mantém salas em memória por scenarioId com sincronização via SSE e fallback por polling.
 * - Aplica patches granulares (parâmetros, células manuais e eventos) com controle de revisão.
 * - Propaga salvamentos, alterações de permissão e revogações imediatas de acesso.
 */

const { randomUUID } = require('node:crypto');
const { LIMITS } = require('./workbookSafety');

const MAX_CLIENTS_PER_ROOM = 50;
const HEARTBEAT_MS = 20_000;
const POLL_PRESENCE_TTL_MS = 30_000;
const EMPTY_ROOM_TTL_MS = 8_000;
const MANUAL_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])\|\d{1,4}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_FIELDS = ['HDP', 'HDF', 'HEDP', 'HEDF', 'HRD', 'HDCE'];
const ALLOWED_IMPACT_FIELDS = new Set(['HDP', 'HDF', 'HEDP', 'HEDF']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const rooms = new Map();
const pendingRoomLoads = new Map();
const savingScenarios = new Set();

function cloneJson(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function actorSummary(user) {
  if (!user) return null;
  const id = Number(user.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return {
    id,
    name: String(user.name || user.email || `Usuário #${id}`).trim(),
    email: String(user.email || '').trim()
  };
}

function normalizeManualSlot(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Valor de célula manual inválido.'), { statusCode: 400 });
  }
  const slot = {};
  for (const field of ALLOWED_FIELDS) {
    if (raw[field] === undefined) continue;
    const num = Number(raw[field]);
    if (!Number.isFinite(num) || num < 0 || num > 744) {
      throw Object.assign(new Error(`Valor inválido para ${field} na célula manual.`), { statusCode: 400 });
    }
    slot[field] = Number(num.toFixed(6));
  }
  return slot;
}

function normalizeCollabEvent(raw, fallbackCodCeg = null, fallbackUid = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Evento simulado inválido.'), { statusCode: 400 });
  }
  const uid = String(raw._uid || fallbackUid || '').trim();
  if (!uid || uid.length > 120) {
    throw Object.assign(new Error('Identificador de evento (_uid) inválido.'), { statusCode: 400 });
  }
  const inicio = String(raw.data_inicio || raw.inicio || '').slice(0, 10);
  const fim = String(raw.data_fim || raw.termino || inicio).slice(0, 10);
  if (!ISO_DATE_RE.test(inicio) || !ISO_DATE_RE.test(fim) || fim < inicio) {
    throw Object.assign(new Error('Datas inválidas no evento simulado.'), { statusCode: 400 });
  }
  const campoRaw = String(raw.campo_impacto || raw.tipo || 'HDP').trim().toUpperCase();
  const campoImpacto = ALLOWED_IMPACT_FIELDS.has(campoRaw) ? campoRaw : 'HDP';
  const horasRaw = raw.horas_brutas ?? raw.horas;
  let horasBrutas;
  if (horasRaw !== undefined && horasRaw !== null && horasRaw !== '') {
    const n = Number(horasRaw);
    if (!Number.isFinite(n) || n < 0 || n > 90000) {
      throw Object.assign(new Error('Horas brutas inválidas no evento simulado.'), { statusCode: 400 });
    }
    horasBrutas = n;
  }
  const expHoras = Math.max(0, Number(raw.expurgo_horas) || 0);
  if (!Number.isFinite(expHoras) || expHoras > 999999) {
    throw Object.assign(new Error('Horas de expurgo inválidas no evento simulado.'), { statusCode: 400 });
  }
  const ugStr = raw.ug != null ? String(raw.ug).trim().toUpperCase() : 'ALL';
  const ugNorm = ugStr === 'ALL' ? 'ALL' : String(Number(ugStr));
  if (ugNorm !== 'ALL' && (!Number.isInteger(Number(ugNorm)) || Number(ugNorm) <= 0 || Number(ugNorm) > 9999)) {
    throw Object.assign(new Error('UG inválida no evento simulado.'), { statusCode: 400 });
  }

  return {
    _uid: uid,
    cod_ceg: raw.cod_ceg || fallbackCodCeg || null,
    ug: ugNorm,
    ...(Array.isArray(raw.ugs) ? { ugs: cloneJson(raw.ugs) } : {}),
    tipo_id: raw.tipo_id ?? null,
    tipo_codigo: String(raw.tipo_codigo || campoImpacto).trim().toUpperCase().slice(0, 30),
    campo_impacto: campoImpacto,
    data_inicio: inicio,
    data_fim: fim,
    classificacao: String(raw.classificacao || 'GUM').trim().toUpperCase().slice(0, 10) || 'GUM',
    retorno_diario: Boolean(raw.retorno_diario),
    horas_brutas: horasBrutas,
    expurgada: Boolean(raw.expurgada || expHoras > 0),
    expurgo_horas: expHoras,
    destino_expurgo: String(raw.destino_expurgo || 'HRD').trim().toUpperCase().slice(0, 10) || 'HRD',
    descricao: String(raw.descricao ?? '').trim().slice(0, 240),
    estagio: String(raw.estagio || (raw.auto_generated ? 'Auto (MPP)' : 'Planejado')).trim().slice(0, 30),
    auto_generated: Boolean(raw.auto_generated || String(raw.estagio || '').trim() === 'Auto (MPP)'),
    ...(raw.fator_utilizacao != null ? { fator_utilizacao: Number(raw.fator_utilizacao) } : {})
  };
}

function normalizePeriodosReferencia(periodos) {
  if (!Array.isArray(periodos)) {
    throw Object.assign(new Error('Os períodos de referência devem ser uma lista.'), { statusCode: 400 });
  }
  const meses = new Set();
  const out = [];
  for (const p of periodos) {
    const inicio = String(p?.inicio || '').trim();
    const idRefPct = Number(p?.idRefPct);
    if (!MONTH_RE.test(inicio) || meses.has(inicio) || !Number.isFinite(idRefPct) || idRefPct <= 0 || idRefPct > 100) {
      throw Object.assign(new Error('Período de referência inválido.'), { statusCode: 400 });
    }
    meses.add(inicio);
    out.push({ inicio, idRefPct });
  }
  return out.sort((a, b) => a.inicio.localeCompare(b.inicio));
}

function normalizeOficialExclusoes(list) {
  if (!Array.isArray(list) || list.length > 5000) {
    throw Object.assign(new Error('Lista de exclusões oficiais inválida.'), { statusCode: 400 });
  }
  const ids = new Set();
  for (const item of list) {
    const n = Number(item);
    if (!Number.isInteger(n) || n <= 0 || n > 2147483647) {
      throw Object.assign(new Error('Lista de exclusões oficiais inválida.'), { statusCode: 400 });
    }
    ids.add(n);
  }
  return [...ids].sort((a, b) => a - b);
}

/** Converte um registro completo de cenário do banco para o estado canônico de colaboração. */
function scenarioToCollabState(scenario) {
  const cfg = scenario?.config && typeof scenario.config === 'object' ? scenario.config : {};
  const idRefPct = Number(cfg.idRefPct) || (Number(scenario?.id_referencia) * 100) || 95;
  const codCeg = scenario?.cod_ceg || cfg.cod_ceg || null;
  const eventosRaw = Array.isArray(scenario?.eventos) ? scenario.eventos : [];
  const eventosSimulados = eventosRaw.map((ev, idx) => normalizeCollabEvent(
    ev,
    codCeg,
    ev?._uid || `sc-${scenario?.id ?? '0'}-${idx}`
  ));
  return {
    cod_ceg: codCeg,
    horizonte: Math.max(1, Number(scenario?.horizonte_meses) || 24),
    idRefPct,
    periodosReferencia: Array.isArray(cfg.periodosReferencia) ? cloneJson(cfg.periodosReferencia) : [],
    incluirPlano: cfg.incluirPlano !== undefined ? Boolean(cfg.incluirPlano) : true,
    aplicarExpurgos: cfg.aplicarExpurgos !== undefined ? Boolean(cfg.aplicarExpurgos) : true,
    edicoesManuais: cfg.edicoesManuais && typeof cfg.edicoesManuais === 'object' ? cloneJson(cfg.edicoesManuais) : {},
    mppExclusoes: Array.isArray(cfg.mppExclusoes) ? cloneJson(cfg.mppExclusoes) : [],
    oficialExclusoes: Array.isArray(cfg.oficialExclusoes) ? normalizeOficialExclusoes(cfg.oficialExclusoes) : [],
    eventosSimulados
  };
}

/** Converte o payload de PUT /scenarios/:id para o estado canônico de colaboração. */
function payloadToCollabState(payload = {}, fallbackCodCeg = null, scenarioId = null) {
  const cfg = payload?.config && typeof payload.config === 'object' ? payload.config : {};
  const codCeg = payload.cod_ceg || cfg.cod_ceg || fallbackCodCeg || null;
  const idRefPct = Number(cfg.idRefPct) || (Number(payload.id_referencia) * 100) || 95;
  const eventosRaw = Array.isArray(payload.eventos) ? payload.eventos : [];
  const eventosSimulados = eventosRaw.map((ev, idx) => normalizeCollabEvent(
    ev,
    codCeg,
    ev?._uid || `sc-${scenarioId ?? '0'}-${idx}`
  ));
  return {
    cod_ceg: codCeg,
    horizonte: Math.max(1, Number(payload.horizonte_meses ?? payload.horizonteMeses) || 24),
    idRefPct,
    periodosReferencia: Array.isArray(cfg.periodosReferencia) ? cloneJson(cfg.periodosReferencia) : [],
    incluirPlano: cfg.incluirPlano !== undefined ? Boolean(cfg.incluirPlano) : true,
    aplicarExpurgos: cfg.aplicarExpurgos !== undefined ? Boolean(cfg.aplicarExpurgos) : true,
    edicoesManuais: cfg.edicoesManuais && typeof cfg.edicoesManuais === 'object' ? cloneJson(cfg.edicoesManuais) : {},
    mppExclusoes: Array.isArray(cfg.mppExclusoes) ? cloneJson(cfg.mppExclusoes) : [],
    oficialExclusoes: Array.isArray(cfg.oficialExclusoes) ? normalizeOficialExclusoes(cfg.oficialExclusoes) : [],
    eventosSimulados
  };
}

/** Valida um patch colaborativo antes de aplicá-lo ao estado da sala. */
function validateCollabOp(op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) {
    throw Object.assign(new Error('Operação colaborativa inválida.'), { statusCode: 400 });
  }
  const type = String(op.type || '').trim();
  if (type === 'params') {
    const next = { type: 'params' };
    if (op.horizonte !== undefined) {
      const h = Number(op.horizonte);
      if (!Number.isInteger(h) || h < 1 || h > 264) {
        throw Object.assign(new Error('Horizonte inválido (deve ser entre 1 e 264 meses).'), { statusCode: 400 });
      }
      next.horizonte = h;
    }
    if (op.idRefPct !== undefined) {
      const ref = Number(op.idRefPct);
      if (!Number.isFinite(ref) || ref <= 0 || ref > 100) {
        throw Object.assign(new Error('ID de referência inválido.'), { statusCode: 400 });
      }
      next.idRefPct = ref;
    }
    if (op.periodosReferencia !== undefined) {
      next.periodosReferencia = normalizePeriodosReferencia(op.periodosReferencia);
    }
    if (op.incluirPlano !== undefined) next.incluirPlano = Boolean(op.incluirPlano);
    if (op.aplicarExpurgos !== undefined) next.aplicarExpurgos = Boolean(op.aplicarExpurgos);
    return next;
  }

  if (type === 'manual_cell') {
    const key = String(op.key || '').trim();
    if (!MANUAL_KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
      throw Object.assign(new Error('Chave de célula manual inválida.'), { statusCode: 400 });
    }
    return {
      type: 'manual_cell',
      key,
      value: normalizeManualSlot(op.value)
    };
  }

  if (type === 'manual_cells') {
    if (!op.cells || typeof op.cells !== 'object' || Array.isArray(op.cells)) {
      throw Object.assign(new Error('Mapa de células manuais inválido.'), { statusCode: 400 });
    }
    const entries = Object.entries(op.cells);
    if (entries.length > 500) {
      throw Object.assign(new Error('Quantidade de células manuais excede o limite por operação.'), { statusCode: 400 });
    }
    const cells = {};
    for (const [k, v] of entries) {
      if (!MANUAL_KEY_RE.test(k) || FORBIDDEN_KEYS.has(k)) {
        throw Object.assign(new Error('Chave de célula manual inválida.'), { statusCode: 400 });
      }
      cells[k] = normalizeManualSlot(v);
    }
    return { type: 'manual_cells', cells };
  }

  if (type === 'event_upsert') {
    return {
      type: 'event_upsert',
      event: normalizeCollabEvent(op.event)
    };
  }

  if (type === 'event_delete') {
    const uid = String(op.uid || '').trim();
    if (!uid || uid.length > 120) {
      throw Object.assign(new Error('Identificador de evento inválido para remoção.'), { statusCode: 400 });
    }
    return { type: 'event_delete', uid };
  }

  if (type === 'events_replace') {
    if (!Array.isArray(op.eventos)) {
      throw Object.assign(new Error('Lista de eventos inválida.'), { statusCode: 400 });
    }
    if (op.eventos.length > LIMITS.events) {
      throw Object.assign(new Error(`Um cenário suporta no máximo ${LIMITS.events} eventos simulados.`), { statusCode: 400 });
    }
    const out = {
      type: 'events_replace',
      eventos: op.eventos.map((ev, idx) => normalizeCollabEvent(ev, null, ev?._uid || `ev-${Date.now()}-${idx}`))
    };
    if (op.mppExclusoes !== undefined) {
      if (!Array.isArray(op.mppExclusoes) || op.mppExclusoes.length > 500) {
        throw Object.assign(new Error('Lista de exclusões MPP inválida.'), { statusCode: 400 });
      }
      out.mppExclusoes = cloneJson(op.mppExclusoes);
    }
    if (op.oficialExclusoes !== undefined) {
      out.oficialExclusoes = normalizeOficialExclusoes(op.oficialExclusoes);
    }
    if (op.horizonte !== undefined) {
      const h = Number(op.horizonte);
      if (!Number.isInteger(h) || h < 1 || h > 264) {
        throw Object.assign(new Error('Horizonte inválido.'), { statusCode: 400 });
      }
      out.horizonte = h;
    }
    return out;
  }

  throw Object.assign(new Error('Tipo de operação colaborativa não suportado.'), { statusCode: 400 });
}

/** Aplica uma operação validada a um estado de cenário de forma imutável no nível raiz. */
function applyCollabOp(state, rawOp) {
  const op = validateCollabOp(rawOp);
  const next = {
    ...state,
    edicoesManuais: { ...(state.edicoesManuais || {}) },
    eventosSimulados: Array.isArray(state.eventosSimulados) ? [...state.eventosSimulados] : [],
    periodosReferencia: Array.isArray(state.periodosReferencia) ? [...state.periodosReferencia] : [],
    mppExclusoes: Array.isArray(state.mppExclusoes) ? [...state.mppExclusoes] : [],
    oficialExclusoes: Array.isArray(state.oficialExclusoes) ? [...state.oficialExclusoes] : []
  };

  if (op.type === 'params') {
    if (op.horizonte !== undefined) next.horizonte = op.horizonte;
    if (op.idRefPct !== undefined) next.idRefPct = op.idRefPct;
    if (op.periodosReferencia !== undefined) next.periodosReferencia = op.periodosReferencia;
    if (op.incluirPlano !== undefined) next.incluirPlano = op.incluirPlano;
    if (op.aplicarExpurgos !== undefined) next.aplicarExpurgos = op.aplicarExpurgos;
  } else if (op.type === 'manual_cell') {
    if (op.value === undefined) delete next.edicoesManuais[op.key];
    else next.edicoesManuais[op.key] = op.value;
  } else if (op.type === 'manual_cells') {
    for (const [k, v] of Object.entries(op.cells)) {
      if (v === undefined) delete next.edicoesManuais[k];
      else next.edicoesManuais[k] = v;
    }
  } else if (op.type === 'event_upsert') {
    const ev = { ...op.event, cod_ceg: op.event.cod_ceg || next.cod_ceg };
    const idx = next.eventosSimulados.findIndex((item) => String(item._uid) === ev._uid);
    if (idx >= 0) next.eventosSimulados[idx] = ev;
    else {
      if (next.eventosSimulados.length >= LIMITS.events) {
        throw Object.assign(new Error(`Um cenário suporta no máximo ${LIMITS.events} eventos simulados.`), { statusCode: 400 });
      }
      next.eventosSimulados.push(ev);
    }
  } else if (op.type === 'event_delete') {
    next.eventosSimulados = next.eventosSimulados.filter((item) => String(item._uid) !== op.uid);
  } else if (op.type === 'events_replace') {
    next.eventosSimulados = op.eventos.map((ev) => ({ ...ev, cod_ceg: ev.cod_ceg || next.cod_ceg }));
    if (op.mppExclusoes !== undefined) next.mppExclusoes = op.mppExclusoes;
    if (op.oficialExclusoes !== undefined) next.oficialExclusoes = op.oficialExclusoes;
    if (op.horizonte !== undefined) next.horizonte = op.horizonte;
  }

  const configSize = JSON.stringify({
    cod_ceg: next.cod_ceg,
    idRefPct: next.idRefPct,
    periodosReferencia: next.periodosReferencia,
    incluirPlano: next.incluirPlano,
    aplicarExpurgos: next.aplicarExpurgos,
    edicoesManuais: next.edicoesManuais,
    mppExclusoes: next.mppExclusoes,
    oficialExclusoes: next.oficialExclusoes
  }).length;
  if (configSize > 65536) {
    throw Object.assign(new Error('A configuração do cenário excede o limite de 64 KB.'), { statusCode: 400 });
  }

  return { nextState: next, normalizedOp: op };
}

function writeRawSseFrame(response, frame) {
  if (!response || response.destroyed || response.writableEnded) return false;
  try {
    response.write(frame);
    return true;
  } catch {
    return false;
  }
}

function writeSseEvent(response, eventName, data) {
  return writeRawSseFrame(response, `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function pruneExpiredPollers(room, now = Date.now()) {
  for (const [cid, poller] of room.pollers.entries()) {
    if (now - poller.lastSeen > POLL_PRESENCE_TTL_MS) {
      room.pollers.delete(cid);
    }
  }
}

function listParticipants(room) {
  pruneExpiredPollers(room);
  const byUser = new Map();
  const addEntry = (entry) => {
    const uid = Number(entry.userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) return;
    const prev = byUser.get(uid);
    if (!prev || (entry.canEdit && !prev.canEdit)) {
      byUser.set(uid, {
        userId: uid,
        name: entry.name,
        email: entry.email || '',
        role: entry.role,
        canEdit: Boolean(entry.canEdit)
      });
    }
  };
  for (const client of room.clients.values()) addEntry(client);
  for (const poller of room.pollers.values()) addEntry(poller);
  return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function broadcastEvent(room, eventName, data, { excludeClientId = null } = {}) {
  const clients = [...room.clients.values()];
  if (!clients.length) return;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    if (excludeClientId && client.clientId === excludeClientId) continue;
    const ok = writeRawSseFrame(client.response, frame);
    if (!ok) {
      cleanupClient(room, client);
    }
  }
}

function scheduleEmptyRoomCleanup(room) {
  if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  if (room.clients.size > 0) return;
  room.cleanupTimer = setTimeout(() => {
    room.cleanupTimer = null;
    pruneExpiredPollers(room);
    if (room.pollers.size || savingScenarios.has(room.scenarioId)) {
      scheduleEmptyRoomCleanup(room);
    } else if (rooms.get(room.scenarioId) === room) {
      rooms.delete(room.scenarioId);
    }
  }, room.pollers.size ? POLL_PRESENCE_TTL_MS + EMPTY_ROOM_TTL_MS : EMPTY_ROOM_TTL_MS);
  if (typeof room.cleanupTimer.unref === 'function') room.cleanupTimer.unref();
}

function cleanupClient(room, client) {
  if (room.clients.get(client.clientId) !== client) return;
  room.clients.delete(client.clientId);
  if (room.clients.size === 0 && room.heartbeatTimer) {
    clearInterval(room.heartbeatTimer);
    room.heartbeatTimer = null;
  }
  broadcastEvent(room, 'presence', {
    scenarioId: room.scenarioId,
    participants: listParticipants(room)
  });
  scheduleEmptyRoomCleanup(room);
}

function ensureRoomHeartbeat(room) {
  if (room.heartbeatTimer) return;
  room.heartbeatTimer = setInterval(() => {
    for (const client of [...room.clients.values()]) {
      if (!client.response || client.response.destroyed || client.response.writableEnded) {
        cleanupClient(room, client);
        continue;
      }
      try {
        client.response.write(': ping\n\n');
      } catch {
        cleanupClient(room, client);
      }
    }
  }, HEARTBEAT_MS);
  if (typeof room.heartbeatTimer.unref === 'function') room.heartbeatTimer.unref();
}

/** Obtém a sala colaborativa do cenário ou inicializa a partir do banco de dados. */
async function getOrCreateRoom(scenarioIdValue, loadScenarioFn, version = null) {
  const scenarioId = Number(scenarioIdValue);
  const existing = rooms.get(scenarioId);
  if (existing) {
    if (!version || new Date(version) <= new Date(existing.version) || savingScenarios.has(scenarioId)) return existing;
    closeRoom(existing);
  }
  if (pendingRoomLoads.has(scenarioId)) {
    return pendingRoomLoads.get(scenarioId);
  }
  const loadPromise = (async () => {
    const scenario = await loadScenarioFn();
    const again = rooms.get(scenarioId);
    if (again) return again;
    const room = {
      epoch: randomUUID(),
      scenarioId,
      plantId: Number(scenario.plantId),
      version: scenario.alterado_em || scenario.criado_em || null,
      nome: scenario.nome || '',
      descricao: scenario.descricao || '',
      rev: 1,
      savedRev: 1,
      state: scenarioToCollabState(scenario),
      clients: new Map(),
      pollers: new Map(),
      heartbeatTimer: null,
      cleanupTimer: null,
      lastEditedBy: scenario.alterado_por ? { name: scenario.alterado_por } : null,
      lastSavedBy: scenario.alterado_por ? { name: scenario.alterado_por, at: scenario.alterado_em || scenario.criado_em } : null
    };
    rooms.set(scenarioId, room);
    scheduleEmptyRoomCleanup(room);
    return room;
  })();
  pendingRoomLoads.set(scenarioId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    pendingRoomLoads.delete(scenarioId);
  }
}

/** Conecta um cliente SSE à sala colaborativa, envia o estado inicial e publica presença. */
function attachSseClient(room, { clientId, user, role, canEdit, hasSaveRbac, request, response }) {
  if (room.clients.size >= MAX_CLIENTS_PER_ROOM) {
    throw Object.assign(new Error('Limite de conexões simultâneas neste cenário atingido.'), { statusCode: 429 });
  }
  const actor = actorSummary(user);
  if (!actor) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  const cid = String(clientId || `sse-${actor.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }

  request?.socket?.setTimeout?.(0);
  response?.setTimeout?.(0);
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  response.flushHeaders?.();

  const client = {
    clientId: cid,
    userId: actor.id,
    name: actor.name,
    email: actor.email,
    role,
    canEdit: Boolean(canEdit),
    hasSaveRbac: Boolean(hasSaveRbac),
    response
  };

  const prev = room.clients.get(cid);
  room.clients.set(cid, client);
  room.pollers.delete(cid);
  if (prev) prev.response.end();
  ensureRoomHeartbeat(room);

  const participants = listParticipants(room);
  writeSseEvent(response, 'init', {
    scenarioId: room.scenarioId,
    epoch: room.epoch,
    version: room.version,
    rev: room.rev,
    savedRev: room.savedRev,
    role: client.role,
    canEdit: client.canEdit,
    nome: room.nome,
    descricao: room.descricao,
    state: room.state,
    participants,
    lastEditedBy: room.lastEditedBy,
    lastSavedBy: room.lastSavedBy
  });

  broadcastEvent(room, 'presence', {
    scenarioId: room.scenarioId,
    participants
  }, { excludeClientId: cid });

  const onClose = () => cleanupClient(room, client);
  response?.on?.('close', onClose);
  return client;
}

/** Aplica um patch enviado por um editor autorizado e propaga aos demais participantes. */
function rejectConflict(message = 'Outra pessoa atualizou este cenário. Abra a versão atual antes de tentar novamente.') {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

function assertRoomRevision(room, revision) {
  if (!room || savingScenarios.has(room.scenarioId) || revision?.epoch !== room.epoch || revision?.rev !== room.rev) {
    rejectConflict();
  }
}

async function applyClientPatch(scenarioIdValue, { clientId, user, op, draft, revision, loadScenarioFn, version }) {
  const actor = actorSummary(user);
  if (!actor) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  const room = await getOrCreateRoom(scenarioIdValue, loadScenarioFn, version);
  assertRoomRevision(room, revision);
  if (draft && Number(draft.plantId) !== room.plantId) {
    throw Object.assign(new Error('A usina do cenário colaborativo não pode ser alterada.'), { statusCode: 400 });
  }
  const { nextState, normalizedOp } = draft
    ? { nextState: payloadToCollabState(draft, room.state.cod_ceg, room.scenarioId), normalizedOp: { type: 'draft' } }
    : applyCollabOp(room.state, op);
  nextState.cod_ceg = room.state.cod_ceg;
  room.state = nextState;
  room.rev += 1;
  const at = new Date().toISOString();
  room.lastEditedBy = { ...actor, at };
  const sender = String(clientId || '');
  scheduleEmptyRoomCleanup(room);

  broadcastEvent(room, 'patch', {
    scenarioId: room.scenarioId,
    epoch: room.epoch,
    version: room.version,
    rev: room.rev,
    savedRev: room.savedRev,
    nome: room.nome,
    descricao: room.descricao,
    state: room.state,
    op: normalizedOp,
    by: actor,
    at,
    clientId: sender
  }, { excludeClientId: sender || null });

  return { epoch: room.epoch, rev: room.rev, savedRev: room.savedRev, version: room.version, at };
}

/** Fallback por polling: registra presença e devolve deltas ou snapshot completo. */
function pollRoomState(room, { clientId, user, role, canEdit, hasSaveRbac, sinceRev = 0, epoch }) {
  const actor = actorSummary(user);
  if (actor && clientId && !room.clients.has(String(clientId))) {
    room.pollers.set(String(clientId), {
      clientId: String(clientId),
      userId: actor.id,
      name: actor.name,
      email: actor.email,
      role,
      canEdit: Boolean(canEdit),
      hasSaveRbac: Boolean(hasSaveRbac),
      lastSeen: Date.now()
    });
  }
  const participants = listParticipants(room);
  scheduleEmptyRoomCleanup(room);
  const base = {
    scenarioId: room.scenarioId,
    epoch: room.epoch,
    version: room.version,
    rev: room.rev,
    savedRev: room.savedRev,
    role,
    canEdit: Boolean(canEdit),
    nome: room.nome,
    descricao: room.descricao,
    participants,
    lastEditedBy: room.lastEditedBy,
    lastSavedBy: room.lastSavedBy
  };

  const since = Number(sinceRev);
  if (epoch === room.epoch && since === room.rev) {
    return { ...base, unchanged: true };
  }
  return {
    ...base,
    state: room.state
  };
}

async function saveScenario(scenarioIdValue, { payload, by, persist }) {
  const scenarioId = Number(scenarioIdValue);
  const room = rooms.get(scenarioId);
  const revision = payload._revision;
  if (savingScenarios.has(scenarioId)) rejectConflict();
  if (revision) {
    assertRoomRevision(room, revision);
  } else if (room && room.rev !== room.savedRev) {
    rejectConflict('Este cenário contém alterações colaborativas em andamento. Salve pelo Simulador FID.');
  }
  savingScenarios.add(scenarioId);
  try {
    const version = revision && room.version ? new Date(room.version).toISOString() : payload.version;
    const savedItem = await persist(version);
    notifySaved(scenarioId, { payload, savedItem, by, clientId: payload._clientId || '' });
    return room ? { ...savedItem, collabRev: room.rev } : savedItem;
  } finally {
    savingScenarios.delete(scenarioId);
    if (room) scheduleEmptyRoomCleanup(room);
  }
}

/** Notifica todos os participantes quando o cenário é salvo no SQL Server. */
function notifySaved(scenarioIdValue, { payload, savedItem, by, clientId = '' }) {
  const scenarioId = Number(scenarioIdValue);
  const room = rooms.get(scenarioId);
  if (!room) return;
  if (payload.plantId && Number(payload.plantId) !== room.plantId) {
    closeRoom(room);
    return;
  }
  const actor = actorSummary(by);
  const at = savedItem?.alterado_em || new Date().toISOString();
  room.version = savedItem?.alterado_em || room.version;
  room.state = payloadToCollabState(payload, room.state?.cod_ceg, scenarioId);
  if (savedItem?.nome) room.nome = savedItem.nome;
  if (savedItem?.descricao !== undefined) room.descricao = savedItem.descricao;
  room.rev += 1;
  room.savedRev = room.rev;
  room.lastSavedBy = actor ? { ...actor, at } : { name: savedItem?.alterado_por || 'Colega', at };

  broadcastEvent(room, 'saved', {
    scenarioId,
    epoch: room.epoch,
    version: room.version,
    rev: room.rev,
    savedRev: room.savedRev,
    nome: room.nome,
    descricao: room.descricao,
    state: room.state,
    by: actor,
    at,
    clientId: String(clientId || '')
  });
}

function closeRoom(room) {
  rooms.delete(room.scenarioId);
  clearTimeout(room.cleanupTimer);
  clearInterval(room.heartbeatTimer);
  const clients = [...room.clients.values()];
  room.clients.clear();
  room.pollers.clear();
  for (const client of clients) client.response.end();
}

/** Notifica atualização de nome/descrição do cenário. */
function notifyMetadataUpdated(scenarioIdValue, { nome, descricao, alterado_em, by }) {
  const scenarioId = Number(scenarioIdValue);
  const room = rooms.get(scenarioId);
  if (!room) return;
  const wasSaved = room.rev === room.savedRev;
  room.nome = nome;
  room.descricao = descricao || '';
  room.version = alterado_em || room.version;
  room.rev += 1;
  if (wasSaved) room.savedRev = room.rev;
  broadcastEvent(room, 'metadata', {
    scenarioId,
    nome: room.nome,
    descricao: room.descricao,
    alterado_em: alterado_em || new Date().toISOString(),
    by: actorSummary(by)
  });
}

/** Desconecta usuários revogados imediatamente e notifica mudanças de permissão ('editor' <-> 'leitura'). */
function notifySharesChanged(scenarioIdValue, { revokedUserIds = [], changedPermissions = [], by = null } = {}) {
  const scenarioId = Number(scenarioIdValue);
  const room = rooms.get(scenarioId);
  if (!room) return;

  const actor = actorSummary(by);
  const revokedSet = new Set((revokedUserIds || []).map(Number).filter(Number.isFinite));
  const changedMap = new Map(
    (changedPermissions || []).map((c) => [Number(c.userId), c.to === 'editor' ? 'editor' : 'leitura'])
  );

  for (const client of [...room.clients.values()]) {
    const uid = Number(client.userId);
    if (revokedSet.has(uid)) {
      writeSseEvent(client.response, 'access_revoked', {
        scenarioId,
        by: actor,
        message: 'Seu acesso compartilhado a este cenário foi revogado pelo autor.'
      });
      try { client.response.end(); } catch { /* ignore */ }
      room.clients.delete(client.clientId);
      continue;
    }
    if (changedMap.has(uid)) {
      const nextPerm = changedMap.get(uid);
      client.role = nextPerm;
      client.canEdit = nextPerm === 'editor' && Boolean(client.hasSaveRbac);
      writeSseEvent(client.response, 'permission_changed', {
        scenarioId,
        permission: nextPerm,
        canEdit: client.canEdit,
        by: actor,
        message: nextPerm === 'editor'
          ? 'Sua permissão neste cenário foi alterada para Editor.'
          : 'Sua permissão neste cenário foi alterada para somente leitura.'
      });
    }
  }

  for (const [cid, poller] of room.pollers.entries()) {
    const uid = Number(poller.userId);
    if (revokedSet.has(uid)) {
      room.pollers.delete(cid);
    } else if (changedMap.has(uid)) {
      const nextPerm = changedMap.get(uid);
      poller.role = nextPerm;
      poller.canEdit = nextPerm === 'editor' && Boolean(poller.hasSaveRbac);
    }
  }

  broadcastEvent(room, 'presence', {
    scenarioId,
    participants: listParticipants(room)
  });
  scheduleEmptyRoomCleanup(room);
}

/** Notifica que o cenário foi excluído e encerra todas as conexões da sala. */
function notifyDeleted(scenarioIdValue, { by = null } = {}) {
  const scenarioId = Number(scenarioIdValue);
  const room = rooms.get(scenarioId);
  if (!room) return;
  const actor = actorSummary(by);
  for (const client of [...room.clients.values()]) {
    writeSseEvent(client.response, 'scenario_deleted', {
      scenarioId,
      by: actor,
      message: 'Este cenário foi excluído pelo autor.'
    });
    try { client.response.end(); } catch { /* ignore */ }
    room.clients.delete(client.clientId);
  }
  room.pollers.clear();
  if (room.heartbeatTimer) {
    clearInterval(room.heartbeatTimer);
    room.heartbeatTimer = null;
  }
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
  rooms.delete(scenarioId);
}

/** Encerra todas as salas e conexões SSE (shutdown gracioso). */
function closeAll() {
  for (const room of rooms.values()) {
    if (room.heartbeatTimer) clearInterval(room.heartbeatTimer);
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    for (const client of room.clients.values()) {
      try { client.response.end(); } catch { /* ignore */ }
    }
    room.clients.clear();
    room.pollers.clear();
  }
  rooms.clear();
  pendingRoomLoads.clear();
}

module.exports = {
  scenarioToCollabState,
  payloadToCollabState,
  validateCollabOp,
  applyCollabOp,
  getOrCreateRoom,
  attachSseClient,
  applyClientPatch,
  saveScenario,
  pollRoomState,
  notifyMetadataUpdated,
  notifySharesChanged,
  notifyDeleted,
  closeAll,
  _rooms: rooms
};

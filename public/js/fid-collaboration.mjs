const POLL_FALLBACK_MS = 4000;
const POLL_LIVE_RECONCILE_MS = 45000;
const POLL_MAX_BACKOFF_MS = 30000;
const INIT_FALLBACK_MS = 1500;
const EDIT_DELAY_MS = 400;

function participantsKey(list) {
  if (!Array.isArray(list) || !list.length) return '';
  let out = '';
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    out += `${p?.id ?? ''}:${p?.canEdit ? 1 : 0}:${p?.name ?? ''}|`;
  }
  return out;
}

export function createFidCollaboration({
  clientId, request, readDraft, readSignature, isEditing, onSnapshot, onChange, onDetach
}) {
  let session;

  function schedulePoll(current, delayMs = null) {
    if (session !== current) return;
    clearTimeout(current.pollTimer);
    current.pollTimer = null;
    if (typeof document !== 'undefined' && document.hidden) return;
    const baseDelay = current.streamReady ? POLL_LIVE_RECONCILE_MS : POLL_FALLBACK_MS;
    const backoff = current.consecutiveErrors > 0
      ? Math.min(POLL_MAX_BACKOFF_MS, POLL_FALLBACK_MS * (2 ** Math.min(current.consecutiveErrors, 4)))
      : baseDelay;
    const wait = delayMs !== null ? delayMs : backoff;
    current.pollTimer = setTimeout(() => {
      if (session !== current) return;
      void poll(current);
    }, wait);
  }

  function close() {
    if (!session) return;
    const old = session;
    session = null;
    clearTimeout(old.editTimer);
    clearTimeout(old.pollTimer);
    clearTimeout(old.initTimer);
    if (old.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', old.visibilityHandler);
    }
    old.stream?.close();
    onChange();
  }

  function detach(current, message) {
    if (session !== current) return;
    close();
    onDetach(message);
  }

  function getStatus() {
    if (!session) return null;
    const localChanges = readSignature() !== session.signature;
    return {
      mode: session.mode,
      canEdit: session.canEdit,
      participants: session.participants,
      dirty: session.rev !== session.savedRev || localChanges,
      localChanges,
      ready: Boolean(session.epoch),
      error: session.error
    };
  }

  function receive(current, data) {
    if (session !== current) return;
    if (current.writing || current.saving) {
      current.refreshAfterWrite = true;
      return;
    }
    if (data.epoch === current.epoch && data.rev < current.rev) return;
    const nextParticipants = data.participants || [];
    const nextParticipantsKey = participantsKey(nextParticipants);
    const nextVersion = String(data.version ?? '');
    const nextMode = current.streamReady ? 'live' : 'poll';
    const isIdleUnchanged = Boolean(
      data.unchanged
      && current.epoch === data.epoch
      && current.rev === data.rev
      && current.savedRev === data.savedRev
      && current.version === nextVersion
      && current.canEdit === data.canEdit
      && current.participantsKey === nextParticipantsKey
      && current.mode === nextMode
      && !current.error
    );
    if (isIdleUnchanged) {
      current.consecutiveErrors = 0;
      return;
    }

    const changed = data.state && (current.epoch !== data.epoch || current.rev !== data.rev);
    let currentSig = readSignature();
    const localChanges = currentSig !== current.signature || isEditing();
    const differentBase = current.epoch
      ? changed
      : current.version !== nextVersion || data.rev !== data.savedRev;
    const replacedUnsavedRoom = current.epoch && current.epoch !== data.epoch && current.rev !== current.savedRev;
    const promotedWithLocalStudy = !current.canEdit && data.canEdit && localChanges;

    if ((localChanges && changed && differentBase && (current.canEdit || data.canEdit))
      || replacedUnsavedRoom || promotedWithLocalStudy) {
      detach(current, 'O cenário mudou enquanto você editava. Suas alterações foram mantidas na tela. Use Salvar como para guardar uma cópia.');
      return;
    }
    if (!localChanges && changed && differentBase) {
      onSnapshot(data, true);
      currentSig = readSignature();
      current.signature = currentSig;
    } else {
      onSnapshot(data, false);
    }
    if (session !== current) return;
    current.epoch = data.epoch;
    current.rev = data.rev;
    current.savedRev = data.savedRev;
    current.version = nextVersion;
    current.canEdit = data.canEdit;
    current.participants = nextParticipants;
    current.participantsKey = nextParticipantsKey;
    current.mode = nextMode;
    current.error = '';
    current.consecutiveErrors = 0;
    onChange();
    if (currentSig !== current.signature && current.canEdit) queue();
  }

  function showConnectionIssue(current, message = '') {
    if (session !== current) return;
    current.mode = 'reconnecting';
    current.error = message;
    onChange();
  }

  async function verifyScenarioAccess(current) {
    try {
      await request(current.scenarioUrl, 'GET');
      showConnectionIssue(current, 'Colaboração indisponível. O cenário continua aberto.');
    } catch (error) {
      if (error.status === 403 || error.status === 404) {
        detach(current, 'Você perdeu o acesso a este cenário ou ele foi excluído. Suas alterações locais foram mantidas.');
      } else {
        showConnectionIssue(current, error.status === 401 ? 'Sessão expirada. Entre novamente para sincronizar.' : '');
      }
    }
  }

  async function poll(current) {
    if (session !== current || current.polling) return;
    if (current.writing || current.saving) {
      current.refreshAfterWrite = true;
      schedulePoll(current);
      return;
    }
    current.polling = true;
    try {
      const query = new URLSearchParams({ clientId, since: current.rev, epoch: current.epoch || '' });
      receive(current, await request(current.url + '/state?' + query, 'GET'));
    } catch (error) {
      if (session !== current) return;
      current.consecutiveErrors += 1;
      if (error.status === 403 || error.status === 404) {
        await verifyScenarioAccess(current);
      } else {
        showConnectionIssue(current, error.status === 401 ? 'Sessão expirada. Entre novamente para sincronizar.' : '');
      }
    } finally {
      current.polling = false;
      if (session === current && current.error !== 'Sessão expirada. Entre novamente para sincronizar.') {
        schedulePoll(current);
      }
    }
  }

  function open({ id, version, canEdit }) {
    close();
    const scenarioUrl = '/api/fid-simulator/scenarios/' + Number(id);
    const current = {
      id: Number(id),
      scenarioUrl,
      url: scenarioUrl + '/collab',
      version: String(version ?? ''),
      signature: readSignature(),
      participants: [],
      participantsKey: '',
      canEdit,
      epoch: '',
      rev: 0,
      savedRev: 0,
      mode: 'reconnecting',
      streamReady: false,
      consecutiveErrors: 0
    };
    session = current;
    if (typeof document !== 'undefined') {
      current.visibilityHandler = () => {
        if (session !== current) return;
        if (document.hidden) {
          clearTimeout(current.pollTimer);
          current.pollTimer = null;
        } else {
          void poll(current);
        }
      };
      document.addEventListener('visibilitychange', current.visibilityHandler);
    }
    if (typeof EventSource === 'function') {
      const stream = new EventSource(current.url + '/stream?' + new URLSearchParams({ clientId }));
      current.stream = stream;
      stream.addEventListener('init', (event) => {
        clearTimeout(current.initTimer);
        current.streamReady = true;
        receive(current, JSON.parse(event.data));
        schedulePoll(current);
      });
      for (const name of ['patch', 'saved', 'metadata', 'shares_changed', 'permission_changed']) {
        stream.addEventListener(name, (event) => {
          if (session !== current) return;
          try {
            const payload = event.data ? JSON.parse(event.data) : null;
            if (payload && payload.state && payload.epoch !== undefined) {
              receive(current, {
                ...payload,
                canEdit: payload.canEdit ?? current.canEdit,
                participants: payload.participants ?? current.participants
              });
              return;
            }
          } catch {}
          void poll(current);
        });
      }
      stream.addEventListener('presence', (event) => {
        if (session !== current) return;
        const nextParticipants = JSON.parse(event.data).participants || [];
        const nextKey = participantsKey(nextParticipants);
        if (nextKey === current.participantsKey) return;
        current.participants = nextParticipants;
        current.participantsKey = nextKey;
        onChange();
      });
      stream.addEventListener('access_revoked', () => {
        if (session === current) void verifyScenarioAccess(current);
      });
      stream.addEventListener('scenario_deleted', () => detach(current, 'Este cenário foi excluído. Suas alterações locais foram mantidas.'));
      stream.onerror = () => {
        current.streamReady = false;
        schedulePoll(current, POLL_FALLBACK_MS);
      };
      // Aguarda brevemente o evento 'init' do SSE antes de disparar o primeiro poll de fallback
      current.initTimer = setTimeout(() => {
        if (session === current && !current.streamReady) void poll(current);
      }, INIT_FALLBACK_MS);
    } else {
      void poll(current);
    }
    onChange();
  }

  function writeDraft(current) {
    if (current.writing) return current.writing;
    if (!current.epoch || !current.canEdit) return Promise.resolve();
    const signature = readSignature();
    if (signature === current.signature) return Promise.resolve();
    current.writing = (async () => {
      try {
        const result = await request(current.url + '/patch', 'POST', {
          clientId,
          revision: { epoch: current.epoch, rev: current.rev },
          draft: readDraft()
        });
        if (session !== current) return;
        current.rev = result.rev;
        current.savedRev = result.savedRev;
        current.signature = signature;
        current.error = '';
      } catch (error) {
        if (error.status === 409) {
          detach(current, 'Outra pessoa alterou o cenário. Sua edição foi mantida na tela. Use Salvar como para guardar uma cópia.');
        } else if ([401, 403, 404].includes(error.status)) {
          showConnectionIssue(current, error.message);
          current.refreshAfterWrite = true;
        } else {
          current.error = error.message;
        }
        throw error;
      }
    })();
    return current.writing.finally(() => {
      current.writing = null;
      if (session !== current) return;
      onChange();
      if (current.refreshAfterWrite) {
        current.refreshAfterWrite = false;
        void poll(current);
      }
      if (!current.error && readSignature() !== current.signature) queue();
    });
  }

  function queue() {
    if (!session?.canEdit || session.saving || readSignature() === session.signature) return;
    const current = session;
    clearTimeout(current.editTimer);
    current.editTimer = setTimeout(() => {
      if (session === current) void writeDraft(current).catch(() => {});
    }, EDIT_DELAY_MS);
  }

  async function save(id, payload) {
    const current = session;
    if (!current || current.id !== Number(id) || !current.epoch || !current.canEdit) {
      throw new Error('Aguarde a conexão colaborativa com permissão de edição para salvar o cenário.');
    }
    clearTimeout(current.editTimer);
    await writeDraft(current);
    if (session !== current) throw new Error('O cenário ativo mudou durante o salvamento.');
    const signature = readSignature();
    if (signature !== current.signature) {
      throw new Error('O cenário mudou durante a sincronização. Tente salvar novamente.');
    }
    current.saving = true;
    try {
      const result = await request(current.scenarioUrl, 'PUT', {
        ...payload(),
        _clientId: clientId,
        _revision: { epoch: current.epoch, rev: current.rev }
      });
      if (session === current) {
        current.version = String(result.item?.alterado_em ?? current.version);
        current.rev = result.item?.collabRev ?? current.rev;
        current.savedRev = current.rev;
        current.error = '';
      }
      return result;
    } catch (error) {
      if (error.status === 409) {
        detach(current, 'O cenário foi atualizado por outra pessoa. Seus dados foram mantidos na tela para salvar como cópia.');
      }
      throw error;
    } finally {
      current.saving = false;
      if (session === current) {
        current.refreshAfterWrite = false;
        void poll(current);
        onChange();
        queue();
      }
    }
  }

  return { close, getStatus, open, queue, save };
}

export function renderFidCollaborationPresence(presence, status) {
  if (!presence) return;
  presence.hidden = !status;
  if (!status) return;
  const dot = presence.querySelector('.sim-collab-dot');
  dot.classList.toggle('is-live', status.mode !== 'reconnecting');
  dot.classList.toggle('is-reconnecting', status.mode === 'reconnecting');
  dot.classList.toggle('is-unsaved', status.dirty);
  const caption = presence.querySelector('.sim-collab-status');
  const label = status.error || (status.mode === 'reconnecting'
    ? 'Reconectando'
    : (status.dirty ? 'Alterações pendentes' : (status.canEdit ? 'Colaboração ativa' : 'Somente leitura')));
  if (caption.textContent !== label) caption.textContent = label;
  caption.title = label;
  const avatarsWrap = presence.querySelector('.sim-collab-avatars');
  const nextAvatarsKey = participantsKey(status.participants.slice(0, 6));
  if (avatarsWrap && avatarsWrap.dataset.participantsKey !== nextAvatarsKey) {
    avatarsWrap.dataset.participantsKey = nextAvatarsKey;
    const avatars = status.participants.slice(0, 6).map((participant) => {
      const avatar = document.createElement('span');
      avatar.className = 'sim-collab-avatar';
      avatar.classList.toggle('is-editor', participant.canEdit);
      avatar.textContent = String(participant.name || '?').split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
      avatar.title = participant.name;
      return avatar;
    });
    avatarsWrap.replaceChildren(...avatars);
  }
}

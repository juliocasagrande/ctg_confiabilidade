const POLL_MS = 4000;
const EDIT_DELAY_MS = 350;

export function createFidCollaboration({
  clientId, request, readDraft, readSignature, isEditing, onSnapshot, onChange, onDetach
}) {
  let session;

  function close() {
    if (!session) return;
    const old = session;
    session = null;
    clearTimeout(old.editTimer);
    clearInterval(old.pollTimer);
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
    const changed = data.state && (current.epoch !== data.epoch || current.rev !== data.rev);
    const localChanges = readSignature() !== current.signature || isEditing();
    const differentBase = current.epoch
      ? changed
      : String(current.version) !== String(data.version ?? '') || data.rev !== data.savedRev;
    const replacedUnsavedRoom = current.epoch && current.epoch !== data.epoch && current.rev !== current.savedRev;
    const promotedWithLocalStudy = !current.canEdit && data.canEdit && localChanges;

    if ((localChanges && changed && differentBase && (current.canEdit || data.canEdit))
      || replacedUnsavedRoom || promotedWithLocalStudy) {
      detach(current, 'O cenário mudou enquanto você editava. Suas alterações foram mantidas na tela. Use Salvar como para guardar uma cópia.');
      return;
    }
    if (!localChanges && changed && differentBase) {
      onSnapshot(data, true);
      current.signature = readSignature();
    } else {
      onSnapshot(data, false);
    }
    if (session !== current) return;
    current.epoch = data.epoch;
    current.rev = data.rev;
    current.savedRev = data.savedRev;
    current.version = String(data.version ?? '');
    current.canEdit = data.canEdit;
    current.participants = data.participants || [];
    current.mode = current.streamReady ? 'live' : 'poll';
    current.error = '';
    onChange();
    if (readSignature() !== current.signature && current.canEdit) queue();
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
      return;
    }
    current.polling = true;
    try {
      const query = new URLSearchParams({ clientId, since: current.rev, epoch: current.epoch || '' });
      receive(current, await request(current.url + '/state?' + query, 'GET'));
    } catch (error) {
      if (session !== current) return;
      if (error.status === 403 || error.status === 404) {
        await verifyScenarioAccess(current);
      } else {
        showConnectionIssue(current, error.status === 401 ? 'Sessão expirada. Entre novamente para sincronizar.' : '');
      }
    } finally {
      current.polling = false;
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
      canEdit,
      epoch: '',
      rev: 0,
      savedRev: 0,
      mode: 'reconnecting'
    };
    session = current;
    current.pollTimer = setInterval(() => void poll(current), POLL_MS);
    if (typeof EventSource === 'function') {
      const stream = new EventSource(current.url + '/stream?' + new URLSearchParams({ clientId }));
      current.stream = stream;
      stream.addEventListener('init', (event) => {
        current.streamReady = true;
        receive(current, JSON.parse(event.data));
      });
      for (const name of ['patch', 'saved', 'metadata', 'shares_changed', 'permission_changed']) {
        stream.addEventListener(name, () => void poll(current));
      }
      stream.addEventListener('presence', (event) => {
        if (session !== current) return;
        current.participants = JSON.parse(event.data).participants || [];
        onChange();
      });
      stream.addEventListener('access_revoked', () => {
        if (session === current) void verifyScenarioAccess(current);
      });
      stream.addEventListener('scenario_deleted', () => detach(current, 'Este cenário foi excluído. Suas alterações locais foram mantidas.'));
      stream.onerror = () => {
        current.streamReady = false;
        void poll(current);
      };
    }
    void poll(current);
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
  const avatars = status.participants.slice(0, 6).map((participant) => {
    const avatar = document.createElement('span');
    avatar.className = 'sim-collab-avatar';
    avatar.classList.toggle('is-editor', participant.canEdit);
    avatar.textContent = String(participant.name || '?').split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
    avatar.title = participant.name;
    return avatar;
  });
  presence.querySelector('.sim-collab-avatars').replaceChildren(...avatars);
}

export function createFilterState({ period = '60m', scope = 'intempestivas', ctg } = {}) {
  return {
    period,
    scope,
    ctg,
    complex: '',
    plant: '',
    unit: '',
    system: '',
    catalogsLoaded: false
  };
}

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export const fmt = (v, d = 0) => (v !== null && v !== undefined && Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

export function showBanner(msg = '') {
  const el = document.getElementById('fa-banner');
  el.hidden = !msg;
  el.textContent = msg;
}

function populateSelect(select, options, selectedValue, defaultLabel) {
  const frag = document.createDocumentFragment();
  if (defaultLabel !== null) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = defaultLabel;
    frag.appendChild(opt);
  }
  for (const item of options) {
    const opt = document.createElement('option');
    opt.value = String(item.value);
    opt.textContent = item.label;
    frag.appendChild(opt);
  }
  select.replaceChildren(frag);
  select.value = selectedValue && [...select.options].some((o) => o.value === String(selectedValue))
    ? String(selectedValue)
    : '';
}

export function syncFilterCatalogs(state, catalogs, { includeCurrentYear = false, includeColumnFilters = true } = {}) {
  const periodSel = document.getElementById('fa-period');
  if (!state.catalogsLoaded) {
    const periodOptions = [
      ...(includeCurrentYear ? [{ value: 'current-year', label: 'Ano atual' }] : []),
      { value: '60m', label: 'Últimos 60 meses (ONS)' },
      { value: '12m', label: 'Últimos 12 meses' },
      ...(catalogs.years || []).slice(includeCurrentYear ? 1 : 0).map((y) => ({ value: String(y), label: `Ano ${y}` })),
      { value: 'all', label: 'Histórico Completo (2016–Atual)' }
    ];
    populateSelect(periodSel, periodOptions, state.period, null);
    periodSel.value = state.period;

    populateSelect(
      document.getElementById('fa-complex'),
      (catalogs.complexes || []).map((c) => ({ value: c, label: c })),
      state.complex,
      'Todos'
    );

    if (includeColumnFilters) {
      populateSelect(
        document.getElementById('fa-system'),
        (catalogs.systems || []).map((s) => ({ value: s, label: s })),
        state.system,
        'Todos'
      );
    }
    state.catalogsLoaded = true;
  }

  if (!includeColumnFilters) return;

  const visiblePlants = (catalogs.plants || []).filter((p) => !state.complex || p.complex === state.complex);
  const plantSel = document.getElementById('fa-plant');
  populateSelect(
    plantSel,
    visiblePlants.map((p) => ({ value: String(p.id), label: `${p.name} (${p.acronym})` })),
    state.plant,
    'Todas'
  );
  state.plant = plantSel.value;

  const selectedPlantObj = visiblePlants.find((p) => String(p.id) === state.plant);
  const unitSel = document.getElementById('fa-unit');
  const unitOptions = selectedPlantObj
    ? selectedPlantObj.units.map((u) => ({ value: String(u.id), label: `${u.name}${u.modernized ? ' (MOD)' : ''}` }))
    : [];
  populateSelect(unitSel, unitOptions, state.unit, 'Todas');
  unitSel.disabled = !selectedPlantObj;
  state.unit = unitSel.value;

  document.getElementById('fa-system').value = state.system;
}

export function bindFilters(state, onChange, { reset = createFilterState, includeColumnFilters = true } = {}) {
  const ctgSelect = document.getElementById('fa-ctg');
  ctgSelect?.addEventListener('change', (event) => {
    state.ctg = event.target.value;
    onChange();
  });
  document.getElementById('fa-filters').addEventListener('submit', (event) => event.preventDefault());
  document.getElementById('fa-period').addEventListener('change', (e) => {
    state.period = e.target.value;
    onChange();
  });
  document.getElementById('fa-scope').addEventListener('change', (e) => {
    state.scope = e.target.value;
    onChange();
  });
  document.getElementById('fa-complex').addEventListener('change', (e) => {
    state.complex = e.target.value;
    state.plant = '';
    state.unit = '';
    onChange();
  });
  if (includeColumnFilters) {
    document.getElementById('fa-plant').addEventListener('change', (e) => {
      state.plant = e.target.value;
      state.unit = '';
      onChange();
    });
    document.getElementById('fa-unit').addEventListener('change', (e) => {
      state.unit = e.target.value;
      onChange();
    });
    document.getElementById('fa-system').addEventListener('change', (e) => {
      state.system = e.target.value;
      onChange();
    });
  }
  document.getElementById('fa-clear').addEventListener('click', () => {
    const defaults = reset();
    const keys = ['period', 'scope', 'complex'];
    if (ctgSelect) keys.push('ctg');
    if (includeColumnFilters) keys.push('plant', 'unit', 'system');
    for (const key of keys) {
      state[key] = defaults[key];
      document.getElementById(`fa-${key}`).value = defaults[key];
    }
    onChange();
  });
}

export function buildFilterParams(state) {
  const params = new URLSearchParams();
  params.set('period', state.period);
  params.set('scope', state.scope);
  if (state.ctg) params.set('countedCTG', state.ctg);
  if (state.complex) params.set('complex', state.complex);
  if (state.plant) params.set('plant', state.plant);
  if (state.unit) params.set('unit', state.unit);
  if (state.system) params.set('system', state.system);
  return params;
}

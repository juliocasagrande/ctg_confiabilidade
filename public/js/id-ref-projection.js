import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { replaceLocalIcons } from './icons.js';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import {
  mesDe,
  moverMes,
  idReferenciaPadraoPct,
  projetarPlanoOficial,
  calcularProjecao2028,
  resolverSinUsinasNoMes
} from './fid-engine.mjs?v=20261210-2';
import { computeHistoricalWindowMetrics } from './fid-plan-model.mjs?v=20261215-1';

const CEG_JUPIA = 'UHE.PH.SP.001282-3.01';
const POLOS_ORDEM = ['Polo Chavantes', 'Polo Capivara', 'Polo Jupiá', 'Polo Ilha Solteira'];

const state = {
  dados: null,
  mesCorte: null,
  fatorTeif: 1.0,
  fatorTeip: 1.0,
  incluirItaipu: true,
  excluirPimental: false,
  excluirBeloMonte: false,
  overrides: {},
  sinFaixaFiltro: '',
  sinStatusFiltro: '',
  sinBusca: '',
  chartFaixas: null,
  chartCtg: null,
  computed: null
};

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const ctgBaseCache = { dados: null, entries: null };

const fmtNum = (v, d = 3) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');
const fmtMes = (ym) => {
  if (!ym) return '—';
  const [y, m] = mesDe(ym).split('-');
  return `${m}/${y}`;
};
const fmtDia = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

function palette() {
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  return {
    text: c('on-surface-variant') || '#9ab0c4',
    grid: c('outline-variant') || '#23384c',
    bg: c('surface-container-lowest') || '#04111d',
    primary: c('primary') || '#2989d8'
  };
}

function showBanner(text, isError = false) {
  const el = document.querySelector('#proj-banner');
  if (!text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.style.borderColor = isError ? 'rgba(235, 87, 87, 0.55)' : 'rgba(245, 151, 33, 0.45)';
}

function evaluateSinPlant(u) {
  const elegivelTecnico =
    u.faixa >= 1 && u.faixa <= 5 && u.ugs > 0 && Number.isFinite(u.teifa_pct) && Number.isFinite(u.teip_pct);
  if (Object.prototype.hasOwnProperty.call(state.overrides, u.id_sin)) {
    return { ativa: elegivelTecnico && Boolean(state.overrides[u.id_sin]), alterada: true, elegivelTecnico };
  }
  let ativa = Boolean(u.valida_calculo);
  if (u.id_sin === 'SIN83-GERAL') ativa = state.incluirItaipu && elegivelTecnico;
  if (state.excluirPimental && u.id_sin === 'TAX165') ativa = false;
  if (state.excluirBeloMonte && u.id_sin === 'SIN76') ativa = false;
  return { ativa, alterada: ativa !== Boolean(u.valida_calculo), elegivelTecnico };
}

function recalculateAndRender() {
  if (!state.dados) return;
  const mesCorte = state.mesCorte || state.dados.sin_meses?.[0] || state.dados.mes_base;
  const sinUsinas = resolverSinUsinasNoMes(state.dados, mesCorte);
  const ref2022PorFaixa = Object.fromEntries(
    (state.dados.projecao_faixas || []).map((f) => [f.faixa, f])
  );
  const faixas = calcularProjecao2028(sinUsinas, ref2022PorFaixa, {
    fatorTeif: state.fatorTeif,
    fatorTeip: state.fatorTeip,
    incluirItaipu: state.incluirItaipu,
    excluirPimental: state.excluirPimental,
    excluirBeloMonte: state.excluirBeloMonte,
    overrides: state.overrides
  });

  const faixaMap = new Map(faixas.map((f) => [f.faixa, f]));

  if (ctgBaseCache.dados !== state.dados) {
    ctgBaseCache.dados = state.dados;
    ctgBaseCache.entries = (state.dados.usinas || []).map((u) => {
      const idRefPct = idReferenciaPadraoPct(u.id_referencia);
      const atual = computeHistoricalWindowMetrics(state.dados, u.cod_ceg, state.dados.mes_base, idRefPct / 100);
      let proj24 = null;
      if (state.dados.sql_conectado) {
        try {
          proj24 = projetarPlanoOficial(state.dados, u.cod_ceg, 24).resultados.at(-1);
        } catch {
          // Mantém os dados históricos de usinas sem insumos suficientes para a projeção.
        }
      }
      const qtdeUgs = (state.dados.ugs || []).filter((g) => g.cod_ceg === u.cod_ceg).length || u.quantidade_ugs_escopo || 0;
      return {
        u,
        qtdeUgs,
        teifaPct: atual?.teifa != null ? atual.teifa * 100 : null,
        teipPct: atual?.teip != null ? atual.teip * 100 : null,
        idAtualPct: atual?.id_verificado != null ? atual.id_verificado * 100 : null,
        idProj24Pct: proj24?.id_verificado != null ? proj24.id_verificado * 100 : null,
        fidProj24: proj24?.fid_bruto ?? null,
        idRef2022Pct: idRefPct
      };
    });
  }

  const ctgRows = ctgBaseCache.entries.map((entry) => {
    const { u, qtdeUgs, teifaPct, teipPct, idAtualPct, idProj24Pct, fidProj24, idRef2022Pct } = entry;
    const fx = faixaMap.get(u.faixa);
    const idFaixa28Pct = fx?.id_proj_2028_pct ?? null;
    const deltaAtualPp = idAtualPct !== null && idFaixa28Pct !== null ? idAtualPct - idFaixa28Pct : null;
    const deltaProjPp = idProj24Pct !== null && idFaixa28Pct !== null ? idProj24Pct - idFaixa28Pct : null;

    return {
      ...u,
      qtde_ugs: qtdeUgs,
      teifa_pct: teifaPct,
      teip_pct: teipPct,
      id_atual_pct: idAtualPct,
      id_proj24_pct: idProj24Pct,
      fid_proj24: fidProj24,
      id_mme22_pct: idRef2022Pct,
      id_faixa28_pct: idFaixa28Pct,
      delta_atual_pp: deltaAtualPp,
      delta_proj_pp: deltaProjPp
    };
  });

  state.computed = { mesCorte, sinUsinas, faixas, ctgRows };
  renderKpis();
  renderCharts();
  renderFaixasTable();
  renderCtgTable();
  renderValidacaoTable();
  renderSinTable();
}

function renderKpis() {
  const { mesCorte, faixas, ctgRows } = state.computed;
  const totalUsinas = faixas.reduce((s, f) => s + f.usinas_sin, 0);
  const totalUgs = faixas.reduce((s, f) => s + f.ugs_sin, 0);
  document.querySelector('#kpi-sin-universo').textContent = `${totalUsinas} UHEs · ${totalUgs} UGs`;
  document.querySelector('#kpi-sin-sub').textContent = `Corte ${fmtMes(mesCorte)} (motorização ≥ 60m)`;

  const f3 = faixas.find((f) => f.faixa === 3);
  document.querySelector('#kpi-faixa3').textContent = f3?.id_proj_2028_pct != null ? `${fmtNum(f3.id_proj_2028_pct, 2)}%` : '—';
  document.querySelector('#kpi-faixa3-sub').textContent = f3?.delta_2028_2022_pp != null
    ? `Ref. 2022: ${fmtNum(f3.id_ref_2022_pct, 2)}% · Δ ${f3.delta_2028_2022_pp >= 0 ? '+' : ''}${fmtNum(f3.delta_2028_2022_pp, 2)} p.p.`
    : '—';

  const comparaveis = ctgRows.filter((r) => r.delta_proj_pp !== null);
  const abaixo28 = comparaveis.filter((r) => r.delta_proj_pp < 0);
  const abaixoCard = document.querySelector('#kpi-card-abaixo');
  abaixoCard.classList.remove('proj-kpi-ok', 'proj-kpi-alert');
  abaixoCard.classList.add(abaixo28.length ? 'proj-kpi-alert' : 'proj-kpi-ok');
  document.querySelector('#kpi-ctg-abaixo').textContent = comparaveis.length ? String(abaixo28.length) : '—';
  document.querySelector('#kpi-ctg-abaixo-sub').textContent = abaixo28.length
    ? abaixo28.map((r) => r.usina).join(', ')
    : comparaveis.length ? `Nenhuma das ${comparaveis.length} UHE(s) comparáveis abaixo da referência` : 'Projeção indisponível';

  document.querySelector('#kpi-horizonte-paradas').textContent = '+24 meses';
  document.querySelector('#kpi-horizonte-sub').textContent = `Projeção até ${fmtMes(moverMes(state.dados.mes_base, 24))} pelo plano oficial`;
}

function renderCharts() {
  if (!state.computed) return;
  const p = palette();
  const { faixas, ctgRows } = state.computed;

  state.chartFaixas.setOption({
    animationDuration: 300,
    textStyle: { fontFamily: 'Inter, sans-serif' },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        const faixa = faixas[items[0]?.dataIndex];
        if (!faixa) return '';
        const delta = faixa.delta_2028_2022_pp;
        return renderTooltipCard({
          title: `Faixa ${faixa.faixa} · ${faixa.faixa_label}`,
          subtitle: `${faixa.usinas_sin} usina(s) · ${faixa.ugs_sin} UG(s)`,
          rows: items.map((it) => ({
            label: it.seriesName,
            value: it.value == null ? '—' : `${fmtNum(it.value, 3)}%`,
            color: typeof it.color === 'string' ? it.color : ''
          })),
          summary: delta != null ? {
            label: 'Variação (2028 vs 2022)',
            value: `${delta > 0 ? '+' : ''}${fmtNum(delta, 3)} p.p.`
          } : null,
          isDark: p.dark
        });
      }
    },
    legend: { top: 2, left: 10, right: 10, textStyle: { color: p.text, fontSize: 11 } },
    grid: { top: 40, left: 14, right: 16, bottom: 20, containLabel: true },
    xAxis: {
      type: 'category',
      data: faixas.map((f) => `F${f.faixa}\n${f.faixa_label}`),
      axisLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 10 }
    },
    yAxis: {
      type: 'value', min: 92, max: 100, name: 'ID (%)', nameTextStyle: { color: p.text, fontSize: 10 },
      axisLabel: { color: p.text, fontSize: 10, formatter: (v) => `${v}%` },
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } }
    },
    series: [
      { name: 'Referência 2022 (%)', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#7997ae', borderRadius: [3, 3, 0, 0] }, data: faixas.map((f) => Number(f.id_ref_2022_pct.toFixed(3))) },
      { name: 'Projeção 2028 (%)', type: 'bar', barMaxWidth: 26, itemStyle: { color: p.primary, borderRadius: [3, 3, 0, 0] }, data: faixas.map((f) => (f.id_proj_2028_pct != null ? Number(f.id_proj_2028_pct.toFixed(3)) : null)) }
    ]
  }, true);

  const ordCtg = [...ctgRows].sort((a, b) => ((a.delta_proj_pp ?? a.delta_atual_pp ?? 0) - (b.delta_proj_pp ?? b.delta_atual_pp ?? 0)));
  state.chartCtg.setOption({
    animationDuration: 300,
    textStyle: { fontFamily: 'Inter, sans-serif' },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        const row = ordCtg[items[0]?.dataIndex];
        const note = row?.cod_ceg === CEG_JUPIA
          ? 'Jupiá possui ref. específica MME 709/2022 (91,076%); linha mostra Faixa 3 para referência.'
          : '';
        return renderTooltipCard({
          title: row?.usina || items[0]?.axisValue || '',
          badge: row?.faixa ? `Faixa ${row.faixa}` : '',
          rows: items.map((it) => ({
            label: it.seriesName,
            value: it.value == null ? '—' : `${fmtNum(it.value, 4)}%`,
            color: typeof it.color === 'string' ? it.color : ''
          })),
          note,
          isDark: p.dark
        });
      }
    },
    legend: { top: 2, left: 10, right: 10, type: 'scroll', textStyle: { color: p.text, fontSize: 11 } },
    grid: { top: 40, left: 14, right: 16, bottom: 26, containLabel: true },
    xAxis: {
      type: 'category',
      data: ordCtg.map((r) => r.sigla),
      axisLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 10 }
    },
    yAxis: {
      type: 'value',
      min: (v) => Math.max(85, Math.floor(v.min - 2)),
      max: 100,
      name: 'ID (%)',
      nameTextStyle: { color: p.text, fontSize: 10 },
      axisLabel: { color: p.text, fontSize: 10, formatter: (v) => `${v}%` },
      splitLine: { lineStyle: { color: p.grid, type: 'dashed' } }
    },
    series: [
      {
        name: 'ID Atual (60m)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: p.primary, borderRadius: [3, 3, 0, 0] },
        data: ordCtg.map((r) => r.id_atual_pct)
      },
      {
        name: 'ID Projetado (+24m c/ Paradas)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: '#2db5ac', borderRadius: [3, 3, 0, 0] },
        data: ordCtg.map((r) => r.id_proj24_pct)
      },
      {
        name: 'Faixa 2028 (%)',
        type: 'scatter',
        symbol: 'rect',
        symbolSize: [24, 4],
        z: 6,
        itemStyle: { color: '#f59721' },
        data: ordCtg.map((r) => (r.id_faixa28_pct != null ? Number(r.id_faixa28_pct.toFixed(2)) : null))
      }
    ]
  }, true);
}

function renderFaixasTable() {
  const tbody = document.querySelector('#proj-faixas-body');
  const rows = state.computed.faixas.map((f) => {
    const tr = document.createElement('tr');
    const cols = [
      `Faixa ${f.faixa}`,
      f.faixa_label,
      String(f.ugs_sin),
      String(f.usinas_sin),
      `${fmtNum(f.teifa_proj_pct, 3)}%`,
      `${fmtNum(f.teip_proj_pct, 3)}%`,
      `${fmtNum(f.id_proj_2028_pct, 3)}%`,
      `${fmtNum(f.id_ref_2022_pct, 3)}%`,
      f.delta_2028_2022_pp != null ? `${f.delta_2028_2022_pp >= 0 ? '+' : ''}${fmtNum(f.delta_2028_2022_pp, 3)}` : '—'
    ];
    cols.forEach((val, idx) => {
      const td = document.createElement('td');
      td.textContent = val;
      if (idx === 8 && f.delta_2028_2022_pp != null) {
        td.className = f.delta_2028_2022_pp > 0 ? 'proj-pos' : 'proj-neg';
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

function renderCtgTable() {
  const tbody = document.querySelector('#proj-ctg-body');
  const ctgRows = state.computed.ctgRows;
  document.querySelector('#proj-ctg-count').textContent = `${ctgRows.length} UHE(s)`;
  const trs = [];
  const polos = [...new Set([...POLOS_ORDEM, ...ctgRows.map((r) => r.polo).filter(Boolean)])];

  for (const polo of polos) {
    const grp = ctgRows.filter((r) => r.polo === polo);
    if (!grp.length) continue;
    const grpTr = document.createElement('tr');
    grpTr.className = 'proj-group-row';
    const grpTd = document.createElement('td');
    grpTd.colSpan = 11;
    grpTd.textContent = polo;
    grpTr.append(grpTd);
    trs.push(grpTr);

    for (const r of grp) {
      const tr = document.createElement('tr');
      const folga = r.delta_proj_pp;
      const cols = [
        `${r.usina} (${r.sigla})`,
        String(r.qtde_ugs),
        `Faixa ${r.faixa}`,
        r.teifa_pct != null ? `${fmtNum(r.teifa_pct, 3)}%` : '—',
        r.teip_pct != null ? `${fmtNum(r.teip_pct, 3)}%` : '—',
        `${fmtNum(r.id_mme22_pct, 4)}%`,
        r.id_faixa28_pct != null ? `${fmtNum(r.id_faixa28_pct, 3)}%` : '—',
        r.id_atual_pct != null ? `${fmtNum(r.id_atual_pct, 4)}%` : '—',
        r.id_proj24_pct != null ? `${fmtNum(r.id_proj24_pct, 4)}%` : '—',
        r.fid_proj24 != null ? fmtNum(r.fid_proj24, 6) : '—',
        folga != null ? `${folga >= 0 ? '+' : ''}${fmtNum(folga, 3)} p.p.` : '—'
      ];
      cols.forEach((val, idx) => {
        const td = document.createElement('td');
        td.textContent = val;
        if (idx === 10 && folga != null) td.className = folga >= 0 ? 'proj-neg' : 'proj-pos';
        tr.append(td);
      });
      trs.push(tr);
    }
  }
  tbody.replaceChildren(...trs);
}

function renderValidacaoTable() {
  const tbody = document.querySelector('#proj-validacao-body');
  const rows = (state.dados.validacao_2022 || []).map((v) => {
    const tr = document.createElement('tr');
    const cols = [
      `Faixa ${v.faixa}`,
      `${v.teto_mw} MW`,
      String(v.ugs_publ),
      String(v.ugs_base),
      `${fmtNum(v.teif_publ_pct, 3)}%`,
      `${fmtNum(v.teif_calc_pct, 3)}%`,
      `${fmtNum(v.ip_publ_pct, 3)}%`,
      `${fmtNum(v.ip_calc_pct, 3)}%`,
      `${fmtNum(v.id_publ_pct, 3)}%`,
      `${fmtNum(v.id_calc_pct, 3)}%`,
      v.resultado
    ];
    cols.forEach((val, idx) => {
      const td = document.createElement('td');
      if (idx === 10) {
        const badge = document.createElement('span');
        badge.className = `proj-badge ${val === 'REPRODUZ' ? 'proj-badge-ok' : 'proj-badge-warn'}`;
        badge.textContent = val;
        td.append(badge);
      } else {
        td.textContent = val;
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

function renderSinTable() {
  const tbody = document.querySelector('#proj-sin-body');
  const busca = state.sinBusca.trim().toLowerCase();
  const faixaFiltro = state.sinFaixaFiltro !== '' ? Number(state.sinFaixaFiltro) : null;
  const statusFiltro = state.sinStatusFiltro;

  const todas = state.computed.sinUsinas.map((u) => ({
    ...u,
    displayName: u.usina_cadastro || u.usina || u.usina_ons || '—',
    ...evaluateSinPlant(u)
  }));
  const totalAtivas = todas.filter((u) => u.ativa).length;
  const totalUgsAtivas = todas.filter((u) => u.ativa).reduce((s, u) => s + (u.ugs || 0), 0);
  const totalAlteradas = todas.filter((u) => u.alterada).length;

  const filtered = todas
    .filter((u) => faixaFiltro === null || u.faixa === faixaFiltro)
    .filter((u) => {
      if (statusFiltro === 'ativas') return u.ativa;
      if (statusFiltro === 'fora') return !u.ativa;
      if (statusFiltro === 'alteradas') return u.alterada;
      if (statusFiltro === 'ctg') return Boolean(u.usina_ctg);
      return true;
    })
    .filter((u) => {
      if (!busca) return true;
      const alvo = `${u.id_sin} ${u.displayName} ${u.usina_ons || ''} ${u.cod_ceg || ''}`.toLowerCase();
      return alvo.includes(busca);
    })
    .sort((a, b) => (a.faixa - b.faixa) || a.displayName.localeCompare(b.displayName, 'pt-BR'));

  document.querySelector('#proj-sin-summary').textContent =
    `Ativas no cálculo: ${totalAtivas} usinas (${totalUgsAtivas} UGs)`
    + (totalAlteradas ? ` · ${totalAlteradas} alteração(ões) de simulação` : ' · Configuração padrão SIN')
    + ` · Exibindo ${filtered.length} de ${todas.length} registros.`;

  const rows = filtered.map((u) => {
    const tr = document.createElement('tr');
    if (u.alterada) tr.className = 'proj-row-override';

    const tdChk = document.createElement('td');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = u.ativa;
    chk.disabled = !u.elegivelTecnico;
    chk.setAttribute('aria-label', `Incluir ${u.displayName} no cálculo`);
    chk.addEventListener('change', () => {
      state.overrides[u.id_sin] = chk.checked;
      recalculateAndRender();
    });
    tdChk.append(chk);
    tr.append(tdChk);

    const tdNome = document.createElement('td');
    tdNome.textContent = u.displayName;
    if (u.usina_ctg) {
      const tag = document.createElement('span');
      tag.className = 'proj-badge proj-badge-ctg';
      tag.textContent = 'CTG';
      tdNome.append(tag);
    }
    tr.append(tdNome);

    const teifaAj = Number.isFinite(u.teifa_pct) ? Math.min(100, u.teifa_pct * state.fatorTeif) : null;
    const teipAj = Number.isFinite(u.teip_pct) ? Math.min(100, u.teip_pct * state.fatorTeip) : null;
    const idAj = teifaAj !== null && teipAj !== null ? 100 * (1 - teifaAj / 100) * (1 - teipAj / 100) : null;

    let sitText;
    let sitClass = 'proj-badge-neutral';
    if (!u.elegivelTecnico) {
      sitText = u.faixa < 1 || u.faixa > 5 ? 'Sem faixa (1–5)' : u.ugs <= 0 ? 'Sem UGs' : 'Sem taxa ONS';
    } else if (u.alterada && u.ativa) {
      sitText = 'Inserida (sim.)';
      sitClass = 'proj-badge-ctg';
    } else if (u.alterada && !u.ativa) {
      sitText = 'Retirada (sim.)';
      sitClass = 'proj-badge-warn';
    } else if (u.ativa) {
      sitText = 'Ativa';
      sitClass = 'proj-badge-ok';
    } else {
      sitText = u.excluida ? 'Excluída padrão' : !u.incluida ? 'Fora do cadastro' : 'Motorização < 60m';
    }

    [
      u.cod_ceg || '—',
      u.faixa >= 1 && u.faixa <= 5 ? `Faixa ${u.faixa}` : '—',
      String(u.ugs || 0),
      u.pot_unit_mw != null ? fmtNum(u.pot_unit_mw, 1) : '—',
      fmtDia(u.motorizacao),
      teifaAj != null ? `${fmtNum(teifaAj, 3)}%` : '—',
      teipAj != null ? `${fmtNum(teipAj, 3)}%` : '—',
      idAj != null ? `${fmtNum(idAj, 3)}%` : '—'
    ].forEach((val) => {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    });

    const tdSit = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `proj-badge ${sitClass}`;
    badge.textContent = sitText;
    tdSit.append(badge);
    tr.append(tdSit);

    return tr;
  });
  tbody.replaceChildren(...rows);
}

async function loadData() {
  showBanner('Carregando projeção SIN 2028 e plano de manutenções...');
  const dados = await getJson('/api/id-ref-projection');
  state.dados = dados;
  document.querySelector('#proj-ons-base').textContent = dados.mes_base || '—';
  const meses = dados.sin_meses || [];
  const mesSelect = document.querySelector('#proj-mes-corte');
  mesSelect.replaceChildren(...meses.map((m) => new Option(fmtMes(m), m)));
  state.mesCorte = meses[0] || dados.mes_base;
  mesSelect.value = state.mesCorte || '';
  showBanner(dados.sql_aviso || '');
  recalculateAndRender();
}

function bindEvents() {
  document.querySelector('#proj-refresh').addEventListener('click', () => void loadData());
  document.querySelector('#proj-mes-corte').addEventListener('change', (e) => {
    state.mesCorte = e.target.value;
    recalculateAndRender();
  });
  let sliderTimer = null;
  const scheduleRecalculate = () => {
    clearTimeout(sliderTimer);
    sliderTimer = setTimeout(recalculateAndRender, 60);
  };
  document.querySelector('#proj-fator-teif').addEventListener('input', (e) => {
    state.fatorTeif = Number(e.target.value);
    document.querySelector('#proj-fator-teif-label').textContent = `${fmtNum(state.fatorTeif, 2)}×`;
    scheduleRecalculate();
  });
  document.querySelector('#proj-fator-teip').addEventListener('input', (e) => {
    state.fatorTeip = Number(e.target.value);
    document.querySelector('#proj-fator-teip-label').textContent = `${fmtNum(state.fatorTeip, 2)}×`;
    scheduleRecalculate();
  });
  document.querySelector('#proj-incluir-itaipu').addEventListener('change', (e) => {
    state.incluirItaipu = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#proj-excluir-pimental').addEventListener('change', (e) => {
    state.excluirPimental = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#proj-excluir-belomonte').addEventListener('change', (e) => {
    state.excluirBeloMonte = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#proj-sin-faixa').addEventListener('change', (e) => {
    state.sinFaixaFiltro = e.target.value;
    renderSinTable();
  });
  document.querySelector('#proj-sin-status').addEventListener('change', (e) => {
    state.sinStatusFiltro = e.target.value;
    renderSinTable();
  });
  let searchTimer = null;
  document.querySelector('#proj-sin-search').addEventListener('input', (e) => {
    state.sinBusca = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSinTable, 150);
  });
  document.querySelector('#proj-sin-reset').addEventListener('click', () => {
    state.overrides = {};
    recalculateAndRender();
  });
  document.querySelector('#proj-reset').addEventListener('click', () => {
    state.fatorTeif = 1.0;
    state.fatorTeip = 1.0;
    state.incluirItaipu = true;
    state.excluirPimental = false;
    state.excluirBeloMonte = false;
    state.overrides = {};
    state.mesCorte = state.dados?.sin_meses?.[0] || state.dados?.mes_base;
    document.querySelector('#proj-mes-corte').value = state.mesCorte || '';
    document.querySelector('#proj-fator-teif').value = '1.00';
    document.querySelector('#proj-fator-teip').value = '1.00';
    document.querySelector('#proj-fator-teif-label').textContent = '1,00×';
    document.querySelector('#proj-fator-teip-label').textContent = '1,00×';
    document.querySelector('#proj-incluir-itaipu').checked = true;
    document.querySelector('#proj-excluir-pimental').checked = false;
    document.querySelector('#proj-excluir-belomonte').checked = false;
    recalculateAndRender();
  });
  window.addEventListener('themechange', renderCharts);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      state.chartFaixas?.resize();
      state.chartCtg?.resize();
    }, 120);
  });
}

async function init() {
  replaceLocalIcons();
  state.chartFaixas = window.echarts.init(document.querySelector('#proj-chart-faixas'));
  state.chartCtg = window.echarts.init(document.querySelector('#proj-chart-ctg'));
  bindEvents();
  try {
    await Promise.all([initializeAuthenticatedPage(), loadData()]);
  } catch (error) {
    showBanner(error.message || 'Não foi possível carregar a Projeção ID Ref.', true);
  }
}

init();

/**
 * Avaliação financeira comparativa e memória de cálculo (exclusivo AjI) para o Comparador de Cenários.
 * Restrito exclusivamente às UHEs Ilha Solteira e Jupiá, com projeção de GAG pelo IPCA histórico até 2047.
 * Demais usinas não exibem o card financeiro.
 */

import {
  AJI_CONCESSION_END_YEAR,
  CALC_VERSION,
  DEFAULT_ID_REF_AJI,
  aggregateAjiTotals,
  calculateAjiCycle,
  computeHistoricalIpcaRate,
  ensureAjiCyclesToConcessionEnd,
  findAjiCycleForCutoff,
  isAjiEligible,
  roundBrl,
  tariffCycleFromCutoff
} from './fid-financial-engine.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

function fmtBrlCompact(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const num = Number(value);
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  if (abs >= 1e6) {
    return `${sign}R$ ${(abs / 1e6).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mi`;
  }
  return `${sign}R$ ${abs.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSignedBrlCompact(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const num = Number(value);
  if (Math.abs(num) < 0.005) return 'R$ 0,00';
  return `${num > 0 ? '+' : ''}${fmtBrlCompact(num)}`;
}

function fmtPct(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${(Number(value) * 100).toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}%`;
}

function fmtMonthShort(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return String(ym || '—');
  const names = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  return `${names[Number(m[2]) - 1] || m[2]}/${m[1].slice(-2)}`;
}

function resolveAjiPlantMeta(codCeg, dados) {
  const ssot = dados?.financeiro_ssot || {};
  const usinaCatalog = (dados?.usinas || []).find((u) => u.cod_ceg === codCeg) || null;
  const rawCycles = (ssot.aji_ciclos || []).filter((c) => c.cod_ceg === codCeg);
  const ajiCiclos = ensureAjiCyclesToConcessionEnd(rawCycles, {
    endCycleStartYear: ssot.fim_concessao_ano || AJI_CONCESSION_END_YEAR,
    codCeg,
    useFallbackSeed: true
  });
  const ipcaRate = ssot.ipca_historico_anual ?? computeHistoricalIpcaRate(ajiCiclos);

  return {
    cod_ceg: codCeg,
    nome: usinaCatalog?.usina || codCeg,
    aplica_aji: isAjiEligible({ cod_ceg: codCeg }),
    aji_ciclos: ajiCiclos,
    ipca_historico_anual: ipcaRate,
    fim_concessao_ano: ssot.fim_concessao_ano || AJI_CONCESSION_END_YEAR,
    data_revision: ssot.data_revision || 'REF_IPCA'
  };
}

function evaluateAjiForItem(item, plantMeta, fatorPrecisao = 4) {
  const rows = item?.slice?.rows || [];
  const decRows = rows.filter((r) => String(r.mes || '').endsWith('-12'));
  const cycles = [];

  for (const row of decRows) {
    const mapped = tariffCycleFromCutoff(row.mes);
    if (!mapped) continue;
    const cicloDb = findAjiCycleForCutoff(plantMeta.aji_ciclos, plantMeta.cod_ceg, row.mes, {
      endCycleStartYear: plantMeta.fim_concessao_ano
    });
    const res = calculateAjiCycle({
      cod_ceg: plantMeta.cod_ceg,
      aplica_aji: plantMeta.aplica_aji,
      idv: row.id_verificado,
      ciclo: cicloDb,
      corte_mes: row.mes,
      fator_precisao: fatorPrecisao
    });
    cycles.push({
      mes: row.mes,
      ciclo_label: mapped.ciclo_label,
      ...res
    });
  }

  const total = aggregateAjiTotals(cycles);
  return { cycles, total };
}

function statusTagForCycle(cycle) {
  if (cycle.status === 'PROJETADO_IPCA') return 'IPCA';
  if (cycle.status === 'PROJETADO_FCST' || cycle.flag_projetado) return 'FCST';
  if (cycle.status === 'HOMOLOGADO_CORP') return 'CORP';
  if (cycle.status === 'PENDENTE') return 'PEND';
  return 'HOM';
}

function buildAjiTooltipHtml({ plantMeta, baseItem, targetItem, baseEval, targetEval, deltaTotalBrl }) {
  const accent = deltaTotalBrl != null && deltaTotalBrl < 0 ? '#c9372c' : (deltaTotalBrl > 0 ? '#0a8748' : '#0066b3');
  const idRefAji = targetEval.cycles[0]?.id_ref_aji ?? DEFAULT_ID_REF_AJI;
  const hasComparison = Boolean(baseItem && targetItem && baseItem.key !== targetItem.key);

  const cycleRowsHtml = targetEval.cycles.map((c) => {
    const baseCycle = baseEval?.cycles?.find((b) => b.ciclo_label === c.ciclo_label) || null;
    const deltaBrl = (hasComparison && c.aji_brl != null && baseCycle?.aji_brl != null)
      ? roundBrl(c.aji_brl - baseCycle.aji_brl)
      : null;
    const statusShort = statusTagForCycle(c);
    const deltaCls = deltaBrl != null && deltaBrl < 0 ? 'cmp-fin-neg' : (deltaBrl > 0 ? 'cmp-fin-pos' : '');
    return `
      <tr>
        <td><strong>${esc(c.ciclo_label)}</strong> <span class="cmp-fin-tag">${statusShort}</span></td>
        <td class="num">${fmtMonthShort(c.mes)}</td>
        <td class="num">${fmtPct(c.idv, 2)}</td>
        <td class="num">${c.aji_brl != null ? fmtBrlCompact(c.aji_brl) : 'PEND'}</td>
        ${hasComparison ? `<td class="num ${deltaCls}">${deltaBrl != null ? fmtSignedBrlCompact(deltaBrl) : '—'}</td>` : ''}
      </tr>
    `;
  }).join('');

  return `
    <div style="--tip-accent:${accent}">
      <div class="gantt-tip-head">
        <div>
          <h4 class="gantt-tip-title">Memória de Cálculo · AjI na RAG</h4>
          <div class="gantt-tip-sub">${esc(plantMeta.nome)} · ${esc(plantMeta.cod_ceg)}</div>
        </div>
        <span class="gantt-tip-badge">AjI · REN 1.033</span>
      </div>

      <div class="gantt-tip-grid">
        <div class="gantt-tip-kv">
          <span>Fórmula auditada</span>
          <strong>ROUND(IDv − ID_ref, 4) × GAG</strong>
        </div>
        <div class="gantt-tip-kv">
          <span>ID ref. AjI (Port. 256/15)</span>
          <strong>${fmtPct(idRefAji, 4)}</strong>
        </div>
        <div class="gantt-tip-kv">
          <span>Cenário avaliado</span>
          <strong>${esc(targetItem?.sc?.nome || '—')}</strong>
        </div>
        <div class="gantt-tip-kv">
          <span>${hasComparison ? 'Cenário base (Δ)' : 'Projeção acumulada'}</span>
          <strong>${hasComparison ? esc(baseItem.sc.nome) : fmtBrlCompact(targetEval.total.total_aji_brl)}</strong>
        </div>
        ${hasComparison ? `
        <div class="gantt-tip-kv">
          <span>Projeção AjI na janela</span>
          <strong>${fmtBrlCompact(targetEval.total.total_aji_brl)}</strong>
        </div>
        <div class="gantt-tip-kv">
          <span>Impacto vs. Base</span>
          <strong class="${deltaTotalBrl < 0 ? 'cmp-fin-neg' : (deltaTotalBrl > 0 ? 'cmp-fin-pos' : '')}">${fmtSignedBrlCompact(deltaTotalBrl)}</strong>
        </div>` : ''}
      </div>

      ${targetEval.cycles.length ? `
      <div class="cmp-fin-mem-table-wrap">
        <table class="cmp-fin-mem-table">
          <thead>
            <tr>
              <th>Ciclo</th>
              <th class="num">Corte</th>
              <th class="num">IDv</th>
              <th class="num">AjI Cen.</th>
              ${hasComparison ? '<th class="num">Δ Base</th>' : ''}
            </tr>
          </thead>
          <tbody>${cycleRowsHtml}</tbody>
        </table>
      </div>` : '<div class="cmp-fin-note">Nenhum corte de dezembro na janela selecionada.</div>'}

      <div class="cmp-fin-note">
        Sem teto (+2,5%) e sem piso (−10%) · Defasagem dez/Y → jul/(Y+1)–jun/(Y+2) ·
        Projeção de GAG até ${plantMeta.fim_concessao_ano} pelo IPCA histórico (${fmtPct(plantMeta.ipca_historico_anual, 2)} a.a.).
        Motor ${esc(CALC_VERSION)} · ${esc(plantMeta.data_revision)}.
      </div>
    </div>
  `;
}

/**
 * Avalia o card financeiro do Comparador de Cenários.
 * Exibido exclusivamente para Ilha Solteira e Jupiá (AjI); oculto para todas as demais usinas.
 */
export function evaluateComparisonFinance({ slicedItems = [], baselineItem = null, dados = {} } = {}) {
  const visible = slicedItems.filter((x) => x.visible && x.slice?.rows?.length);
  if (!visible.length) {
    return {
      visible: false,
      mode: 'HIDDEN',
      eyebrow: '',
      mainValue: '—',
      subText: '',
      tone: '',
      tooltipHtml: ''
    };
  }

  const distinctCegs = [...new Set(visible.map((x) => x.sc?.cod_ceg).filter(Boolean))];
  if (distinctCegs.length !== 1 || !isAjiEligible({ cod_ceg: distinctCegs[0] })) {
    return {
      visible: false,
      mode: 'HIDDEN',
      cod_ceg: distinctCegs.length === 1 ? distinctCegs[0] : null,
      eyebrow: '',
      mainValue: '—',
      subText: '',
      tone: '',
      tooltipHtml: ''
    };
  }

  const codCeg = distinctCegs[0];
  const plantMeta = resolveAjiPlantMeta(codCeg, dados);
  const baseItem = (baselineItem && visible.some((x) => x.key === baselineItem.key))
    ? baselineItem
    : visible[0];
  const others = visible.filter((x) => x.key !== baseItem.key);

  const baseEval = evaluateAjiForItem(baseItem, plantMeta);
  if (!others.length) {
    const proj = baseEval.total.total_aji_brl;
    const lastCycle = baseEval.cycles.at(-1)?.ciclo_label || '—';
    const tag = baseEval.total.has_ipca_projetado
      ? ' · [IPCA HIST.]'
      : (baseEval.total.flag_projetado ? ' · [PROJETADO]' : '');
    return {
      visible: true,
      mode: 'AJI_SINGLE',
      cod_ceg: codCeg,
      eyebrow: 'PROJEÇÃO FINANCEIRA · AjI (RAG)',
      mainValue: proj != null ? fmtBrlCompact(proj) : (baseEval.total.has_pendente ? 'PENDENTE' : '—'),
      subText: baseEval.cycles.length
        ? `Projeção AjI até ${lastCycle} (${baseEval.cycles.length} ciclos)${tag}`
        : 'Sem corte de dezembro na janela selecionada.',
      tone: proj != null ? (proj >= 0 ? 'ok' : 'alert') : '',
      baseEval,
      targetEval: baseEval,
      deltaTotalBrl: null,
      projecaoTotalBrl: proj,
      tooltipHtml: buildAjiTooltipHtml({
        plantMeta, baseItem: null, targetItem: baseItem, baseEval: null, targetEval: baseEval, deltaTotalBrl: null
      })
    };
  }

  const evaluatedOthers = others.map((item) => {
    const ev = evaluateAjiForItem(item, plantMeta);
    const delta = (ev.total.total_aji_brl != null && baseEval.total.total_aji_brl != null)
      ? roundBrl(ev.total.total_aji_brl - baseEval.total.total_aji_brl)
      : null;
    return { item, ev, delta };
  });
  evaluatedOthers.sort((a, b) => (a.delta ?? 0) - (b.delta ?? 0));
  const chosen = evaluatedOthers[0];
  const lastCycle = chosen.ev.cycles.at(-1)?.ciclo_label || '—';
  const projBrl = chosen.ev.total.total_aji_brl;
  const tag = chosen.ev.total.has_ipca_projetado
    ? ' · [IPCA HIST.]'
    : (chosen.ev.total.flag_projetado ? ' · [PROJETADO]' : '');
  const tone = chosen.delta != null ? (chosen.delta < -0.01 ? 'alert' : (chosen.delta > 0.01 ? 'ok' : '')) : '';

  return {
    visible: true,
    mode: 'AJI_COMPARE',
    cod_ceg: codCeg,
    eyebrow: 'VARIAÇÃO FINANCEIRA · AjI (RAG)',
    mainValue: chosen.delta != null ? fmtSignedBrlCompact(chosen.delta) : (chosen.ev.total.has_pendente ? 'PENDENTE' : '—'),
    subText: projBrl != null
      ? `Projeção AjI até ${lastCycle}: ${fmtBrlCompact(projBrl)} (${chosen.item.sc.nome})${tag}`
      : 'Sem ciclos de corte na janela.',
    tone,
    baseItem,
    targetItem: chosen.item,
    baseEval,
    targetEval: chosen.ev,
    deltaTotalBrl: chosen.delta,
    projecaoTotalBrl: projBrl,
    tooltipHtml: buildAjiTooltipHtml({
      plantMeta, baseItem, targetItem: chosen.item, baseEval, targetEval: chosen.ev, deltaTotalBrl: chosen.delta
    })
  };
}

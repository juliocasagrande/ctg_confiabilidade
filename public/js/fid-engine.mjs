/**
 * Motor matemático de disponibilidade (TEIFa, TEIP, ID, FID), projeção em janela móvel
 * de 60 meses, margem de segurança (Headroom) e projeção SIN 2028 por faixas.
 *
 * Portado integralmente de disponibilidade_ctg/scripts/painel/motor.js (fonte da verdade).
 * Meses são sempre strings 'YYYY-MM', sem fuso horário local.
 */

export const CAMPOS = ['HDP', 'HDF', 'HEDP', 'HEDF', 'HRD', 'HDCE'];

export const mesDe = (valor) => String(valor).slice(0, 7);

export function moverMes(mes, deslocamento) {
  const [ano, numero] = mesDe(mes).split('-').map(Number);
  const total = ano * 12 + numero - 1 + deslocamento;
  return `${Math.floor(total / 12)}-${String(((total % 12) + 12) % 12 + 1).padStart(2, '0')}`;
}

export function horasMes(mes) {
  const [a, m] = mesDe(mes).split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).getUTCDate() * 24;
}

export function indicadores(nf, df, np, dp, idRef, valido) {
  const teifa = valido && df > 0 ? nf / df : null;
  const teip = valido && dp > 0 ? np / dp : null;
  const id = teifa !== null && teip !== null ? (1 - teifa) * (1 - teip) : null;
  const fid = id !== null && idRef > 0 ? id / idRef : null;
  return {
    teifa,
    teip,
    id_verificado: id,
    fid_bruto: fid,
    fid_mra: fid === null ? null : Math.min(1, fid)
  };
}

export function projetar(dados, ceg, horizonte, edicoes = {}, idRef = undefined, mesBase = undefined) {
  if (!Number.isInteger(horizonte) || horizonte < 1) {
    throw new Error('Informe um horizonte válido (mínimo 1 mês).');
  }
  const usina = (dados.usinas || []).find((u) => u.cod_ceg === ceg);
  if (!usina) throw new Error('Selecione uma usina para simular.');
  if (idRef === undefined) idRef = usina.id_referencia;
  if (!Number.isFinite(idRef) || idRef <= 0 || idRef > 1) {
    throw new Error('O ID de referência deve ser maior que 0 e até 100%.');
  }
  const base = mesBase ? mesDe(mesBase) : dados.mes_base;
  let ugs = (dados.horas || [])
    .filter((u) => u.cod_ceg === ceg && mesDe(u.data) === base)
    .map((u) => ({ ug: u.ug, potencia_mw: u.potencia_ug_mw }));
  if (!ugs.length) {
    ugs = (dados.horas || [])
      .filter((u) => u.cod_ceg === ceg && mesDe(u.data) === dados.mes_base)
      .map((u) => ({ ug: u.ug, potencia_mw: u.potencia_ug_mw }));
  }
  if (!ugs.length || ugs.some((u) => !Number.isFinite(u.potencia_mw) || u.potencia_mw <= 0)) {
    throw new Error('Potência das UGs incompleta.');
  }
  const potMedia = ugs.reduce((s, u) => s + u.potencia_mw, 0) / ugs.length;
  const serie = (dados.mensal || [])
    .filter((m) => m.cod_ceg === ceg && mesDe(m.mes) <= base)
    .map((m) => ({
      mes: mesDe(m.mes),
      valido: m.mes_valido,
      nf: m.numerador_teifa,
      df: m.denominador_teifa,
      np: m.numerador_teip,
      dp: m.denominador_teip
    }));
  const resultados = [];
  const plano = [];
  for (let i = 1; i <= horizonte; i += 1) {
    const mes = moverMes(base, i);
    const hp = horasMes(mes);
    let nf = 0;
    let df = 0;
    let np = 0;
    let dp = 0;
    for (const ug of ugs) {
      const entrada = edicoes[`${mes}|${ug.ug}`] || {};
      const horas = {};
      for (const campo of CAMPOS) {
        const valor = entrada[campo] ?? 0;
        if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0) {
          throw new Error(`UG ${ug.ug}, ${mes}: ${campo} inválido.`);
        }
        horas[campo] = valor;
      }
      const usadas = CAMPOS.reduce((s, c) => s + horas[c], 0);
      if (usadas > hp + 1e-7) {
        throw new Error(`UG ${ug.ug}, ${mes}: a soma das horas supera HP (${hp} h).`);
      }
      const hs = Math.max(0, hp - usadas);
      const p = ug.potencia_mw;
      nf += p * (horas.HDF + horas.HEDF);
      df += p * (horas.HDF + horas.HEDF + hs + horas.HDCE + horas.HRD);
      np += p * (horas.HDP + horas.HEDP);
      dp += p * hp;
      plano.push({ mes, ug: ug.ug, potencia_ug_mw: p, ...horas, HP: hp, HS: hs });
    }
    serie.push({ mes, valido: true, nf, df, np, dp });
    const inicio = moverMes(mes, -59);
    let validos = 0;
    let NF = 0;
    let DF = 0;
    let NP = 0;
    let DP = 0;
    for (let j = serie.length - 1; j >= 0; j -= 1) {
      const m = serie[j];
      if (m.mes < inicio) break;
      if (m.mes <= mes) {
        if (m.valido) validos += 1;
        NF += m.nf ?? 0;
        DF += m.df ?? 0;
        NP += m.np ?? 0;
        DP += m.dp ?? 0;
      }
    }
    const janelaValida = validos === 60;
    const margemJanela = calcularMargemJanela(NF, DF, NP, DP, idRef, potMedia, janelaValida);
    resultados.push({
      mes,
      mes_inicio_historico: inicio,
      mes_referencia_contabil: moverMes(mes, 1),
      mes_excluido: moverMes(mes, -60),
      meses_validos: validos,
      id_referencia: idRef,
      ...indicadores(NF, DF, NP, DP, idRef, janelaValida),
      margem_horas_hdp_ug_media: margemJanela ? margemJanela.margem_horas_hdp_ug_media : null,
      margem_horas_hdf_ug_media: margemJanela ? margemJanela.margem_horas_hdf_ug_media : null
    });
  }
  return { resultados, plano };
}

/**
 * Converte paradas programadas mensais em mapa { "YYYY-MM|ug": { HDP, HRD, HDCE } }.
 */
export function construirEdicoesPlano(dados, ceg, horizonte, opcoes = {}) {
  const incluirMod = opcoes.incluirMod !== false;
  const incluirMpp = opcoes.incluirMpp !== false;
  const incluirOutros = opcoes.incluirOutros !== false;
  const aplicarExpurgos = opcoes.aplicarExpurgos !== false;
  const base = opcoes.mesBase ? mesDe(opcoes.mesBase) : dados.mes_base;
  const lista = dados.manutencoes_mensal || [];
  const mesInicio = moverMes(base, 1);
  const mesFim = moverMes(base, horizonte);
  let ugsBase = (dados.horas || []).filter((u) => u.cod_ceg === ceg && mesDe(u.data) === base).map((u) => u.ug);
  if (!ugsBase.length) {
    ugsBase = (dados.horas || []).filter((u) => u.cod_ceg === ceg && mesDe(u.data) === dados.mes_base).map((u) => u.ug);
  }
  const ugsValidos = new Set(ugsBase);
  const edicoes = {};
  for (const item of lista) {
    if (item.cod_ceg !== ceg) continue;
    if (!ugsValidos.has(item.ug)) continue;
    const m = mesDe(item.mes);
    if (m < mesInicio || m > mesFim) continue;
    const soMod = item.tem_mod && !item.tem_mpp && String(item.tipos_manut || '').trim() === 'MOD';
    const soMpp = item.tem_mpp && !item.tem_mod && !String(item.tipos_manut || '').split(',').some((t) => {
      const s = t.trim();
      return s && !s.startsWith('MPP');
    });
    if (soMod && !incluirMod) continue;
    if (soMpp && !incluirMpp) continue;
    if (!item.tem_mod && !item.tem_mpp && !incluirOutros) continue;

    const hp = horasMes(m);
    const hdpRaw = Math.max(0, Number(item.hdp_programado) || 0);
    const hrdRaw = Math.max(0, Number(item.hrd_expurgado) || 0);
    const hdceRaw = Math.max(0, Number(item.hdce_expurgado) || 0);

    if (aplicarExpurgos) {
      const hdce = Number(Math.min(hp, hdceRaw).toFixed(2));
      const hrd = Number(Math.min(Math.max(0, hp - hdce), hrdRaw).toFixed(2));
      const hdp = Number(Math.min(Math.max(0, hp - hdce - hrd), hdpRaw).toFixed(2));
      const slot = {};
      if (hdp > 0) slot.HDP = hdp;
      if (hrd > 0) slot.HRD = hrd;
      if (hdce > 0) slot.HDCE = hdce;
      if (Object.keys(slot).length) {
        edicoes[`${m}|${item.ug}`] = slot;
      }
    } else {
      const bruto = Math.min(hp, hdpRaw + hrdRaw + hdceRaw);
      const hdp = Number(bruto.toFixed(2));
      if (hdp > 0) {
        edicoes[`${m}|${item.ug}`] = { HDP: hdp };
      }
    }
  }
  return edicoes;
}

/**
 * Calcula a margem de segurança (Headroom FID = 1,000) em horas e dias de 1 UG média
 * a partir dos somatórios da janela móvel de 60 meses (NF, DF, NP, DP).
 */
export function calcularMargemJanela(NF, DF, NP, DP, idRef, potMedia, valido = true) {
  if (!valido || !Number.isFinite(DF) || !Number.isFinite(DP) || DF <= 0 || DP <= 0 || !Number.isFinite(potMedia) || potMedia <= 0) {
    return null;
  }

  const teifa = NF / DF;
  const teip = NP / DP;
  const idAtual = (1 - teifa) * (1 - teip);

  let margemMwhHdp = 0;
  if (Math.abs(idAtual - idRef) > 1e-12) {
    let lo = -NP;
    let hi = Math.min(DF - NF - 1, DP - NP);
    for (let it = 0; it < 60; it += 1) {
      const mid = (lo + hi) / 2;
      const val = (1 - NF / (DF - mid)) * (1 - (NP + mid) / DP);
      if (val > idRef) lo = mid;
      else hi = mid;
    }
    margemMwhHdp = (lo + hi) / 2;
  }

  const teifaMax = 1 - idRef / Math.max(1e-9, 1 - teip);
  const margemMwhHdf = DF * teifaMax - NF;

  return {
    id_atual: idAtual,
    id_ref: idRef,
    fid_atual: idAtual / idRef,
    margem_horas_hdp_ug_media: margemMwhHdp / potMedia,
    margem_horas_hdf_ug_media: margemMwhHdf / potMedia,
    margem_dias_hdp_ug_media: margemMwhHdp / (potMedia * 24),
    margem_dias_hdf_ug_media: margemMwhHdf / (potMedia * 24)
  };
}

/**
 * Calcula a margem de segurança (Headroom FID >= 1,000) em horas e dias de 1 UG média.
 */
export function calcularMargemHoras(dados, ceg, mesAlvo, edicoes = {}, idRef = undefined) {
  const usina = (dados.usinas || []).find((u) => u.cod_ceg === ceg);
  if (!usina) return null;
  if (idRef === undefined) idRef = usina.id_referencia;
  const ugs = (dados.horas || [])
    .filter((u) => u.cod_ceg === ceg && mesDe(u.data) === dados.mes_base)
    .map((u) => ({ ug: u.ug, potencia_mw: u.potencia_ug_mw }));
  if (!ugs.length) return null;
  const potMedia = ugs.reduce((s, u) => s + u.potencia_mw, 0) / ugs.length;
  const potTotal = ugs.reduce((s, u) => s + u.potencia_mw, 0);

  const [a0, m0] = mesDe(dados.mes_base).split('-').map(Number);
  const [a1, m1] = mesDe(mesAlvo).split('-').map(Number);
  const horizonte = (a1 - a0) * 12 + (m1 - m0);
  if (horizonte < 0) return null;

  const serie = (dados.mensal || [])
    .filter((m) => m.cod_ceg === ceg)
    .map((m) => ({
      mes: mesDe(m.mes),
      valido: m.mes_valido,
      nf: m.numerador_teifa,
      df: m.denominador_teifa,
      np: m.numerador_teip,
      dp: m.denominador_teip
    }));
  for (let i = 1; i <= horizonte; i += 1) {
    const m = moverMes(dados.mes_base, i);
    const hp = horasMes(m);
    let nf = 0;
    let df = 0;
    let np = 0;
    let dp = 0;
    for (const ug of ugs) {
      const ent = edicoes[`${m}|${ug.ug}`] || {};
      const HDP = ent.HDP || 0;
      const HDF = ent.HDF || 0;
      const HEDP = ent.HEDP || 0;
      const HEDF = ent.HEDF || 0;
      const HRD = ent.HRD || 0;
      const HDCE = ent.HDCE || 0;
      const hs = Math.max(0, hp - (HDP + HDF + HEDP + HEDF + HRD + HDCE));
      const p = ug.potencia_mw;
      nf += p * (HDF + HEDF);
      df += p * (HDF + HEDF + hs + HDCE + HRD);
      np += p * (HDP + HEDP);
      dp += p * hp;
    }
    serie.push({ mes: m, valido: true, nf, df, np, dp });
  }
  const inicio = moverMes(mesAlvo, -59);
  const janela = serie.filter((m) => m.mes >= inicio && m.mes <= mesAlvo);
  if (janela.filter((m) => m.valido).length !== 60) return null;
  const NF = janela.reduce((s, m) => s + (m.nf || 0), 0);
  const DF = janela.reduce((s, m) => s + (m.df || 0), 0);
  const NP = janela.reduce((s, m) => s + (m.np || 0), 0);
  const DP = janela.reduce((s, m) => s + (m.dp || 0), 0);
  const margem = calcularMargemJanela(NF, DF, NP, DP, idRef, potMedia, true);
  if (!margem) return null;

  return {
    mes: mesAlvo,
    ...margem,
    pot_media_mw: potMedia,
    pot_total_mw: potTotal
  };
}

/**
 * Recalcula projeção das 5 faixas SIN com fatores TEIF/TEIP e exclusões de sensibilidade.
 */
export function calcularProjecao2028(sinUsinas, ref2022PorFaixa, opcoes = {}) {
  const fatorTeif = Number(opcoes.fatorTeif ?? 1);
  const fatorTeip = Number(opcoes.fatorTeip ?? 1);
  const excluirPimental = Boolean(opcoes.excluirPimental);
  const excluirBeloMonte = Boolean(opcoes.excluirBeloMonte);
  const incluirItaipu = opcoes.incluirItaipu !== undefined ? Boolean(opcoes.incluirItaipu) : true;
  const overrides = opcoes.overrides || {};

  const faixas = [1, 2, 3, 4, 5].map((f) => ({
    faixa: f,
    faixa_label: ref2022PorFaixa[f]?.faixa_label || `Faixa ${f}`,
    id_ref_2022_pct: ref2022PorFaixa[f]?.id_ref_2022_pct ?? 94.5,
    ugs_sin: 0,
    usinas_sin: 0,
    soma_teifa: 0,
    soma_teip: 0
  }));

  for (const u of (sinUsinas || [])) {
    const elegivelTecnico =
      u.faixa >= 1 && u.faixa <= 5 && u.ugs > 0 && Number.isFinite(u.teifa_pct) && Number.isFinite(u.teip_pct);
    let ativa;
    if (Object.prototype.hasOwnProperty.call(overrides, u.id_sin)) {
      ativa = elegivelTecnico && Boolean(overrides[u.id_sin]);
    } else {
      ativa = Boolean(u.valida_calculo);
      if (u.id_sin === 'SIN83-GERAL') {
        ativa = incluirItaipu && elegivelTecnico;
      }
      if (excluirPimental && u.id_sin === 'TAX165') ativa = false;
      if (excluirBeloMonte && u.id_sin === 'SIN76') ativa = false;
    }
    if (!ativa) continue;
    const slot = faixas[u.faixa - 1];
    if (!slot) continue;
    slot.ugs_sin += u.ugs;
    slot.usinas_sin += 1;
    slot.soma_teifa += u.ugs * u.teifa_pct * fatorTeif;
    slot.soma_teip += u.ugs * u.teip_pct * fatorTeip;
  }

  return faixas.map((s) => {
    const teifa = s.ugs_sin > 0 ? Math.min(100, s.soma_teifa / s.ugs_sin) : null;
    const teip = s.ugs_sin > 0 ? Math.min(100, s.soma_teip / s.ugs_sin) : null;
    const id = teifa !== null && teip !== null ? 100 * (1 - teifa / 100) * (1 - teip / 100) : null;
    return {
      faixa: s.faixa,
      faixa_label: s.faixa_label,
      ugs_sin: s.ugs_sin,
      usinas_sin: s.usinas_sin,
      teifa_proj_pct: teifa,
      teip_proj_pct: teip,
      id_proj_2028_pct: id,
      id_ref_2022_pct: s.id_ref_2022_pct,
      delta_2028_2022_pp: id !== null ? id - s.id_ref_2022_pct : null
    };
  });
}

/**
 * Reconstrói a lista de usinas SIN para uma data de corte (YYYY-MM), aplicando taxas
 * oficiais ONS daquela competência e regra dinâmica de motorização <= mes_corte - 59m.
 */
export function resolverSinUsinasNoMes(dados, mesCorte) {
  const lista = dados.sin_usinas || [];
  const hist = dados.sin_taxas_hist;
  const m = mesCorte ? mesDe(mesCorte) : null;
  if (!m || !hist || !Object.prototype.hasOwnProperty.call(hist, m)) {
    return lista;
  }
  const mapa = hist[m] || {};
  const limiteMotorizacao = `${moverMes(m, -59)}-01`;
  return lista.map((u) => {
    const par = mapa[u.id_sin];
    const teifa = par && Number.isFinite(par[0]) ? par[0] : null;
    const teip = par && Number.isFinite(par[1]) ? par[1] : null;
    const idAtual = teifa !== null && teip !== null ? (1 - teifa / 100) * (1 - teip / 100) * 100 : null;
    const motStr = u.motorizacao ? String(u.motorizacao).slice(0, 10) : null;
    const valida = Boolean(
      u.no_painel_base
      && u.incluida
      && !u.excluida
      && u.faixa >= 1
      && u.faixa <= 5
      && u.ugs > 0
      && motStr
      && motStr <= limiteMotorizacao
      && teifa !== null
      && teip !== null
    );
    return {
      ...u,
      mes_ons: `${m}-01`,
      teifa_pct: teifa,
      teip_pct: teip,
      id_atual_pct: idAtual,
      valida_calculo: valida
    };
  });
}

/**
 * Rateia uma manutenção simulada dia-a-dia por mês (YYYY-MM), seguindo o consumo
 * cronológico de expurgo da rotina ONS RO-AO.BR.04 Rev. 47.
 */
export function ratearManutencaoSimulada(evento, opcoes = {}) {
  const iniStr = String(evento?.data_inicio || '').slice(0, 10);
  const fimStr = String(evento?.data_fim || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iniStr) || !/^\d{4}-\d{2}-\d{2}$/.test(fimStr)) {
    throw new Error('Informe datas válidas de início e término.');
  }
  const dIni = new Date(`${iniStr}T00:00:00Z`);
  const dFim = new Date(`${fimStr}T00:00:00Z`);
  if (Number.isNaN(dIni.getTime()) || Number.isNaN(dFim.getTime()) || dFim < dIni) {
    throw new Error('A data de término deve ser igual ou posterior à data de início.');
  }
  const duracaoDias = Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1;
  const retornoDiario = Boolean(evento.retorno_diario);
  const taxaPadrao = retornoDiario ? 12 : 24;
  const horasBrutasRaw =
    evento.horas_brutas !== undefined && evento.horas_brutas !== null && evento.horas_brutas !== ''
      ? Number(evento.horas_brutas)
      : duracaoDias * taxaPadrao;
  if (!Number.isFinite(horasBrutasRaw) || horasBrutasRaw <= 0) {
    throw new Error('A quantidade de horas brutas deve ser maior que zero.');
  }
  const maxBrutas = duracaoDias * 24;
  if (horasBrutasRaw > maxBrutas + 1e-6) {
    throw new Error(`Horas brutas (${horasBrutasRaw.toFixed(1)} h) excedem o limite de 24 h/dia para ${duracaoDias} dia(s) (máx. ${maxBrutas} h).`);
  }
  const horasBrutas = Math.min(maxBrutas, horasBrutasRaw);

  const aplicarExpurgos = opcoes.aplicarExpurgos !== false;
  const expurgada = Boolean(evento.expurgada);
  const expurgoInformado = Math.max(0, Number(evento.expurgo_horas) || 0);
  if (!Number.isFinite(expurgoInformado)) {
    throw new Error('Informe um valor numérico válido para horas de expurgo.');
  }
  const expurgoTotal = expurgada ? Math.min(horasBrutas, expurgoInformado) : 0;
  const indispTotal = Math.max(0, horasBrutas - expurgoTotal);

  const destinoExpurgo = evento.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD';
  const campoImpacto = ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(evento.campo_impacto)
    ? evento.campo_impacto
    : 'HDP';

  const mesMin = opcoes.mesMin ? mesDe(opcoes.mesMin) : null;
  const mesMax = opcoes.mesMax ? mesDe(opcoes.mesMax) : null;

  const taxaDia = Math.min(24, horasBrutas / duracaoDias);
  let expRestante = expurgoTotal;
  const porMes = {};
  let diasNoHorizonte = 0;
  let diasForaHorizonte = 0;

  for (let i = 0; i < duracaoDias; i += 1) {
    const d = new Date(dIni.getTime() + i * 86400000);
    const m = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const expD = Math.min(taxaDia, expRestante);
    const indD = Math.max(0, taxaDia - expD);
    expRestante = Math.max(0, expRestante - expD);

    if ((mesMin && m < mesMin) || (mesMax && m > mesMax)) {
      diasForaHorizonte += 1;
      continue;
    }
    diasNoHorizonte += 1;
    if (!porMes[m]) porMes[m] = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, dias: 0 };
    porMes[m].dias += 1;
    if (aplicarExpurgos) {
      if (expD > 0) porMes[m][destinoExpurgo] += expD;
      if (indD > 0) porMes[m][campoImpacto] += indD;
    } else {
      porMes[m][campoImpacto] += expD + indD;
    }
  }

  const meses = Object.keys(porMes)
    .sort()
    .map((m) => {
      const s = porMes[m];
      const out = { mes: m, dias: s.dias };
      for (const c of CAMPOS) {
        out[c] = Number(s[c].toFixed(2));
      }
      return out;
    });

  const destinoOns =
    !aplicarExpurgos || expurgoTotal <= 1e-6
      ? campoImpacto
      : indispTotal <= 1e-6
        ? destinoExpurgo
        : `${destinoExpurgo} + ${campoImpacto}`;

  return {
    duracao_dias: duracaoDias,
    horas_brutas: Number(horasBrutas.toFixed(2)),
    expurgo_horas: Number(expurgoTotal.toFixed(2)),
    indisponibilidade_horas: Number(indispTotal.toFixed(2)),
    destino_expurgo: expurgoTotal > 0 ? destinoExpurgo : '',
    destino_ons: destinoOns,
    campo_impacto: campoImpacto,
    dias_no_horizonte: diasNoHorizonte,
    dias_fora_horizonte: diasForaHorizonte,
    meses
  };
}

export const MotorCTG = {
  CAMPOS,
  mesDe,
  moverMes,
  horasMes,
  indicadores,
  projetar,
  construirEdicoesPlano,
  calcularMargemJanela,
  calcularMargemHoras,
  calcularProjecao2028,
  resolverSinUsinasNoMes,
  ratearManutencaoSimulada
};

const normalize = value => String(value ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

function weight(stored) {
  const value = stored == null || String(stored).trim() === '' ? null : Number(stored);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Mesma regra no formulário e no servidor; IDs nunca são usados como pesos. */
export function classifyRisk(catalogs, values) {
  const selected = key => (catalogs[key] || []).find(row => String(row.ID) === String(values[key] ?? ''));
  const subsystem = selected('SUBSISTEMA_ID');
  const criticality = normalize(subsystem?.CRITICIDADE);
  const result = { criticality, riskId:null, riskName:'', score:null, error:'' };
  const probability = selected('PROBABILIDADE_ID');
  const consequence = selected('CONSEQUENCIA_ID');
  if (!subsystem || !probability || !consequence) return result;
  const criticalityRow = (catalogs.CRITICIDADE_SUBSISTEMA || []).find(row => normalize(row.CRITICIDADE) === criticality);
  const weights = [weight(probability.PONTUACAO), weight(consequence.PONTUACAO), weight(criticalityRow?.PESO)];
  if (weights.some(value => value === null)) {
    result.error = 'Confira a criticidade do subsistema e os pesos cadastrados para calcular o risco.';
    return result;
  }
  result.score = weights.reduce((product, value) => product * value, 1);
  const risk = (catalogs.RISCO_ID || []).find(row => row.MIN != null && row.MAX != null &&
    result.score >= Number(row.MIN) && result.score <= Number(row.MAX));
  if (!risk) {
    result.error = 'A pontuação não possui uma classificação de risco válida no cadastro.';
    return result;
  }
  result.riskId = risk.ID;
  result.riskName = risk.NOME;
  return result;
}

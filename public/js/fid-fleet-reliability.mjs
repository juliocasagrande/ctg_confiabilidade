function nonNegative(value, field, equipment) {
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${equipment}: ${field} deve ser um número finito não negativo.`);
  }
  return value;
}

function reliability(entry, equipment) {
  return {
    lambda: nonNegative(entry?.lambda, 'lambda', equipment),
    mttrHours: nonNegative(entry?.mttr_h, 'mttr_h', equipment),
    severeLambda: nonNegative(entry?.lambda_severa, 'lambda_severa', equipment),
    severeMttrHours: nonNegative(entry?.mttr_severo_h, 'mttr_severo_h', equipment),
    productivity: nonNegative(entry?.rho, 'rho', equipment) ?? 1
  };
}

export function resolveFleetReliability(units, groups, config) {
  const unitsByNumber = new Map(units.map(({ ug, power }) => {
    const entry = config.confiabilidade_ugs?.[ug];
    const original = reliability({ ...entry, ...entry?.original }, `UG ${ug} original`);
    const modern = reliability({ ...entry, ...entry?.modernizada }, `UG ${ug} modernizada`);
    return [ug, { power, original, modern }];
  }));
  const transformers = groups.map((members) => {
    const id = [...members].sort((a, b) => a - b).join('+');
    return reliability(config.confiabilidade_gsus?.[id], `GSU ${id}`);
  });
  return { unitsByNumber, transformers };
}

export function repairLogMedian(meanHours, sigma) {
  return meanHours === undefined ? undefined : Math.log(meanHours) - sigma ** 2 / 2;
}

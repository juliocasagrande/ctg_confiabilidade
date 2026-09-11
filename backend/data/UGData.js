const dashboard = {
  meta: {
    title: 'Reliability Engineering Dashboard',
    subtitle: 'Unidades Geradoras',
    period: '01/01/2025 - 31/05/2025',
    lastUpdate: '31/05/2025 08:30'
  },
  filters: {
    plants: ['Jupiá', 'Ilha Solteira', 'Porto Primavera', 'Rosana', 'Salto Caxias', 'Machadinho', 'Governador Parigot'],
    units: ['UG01', 'UG02', 'UG03', 'UG04'],
    systems: ['Sistema de Excitação', 'Sistema Hidráulico', 'Sistema de Controle', 'Sistema de Proteção', 'Rolamentos / Mancais', 'Sistema de Refrigeração', 'Sistema Mecânico']
  },
  kpis: [
    { label: 'MTBF (h)', value: '18.742', variation: '▲ 8,6% vs. período anterior', direction: 'up', spark: [16,18,17,17,18,16,17,17,16,16,17,17,17,18,17,17,18,17,18,17,17,18,17,18,17,19,17,18,18,19,18,18,19,18,18,19,18,25,19,18,20,18,19,20] },
    { label: 'MTTR (h)', value: '26,4', variation: '▼ -6,4% vs. período anterior', direction: 'down', spark: [25,24,24,27,25,29,26,25,27,25,26,25,27,28,27,30,27,28,32,29,30,27,29,30,28,34,27,33,28,34,31,35,35,34,36,35,34,35,34,34,34,34,35,34] },
    { label: 'Taxa de Falha', value: '0,53', variation: '▼ -7,0% vs. período anterior', direction: 'down', spark: [18,17,19,18,20,18,20,18,23,18,17,18,18,16,16,15,14,13,12,12,14,14,15,15,16,15,15,16,17,18,19,19,18,18,20,19,24,18,18,20,17,17,17,17] },
    { label: 'Disponibilidade', value: '98,32%', variation: '▲ 1,2 p.p. vs. período anterior', direction: 'up', spark: [18,22,19,18,20,18,21,20,23,20,21,19,22,21,23,20,20,23,21,22,24,22,21,23,21,22,21,23,22,22,24,23,24,23,22,25,24,24,25,24,26,25,26,25] },
    { label: 'Horas Indisponíveis', value: '1.246', variation: '▼ -11,3% vs. período anterior', direction: 'down', spark: [20,18,16,17,17,15,16,15,17,16,15,14,16,17,15,14,13,11,10,9,11,14,12,16,14,16,14,14,16,16,18,27,20,17,16,15,17,8,9,10,11,8,9,10] },
    { label: 'Energia Perdida (MWh)', value: '32.754', variation: '▼ -9,8% vs. período anterior', direction: 'down', spark: [18,16,17,15,18,17,18,20,17,18,18,19,17,19,18,20,19,18,22,21,24,20,19,27,21,20,25,20,22,27,23,21,28,25,23,26,23,24,27,23,24,23,24,24] }
  ],
  reliabilityTrend: {
    months: ['jan/24','fev/24','mar/24','abr/24','mai/24','jun/24','jul/24','ago/24','set/24','out/24','nov/24','dez/24','jan/25','fev/25','mar/25','abr/25','mai/25'],
    mtbf: [16500,21000,17000,18500,16000,17500,14500,15800,19000,19200,17800,20500,17500,23000,21000,20200,19300],
    mttr: [22,25,23,24,22,24,22,23,25,22,24,23,22,25,24,23,26],
    failureRate: [0.68,0.72,0.66,0.64,0.60,0.58,0.48,0.55,0.50,0.47,0.50,0.54,0.51,0.58,0.54,0.50,0.53]
  },
  healthIndex: [
    { plant: 'Jupiá', unit: 'UG01', value: 87, status: 'Bom', trend: '↗', trendType: 'up' },
    { plant: 'Jupiá', unit: 'UG02', value: 82, status: 'Bom', trend: '↗', trendType: 'up' },
    { plant: 'Ilha Solteira', unit: 'UG03', value: 78, status: 'Atenção', trend: '→', trendType: 'stable' },
    { plant: 'Ilha Solteira', unit: 'UG04', value: 75, status: 'Atenção', trend: '↘', trendType: 'down' },
    { plant: 'Porto Primavera', unit: 'UG01', value: 71, status: 'Atenção', trend: '↘', trendType: 'down' },
    { plant: 'Porto Primavera', unit: 'UG02', value: 68, status: 'Crítico', trend: '↘', trendType: 'down' },
    { plant: 'Rosana', unit: 'UG01', value: 84, status: 'Bom', trend: '↗', trendType: 'up' },
    { plant: 'Salto Caxias', unit: 'UG01', value: 90, status: 'Bom', trend: '↗', trendType: 'up' }
  ],
  criticalSystems: [
    { system: 'Sistema de Excitação', failureRate: '1,25', hours: 426, impact: 11578 },
    { system: 'Sistema Hidráulico', failureRate: '0,92', hours: 312, impact: 7854 },
    { system: 'Sistema de Controle', failureRate: '0,71', hours: 201, impact: 5642 },
    { system: 'Sistema de Proteção', failureRate: '0,58', hours: 153, impact: 3879 },
    { system: 'Rolamentos / Mancais', failureRate: '0,47', hours: 98, impact: 2654 },
    { system: 'Sistema de Refrigeração', failureRate: '0,35', hours: 56, impact: 1578 },
    { system: 'Sistema Mecânico', failureRate: '0,28', hours: 34, impact: 1125 },
    { system: 'Outros', failureRate: '0,19', hours: 0, impact: 444 }
  ],
  failureCauses: [
    { name: 'Falha elétrica', value: 28.1 },
    { name: 'Falha mecânica', value: 21.3 },
    { name: 'Falha eletrônica', value: 16.8 },
    { name: 'Falha operacional', value: 9.7 },
    { name: 'Falha de instrumentação', value: 12.4 },
    { name: 'Outros', value: 11.7 }
  ],
  failureTotals: { failures: '127', stoppedHours: '3.352', lostEnergy: '18.762' },
  maintenance: { compliance: 92.1, planned: '2.458', completed: '2.261', backlog: '4.387' },
  failurePeriods: [
    { month: 'jan/2025', failures: 18, hours: 412, rate: '0,48', level: 1 },
    { month: 'fev/2025', failures: 21, hours: 538, rate: '0,52', level: 2 },
    { month: 'mar/2025', failures: 19, hours: 376, rate: '0,46', level: 1 },
    { month: 'abr/2025', failures: 27, hours: 612, rate: '0,61', level: 3 },
    { month: 'mai/2025', failures: 42, hours: 1414, rate: '0,62', level: 4 }
  ],
  availabilityByPlant: [
    { name: 'Salto Caxias', value: 99.21 },
    { name: 'Jupiá', value: 98.74 },
    { name: 'Ilha Solteira', value: 98.31 },
    { name: 'Rosana', value: 97.89 },
    { name: 'Porto Primavera', value: 97.12 },
    { name: 'Machadinho', value: 96.85 },
    { name: 'Governador Parigot', value: 95.34 }
  ],
  recentEvents: [
    { date: '30/05/2025 14:23', plant: 'Porto Primavera', unit: 'UG02', system: 'Sistema Hidráulico', description: 'Vazamento no distribuidor', duration: '8,4', impact: '1.245' },
    { date: '29/05/2025 09:15', plant: 'Jupiá', unit: 'UG01', system: 'Sistema de Excitação', description: 'Falha no AVR', duration: '5,6', impact: '987' },
    { date: '27/05/2025 16:40', plant: 'Ilha Solteira', unit: 'UG04', system: 'Sistema de Controle', description: 'Falha no regulador', duration: '3,8', impact: '654' },
    { date: '26/05/2025 11:05', plant: 'Rosana', unit: 'UG01', system: 'Rolamentos / Mancais', description: 'Aquecimento anormal', duration: '4,2', impact: '512' },
    { date: '25/05/2025 07:50', plant: 'Salto Caxias', unit: 'UG01', system: 'Sistema de Proteção', description: 'Atuação indevida', duration: '2,6', impact: '321' }
  ]
};

/** Retorna uma cópia segura dos dados fictícios do dashboard de UGs. */
function getUgDashboard() {
  return structuredClone(dashboard);
}

module.exports = { getUgDashboard };

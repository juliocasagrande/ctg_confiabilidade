/** Base de dados fictícia centralizada para a demonstração do dashboard. */
module.exports = {
  meta: {
    plant: 'UHE Jupiá',
    company: 'CTG Brasil',
    river: 'Rio Paraná',
    city: 'Três Lagoas / MS',
    onsCode: 'JPI',
    status: 'EM OPERAÇÃO',
    lastUpdate: '26/05/2026 08:30',
    referencePeriod: '01/01/2025 até 26/05/2026',
    comparisonPeriod: '01/01/2024 até 26/05/2025'
  },
  profile: [
    { icon: 'building-2', label: 'Tipo de Usina', value: 'UHE' },
    { icon: 'zap', label: 'Potência Instalada', value: '2.551,20 MW' },
    { icon: 'cpu', label: 'Nº de Unidades Geradoras', value: '14' },
    { icon: 'calendar-days', label: 'Início da Operação', value: '1974' },
    { icon: 'wrench', label: 'Última Modernização', value: '2019' },
    { icon: 'chart-no-axes-combined', label: 'Garantia Física', value: '1.838 MW médios' },
    { icon: 'columns-3', label: 'Queda Nominal', value: '25,40 m' },
    { icon: 'waves', label: 'Vazão Nominal', value: '20.000 m³/s' }
  ],
  kpis: [
    { label: 'Disponibilidade Atual (YTD)', value: '98,35%', target: 'Meta: 98,50%', gap: 'Gap: -0,15 p.p.', tone: 'green' },
    { label: 'Fator de Capacidade (YTD)', value: '81,27%', target: 'Meta: 82,00%', gap: 'Gap: -0,73 p.p.', tone: 'green' },
    { label: 'Energia Gerada (YTD)', value: '7.826.456', unit: 'MWh', target: '% do Planejado: 97,31%', tone: 'neutral' },
    { label: 'Horas Operadas (YTD)', value: '2.912', unit: 'h', target: '% do Disponível: 89,17%', tone: 'neutral' },
    { label: 'Paradas Forçadas (YTD)', value: '7', trend: 'vs ano ant.: -12,50%', direction: 'down' },
    { label: 'Horas de PF (YTD)', value: '34,45', unit: 'h', trend: 'vs ano ant.: -18,24%', direction: 'down' },
    { label: 'Paradas Programadas (YTD)', value: '11', trend: 'vs ano ant.: +10,00%', direction: 'up' },
    { label: 'MTBF (YTD)', value: '8.453', unit: 'h', trend: 'vs ano ant.: +6,12%', direction: 'down' },
    { label: 'MTTR (YTD)', value: '4,92', unit: 'h', trend: 'vs ano ant.: -5,04%', direction: 'down' }
  ],
  operational: [
    { label: 'Nível do Reservatório', value: '322,45 m', percent: 89.32, accent: 'blue' },
    { label: 'Vazão Afluente', value: '17.850 m³/s' },
    { label: 'Vazão Turbinada', value: '17.650 m³/s' },
    { label: 'Vertimento', value: '200 m³/s' },
    { label: 'Unidades em Operação', value: '14 / 14', accent: 'green' },
    { label: 'Carga Total', value: '2.551,20 MW', percent: 100, accent: 'blue' }
  ],
  availability: {
    months: ['mai/25', 'jun/25', 'jul/25', 'ago/25', 'set/25', 'out/25', 'nov/25', 'dez/25', 'jan/26', 'fev/26', 'mar/26', 'abr/26', 'mai/26'],
    plant: [98.15, 97.82, 98.40, 98.61, 98.22, 98.35, 98.18, 97.95, 98.12, 98.41, 98.60, 98.28, 98.35],
    target: [98, 98, 98, 98, 98, 98, 98, 98, 98, 98, 98, 98, 98],
    company: [94.1, 94.5, 94.9, 95.0, 94.7, 95.2, 94.8, 94.5, 94.7, 95.3, 95.0, 94.7, 94.9]
  },
  outages: {
    total: 7,
    systems: [
      { name: 'Sistema Elétrico', value: 3 },
      { name: 'Sistema Mecânico', value: 2 },
      { name: 'Sistema Hidráulico', value: 1 },
      { name: 'Proteções e Controle', value: 1 },
      { name: 'Outros', value: 0 }
    ],
    causes: [
      { name: 'Falha de Componente', value: 3 },
      { name: 'Defeito de Projeto', value: 2 },
      { name: 'Operação Inadequada', value: 1 },
      { name: 'Manutenção', value: 1 },
      { name: 'Outros', value: 0 }
    ]
  },
  generators: [
    { unit: '01', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '98,48%', hours: '2.934', outages: 1, outageHours: '4,35', mtbf: '9.245', nextStop: '26/05/2026 06:15' },
    { unit: '02', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '98,21%', hours: '2.912', outages: 0, outageHours: '0,00', mtbf: '10.382', nextStop: '24/05/2026 14:28' },
    { unit: '03', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '98,78%', hours: '2.945', outages: 1, outageHours: '6,20', mtbf: '9.876', nextStop: '25/05/2026 09:10' },
    { unit: '04', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '97,95%', hours: '2.905', outages: 2, outageHours: '12,40', mtbf: '7.215', nextStop: '23/05/2026 18:40' },
    { unit: '05', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '98,62%', hours: '2.931', outages: 1, outageHours: '5,50', mtbf: '9.564', nextStop: '26/05/2026 07:50' },
    { unit: '06', power: '182,23', type: 'Kaplan', status: 'Operação', availability: '98,11%', hours: '2.908', outages: 1, outageHours: '5,10', mtbf: '8.912', nextStop: '24/05/2026 16:20' }
  ],
  generatorTotals: { power: '1.093,38', availability: '98,35%', hours: '17.535', outages: '7', outageHours: '34,45', mtbf: '8.453' },
  modernizations: [
    { year: '2019', title: 'Modernização do Sistema de Excitação', detail: 'Todas as UGs', status: 'CONCLUÍDA' },
    { year: '2017', title: 'Modernização do Sistema de Controle', detail: 'Todas as UGs', status: 'CONCLUÍDA' },
    { year: '2015', title: 'Substituição dos Transformadores', detail: 'Unidades 01 a 14', status: 'CONCLUÍDA' },
    { year: '2013', title: 'Modernização do Sistema Hidráulico', detail: 'Unidades 01 a 14', status: 'CONCLUÍDA' }
  ]
};

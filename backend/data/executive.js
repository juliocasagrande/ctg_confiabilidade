/** Dados fictícios consolidados da visão executiva multiusinas. */
module.exports = {
  meta: {
    title: 'Painel Executivo',
    subtitle: 'Visão Geral da Operação',
    referenceStart: '01/01/2025',
    referenceEnd: '31/05/2025',
    comparison: 'Ano Anterior',
    complex: 'Todos',
    lastUpdate: '02/06/2025 08:30'
  },
  kpis: [
    { label: `DISPONIBILIDADE DEZ/${new Date().getFullYear()}`, value: '97,85%', note: 'Meta: 97,00%', variation: '▲ 0,85 p.p.', tone: 'green', featured: true, spark: [97.2,97.5,97.4,97.1,97.5,97.2,97.7,97.5,97.1,97.6,97.7,97.3,97.6,97.4,97.8,97.9,97.5,97.3,97.7,97.5,97.8,97.6] },
    { label: 'PARADAS FORÇADAS (ANO)', value: '128', variation: '▼ -18,2%', suffix: 'vs. ano anterior', tone: 'green', sparkType: 'bar', spark: [2,4,7,3,10,5,8,5,3,4,6,5,7,8,6,5,10,6,12,7,4,8] },
    { label: 'MANUTENÇÕES PROGRAMADAS (ANO)', value: '155', suffix: '100 Executadas', tone: 'green', sparkType: 'bar', spark: [4,7,5,8,4,6,3,7,4,2,3,7] },
    { label: 'POTÊNCIA INSTALADA (MW)', value: '14.889', note: '12 UHEs e 2 PCHs', tone: 'neutral', sparkType: 'bar', spark: [5,9,7,8,9,10,8,9,7,10,8,9,10,7,9,11,8,10,7,9,6,9,7,8] },
    { label: 'GESTÃO DE RISCOS (DESVIOS)', value: '802', suffix: 'Mecânica » 554', note: 'Eletroeletrônica » 248', tone: 'green', sparkType: 'bar', spark: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1] },
    { label: 'INDISPONIBILIDADE (h)', value: '5.812', variation: '▼ -15,6%', suffix: 'vs. ano anterior', tone: 'green', spark: [5,10,6,7,5,4,9,2,10,5,8,3,7,5,8,4,6,5,9,11,6,5,3,5,4,6] }
  ],
  plants: [
    { rank: 1, slug: 'salto-santiago', name: 'Salto Santiago', type: 'UHE', power: '1.420', availability: 99.42, energy: '2.846.912', capacity: '72,4%', occurrences: 6, hours: 198, lost: '38.220', mtbf: '3.940', mttr: '33,0', modernization: '2022', marker: [43, 72] },
    { rank: 2, slug: 'ilha-solteira', name: 'Ilha Solteira', type: 'UHE', power: '3.444', availability: 98.89, energy: '5.644.128', capacity: '67,5%', occurrences: 10, hours: 318, lost: '61.245', mtbf: '3.153', mttr: '40,1', modernization: '2017', marker: [43, 38] },
    { rank: 3, slug: 'jupia', name: 'Jupiá', type: 'UHE', power: '2.551', availability: 98.76, energy: '4.125.982', capacity: '66,1%', occurrences: 12, hours: 412, lost: '80.321', mtbf: '2.987', mttr: '41,2', modernization: '2021', marker: [41, 43] },
    { rank: 4, slug: 'taquarucu', name: 'Taquaruçu', type: 'UHE', power: '525', availability: 98.32, energy: '824.190', capacity: '63,9%', occurrences: 8, hours: 288, lost: '44.208', mtbf: '3.205', mttr: '36,0', modernization: '2019', marker: [45, 55] },
    { rank: 5, slug: 'chavantes', name: 'Chavantes', type: 'UHE', power: '414', availability: 97.98, energy: '693.449', capacity: '65,8%', occurrences: 9, hours: 301, lost: '48.119', mtbf: '2.861', mttr: '37,6', modernization: '2018', marker: [40, 61] },
    { rank: 6, slug: 'canoas-ii', name: 'Canoas II', type: 'UHE', power: '72', availability: 97.65, energy: '118.520', capacity: '62,3%', occurrences: 5, hours: 177, lost: '21.880', mtbf: '3.115', mttr: '35,4', modernization: '2016', marker: [42, 64] },
    { rank: 7, slug: 'nova-avanhandava', name: 'Nova Avanhandava', type: 'UHE', power: '347', availability: 97.12, energy: '568.408', capacity: '64,7%', occurrences: 13, hours: 482, lost: '82.114', mtbf: '2.450', mttr: '42,8', modernization: '2020', marker: [47, 47] },
    { rank: 8, slug: 'tres-irmaos', name: 'Três Irmãos', type: 'UHE', power: '808', availability: 96.85, energy: '1.404.621', capacity: '70,3%', occurrences: 14, hours: 521, lost: '91.334', mtbf: '2.114', mttr: '43,9', modernization: '2013', marker: [46, 40] },
    { rank: 9, slug: 'promissao', name: 'Promissão', type: 'UHE', power: '264', availability: 96.30, energy: '412.355', capacity: '63,2%', occurrences: 15, hours: 533, lost: '95.672', mtbf: '2.001', mttr: '46,3', modernization: '2012', marker: [50, 51] },
    { rank: 10, slug: 'capivara', name: 'Capivara', type: 'UHE', power: '619', availability: 95.98, energy: '1.034.285', capacity: '66,8%', occurrences: 16, hours: 548, lost: '97.418', mtbf: '1.985', mttr: '45,7', modernization: '2015', marker: [49, 60] },
    { rank: 11, slug: 'governador-jayme-canet', name: 'Governador Jayme Canet', type: 'UHE', power: '363', availability: 95.12, energy: '541.882', capacity: '61,4%', occurrences: 17, hours: 572, lost: '102.311', mtbf: '1.872', mttr: '47,1', modernization: '2014', marker: [41, 75] },
    { rank: 12, slug: 'maua', name: 'Mauá', type: 'UHE', power: '361', availability: 94.75, energy: '538.669', capacity: '60,5%', occurrences: 18, hours: 603, lost: '109.448', mtbf: '1.804', mttr: '48,3', modernization: '2011', marker: [44, 68] },
    { rank: 13, slug: 'pery', name: 'Pery', type: 'PCH', power: '30', availability: 93.85, energy: '41.920', capacity: '58,4%', occurrences: 2, hours: 92, lost: '6.882', mtbf: '4.102', mttr: '30,7', modernization: '2020', marker: [54, 70] },
    { rank: 14, slug: 'passo-fundo', name: 'Passo Fundo', type: 'PCH', power: '226', availability: 93.12, energy: '318.205', capacity: '57,8%', occurrences: 3, hours: 105, lost: '8.440', mtbf: '3.882', mttr: '31,5', modernization: '2019', marker: [51, 79] }
  ],
  outageHistory: [
    { uhe: "ILS", foAnterior: 6, meta120: 8, meta100: 10, meta80: 12, referenciaAnterior: 2, foAtual: 10 },
    { uhe: "JUP", foAnterior: 2, meta120: 6, meta100: 8, meta80: 11, referenciaAnterior: 6, foAtual: 5 },
    { uhe: "STO", foAnterior: 1, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 3, foAtual: 1 },
    { uhe: "JUR", foAnterior: 1, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 1 },
    { uhe: "CHV", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 4, foAtual: 0 },
    { uhe: "SAG", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: "-", foAtual: 0 },
    { uhe: "CN2", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 2, foAtual: 1 },
    { uhe: "CN1", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 0 },
    { uhe: "CPV", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 0 },
    { uhe: "TAQ", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 2 },
    { uhe: "ROS", foAnterior: 0, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 0 },
    { uhe: "GAR", foAnterior: 3, meta120: 1, meta100: 2, meta80: 3, referenciaAnterior: 1, foAtual: 0 },
    { uhe: "CTG Brasil", foAnterior: 18, meta120: 24, meta100: 38, meta80: 53, referenciaAnterior: 23, foAtual: 4 },
  ],
  summary: [
    { indicator: 'Energia Gerada (MWh)', value: '23.682.512', variation: '▲ 6,4%', tone: 'up' },
    { indicator: 'Disponibilidade Global (%)', value: '97,85%', variation: '▲ 0,85 p.p.', tone: 'up' },
    { indicator: 'Paradas Forçadas (Nº)', value: '128', variation: '▼ -18,2%', tone: 'down-good' },
    { indicator: 'Horas de Indisponibilidade (h)', value: '5.812', variation: '▼ -15,6%', tone: 'down-good' },
    { indicator: 'Fator de Capacidade (%)', value: '68,45%', variation: '▲ 3,7 p.p.', tone: 'up' },
    { indicator: 'Perda por Indisponibilidade (MWh)', value: '1.125.342', variation: '▼ -12,3%', tone: 'down-good' },
    { indicator: 'MTBF (h)', value: '2.845', variation: '▲ 8,4%', tone: 'up' },
    { indicator: 'MTTR (h)', value: '45,38', variation: '▼ -6,7%', tone: 'down-good' }
  ]
};

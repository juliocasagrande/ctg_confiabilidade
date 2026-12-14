export function fidChartFilename(page, chart, scenario) {
  const label = scenario?.trim() || 'Caso_Base';
  return [page, chart || 'Gráfico', label].map((part) => part.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '–').trim())
    .join(' - ').replace(/[. ]+$/, '');
}

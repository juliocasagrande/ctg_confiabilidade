const PLANT_COLORS = [
  '#2563EB', '#F97316', '#10B981', '#EF4444', '#8B5CF6', '#06B6D4', '#EC4899',
  '#EAB308', '#3730A3', '#84CC16', '#9F1239', '#0F766E', '#B45309', '#64748B'
];

export function getPlantColor(plants, codCeg, fallbackIndex = 0) {
  const plantIndex = plants.findIndex((plant) => plant.cod_ceg === codCeg);
  const index = plantIndex >= 0 ? plantIndex : fallbackIndex;
  return PLANT_COLORS[index % PLANT_COLORS.length];
}

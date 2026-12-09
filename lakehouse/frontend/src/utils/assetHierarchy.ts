import { AssetTreeRow } from '../types/industrial';

export interface EquipmentNode {
  equipment_id: string;
  name: string;
  equipment_type: string | null;
  parent_equipment_id: string | null;
  children: EquipmentNode[];
}

export interface UnitNode {
  unit_id: string;
  name: string;
  nominal_power_mw: number | string | null;
  equipments: EquipmentNode[];
}

export interface PlantNode {
  plant_id: string;
  name: string;
  location: string | null;
  units: UnitNode[];
}

export interface EnterpriseNode {
  enterprise_id: string;
  name: string;
  parent_enterprise_id: string | null;
  children: EnterpriseNode[];
  plants: PlantNode[];
}

/**
 * Constrói a árvore hierárquica ISA-95 completa com suporte a aninhamento
 * recursivo de empresas (parent_enterprise_id) e equipamentos (parent_equipment_id).
 */
function unitSortRank(unit: UnitNode): string {
  const id = unit.unit_id.toUpperCase();
  if (id.includes('_UG')) {
    return `1_${id}`;
  }
  if (id.endsWith('_SE')) {
    return `2_${id}`;
  }
  if (id.endsWith('_HIDRO')) {
    return `3_${id}`;
  }
  if (id.endsWith('_USINA') || id.endsWith('_SAUX')) {
    return `4_${id}`;
  }
  return `5_${unit.name}`;
}

const ENTERPRISE_ORDER: Record<string, number> = {
  CTG_BR: 0,
  CTG_HYDRO: 1,
  CTG_HYDROLOGY: 2,
  CTG_IT_INFRA: 3,
};

export function buildAssetHierarchy(rows: AssetTreeRow[]): EnterpriseNode[] {
  const entMap = new Map<
    string,
    {
      enterprise_id: string;
      name: string;
      parent_enterprise_id: string | null;
      children: EnterpriseNode[];
      plantMap: Map<
        string,
        {
          plant_id: string;
          name: string;
          location: string | null;
          unitMap: Map<
            string,
            {
              unit_id: string;
              name: string;
              nominal_power_mw: number | string | null;
              eqMap: Map<string, EquipmentNode>;
            }
          >;
        }
      >;
    }
  >();

  for (const row of rows) {
    if (row.enterprise_id === 'CTG_WIND' || row.plant_id === 'SDP') {
      continue;
    }
    if (!entMap.has(row.enterprise_id)) {
      entMap.set(row.enterprise_id, {
        enterprise_id: row.enterprise_id,
        name: row.enterprise_name,
        parent_enterprise_id: row.parent_enterprise_id ?? null,
        children: [],
        plantMap: new Map(),
      });
    }
    const ent = entMap.get(row.enterprise_id)!;

    if (row.plant_id && row.plant_name) {
      if (!ent.plantMap.has(row.plant_id)) {
        ent.plantMap.set(row.plant_id, {
          plant_id: row.plant_id,
          name: row.plant_name,
          location: row.location,
          unitMap: new Map(),
        });
      }
      const plant = ent.plantMap.get(row.plant_id)!;

      if (row.unit_id && row.unit_name) {
        if (!plant.unitMap.has(row.unit_id)) {
          plant.unitMap.set(row.unit_id, {
            unit_id: row.unit_id,
            name: row.unit_name,
            nominal_power_mw: row.nominal_power_mw,
            eqMap: new Map(),
          });
        }
        const unit = plant.unitMap.get(row.unit_id)!;

        if (row.equipment_id && row.equipment_name) {
          if (!unit.eqMap.has(row.equipment_id)) {
            unit.eqMap.set(row.equipment_id, {
              equipment_id: row.equipment_id,
              name: row.equipment_name,
              equipment_type: row.equipment_type,
              parent_equipment_id: row.parent_equipment_id,
              children: [],
            });
          }
        }
      }
    }
  }

  const finalEntMap = new Map<string, EnterpriseNode>();
  for (const ent of entMap.values()) {
    const plants: PlantNode[] = [];
    for (const plant of ent.plantMap.values()) {
      const units: UnitNode[] = [];
      for (const unit of plant.unitMap.values()) {
        const rootEquipments: EquipmentNode[] = [];
        for (const eq of unit.eqMap.values()) {
          if (eq.parent_equipment_id && unit.eqMap.has(eq.parent_equipment_id)) {
            unit.eqMap.get(eq.parent_equipment_id)!.children.push(eq);
          } else {
            rootEquipments.push(eq);
          }
        }
        rootEquipments.sort((a, b) =>
          a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' })
        );
        units.push({
          unit_id: unit.unit_id,
          name: unit.name,
          nominal_power_mw: unit.nominal_power_mw,
          equipments: rootEquipments,
        });
      }
      units.sort((a, b) =>
        unitSortRank(a).localeCompare(unitSortRank(b), 'pt-BR', { numeric: true, sensitivity: 'base' })
      );
      plants.push({
        plant_id: plant.plant_id,
        name: plant.name,
        location: plant.location,
        units,
      });
    }
    plants.sort((a, b) =>
      a.plant_id.localeCompare(b.plant_id, 'pt-BR', { numeric: true, sensitivity: 'base' })
    );
    finalEntMap.set(ent.enterprise_id, {
      enterprise_id: ent.enterprise_id,
      name: ent.name,
      parent_enterprise_id: ent.parent_enterprise_id,
      children: [],
      plants,
    });
  }

  const roots: EnterpriseNode[] = [];
  for (const node of finalEntMap.values()) {
    if (node.parent_enterprise_id && finalEntMap.has(node.parent_enterprise_id)) {
      finalEntMap.get(node.parent_enterprise_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  for (const node of finalEntMap.values()) {
    node.children.sort(
      (a, b) => (ENTERPRISE_ORDER[a.enterprise_id] ?? 99) - (ENTERPRISE_ORDER[b.enterprise_id] ?? 99)
    );
  }
  roots.sort(
    (a, b) => (ENTERPRISE_ORDER[a.enterprise_id] ?? 99) - (ENTERPRISE_ORDER[b.enterprise_id] ?? 99)
  );

  return roots;
}

/**
 * Retorna um conjunto com o ID da empresa e todos os IDs de suas sub-empresas descendentes.
 */
export function getDescendantEnterpriseIds(rows: AssetTreeRow[], rootEnterpriseId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const r of rows) {
    if (r.parent_enterprise_id) {
      const list = childrenByParent.get(r.parent_enterprise_id) || [];
      if (!list.includes(r.enterprise_id)) {
        list.push(r.enterprise_id);
      }
      childrenByParent.set(r.parent_enterprise_id, list);
    }
  }

  const result = new Set<string>([rootEnterpriseId]);
  const queue = [rootEnterpriseId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) || []) {
      if (!result.has(childId)) {
        result.add(childId);
        queue.push(childId);
      }
    }
  }
  return result;
}

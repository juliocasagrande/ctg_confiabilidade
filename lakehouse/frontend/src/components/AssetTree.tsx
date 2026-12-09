import React, { useMemo, useState } from 'react';
import {
  Building2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Droplets,
  Factory,
  Gauge,
  GripVertical,
  Layers,
  LayoutGrid,
  Network,
  Pencil,
  Plus,
  Search,
  Server,
  ToggleLeft,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import { MacroNodeLevel } from '../services/api';
import { AssetTreeRow, TagCatalogItem, TreeNodeSelection } from '../types/industrial';
import {
  buildAssetHierarchy,
  EnterpriseNode,
  EquipmentNode,
  PlantNode,
  UnitNode,
} from '../utils/assetHierarchy';
import { formatTreePointName, getTagHealthStatus, isTagDefective } from '../utils/pointHealth';
import { EditableMacroNode } from './EditNodeModal';

interface AssetTreeProps {
  rows: AssetTreeRow[];
  tags: TagCatalogItem[];
  selection: TreeNodeSelection;
  isAdmin: boolean;
  highlightHealth?: boolean;
  onSelect: (selection: TreeNodeSelection) => void;
  onOpenCreateModal: () => void;
  onEditMacroNode?: (node: EditableMacroNode) => void;
  onMoveTag?: (tagId: string, targetLevel: MacroNodeLevel, targetId: string) => void;
  onMoveMacroNode?: (
    sourceLevel: 'PLANT' | 'UNIT' | 'EQUIPMENT',
    sourceId: string,
    targetLevel: MacroNodeLevel,
    targetId: string
  ) => void;
}

interface NodeHealthRollup {
  total: number;
  defective: number;
}

function getEquipmentIcon(equipmentType: string | null) {
  switch (equipmentType) {
    case 'GENERATOR':
    case 'SUBSTATION':
      return Zap;
    case 'WIND_TURBINE':
      return Wind;
    case 'SPILLWAY':
    case 'HYDRO_STATION':
    case 'RESERVOIR':
      return Droplets;
    case 'NETWORK_LINK':
      return Network;
    case 'PANEL':
      return LayoutGrid;
    case 'TRANSFORMER':
    case 'IT_SERVER':
      return Server;
    default:
      return Cpu;
  }
}

export const AssetTree: React.FC<AssetTreeProps> = ({
  rows,
  tags,
  selection,
  isAdmin,
  highlightHealth = false,
  onSelect,
  onOpenCreateModal,
  onEditMacroNode,
  onMoveTag,
  onMoveMacroNode,
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyDefective, setOnlyDefective] = useState(false);

  const handleDragOverNode = (e: React.DragEvent, nodeKey: string) => {
    if (!isAdmin) return;
    if (
      e.dataTransfer.types.includes('application/x-lakehouse-tag') ||
      e.dataTransfer.types.includes('application/x-lakehouse-tree-node')
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dragOverKey !== nodeKey) setDragOverKey(nodeKey);
    }
  };

  const handleDropOnNode = (
    e: React.DragEvent,
    targetLevel: MacroNodeLevel,
    targetId: string
  ) => {
    setDragOverKey(null);
    if (!isAdmin) return;

    const tagId = e.dataTransfer.getData('application/x-lakehouse-tag');
    if (tagId && onMoveTag) {
      e.preventDefault();
      e.stopPropagation();
      onMoveTag(tagId, targetLevel, targetId);
      return;
    }

    const rawNode = e.dataTransfer.getData('application/x-lakehouse-tree-node');
    if (rawNode && onMoveMacroNode) {
      try {
        const parsed = JSON.parse(rawNode) as {
          level: 'PLANT' | 'UNIT' | 'EQUIPMENT';
          id: string;
        };
        if (parsed.level && parsed.id && !(parsed.level === targetLevel && parsed.id === targetId)) {
          e.preventDefault();
          e.stopPropagation();
          onMoveMacroNode(parsed.level, parsed.id, targetLevel, targetId);
        }
      } catch {
        // ignore invalid drag payload
      }
    }
  };

  const isNodeCollapsed = (nodeKey: string, defaultCollapsed = false) => {
    if (searchQuery.trim().length >= 2 || onlyDefective) return false;
    return collapsed[nodeKey] ?? defaultCollapsed;
  };

  const toggleNode = (e: React.MouseEvent, nodeKey: string, defaultCollapsed = false) => {
    e.stopPropagation();
    setCollapsed((prev) => ({
      ...prev,
      [nodeKey]: !(prev[nodeKey] ?? defaultCollapsed),
    }));
  };

  // Mapa completo de tags por equipamento para cálculo da bolinha verde/vermelha
  const allTagsByEquipment = useMemo(() => {
    const map = new Map<string, TagCatalogItem[]>();
    for (const tag of tags) {
      if (!map.has(tag.equipment_id)) {
        map.set(tag.equipment_id, []);
      }
      map.get(tag.equipment_id)!.push(tag);
    }
    return map;
  }, [tags]);

  const pointNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tags) {
      map.set(t.tag_id, formatTreePointName(t));
    }
    return map;
  }, [tags]);

  const filteredTags = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tags.filter((t) => {
      if (onlyDefective && !isTagDefective(t)) return false;
      if (!q) return true;
      const pName = pointNameMap.get(t.tag_id) || t.description;
      return (
        t.tag_id.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        pName.toLowerCase().includes(q) ||
        t.equipment_id.toLowerCase().includes(q)
      );
    });
  }, [tags, searchQuery, onlyDefective, pointNameMap]);

  const tagsByEquipment = useMemo(() => {
    const map = new Map<string, TagCatalogItem[]>();
    for (const tag of filteredTags) {
      if (!map.has(tag.equipment_id)) {
        map.set(tag.equipment_id, []);
      }
      map.get(tag.equipment_id)!.push(tag);
    }
    return map;
  }, [filteredTags]);

  const hierarchy = useMemo(() => buildAssetHierarchy(rows), [rows]);

  // Calcula recursivamente a saúde (bolinha verde vs bolinha vermelha) de cada nó da árvore
  const healthRollups = useMemo(() => {
    const eqRollup = new Map<string, NodeHealthRollup>();
    const unitRollup = new Map<string, NodeHealthRollup>();
    const plantRollup = new Map<string, NodeHealthRollup>();
    const entRollup = new Map<string, NodeHealthRollup>();

    const computeEq = (eq: EquipmentNode): NodeHealthRollup => {
      const ownTags = allTagsByEquipment.get(eq.equipment_id) || [];
      let total = ownTags.length;
      let defective = ownTags.filter((t) => isTagDefective(t)).length;
      for (const child of eq.children) {
        const sub = computeEq(child);
        total += sub.total;
        defective += sub.defective;
      }
      const res = { total, defective };
      eqRollup.set(eq.equipment_id, res);
      return res;
    };

    const computeUnit = (unit: UnitNode): NodeHealthRollup => {
      let total = 0;
      let defective = 0;
      for (const eq of unit.equipments) {
        const sub = computeEq(eq);
        total += sub.total;
        defective += sub.defective;
      }
      const res = { total, defective };
      unitRollup.set(unit.unit_id, res);
      return res;
    };

    const computePlant = (plant: PlantNode): NodeHealthRollup => {
      let total = 0;
      let defective = 0;
      for (const unit of plant.units) {
        const sub = computeUnit(unit);
        total += sub.total;
        defective += sub.defective;
      }
      const res = { total, defective };
      plantRollup.set(plant.plant_id, res);
      return res;
    };

    const computeEnt = (ent: EnterpriseNode): NodeHealthRollup => {
      let total = 0;
      let defective = 0;
      for (const childEnt of ent.children) {
        const sub = computeEnt(childEnt);
        total += sub.total;
        defective += sub.defective;
      }
      for (const plant of ent.plants) {
        const sub = computePlant(plant);
        total += sub.total;
        defective += sub.defective;
      }
      const res = { total, defective };
      entRollup.set(ent.enterprise_id, res);
      return res;
    };

    for (const rootEnt of hierarchy) {
      computeEnt(rootEnt);
    }

    return { eqRollup, unitRollup, plantRollup, entRollup };
  }, [hierarchy, allTagsByEquipment]);

  const totalDefectiveGlobal = useMemo(
    () => tags.filter((t) => isTagDefective(t)).length,
    [tags]
  );

  const renderStatusDot = (rollup: NodeHealthRollup | undefined, isSelectedRow: boolean) => {
    const defective = rollup?.defective ?? 0;
    const total = rollup?.total ?? 0;
    const hasDefect = defective > 0;
    const title = hasDefect
      ? `Alerta: ${defective} de ${total} ponto(s) com status Bad / Stale / Not Good`
      : `Saudável: ${total} ponto(s) operando normalmente (Good)`;

    return (
      <span
        className="inline-flex items-center gap-1 shrink-0"
        title={title}
      >
        {highlightHealth && hasDefect && (
          <span
            className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full leading-tight ${isSelectedRow
              ? 'bg-rose-200 text-rose-950'
              : 'bg-rose-100 text-rose-700 border border-rose-200'
              }`}
          >
            {defective}
          </span>
        )}
        <span
          className={`w-2.5 h-2.5 rounded-full shrink-0 ${hasDefect
            ? isSelectedRow
              ? 'bg-rose-300 ring-2 ring-rose-200/60'
              : 'bg-rose-500 ring-2 ring-rose-200'
            : isSelectedRow
              ? 'bg-emerald-300 ring-2 ring-emerald-200/60'
              : 'bg-emerald-500 ring-2 ring-emerald-100'
            }`}
        />
      </span>
    );
  };

  const isSelected = (kind: TreeNodeSelection['kind'], id?: string) => {
    if (selection.kind !== kind) return false;
    if (kind === 'ALL') return true;
    return 'id' in selection && selection.id === id;
  };

  const renderEquipment = (eq: EquipmentNode): React.ReactNode => {
    const eqId = eq.equipment_id;
    const eqKey = `eq:${eqId}`;
    const isEqCollapsed = isNodeCollapsed(eqKey, true);
    const eqActive = isSelected('EQUIPMENT', eqId);
    const EqIcon = getEquipmentIcon(eq.equipment_type);
    const eqTags = tagsByEquipment.get(eqId) || [];
    const rollup = healthRollups.eqRollup.get(eqId);

    if (onlyDefective && (rollup?.defective ?? 0) === 0) {
      return null;
    }

    if (
      searchQuery.trim() &&
      eqTags.length === 0 &&
      eq.children.length === 0 &&
      !eq.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
    ) {
      return null;
    }

    return (
      <div key={eqId} className="space-y-0.5">
        <div
          data-radial-type="NODE"
          data-radial-level="EQUIPMENT"
          data-radial-id={eqId}
          data-radial-label={eq.name || eqId}
          draggable={isAdmin}
          onDragStart={(e) => {
            if (!isAdmin) return;
            e.stopPropagation();
            e.dataTransfer.setData(
              'application/x-lakehouse-tree-node',
              JSON.stringify({ level: 'EQUIPMENT', id: eqId })
            );
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => handleDragOverNode(e, eqKey)}
          onDragLeave={() => setDragOverKey(null)}
          onDrop={(e) => handleDropOnNode(e, 'EQUIPMENT', eqId)}
          onClick={() =>
            onSelect({
              kind: 'EQUIPMENT',
              id: eqId,
              label: eq.name || eqId,
            })
          }
          className={`group w-full px-1.5 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer transition-colors text-xs ${dragOverKey === eqKey
            ? 'ring-2 ring-sky-400 bg-sky-50 text-sky-900 font-medium'
            : eqActive
              ? 'bg-blue-600 text-white font-medium shadow-sm'
              : 'text-slate-700 hover:bg-slate-100'
            }`}
        >
          <button
            type="button"
            onClick={(e) => toggleNode(e, eqKey, true)}
            className={`p-0.5 rounded ${eqActive ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
          >
            {isEqCollapsed ? (
              <ChevronRight className="w-3 h-3 shrink-0" />
            ) : (
              <ChevronDown className="w-3 h-3 shrink-0" />
            )}
          </button>
          <EqIcon
            className={`w-3.5 h-3.5 shrink-0 ${eqActive ? 'text-blue-100' : 'text-slate-400'}`}
          />
          <span className="truncate flex-1">{eq.name}</span>
          {renderStatusDot(rollup, eqActive)}
          {isAdmin && onEditMacroNode && (
            <button
              type="button"
              title="Editar ou excluir equipamento"
              onClick={(e) => {
                e.stopPropagation();
                onEditMacroNode({
                  level: 'EQUIPMENT',
                  id: eqId,
                  name: eq.name || eqId,
                  equipment_type: eq.equipment_type,
                });
              }}
              className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-opacity ${eqActive ? 'hover:bg-blue-500 text-white' : 'hover:bg-slate-200 text-slate-500'
                }`}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
        </div>

        {!isEqCollapsed && (eq.children.length > 0 || eqTags.length > 0) && (
          <div className="pl-3 space-y-0.5 border-l border-slate-200 ml-3">
            {eq.children.map((childEq) => renderEquipment(childEq))}
            {eqTags.map((t) => {
              const tagActive = isSelected('TAG', t.tag_id);
              const TagIcon = t.tag_type === 'DIGITAL' ? ToggleLeft : Gauge;
              const tagHealth = getTagHealthStatus(t);
              const pointName = pointNameMap.get(t.tag_id) || formatTreePointName(t);
              return (
                <button
                  key={t.tag_id}
                  type="button"
                  data-radial-type="TAG"
                  data-radial-id={t.tag_id}
                  data-radial-label={pointName}
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.setData('application/x-lakehouse-tag', t.tag_id);
                    e.dataTransfer.setData('text/plain', t.tag_id);
                    e.dataTransfer.effectAllowed = 'copyMove';
                  }}
                  onDragOver={(e) => handleDragOverNode(e, `tag:${t.tag_id}`)}
                  onDragLeave={() => setDragOverKey(null)}
                  onDrop={(e) => handleDropOnNode(e, 'EQUIPMENT', eqId)}
                  onClick={() =>
                    onSelect({
                      kind: 'TAG',
                      id: t.tag_id,
                      equipmentId: eqId,
                      label: pointName,
                    })
                  }
                  className={`group w-full text-left px-2 py-1 rounded-md flex items-center gap-1.5 transition-colors text-[11px] cursor-grab active:cursor-grabbing ${dragOverKey === `tag:${t.tag_id}`
                    ? 'ring-2 ring-sky-400 bg-sky-50 text-sky-900'
                    : tagActive
                      ? 'bg-blue-600 text-white font-medium shadow-sm'
                      : tagHealth.isDefective
                        ? 'text-rose-700 bg-rose-50/60 hover:bg-rose-100/70 font-medium'
                        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                    }`}
                  title={`${pointName} (${t.tag_id}) — Status: ${tagHealth.statusLabel}`}
                >
                  <GripVertical
                    className={`w-3 h-3 shrink-0 opacity-40 group-hover:opacity-100 ${tagActive ? 'text-blue-100' : 'text-slate-400'
                      }`}
                  />
                  <TagIcon
                    className={`w-3 h-3 shrink-0 ${tagActive
                      ? 'text-blue-100'
                      : tagHealth.isDefective
                        ? 'text-rose-500'
                        : t.tag_type === 'DIGITAL'
                          ? 'text-emerald-500'
                          : 'text-blue-500'
                      }`}
                  />
                  <span className="truncate flex-1">{pointName}</span>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${tagHealth.isDefective
                      ? tagActive
                        ? 'bg-rose-300 ring-2 ring-rose-100/60'
                        : 'bg-rose-500 ring-2 ring-rose-200'
                      : tagActive
                        ? 'bg-emerald-300'
                        : 'bg-emerald-500'
                      }`}
                    title={`Status: ${tagHealth.statusLabel}`}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderEnterprise = (ent: EnterpriseNode, isNested = false): React.ReactNode => {
    const entId = ent.enterprise_id;
    const entKey = `ent:${entId}`;
    const isEntCollapsed = !!collapsed[entKey];
    const entActive = isSelected('ENTERPRISE', entId);
    const entHealth = healthRollups.entRollup.get(entId);

    if (onlyDefective && (entHealth?.defective ?? 0) === 0) {
      return null;
    }

    return (
      <div key={entId} className={isNested ? 'pl-2.5 space-y-1 border-l border-slate-200 ml-3' : 'space-y-1'}>
        <div
          data-radial-type="NODE"
          data-radial-level="ENTERPRISE"
          data-radial-id={entId}
          data-radial-label={ent.name}
          onClick={() => onSelect({ kind: 'ENTERPRISE', id: entId, label: ent.name })}
          onDragOver={(e) => handleDragOverNode(e, entKey)}
          onDragLeave={() => setDragOverKey(null)}
          onDrop={(e) => handleDropOnNode(e, 'ENTERPRISE', entId)}
          className={`group w-full flex items-center gap-1.5 font-semibold px-1.5 py-1.5 rounded-lg cursor-pointer transition-colors ${dragOverKey === entKey
            ? 'ring-2 ring-sky-400 bg-sky-50 text-sky-900'
            : entActive
              ? 'bg-blue-600 text-white shadow-sm'
              : 'text-slate-800 hover:bg-slate-100'
            }`}
        >
          <button
            type="button"
            onClick={(e) => toggleNode(e, entKey)}
            className={`p-0.5 rounded ${entActive ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
          >
            {isEntCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            )}
          </button>
          <Building2 className={`w-4 h-4 shrink-0 ${entActive ? 'text-blue-100' : 'text-slate-500'}`} />
          <span className="truncate flex-1">{ent.name}</span>
          {renderStatusDot(entHealth, entActive)}
          {isAdmin && onEditMacroNode && (
            <button
              type="button"
              title="Editar ou excluir empresa"
              onClick={(e) => {
                e.stopPropagation();
                onEditMacroNode({ level: 'ENTERPRISE', id: entId, name: ent.name });
              }}
              className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-opacity ${entActive ? 'hover:bg-blue-500 text-white' : 'hover:bg-slate-200 text-slate-500'
                }`}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
        </div>

        {!isEntCollapsed && (
          <>
            {ent.children.map((childEnt) => renderEnterprise(childEnt, true))}
            {ent.plants.map((plant) => {
              const plantId = plant.plant_id;
              const plantKey = `plant:${plantId}`;
              const isPlantCollapsed = isNodeCollapsed(plantKey, true);
              const plantActive = isSelected('PLANT', plantId);
              const plantHealth = healthRollups.plantRollup.get(plantId);

              if (onlyDefective && (plantHealth?.defective ?? 0) === 0) {
                return null;
              }

              return (
                <div key={plantId} className="pl-2.5 space-y-1 border-l border-slate-200 ml-3">
                  <div
                    data-radial-type="NODE"
                    data-radial-level="PLANT"
                    data-radial-id={plantId}
                    data-radial-label={plant.name}
                    draggable={isAdmin}
                    onDragStart={(e) => {
                      if (!isAdmin) return;
                      e.stopPropagation();
                      e.dataTransfer.setData(
                        'application/x-lakehouse-tree-node',
                        JSON.stringify({ level: 'PLANT', id: plantId })
                      );
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => handleDragOverNode(e, plantKey)}
                    onDragLeave={() => setDragOverKey(null)}
                    onDrop={(e) => handleDropOnNode(e, 'PLANT', plantId)}
                    onClick={() => onSelect({ kind: 'PLANT', id: plantId, label: plant.name })}
                    className={`group w-full flex items-center gap-1.5 font-medium px-1.5 py-1.5 rounded-lg cursor-pointer transition-colors ${dragOverKey === plantKey
                      ? 'ring-2 ring-sky-400 bg-sky-50 text-sky-900'
                      : plantActive
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-slate-100'
                      }`}
                  >
                    <button
                      type="button"
                      onClick={(e) => toggleNode(e, plantKey, true)}
                      className={`p-0.5 rounded ${plantActive ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
                    >
                      {isPlantCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      )}
                    </button>
                    <Factory
                      className={`w-4 h-4 shrink-0 ${plantActive ? 'text-blue-100' : 'text-blue-600'
                        }`}
                    />
                    <span className="truncate text-xs flex-1" title={plant.name}>
                      {plant.name}
                    </span>
                    {renderStatusDot(plantHealth, plantActive)}
                    {isAdmin && onEditMacroNode && (
                      <button
                        type="button"
                        title="Editar ou excluir usina"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditMacroNode({
                            level: 'PLANT',
                            id: plantId,
                            name: plant.name,
                            location: plant.location,
                          });
                        }}
                        className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-opacity ${plantActive ? 'hover:bg-blue-500 text-white' : 'hover:bg-slate-200 text-slate-500'
                          }`}
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {!isPlantCollapsed &&
                    plant.units.map((unit) => {
                      const unitId = unit.unit_id;
                      const unitKey = `unit:${unitId}`;
                      const isUnitCollapsed = isNodeCollapsed(unitKey, true);
                      const unitActive = isSelected('UNIT', unitId);
                      const unitHealth = healthRollups.unitRollup.get(unitId);

                      if (onlyDefective && (unitHealth?.defective ?? 0) === 0) {
                        return null;
                      }

                      return (
                        <div key={unitId} className="pl-2.5 space-y-1 border-l border-slate-200 ml-3">
                          <div
                            data-radial-type="NODE"
                            data-radial-level="UNIT"
                            data-radial-id={unitId}
                            data-radial-label={unit.name}
                            draggable={isAdmin}
                            onDragStart={(e) => {
                              if (!isAdmin) return;
                              e.stopPropagation();
                              e.dataTransfer.setData(
                                'application/x-lakehouse-tree-node',
                                JSON.stringify({ level: 'UNIT', id: unitId })
                              );
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onDragOver={(e) => handleDragOverNode(e, unitKey)}
                            onDragLeave={() => setDragOverKey(null)}
                            onDrop={(e) => handleDropOnNode(e, 'UNIT', unitId)}
                            onClick={() => onSelect({ kind: 'UNIT', id: unitId, label: unit.name })}
                            className={`group w-full flex items-center gap-1.5 text-xs font-semibold px-1.5 py-1.5 rounded-lg cursor-pointer transition-colors ${dragOverKey === unitKey
                              ? 'ring-2 ring-sky-400 bg-sky-50 text-sky-900'
                              : unitActive
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-slate-600 hover:bg-slate-100'
                              }`}
                          >
                            <button
                              type="button"
                              onClick={(e) => toggleNode(e, unitKey, true)}
                              className={`p-0.5 rounded ${unitActive ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
                            >
                              {isUnitCollapsed ? (
                                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                              )}
                            </button>
                            <Zap
                              className={`w-3.5 h-3.5 shrink-0 ${unitActive ? 'text-amber-200' : 'text-amber-500'
                                }`}
                            />
                            <span className="truncate flex-1">{unit.name}</span>
                            {renderStatusDot(unitHealth, unitActive)}
                            {isAdmin && onEditMacroNode && (
                              <button
                                type="button"
                                title="Editar ou excluir unidade geradora"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditMacroNode({
                                    level: 'UNIT',
                                    id: unitId,
                                    name: unit.name,
                                    nominal_power_mw: unit.nominal_power_mw,
                                  });
                                }}
                                className={`opacity-0 group-hover:opacity-100 p-1 rounded transition-opacity ${unitActive ? 'hover:bg-blue-500 text-white' : 'hover:bg-slate-200 text-slate-500'
                                  }`}
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                          </div>

                          {!isUnitCollapsed && (
                            <div className="space-y-1 pl-2.5 border-l border-slate-200 ml-3">
                              {unit.equipments.map((eq) => renderEquipment(eq))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </>
        )}
      </div>
    );
  };

  return (
    <aside className="w-80 shrink-0 bg-white border-r border-slate-200 flex flex-col">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-blue-600" />
          Árvore ISA-95
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelect({ kind: 'ALL' })}
            className={`text-xs px-2 py-1 rounded-lg font-medium transition-colors ${isSelected('ALL')
              ? 'bg-blue-50 text-blue-700'
              : 'text-slate-500 hover:bg-slate-100'
              }`}
          >
            Todos
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={onOpenCreateModal}
              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-sm transition-colors"
              title="Adicionar novo ponto ou ativo à árvore"
            >
              <Plus className="w-3.5 h-3.5" />
              Novo
            </button>
          )}
        </div>
      </div>

      {/* Legenda e filtro rápido de Saúde dos Pontos */}
      <div className="px-3 py-2 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2.5 text-slate-600">
          <span className="inline-flex items-center gap-1" title="Sem pontos defeituosos (Good)">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            OK
          </span>
          <span className="inline-flex items-center gap-1" title="Contém pontos Bad / Stale / Not Good">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            Falha ({totalDefectiveGlobal})
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOnlyDefective((prev) => !prev)}
          className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${onlyDefective
            ? 'bg-rose-600 text-white shadow-xs'
            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          title="Filtrar árvore para exibir apenas ativos com pontos defeituosos (Bad/Stale/Not Good)"
        >
          {onlyDefective ? 'Exibindo Falhas' : 'Filtrar Falhas'}
        </button>
      </div>

      <div className="px-3 py-2 border-b border-slate-100">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Buscar entre ${tags.length} pontos...`}
            className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="p-3 space-y-1.5 overflow-y-auto flex-1 text-sm select-none">
        {rows.length === 0 && (
          <p className="text-xs text-slate-400 px-2 py-4">Carregando ativos ISA-95...</p>
        )}

        {hierarchy.map((ent) => renderEnterprise(ent))}
      </div>
    </aside>
  );
};

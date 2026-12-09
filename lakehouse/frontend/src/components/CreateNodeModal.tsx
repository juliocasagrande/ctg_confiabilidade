import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpToLine,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Factory,
  FolderTree,
  Gauge,
  LayoutGrid,
  MapPin,
  Plus,
  Radio,
  Search,
  Server,
  ToggleLeft,
  X,
  Zap,
} from 'lucide-react';
import {
  createEnterprise,
  createEquipment,
  createPlant,
  CreateTargetLevel,
  createTag,
  createUnit,
} from '../services/api';
import { AggregationMode, AssetTreeRow, TreeNodeSelection } from '../types/industrial';
import {
  buildAssetHierarchy,
  EnterpriseNode,
  EquipmentNode,
} from '../utils/assetHierarchy';
import { AGGREGATION_MODE_OPTIONS } from '../utils/pointHealth';

export type NodeFunctionType =
  | 'ENTERPRISE'
  | 'PLANT'
  | 'UNIT'
  | 'GENERATOR'
  | 'TURBINE'
  | 'PANEL'
  | 'TRANSFORMER'
  | 'DIGITAL'
  | 'ANALOG';

type SourceProtocol = 'PI_AFSDK' | 'OPC_CLASSIC' | 'MODBUS_TCP' | 'MODBUS_RTU';

export interface TreeTargetSelection {
  level: CreateTargetLevel;
  id?: string;
  breadcrumb: string;
}

interface CreateNodeModalProps {
  assetRows: AssetTreeRow[];
  initialSelection?: TreeNodeSelection;
  onClose: () => void;
  onCreated: () => void;
}

const FUNCTION_OPTIONS: {
  id: NodeFunctionType;
  label: string;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  { id: 'ENTERPRISE', label: 'Empresa / Grupo', subtitle: 'Nível corporativo / topo', icon: Building2 },
  { id: 'PLANT', label: 'Usina', subtitle: 'Nível de planta ISA-95', icon: Factory },
  { id: 'UNIT', label: 'Unidade', subtitle: 'Área / Unidade geradora', icon: Zap },
  { id: 'GENERATOR', label: 'Gerador', subtitle: 'Equipamento gerador', icon: Zap },
  { id: 'TURBINE', label: 'Turbina', subtitle: 'Equipamento hidráulico', icon: Cpu },
  { id: 'PANEL', label: 'Painel', subtitle: 'Quadro / CCM / Proteção', icon: LayoutGrid },
  { id: 'TRANSFORMER', label: 'Transformador', subtitle: 'Subestação / Elevador', icon: Server },
  { id: 'ANALOG', label: 'Ponto Analógico', subtitle: 'Tag contínua (MW, °C, RPM)', icon: Gauge },
  { id: 'DIGITAL', label: 'Ponto Digital', subtitle: 'Tag booleana (0 / 1)', icon: ToggleLeft },
];

function getEquipmentIcon(equipmentType: string | null) {
  switch (equipmentType) {
    case 'GENERATOR':
      return Zap;
    case 'PANEL':
      return LayoutGrid;
    case 'TRANSFORMER':
      return Server;
    default:
      return Cpu;
  }
}

function getInitialTarget(
  assetRows: AssetTreeRow[],
  initialSelection?: TreeNodeSelection
): TreeTargetSelection {
  if (initialSelection && initialSelection.kind !== 'ALL') {
    if (initialSelection.kind === 'ENTERPRISE') {
      return { level: 'ENTERPRISE', id: initialSelection.id, breadcrumb: initialSelection.label };
    }
    if (initialSelection.kind === 'PLANT') {
      return { level: 'PLANT', id: initialSelection.id, breadcrumb: initialSelection.label };
    }
    if (initialSelection.kind === 'UNIT') {
      return { level: 'UNIT', id: initialSelection.id, breadcrumb: initialSelection.label };
    }
    if (initialSelection.kind === 'EQUIPMENT') {
      return { level: 'EQUIPMENT', id: initialSelection.id, breadcrumb: initialSelection.label };
    }
    if (initialSelection.kind === 'TAG') {
      const row = assetRows.find((r) => r.equipment_id === initialSelection.equipmentId);
      return {
        level: 'EQUIPMENT',
        id: initialSelection.equipmentId,
        breadcrumb: row?.equipment_name || initialSelection.equipmentId,
      };
    }
  }

  const firstEq = assetRows.find((r) => r.equipment_id && r.equipment_name);
  if (firstEq?.equipment_id) {
    return {
      level: 'EQUIPMENT',
      id: firstEq.equipment_id,
      breadcrumb: `${firstEq.enterprise_name} › ${firstEq.plant_name ?? ''} › ${firstEq.unit_name ?? ''} › ${firstEq.equipment_name}`,
    };
  }

  return { level: 'ROOT', breadcrumb: 'Raiz da Árvore (Nível mais alto)' };
}

export const CreateNodeModal: React.FC<CreateNodeModalProps> = ({
  assetRows,
  initialSelection,
  onClose,
  onCreated,
}) => {
  const [fnType, setFnType] = useState<NodeFunctionType>('ANALOG');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hierarchy = useMemo(() => buildAssetHierarchy(assetRows), [assetRows]);
  const [target, setTarget] = useState<TreeTargetSelection>(() =>
    getInitialTarget(assetRows, initialSelection)
  );
  const [treeSearch, setTreeSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // Campos comuns
  const [nodeId, setNodeId] = useState('');
  const [nameOrDesc, setNameOrDesc] = useState('');
  const [location, setLocation] = useState('');
  const [nominalPowerMw, setNominalPowerMw] = useState(100);

  // Campos de Tag (OPC / Modbus)
  const [protocol, setProtocol] = useState<SourceProtocol>('OPC_CLASSIC');
  const [sourceAddress, setSourceAddress] = useState('ns=2;s=UG09.Device.Point01');
  const [modbusHost, setModbusHost] = useState('192.168.1.10:502');
  const [modbusUnitId, setModbusUnitId] = useState('1');
  const [modbusRegType, setModbusRegType] = useState<'hr' | 'ir' | 'coil' | 'di'>('hr');
  const [modbusRegister, setModbusRegister] = useState('40001');

  const [engineeringUnit, setEngineeringUnit] = useState('MW');
  const [samplingMs, setSamplingMs] = useState(1000);
  const [deadband, setDeadband] = useState(0.1);
  const [aggregationMode, setAggregationMode] = useState<AggregationMode>('AVG');
  const [lowerLimit, setLowerLimit] = useState(0);
  const [upperLimit, setUpperLimit] = useState(100);
  const [alarmLow, setAlarmLow] = useState(10);
  const [alarmHigh, setAlarmHigh] = useState(90);
  const [digitalZero, setDigitalZero] = useState('ABERTO / DESLIGADO');
  const [digitalOne, setDigitalOne] = useState('FECHADO / LIGADO');

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const toggleTreeNode = (e: React.MouseEvent, key: string) => {
    e.stopPropagation();
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleProtocolChange = (nextProtocol: SourceProtocol) => {
    setProtocol(nextProtocol);
    if (nextProtocol === 'OPC_CLASSIC') {
      setSourceAddress('ns=2;s=UG09.Device.Point01');
    } else if (nextProtocol === 'MODBUS_TCP') {
      setSourceAddress(`modbus://${modbusHost}/unit=${modbusUnitId}/${modbusRegType}=${modbusRegister}`);
    } else if (nextProtocol === 'MODBUS_RTU') {
      setSourceAddress(`modbus-rtu:///dev/ttyUSB0/unit=${modbusUnitId}/${modbusRegType}=${modbusRegister}`);
    } else {
      setSourceAddress('sim://synthetic/default');
    }
  };

  const syncModbusAddress = (
    host: string,
    unit: string,
    regType: 'hr' | 'ir' | 'coil' | 'di',
    reg: string
  ) => {
    const prefix = protocol === 'MODBUS_RTU' ? 'modbus-rtu:///dev/ttyUSB0' : `modbus://${host}`;
    setSourceAddress(`${prefix}/unit=${unit}/${regType}=${reg}`);
  };

  const isTag = fnType === 'ANALOG' || fnType === 'DIGITAL';
  const isEquipment =
    fnType === 'GENERATOR' ||
    fnType === 'TURBINE' ||
    fnType === 'PANEL' ||
    fnType === 'TRANSFORMER';

  const isTargetSelected = (level: CreateTargetLevel, id?: string) => {
    if (target.level !== level) return false;
    if (level === 'ROOT' || level === 'ABOVE_ROOT') return true;
    return target.id === id;
  };

  const matchesSearch = (text: string) => {
    const q = treeSearch.trim().toLowerCase();
    if (!q) return true;
    return text.toLowerCase().includes(q);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!nodeId.trim() || !nameOrDesc.trim()) {
      setErrorMsg('Preencha o identificador e o nome/descrição.');
      return;
    }

    const normalizedId = nodeId.trim().toUpperCase();
    const normalizedName = nameOrDesc.trim();

    setSaving(true);
    try {
      if (fnType === 'ENTERPRISE') {
        await createEnterprise({
          enterprise_id: normalizedId,
          name: normalizedName,
          target_level: target.level,
          target_id: target.id,
          wrap_existing_roots: target.level === 'ABOVE_ROOT',
        });
      } else if (fnType === 'PLANT') {
        await createPlant({
          plant_id: normalizedId,
          target_level: target.level,
          target_id: target.id,
          name: normalizedName,
          location: location.trim() || undefined,
        });
      } else if (fnType === 'UNIT') {
        await createUnit({
          unit_id: normalizedId,
          target_level: target.level,
          target_id: target.id,
          name: normalizedName,
          nominal_power_mw: nominalPowerMw,
        });
      } else if (isEquipment) {
        await createEquipment({
          equipment_id: normalizedId,
          target_level: target.level,
          target_id: target.id,
          name: normalizedName,
          equipment_type: fnType,
        });
      } else {
        await createTag({
          tag_id: normalizedId,
          target_level: target.level,
          target_id: target.id,
          source_system: protocol,
          source_node_id: sourceAddress.trim(),
          description: normalizedName,
          tag_type: fnType === 'DIGITAL' ? 'DIGITAL' : 'ANALOG',
          engineering_unit: fnType === 'DIGITAL' ? 'BOOL' : engineeringUnit.trim(),
          sampling_interval_ms: samplingMs,
          deadband_value: fnType === 'DIGITAL' ? 0 : deadband,
          aggregation_mode: fnType === 'ANALOG' ? aggregationMode : 'RAW',
          lower_limit: fnType === 'ANALOG' ? lowerLimit : '',
          upper_limit: fnType === 'ANALOG' ? upperLimit : '',
          alarm_low: fnType === 'ANALOG' ? alarmLow : '',
          alarm_high: fnType === 'ANALOG' ? alarmHigh : '',
          digital_zero_label: digitalZero,
          digital_one_label: digitalOne,
          enabled: true,
        });
      }

      onCreated();
      onClose();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Erro ao criar ponto na árvore ISA-95.';
      setErrorMsg(msg);
    } finally {
      setSaving(false);
    }
  };

  const renderPickerEquipment = (eq: EquipmentNode, pathPrefix: string): React.ReactNode => {
    const eqKey = `eq:${eq.equipment_id}`;
    const isEqCollapsed = !!collapsed[eqKey] && !treeSearch.trim();
    const selected = isTargetSelected('EQUIPMENT', eq.equipment_id);
    const EqIcon = getEquipmentIcon(eq.equipment_type);
    const fullPath = `${pathPrefix} › ${eq.name}`;

    return (
      <div key={eq.equipment_id} className="space-y-0.5">
        <button
          type="button"
          onClick={() =>
            setTarget({ level: 'EQUIPMENT', id: eq.equipment_id, breadcrumb: fullPath })
          }
          className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-left text-xs transition-colors ${
            selected
              ? 'bg-blue-600 text-white font-semibold shadow-sm'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          {eq.children.length > 0 ? (
            <span
              onClick={(e) => toggleTreeNode(e, eqKey)}
              className={`p-0.5 rounded ${selected ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
            >
              {isEqCollapsed ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </span>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <EqIcon className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-blue-100' : 'text-slate-400'}`} />
          <span className="truncate flex-1">{eq.name}</span>
          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
        </button>

        {!isEqCollapsed && eq.children.length > 0 && (
          <div className="pl-3 ml-2.5 border-l border-slate-200 space-y-0.5">
            {eq.children.map((child) => renderPickerEquipment(child, fullPath))}
          </div>
        )}
      </div>
    );
  };

  const renderPickerEnterprise = (
    ent: EnterpriseNode,
    pathPrefix = '',
    isNested = false
  ): React.ReactNode => {
    const entKey = `ent:${ent.enterprise_id}`;
    const isEntCollapsed = !!collapsed[entKey] && !treeSearch.trim();
    const selected = isTargetSelected('ENTERPRISE', ent.enterprise_id);
    const fullPath = pathPrefix ? `${pathPrefix} › ${ent.name}` : ent.name;

    return (
      <div
        key={ent.enterprise_id}
        className={isNested ? 'pl-3 ml-2.5 border-l border-slate-200 space-y-0.5' : 'space-y-0.5'}
      >
        <button
          type="button"
          onClick={() =>
            setTarget({ level: 'ENTERPRISE', id: ent.enterprise_id, breadcrumb: fullPath })
          }
          className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-left text-xs font-semibold transition-colors ${
            selected
              ? 'bg-blue-600 text-white shadow-sm'
              : 'text-slate-800 hover:bg-slate-100'
          }`}
        >
          <span
            onClick={(e) => toggleTreeNode(e, entKey)}
            className={`p-0.5 rounded ${selected ? 'hover:bg-blue-500' : 'hover:bg-slate-200'}`}
          >
            {isEntCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
          <Building2
            className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-blue-100' : 'text-slate-500'}`}
          />
          <span className="truncate flex-1">{ent.name}</span>
          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
        </button>

        {!isEntCollapsed && (
          <div className="space-y-0.5">
            {ent.children.map((childEnt) => renderPickerEnterprise(childEnt, fullPath, true))}
            {ent.plants.map((plant) => {
              const plantKey = `plant:${plant.plant_id}`;
              const isPlantCollapsed = !!collapsed[plantKey] && !treeSearch.trim();
              const plantSelected = isTargetSelected('PLANT', plant.plant_id);
              const plantPath = `${fullPath} › ${plant.name}`;

              return (
                <div
                  key={plant.plant_id}
                  className="pl-3 ml-2.5 border-l border-slate-200 space-y-0.5"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setTarget({ level: 'PLANT', id: plant.plant_id, breadcrumb: plantPath })
                    }
                    className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-left text-xs font-medium transition-colors ${
                      plantSelected
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span
                      onClick={(e) => toggleTreeNode(e, plantKey)}
                      className={`p-0.5 rounded ${
                        plantSelected ? 'hover:bg-blue-500' : 'hover:bg-slate-200'
                      }`}
                    >
                      {isPlantCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </span>
                    <Factory
                      className={`w-3.5 h-3.5 shrink-0 ${
                        plantSelected ? 'text-blue-100' : 'text-blue-600'
                      }`}
                    />
                    <span className="truncate flex-1">{plant.name}</span>
                    {plantSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>

                  {!isPlantCollapsed &&
                    plant.units.map((unit) => {
                      const unitKey = `unit:${unit.unit_id}`;
                      const isUnitCollapsed = !!collapsed[unitKey] && !treeSearch.trim();
                      const unitSelected = isTargetSelected('UNIT', unit.unit_id);
                      const unitPath = `${plantPath} › ${unit.name}`;

                      return (
                        <div
                          key={unit.unit_id}
                          className="pl-3 ml-2.5 border-l border-slate-200 space-y-0.5"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setTarget({ level: 'UNIT', id: unit.unit_id, breadcrumb: unitPath })
                            }
                            className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-left text-xs font-medium transition-colors ${
                              unitSelected
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            <span
                              onClick={(e) => toggleTreeNode(e, unitKey)}
                              className={`p-0.5 rounded ${
                                unitSelected ? 'hover:bg-blue-500' : 'hover:bg-slate-200'
                              }`}
                            >
                              {isUnitCollapsed ? (
                                <ChevronRight className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </span>
                            <Zap
                              className={`w-3.5 h-3.5 shrink-0 ${
                                unitSelected ? 'text-amber-200' : 'text-amber-500'
                              }`}
                            />
                            <span className="truncate flex-1">{unit.name}</span>
                            {unitSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>

                          {!isUnitCollapsed && (
                            <div className="pl-3 ml-2.5 border-l border-slate-200 space-y-0.5">
                              {unit.equipments
                                .filter(
                                  (eq) =>
                                    matchesSearch(eq.name) ||
                                    matchesSearch(eq.equipment_id) ||
                                    matchesSearch(unit.name) ||
                                    matchesSearch(plant.name) ||
                                    matchesSearch(ent.name)
                                )
                                .map((eq) => renderPickerEquipment(eq, unitPath))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full overflow-hidden border border-slate-200/80 flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/20 border border-blue-400/30 text-blue-300">
              <Plus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold tracking-tight">
                Novo Ponto na Árvore ISA-95
              </h3>
              <p className="text-xs text-slate-300">
                Selecione na árvore ao lado onde o ponto será inserido e escolha o nível/função desejada
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-hidden flex flex-col">
          <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 overflow-y-auto lg:overflow-hidden">
            {/* Coluna Esquerda: Árvore ISA-95 sempre aberta para seleção do local */}
            <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/60 flex flex-col lg:max-h-[70vh]">
              <div className="p-4 border-b border-slate-200/80 space-y-2.5 bg-white">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                    <FolderTree className="w-4 h-4 text-blue-600" />
                    Onde será criado?
                  </span>
                  <span className="text-[11px] text-slate-400">Clique no nó pai</span>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={treeSearch}
                    onChange={(e) => setTreeSearch(e.target.value)}
                    placeholder="Filtrar árvore..."
                    className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  />
                </div>

                {/* Opções de topo da árvore */}
                <div className="grid grid-cols-1 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setTarget({
                        level: 'ABOVE_ROOT',
                        breadcrumb: 'Acima da árvore atual (Novo nível mais alto)',
                      })
                    }
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs transition-all ${
                      isTargetSelected('ABOVE_ROOT')
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm font-semibold'
                        : 'bg-indigo-50/60 text-indigo-900 border-indigo-200/80 hover:bg-indigo-100/70 font-medium'
                    }`}
                  >
                    <ArrowUpToLine className="w-3.5 h-3.5 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="truncate">Acima do nível atual (Novo topo)</div>
                      <div
                        className={`text-[10px] truncate ${
                          isTargetSelected('ABOVE_ROOT') ? 'text-indigo-100' : 'text-indigo-600/80'
                        }`}
                      >
                        Envolve a árvore existente como nível mais alto
                      </div>
                    </div>
                    {isTargetSelected('ABOVE_ROOT') && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setTarget({
                        level: 'ROOT',
                        breadcrumb: 'Raiz da Árvore (Nível mais alto independente)',
                      })
                    }
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl border text-left text-xs transition-all ${
                      isTargetSelected('ROOT')
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm font-semibold'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100 font-medium'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate flex-1">Novo ramo na raiz (Nível mais alto)</span>
                    {isTargetSelected('ROOT') && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                </div>
              </div>

              <div className="p-3 overflow-y-auto flex-1 space-y-1 select-none">
                {hierarchy.length === 0 ? (
                  <p className="text-xs text-slate-400 px-2 py-4">
                    Nenhum ativo encontrado na árvore.
                  </p>
                ) : (
                  hierarchy.map((ent) => renderPickerEnterprise(ent))
                )}
              </div>
            </div>

            {/* Coluna Direita: Função/Nível + Dados do Ponto + Protocolo */}
            <div className="lg:col-span-7 p-6 space-y-5 overflow-y-auto lg:max-h-[70vh]">
              {errorMsg && (
                <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Resumo do local selecionado na árvore */}
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs">
                <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
                <div className="min-w-0 flex-1">
                  <span className="text-slate-500 font-medium">Local selecionado: </span>
                  <span className="font-semibold text-slate-800 break-words">
                    {target.breadcrumb}
                  </span>
                </div>
              </div>

              {/* Seletor de Função / Nível */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Função / Nível do Ponto
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {FUNCTION_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = fnType === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFnType(opt.id)}
                        className={`p-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/20'
                            : 'border-slate-200 hover:border-slate-300 bg-white'
                        }`}
                      >
                        <Icon
                          className={`w-4 h-4 mb-1 ${active ? 'text-blue-600' : 'text-slate-400'}`}
                        />
                        <div className="text-xs font-semibold text-slate-800">{opt.label}</div>
                        <div className="text-[10px] text-slate-400 leading-tight mt-0.5">
                          {opt.subtitle}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Identificação */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                    {isTag ? 'Tag ID' : 'Identificador (ID)'}
                  </label>
                  <input
                    type="text"
                    placeholder={
                      fnType === 'ENTERPRISE'
                        ? 'Ex: HOLDING_ENERGIA'
                        : fnType === 'PLANT'
                        ? 'Ex: ILHA_SOLTEIRA'
                        : fnType === 'UNIT'
                        ? 'Ex: UG10'
                        : isEquipment
                        ? 'Ex: UG09_TRAFO_01'
                        : 'Ex: JUPIA.UG09.TRAFO.TEMP_OLEO'
                    }
                    value={nodeId}
                    onChange={(e) => setNodeId(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                    {isTag ? 'Descrição do Ponto' : 'Nome do Ativo'}
                  </label>
                  <input
                    type="text"
                    placeholder={
                      fnType === 'ENTERPRISE'
                        ? 'Ex: Grupo Energia Brasil'
                        : fnType === 'PLANT'
                        ? 'Ex: UHE Ilha Solteira'
                        : fnType === 'UNIT'
                        ? 'Ex: Unidade Geradora 10'
                        : isEquipment
                        ? 'Ex: Transformador Elevador 01'
                        : 'Ex: Temperatura do Óleo do Transformador'
                    }
                    value={nameOrDesc}
                    onChange={(e) => setNameOrDesc(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  />
                </div>

                {fnType === 'PLANT' && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Localização (Município/UF)
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Ilha Solteira/SP"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </div>
                )}

                {fnType === 'UNIT' && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                      Potência Nominal (MW)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={nominalPowerMw}
                      onChange={(e) => setNominalPowerMw(Number(e.target.value))}
                      className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </div>
                )}
              </div>

              {/* Configuração de Aquisição OPC Classic / Modbus para Pontos */}
              {isTag && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
                  <div className="flex items-center gap-2">
                    <Radio className="w-4 h-4 text-blue-600" />
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Endereçamento de Aquisição (OPC Classic / Modbus)
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      [
                        { id: 'OPC_CLASSIC', label: 'OPC Classic' },
                        { id: 'MODBUS_TCP', label: 'Modbus TCP' },
                        { id: 'MODBUS_RTU', label: 'Modbus RTU' },
                        { id: 'PI_AFSDK', label: 'PI Server' },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleProtocolChange(p.id)}
                        className={`px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                          protocol === p.id
                            ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  {(protocol === 'MODBUS_TCP' || protocol === 'MODBUS_RTU') && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-white p-3 rounded-xl border border-slate-200">
                      {protocol === 'MODBUS_TCP' && (
                        <div>
                          <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                            IP : Porta
                          </label>
                          <input
                            type="text"
                            value={modbusHost}
                            onChange={(e) => {
                              setModbusHost(e.target.value);
                              syncModbusAddress(e.target.value, modbusUnitId, modbusRegType, modbusRegister);
                            }}
                            className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
                          />
                        </div>
                      )}
                      <div>
                        <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                          Slave / Unit ID
                        </label>
                        <input
                          type="number"
                          value={modbusUnitId}
                          onChange={(e) => {
                            setModbusUnitId(e.target.value);
                            syncModbusAddress(modbusHost, e.target.value, modbusRegType, modbusRegister);
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                          Registrador
                        </label>
                        <select
                          value={modbusRegType}
                          onChange={(e) => {
                            const val = e.target.value as 'hr' | 'ir' | 'coil' | 'di';
                            setModbusRegType(val);
                            syncModbusAddress(modbusHost, modbusUnitId, val, modbusRegister);
                          }}
                          className="w-full px-2 py-1.5 border border-slate-200 rounded-lg text-xs"
                        >
                          <option value="hr">Holding Reg (4x)</option>
                          <option value="ir">Input Reg (3x)</option>
                          <option value="coil">Coil (0x)</option>
                          <option value="di">Discrete In (1x)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-1">
                          Endereço
                        </label>
                        <input
                          type="text"
                          value={modbusRegister}
                          onChange={(e) => {
                            setModbusRegister(e.target.value);
                            syncModbusAddress(modbusHost, modbusUnitId, modbusRegType, e.target.value);
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Endereço do Ponto (<code className="font-mono">source_node_id</code>)
                    </label>
                    <input
                      type="text"
                      value={sourceAddress}
                      onChange={(e) => setSourceAddress(e.target.value)}
                      placeholder="ns=2;s=UG09.Turbine.Speed ou modbus://192.168.1.10:502/unit=1/hr=40001"
                      className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                  </div>

                  {/* Parâmetros analógicos ou digitais */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Intervalo (ms)
                      </label>
                      <input
                        type="number"
                        value={samplingMs}
                        onChange={(e) => setSamplingMs(Number(e.target.value))}
                        className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                      />
                    </div>

                    {fnType === 'ANALOG' ? (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Unidade (°C, MW, kV)
                          </label>
                          <input
                            type="text"
                            value={engineeringUnit}
                            onChange={(e) => setEngineeringUnit(e.target.value)}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Deadband
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            value={deadband}
                            onChange={(e) => setDeadband(Number(e.target.value))}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Limite Inferior / Superior
                          </label>
                          <div className="flex gap-1.5">
                            <input
                              type="number"
                              value={lowerLimit}
                              onChange={(e) => setLowerLimit(Number(e.target.value))}
                              className="w-1/2 px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                            />
                            <input
                              type="number"
                              value={upperLimit}
                              onChange={(e) => setUpperLimit(Number(e.target.value))}
                              className="w-1/2 px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                            />
                          </div>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Alarme Mínimo / Máximo
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              value={alarmLow}
                              onChange={(e) => setAlarmLow(Number(e.target.value))}
                              className="w-1/2 px-2.5 py-1.5 bg-white border border-amber-200 rounded-lg text-xs font-mono"
                            />
                            <input
                              type="number"
                              value={alarmHigh}
                              onChange={(e) => setAlarmHigh(Number(e.target.value))}
                              className="w-1/2 px-2.5 py-1.5 bg-white border border-red-200 rounded-lg text-xs font-mono"
                            />
                          </div>
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Modo de Agregação Analógica (Padrão: Média)
                          </label>
                          <select
                            value={aggregationMode}
                            onChange={(e) => setAggregationMode(e.target.value as AggregationMode)}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-800"
                          >
                            {AGGREGATION_MODE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Rótulo Estado 0
                          </label>
                          <input
                            type="text"
                            value={digitalZero}
                            onChange={(e) => setDigitalZero(e.target.value)}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Rótulo Estado 1
                          </label>
                          <input
                            type="text"
                            value={digitalOne}
                            onChange={(e) => setDigitalOne(e.target.value)}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="px-6 py-3.5 flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/70 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-200 bg-white rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold flex items-center gap-2 shadow-sm shadow-blue-600/20"
            >
              <Activity className="w-4 h-4" />
              {saving ? 'Criando...' : 'Adicionar à Árvore'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

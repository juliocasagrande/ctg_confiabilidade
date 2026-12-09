import React, { useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { deleteMacroNode, MacroNodeLevel, updateMacroNode } from '../services/api';

export interface EditableMacroNode {
  level: MacroNodeLevel;
  id: string;
  name: string;
  location?: string | null;
  nominal_power_mw?: number | string | null;
  equipment_type?: string | null;
}

interface EditNodeModalProps {
  node: EditableMacroNode;
  onClose: () => void;
  onSaved: () => void;
}

const LEVEL_LABELS: Record<MacroNodeLevel, string> = {
  ENTERPRISE: 'Empresa',
  PLANT: 'Usina',
  UNIT: 'Unidade Geradora',
  EQUIPMENT: 'Equipamento / Painel',
};

export const EditNodeModal: React.FC<EditNodeModalProps> = ({ node, onClose, onSaved }) => {
  const [name, setName] = useState(node.name);
  const [location, setLocation] = useState(node.location || '');
  const [nominalPower, setNominalPower] = useState(
    node.nominal_power_mw ? String(node.nominal_power_mw) : '100'
  );
  const [equipmentType, setEquipmentType] = useState(node.equipment_type || 'OTHER');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      await updateMacroNode({
        level: node.level,
        id: node.id,
        name: name.trim(),
        location: node.level === 'PLANT' ? location.trim() || null : undefined,
        nominal_power_mw:
          node.level === 'UNIT' && nominalPower ? Number(nominalPower) : undefined,
        equipment_type: node.level === 'EQUIPMENT' ? equipmentType : undefined,
      });
      onSaved();
      onClose();
    } catch {
      setErrorMsg('Erro ao salvar alterações do nó.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setErrorMsg(null);
    setSaving(true);
    try {
      await deleteMacroNode(node.level, node.id);
      onSaved();
      onClose();
    } catch {
      setErrorMsg('Erro ao excluir nó e seus vínculos.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold">Editar {LEVEL_LABELS[node.level]}</h2>
            <p className="text-[11px] font-mono text-slate-400">{node.id}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4 text-sm">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
              {errorMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Nome
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
          </div>

          {node.level === 'PLANT' && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Localização
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Ex: Castilho / SP"
                className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
          )}

          {node.level === 'UNIT' && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Potência Nominal (MW)
              </label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={nominalPower}
                onChange={(e) => setNominalPower(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
          )}

          {node.level === 'EQUIPMENT' && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Função / Tipo do Equipamento
              </label>
              <select
                value={equipmentType}
                onChange={(e) => setEquipmentType(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              >
                <option value="GENERATOR">Gerador</option>
                <option value="TURBINE">Turbina</option>
                <option value="PANEL">Painel</option>
                <option value="TRANSFORMER">Transformador</option>
                <option value="BEARING">Mancal</option>
                <option value="OTHER">Outro</option>
              </select>
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Excluir
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-700 text-white transition-colors"
              >
                Confirmar Exclusão
              </button>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white shadow-sm disabled:opacity-60"
              >
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

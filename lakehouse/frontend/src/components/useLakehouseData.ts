import { useCallback, useEffect, useState } from 'react';
import {
  fetchAddressCatalog, fetchEndpoints, fetchFinOpsSummary, fetchMedallionRules,
  fetchMedallionSummary, fetchMLOpsOverview
} from '../services/api';
import type {
  AcquisitionEndpoint, AddressCatalogEntry, FinOpsSummary, MedallionRule, MedallionSummary, MLOpsOverview
} from '../types/industrial';

export type LakehouseFeedback = { type: 'ok' | 'err'; text: string } | null;

// Ramos retirados da visualização do Catálogo de Endereços.
const HIDDEN_CATALOG_PLANT_IDS = new Set([
  'SDP',
  'EEAA5A37-BCC4-426B-9D8D-DF40BE',
  'FEB5C2DF-3E8D-4E9E-A32B-1B39F8',
]);

export function useLakehouseData(subTab: string) {
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<LakehouseFeedback>(null);

  const [summary, setSummary] = useState<MedallionSummary | null>(null);
  const [finops, setFinops] = useState<FinOpsSummary | null>(null);
  const [mlops, setMlops] = useState<MLOpsOverview | null>(null);
  const [endpoints, setEndpoints] = useState<AcquisitionEndpoint[]>([]);
  const [catalog, setCatalog] = useState<AddressCatalogEntry[]>([]);
  const [rules, setRules] = useState<MedallionRule[]>([]);
  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [medRes, epsRes, rlsRes, finRes, mlRes] = await Promise.allSettled([
        fetchMedallionSummary(),
        fetchEndpoints(),
        fetchMedallionRules(),
        fetchFinOpsSummary(),
        fetchMLOpsOverview(),
      ]);
      if (medRes.status === 'fulfilled') setSummary(medRes.value);
      if (epsRes.status === 'fulfilled') setEndpoints(epsRes.value);
      if (rlsRes.status === 'fulfilled') setRules(rlsRes.value);
      if (finRes.status === 'fulfilled') setFinops(finRes.value);
      if (mlRes.status === 'fulfilled') setMlops(mlRes.value);

      const coreFailures = [medRes, epsRes, rlsRes].filter((r) => r.status === 'rejected').length;
      if (coreFailures > 0) {
        setFeedback({
          type: 'err',
          text: 'Alguns indicadores do Lakehouse demoraram para responder; clique em atualizar se necessário.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Carrega o catálogo de endereços (~2.8 MB) sob demanda apenas quando a aba CATALOG é aberta
  useEffect(() => {
    if (subTab !== 'CATALOG' || catalog.length > 0) return;
    fetchAddressCatalog()
      .then((rows) => setCatalog(rows.filter((row) => !HIDDEN_CATALOG_PLANT_IDS.has(row.plant_id))))
      .catch(() => setFeedback({ type: 'err', text: 'Falha ao carregar o catálogo de endereços.' }));
  }, [subTab, catalog.length]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  return { loading, feedback, setFeedback, summary, finops, setFinops, mlops, endpoints, catalog, setCatalog, rules, loadAll };
}

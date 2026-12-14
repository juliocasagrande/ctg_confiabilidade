import { useState } from 'react';
import { triggerMedallionMaterialization } from '../services/api';
import type { LakehouseFeedback } from './useLakehouseData';

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function useLakehouseActions(loadAll: () => Promise<void>, setFeedback: (value: LakehouseFeedback) => void) {
  const [partitionDate, setPartitionDate] = useState(getTodayIsoDate());
  const [materializing, setMaterializing] = useState(false);

  const handleMaterialize = async () => {
    setFeedback(null);
    setMaterializing(true);
    try {
      const res = await triggerMedallionMaterialization(partitionDate);
      setFeedback({
        type: 'ok',
        text: `Execução Dagster iniciada para ${res.partition} (Run ID: ${res.run_id.slice(0, 8)}..., status: ${res.status}).`,
      });
      setTimeout(loadAll, 2500);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Falha ao acionar pipeline no Dagster.';
      setFeedback({ type: 'err', text: msg });
    } finally {
      setMaterializing(false);
    }
  };

  return { partitionDate, setPartitionDate, materializing, handleMaterialize };
}

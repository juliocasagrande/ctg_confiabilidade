import { DuckBusyError, escapeSqlLiteral, runDuckQuery } from '../db/duckdb';
import { storageUri, toDuckPath } from '../db/storage';

type Layer = 'bronze' | 'silver';

interface PartitionFile {
  uri: string;
  plant: string;
  unit: string;
  day: string;
}

const DAY_MS = 86_400_000;
// Suporta hierarquia plant=<UHE>/unit=<UG>/year=<ANO>/month=<MES>/day=<DIA>/<arquivo>.parquet
// (com fallback retrocompatível para arquivos legados sem unit=).
const partitionPattern =
  /(?:^s3:\/\/|\/)(?:bronze|silver)\/plant=([^/]+)(?:\/unit=([^/]+))?\/year=(\d{4})\/month=(\d{2})\/day=(\d{2})\/([^/]+\.parquet)$/;

function datePrefixes(firstDay?: string, lastDay?: string): string[][] {
  if (!firstDay || !lastDay) return [[]];

  const first = new Date(firstDay);
  const last = new Date(lastDay);
  const days = (last.getTime() - first.getTime()) / DAY_MS + 1;
  if (days <= 3) {
    return Array.from({ length: days }, (_, offset) => {
      const [year, month, day] = new Date(first.getTime() + offset * DAY_MS).toISOString().slice(0, 10).split('-');
      return [`year=${year}`, `month=${month}`, `day=${day}`];
    });
  }

  const months = (last.getUTCFullYear() - first.getUTCFullYear()) * 12
    + last.getUTCMonth() - first.getUTCMonth() + 1;
  if (months > 6) return [[]];

  // Monthly prefixes limit the number of listings for longer ranges.
  first.setUTCDate(1);
  return Array.from({ length: months }, (_, offset) => {
    const monthStart = new Date(first);
    monthStart.setUTCMonth(first.getUTCMonth() + offset);
    const [year, month] = monthStart.toISOString().slice(0, 7).split('-');
    return [`year=${year}`, `month=${month}`];
  });
}

async function listPartitionFiles(
  layer: Layer,
  plants: string[],
  units: string[] = [],
  firstDay?: string,
  lastDay?: string
): Promise<PartitionFile[]> {
  if (firstDay && lastDay && firstDay > lastDay) return [];

  const prefixes = plants.length > 0 ? datePrefixes(firstDay, lastDay) : [[]];
  const filename = layer === 'silver' ? 'telemetry*.parquet' : '*.parquet';
  const unitList = units.length > 0 ? units : ['*'];
  const patterns = (plants.length > 0 ? plants : ['*']).flatMap((plant) =>
    unitList.flatMap((unit) =>
      prefixes.map((prefix) =>
        storageUri(
          layer,
          [`plant=${plant}`, `unit=${unit}`, ...prefix, ...Array<string>(3 - prefix.length).fill('*'), filename].join('/')
        )
      )
    )
  );

  const files = await runDuckQuery<{ file: string }>(
    patterns.map((pattern) => `SELECT file FROM glob('${escapeSqlLiteral(pattern)}')`).join(' UNION ALL ')
  ).catch((err: unknown) => {
    if (err instanceof DuckBusyError) throw err;
    return [];
  });

  const partitions: PartitionFile[] = [];
  for (const { file } of files) {
    const normalizedFile = toDuckPath(file);
    const match = partitionPattern.exec(normalizedFile);
    if (!match) continue;
    const [, plant, unit, year, month, day, name] = match;
    if (layer === 'silver' && name !== 'telemetry.parquet') continue;
    const date = `${year}-${month}-${day}`;
    if ((firstDay && date < firstDay) || (lastDay && date > lastDay)) continue;
    partitions.push({ uri: normalizedFile, plant, unit: unit || 'GENERAL', day: date });
  }
  return partitions;
}

export async function resolveExportFiles(
  plants: string[],
  startMs?: number,
  endMs?: number,
  units: string[] = []
) {
  const firstDay = startMs === undefined ? undefined : new Date(startMs).toISOString().slice(0, 10);
  const lastDay = endMs === undefined ? undefined : new Date(endMs).toISOString().slice(0, 10);
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(now - DAY_MS).toISOString().slice(0, 10);

  const [bronze, silver] = await Promise.all([
    listPartitionFiles('bronze', plants, units, firstDay, lastDay),
    firstDay && firstDay < today
      ? listPartitionFiles('silver', plants, units, firstDay, lastDay && lastDay < today ? lastDay : yesterday)
      : Promise.resolve([]),
  ]);
  const partitionKey = ({ plant, unit, day }: PartitionFile) => `${plant}/${unit}/${day}`;
  const silverPartitions = new Set(silver.map(partitionKey));
  return {
    bronze: bronze.filter((file) => !silverPartitions.has(partitionKey(file))).map(({ uri }) => uri),
    silver: silver.map(({ uri }) => uri),
    allBronze: bronze.map(({ uri }) => uri),
  };
}

import React, { useEffect, useState } from 'react';
import { Activity, CheckCircle2, Database, HardDrive, Loader2, Server, Zap } from 'lucide-react';
import { API_BASE_URL } from '../services/api';

interface ServiceStatus {
  api: boolean;
  postgres: boolean;
  minio: boolean;
  duckdb: boolean;
}

interface SplashScreenProps {
  onReady: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onReady }) => {
  const [services, setServices] = useState<ServiceStatus>({
    api: false,
    postgres: false,
    minio: false,
    duckdb: false,
  });
  const [elapsedMs, setElapsedMs] = useState(0);
  const [phaseLabel, setPhaseLabel] = useState('Inicializando serviços do Lakehouse...');
  const [readyToEnter, setReadyToEnter] = useState(false);

  useEffect(() => {
    let active = true;
    const startedAt = Date.now();

    const timer = window.setInterval(() => {
      if (!active) return;
      setElapsedMs(Date.now() - startedAt);
    }, 200);

    const pollHealth = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/health`, { cache: 'no-store' });
        if (!res.ok) throw new Error('Health unavailable');
        const data = await res.json();
        if (!active) return;

        const next: ServiceStatus = {
          api: Boolean(data?.services?.api ?? true),
          postgres: Boolean(data?.services?.postgres),
          minio: Boolean(data?.services?.minio),
          duckdb: Boolean(data?.services?.duckdb),
        };
        setServices(next);

        if (next.api && next.postgres && next.minio && next.duckdb) {
          setPhaseLabel('Todos os serviços operacionais');
          setReadyToEnter(true);
          window.setTimeout(() => {
            if (active) onReady();
          }, 650);
          return;
        }
        setPhaseLabel('Aguardando sincronização dos bancos...');
      } catch {
        if (!active) return;
        setPhaseLabel('Conectando ao servidor supervisório...');
      }

      if (active) {
        window.setTimeout(pollHealth, 700);
      }
    };

    pollHealth();

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [onReady]);

  const items = [
    {
      key: 'api',
      label: 'Backend API & SSE',
      sub: 'Node.js · Telemetria em tempo real',
      ok: services.api,
      icon: Server,
    },
    {
      key: 'postgres',
      label: 'PostgreSQL ISA-95',
      sub: 'Catálogo de ativos e usuários',
      ok: services.postgres,
      icon: Database,
    },
    {
      key: 'minio',
      label: 'MinIO Object Storage',
      sub: 'Repositório Apache Parquet S3',
      ok: services.minio,
      icon: HardDrive,
    },
    {
      key: 'duckdb',
      label: 'DuckDB Engine',
      sub: 'Consultas analíticas colunares',
      ok: services.duckdb,
      icon: Zap,
    },
  ];

  const readyCount = Object.values(services).filter(Boolean).length;
  const progressPct = readyToEnter ? 100 : Math.max(15, Math.round((readyCount / items.length) * 100));

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,_#1e293b_0%,_#090d16_58%,_#020617_100%)] flex items-center justify-center p-6 text-slate-100 select-none">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-900/75 backdrop-blur-2xl shadow-[0_32px_80px_rgba(0,0,0,0.6)] overflow-hidden">
        <div className="px-7 pt-7 pb-5 border-b border-white/10 flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-sky-500 to-blue-700 flex items-center justify-center shadow-lg shadow-sky-500/25">
            <Activity className="w-6 h-6 text-white" />
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-sky-400">
              CTG Brasil · Usinas
            </p>
            <h1 className="text-lg font-semibold tracking-tight text-white">
              Supervisório Industrial Lakehouse
            </h1>
          </div>
        </div>

        <div className="p-7 space-y-5">
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-300 font-medium">{phaseLabel}</span>
              <span className="text-slate-400 tabular-nums">{progressPct}%</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-sky-400 via-blue-500 to-emerald-400 transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="space-y-2.5">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.key}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-2xl border transition-colors ${
                    item.ok
                      ? 'bg-emerald-500/10 border-emerald-500/25'
                      : 'bg-white/[0.03] border-white/10'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                        item.ok ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-slate-100">{item.label}</p>
                      <p className="text-[11px] text-slate-400">{item.sub}</p>
                    </div>
                  </div>
                  {item.ok ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="w-4 h-4" />
                      Online
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                      Iniciando
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {elapsedMs >= 6000 && !readyToEnter && (
            <button
              type="button"
              onClick={onReady}
              className="w-full py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-medium text-slate-200 transition-colors"
            >
              Continuar mesmo assim
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

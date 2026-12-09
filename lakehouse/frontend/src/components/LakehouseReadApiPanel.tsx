import { useCallback, useEffect, useRef, useState } from 'react';
import { Code2, Copy, Gauge, KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import sampleScript from '../examples/coletar_lakehouse.py?raw';

const TOKEN_ENDPOINT = '/api/lakehouse/access-token';
const API_BASE = '/api/lakehouse/v1';
const limits = [
  ['per_user_per_minute', 'Por usuário', 30, 'consultas/min'],
  ['per_ip_per_minute', 'Por IP', 90, 'tentativas/min'],
  ['total_reads_per_minute', 'Por instância', 120, 'consultas/min'],
  ['total_attempts_per_minute', 'Entrada da instância', 300, 'tentativas/min'],
  ['concurrent_requests', 'Por instância', 2, 'simultâneas'],
] as const;

type LimitKey = (typeof limits)[number][0];

interface KeyInfo {
  active?: boolean;
  expires_at?: string | null;
  limits?: Record<LimitKey, number>;
  token?: string;
  error?: string;
}

async function requestKey(method: 'GET' | 'POST' | 'DELETE', signal: AbortSignal): Promise<KeyInfo> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
  });
  const data: KeyInfo = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 404) throw new Error('O serviço de chaves ainda não está disponível nesta instância.');
    if (response.status === 401) throw new Error('A sessão expirou. Entre novamente para gerar uma chave.');
    if (response.status === 429 || response.status === 503) {
      const wait = response.headers.get('Retry-After');
      if (wait) throw new Error('Serviço temporariamente ocupado. Aguarde ' + wait + ' s e tente novamente.');
    }
    throw new Error(data.error || 'Não foi possível acessar o serviço de chaves.');
  }
  return data;
}

export function LakehouseReadApiPanel() {
  const [keyInfo, setKeyInfo] = useState<KeyInfo | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [exampleMessage, setExampleMessage] = useState('');
  const currentRequest = useRef<AbortController | null>(null);
  const tokenField = useRef<HTMLInputElement>(null);

  const run = useCallback(async (method: 'GET' | 'POST' | 'DELETE') => {
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await requestKey(method, controller.signal);
      if (controller.signal.aborted) return;
      if (method === 'GET') {
        setKeyInfo(data);
        if (!data.active) setToken('');
      } else {
        setKeyInfo((previous) => ({ ...previous, active: Boolean(data.token), expires_at: data.expires_at }));
        setToken(data.token || '');
        setMessage(method === 'POST' ? 'Chave gerada. Copie antes de sair da página.' : 'Chave revogada.');
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Falha de comunicação com o servidor.');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run('GET');
    const hide = () => {
      currentRequest.current?.abort();
      setToken('');
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) void run('GET');
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    return () => {
      currentRequest.current?.abort();
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restore);
    };
  }, [run]);

  useEffect(() => {
    if (token) tokenField.current?.focus();
  }, [token]);

  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setMessage('Chave copiada.');
    } catch {
      tokenField.current?.select();
      setMessage('Chave selecionada. Use Ctrl+C para copiar.');
    }
  };

  const copyExample = async () => {
    try {
      await navigator.clipboard.writeText(sampleScript);
      setExampleMessage('Script copiado.');
    } catch {
      setExampleMessage('Selecione o script no quadro abaixo para copiá-lo.');
    }
  };

  const expires = keyInfo?.expires_at && new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(keyInfo.expires_at));
  const panel = 'rounded-xl border border-slate-200 bg-white p-5 shadow-sm';
  const heading = 'flex items-center gap-2 text-base font-semibold text-slate-900';
  const description = 'text-sm leading-relaxed text-slate-600';

  return (
    <div className="space-y-5">
      <p className={description}>
        Consulte usinas, pontos e a última leitura disponível em JSON. A chave respeita a permissão Lakehouse &amp; Dados e o seu acesso por usina.
      </p>

      <div className="grid gap-5 2xl:grid-cols-2">
        <section className={panel} aria-labelledby="api-key-title">
          <h2 id="api-key-title" className={heading}><KeyRound className="h-4 w-4" /> Chave de acesso</h2>
          <p className={'mt-2 ' + description}>
            A chave vale por até 8 horas e expira com a sessão que a gerou. Uma nova chave substitui a anterior.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="ctg-header-btn is-active" onClick={() => void run('POST')} disabled={busy || !keyInfo}>
              <KeyRound className="h-3.5 w-3.5" /> {keyInfo?.active ? 'Gerar nova chave' : 'Gerar chave'}
            </button>
            <button type="button" className="ctg-header-btn" onClick={() => void run('DELETE')} disabled={busy || !keyInfo?.active}>
              <Trash2 className="h-3.5 w-3.5" /> Revogar chave
            </button>
            {error && (
              <button type="button" className="ctg-header-btn" onClick={() => void run('GET')} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" /> Verificar novamente
              </button>
            )}
          </div>
          <div className="mt-3 text-sm text-slate-600" role="status">
            {busy ? 'Aguarde…' : keyInfo?.active ? 'Chave ativa até ' + expires + '.' : keyInfo ? 'Nenhuma chave ativa.' : ''}
            {message && <p className="mt-1">{message}</p>}
          </div>
          {error && <p className="mt-2 text-sm" role="alert">{error}</p>}
          {token && (
            <div className="mt-4">
              <label htmlFor="generated-api-token" className="block text-sm font-semibold">Chave gerada</label>
              <div className="mt-1 flex flex-wrap gap-2">
                <input
                  id="generated-api-token"
                  ref={tokenField}
                  readOnly
                  autoComplete="off"
                  spellCheck={false}
                  value={token}
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm"
                />
                <button type="button" className="ctg-header-btn" onClick={() => void copyToken()}>
                  <Copy className="h-3.5 w-3.5" /> Copiar
                </button>
              </div>
            </div>
          )}
          <p className={'mt-3 ' + description}>A chave aparece uma vez. Use HTTPS e mantenha a chave fora de URLs, código-fonte e logs.</p>
        </section>

        <section className={panel} aria-labelledby="api-limits-title">
          <h2 id="api-limits-title" className={heading}><Gauge className="h-4 w-4" /> Limites de uso</h2>
          <dl className="mt-3 divide-y divide-slate-200 text-sm">
            {limits.map(([key, label, fallback, unit]) => (
              <div key={key} className="flex justify-between gap-2 py-2">
                <dt className="text-slate-600">{label}</dt>
                <dd className="text-right font-semibold">{keyInfo?.limits?.[key] ?? fallback} {unit}</dd>
              </div>
            ))}
          </dl>
          <p className={'mt-3 ' + description}>
            Distribua as chamadas ao longo do minuto. Se receber <code>429</code> ou <code>503</code>, aguarde o número de segundos indicado em <code>Retry-After</code>.
          </p>
        </section>
      </div>

      <section className={panel} aria-labelledby="api-routes-title">
        <h2 id="api-routes-title" className={heading}><Code2 className="h-4 w-4" /> Consultas disponíveis</h2>
        <p className={'mt-2 ' + description}>
          Use <code>Authorization: Bearer &lt;chave&gt;</code>. As consultas aceitam <code>GET</code> e usam a base <code>{API_BASE}</code>.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-600">
              <tr><th scope="col" className="p-2">Endpoint</th><th scope="col" className="p-2">Resposta e parâmetros</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              <tr><th scope="row" className="p-2 font-mono font-medium">/plants</th><td className="p-2">Usinas autorizadas. Aceita <code>limit</code> e <code>after</code>.</td></tr>
              <tr><th scope="row" className="p-2 font-mono font-medium">/tags</th><td className="p-2">Pontos habilitados. Aceita <code>plant_id</code>, <code>limit</code> e <code>after</code>.</td></tr>
              <tr><th scope="row" className="p-2 font-mono font-medium">/latest</th><td className="p-2">Última leitura do <code>tag_id</code>, com horário UTC e código de qualidade. <code>data: null</code> indica leitura indisponível no seu escopo.</td></tr>
            </tbody>
          </table>
        </div>
        <p className={'mt-3 ' + description}>
          As listagens retornam 25 itens por padrão, até 100 por página. Use <code>next_cursor</code> em <code>after</code>, mantendo o filtro original. A cota individual é informada em <code>RateLimit-Limit</code>, <code>RateLimit-Remaining</code> e <code>RateLimit-Reset</code>.
        </p>
        <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
          <code>{'curl -H "Authorization: Bearer <chave>" "' + window.location.origin + API_BASE + '/tags?limit=25"'}</code>
        </pre>
      </section>

      <section className={panel} aria-labelledby="api-example-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="api-example-title" className={heading}>
            <Code2 className="h-4 w-4" /> Exemplo de coleta em Python
          </h2>
          <button type="button" className="ctg-header-btn" onClick={() => void copyExample()}>
            <Copy className="h-3.5 w-3.5" /> Copiar script
          </button>
        </div>
        <p className={'mt-2 ' + description}>
          Gere uma chave e use <code>/tags</code> para encontrar um <code>tag_id</code> com
          tipo <code>ANALOG</code> e outro com tipo <code>DIGITAL</code>. Salve o script como
          {' '}<code>coletar_lakehouse.py</code> e substitua os dois IDs no comando.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
          <code>{'python coletar_lakehouse.py "' + window.location.origin + '" TAG_ANALOGICA TAG_DIGITAL'}</code>
        </pre>
        <p className={'mt-3 ' + description}>
          O script pede a chave sem exibi-la. Ele faz uma leitura por ponto, com dois segundos entre
          consultas, e mostra o valor analógico com a unidade, o estado digital (0 ou 1),
          o horário UTC e o código de qualidade. O significado dos estados digitais depende do ponto.
        </p>
        <p className="mt-2 text-sm text-slate-600" role="status">{exampleMessage}</p>
        <pre className="mt-3 max-h-[32rem] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed">
          <code>{sampleScript}</code>
        </pre>
      </section>
    </div>
  );
}

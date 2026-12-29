# Prévia de Fechamento SAGER na Página Indicadores (`/forecast.html`)

## Visão Geral

A funcionalidade permite que usuários explicitamente autorizados importem a exportação bruta `.xlsx` do SAGER/ONS diretamente na página existente de **Indicadores → Disponibilidade** (`/forecast.html`) para simular o fechamento mensal e seu impacto na janela móvel de 60 meses e projeções futuras, **sem criar nova página e sem gravar dados operativos ou simulados no banco de dados**.

## 1. Controle de Acesso (RBAC)

- **Aplicação:** `ENGENHARIA` (*Engenharia*)
- **Módulo:** `PREVIA_SAGER` (*Prévia SAGER*)
- **Permissão:** `SAGER_IMPORTAR` — *Importar SAGER / Prévia de fechamento*
- **Perfil dedicado:** `SAGER_PREVIA` (contém exclusivamente `SAGER_IMPORTAR`, sem conceder `VISUALIZAR`)
- **Migrations idempotentes:**
  - `backend/migrations/033_add_sager_preview_permission.up.sql` / `.down.sql`
  - `backend/migrations/034_move_sager_preview_to_engenharia.up.sql` / `.down.sql` (move para `ENGENHARIA / PREVIA_SAGER`)
- **Regras de segurança:**
  - Desabilitada por padrão para todos os usuários existentes, **inclusive administradores globais** (`admin = true` não tem bypass automático para `SAGER_IMPORTAR`).
  - Exige concessão explícita `SAGER_IMPORTAR` **e** `KPIS / VISUALIZAR` na mesma UHE.
  - O botão `SAGER` permanece `hidden` no cabeçalho até validação da sessão no servidor.
  - Revogação, logout ou troca de conta limpa imediatamente o cache local do navegador, remove o overlay e restaura a visão oficial.

### Como ativar nas Configurações

1. Execute a migration `033` em ambiente autorizado (`npm run db:migrate -- 033 --dry-run` e depois `npm run db:migrate -- 033`).
2. Acesse **Configurações → Usuários e acessos** (`/settings.html`).
3. Selecione o funcionário desejado, navegue até **Engenharia (`ENGENHARIA`) → Prévia SAGER (`PREVIA_SAGER`)** e selecione as UHEs desejadas (onde o usuário já possua `VISUALIZAR` em *Manutenção e Gestão de KPIs*).
4. Atribua o perfil **Importar SAGER / Prévia de fechamento** (`SAGER_PREVIA`) e salve.

## 2. Endpoints Somente Leitura

- `POST /api/forecast/sager/inspect` — Valida assinatura ZIP/OOXML, limites (5 MiB compactados / 50 MiB descompactados / 50 mil eventos), cabeçalho SAGER, escopo UHE autorizado, competência, último evento e pendências. Não persiste o arquivo nem cria sessão de upload.
- `POST /api/forecast/sager/preview` — Exige `cutoffConfirmed: true` e `cutoff` válido em `America/Sao_Paulo`, reconstrói intervalos `[monthStart, cutoff)` e projeta `[cutoff, monthEndExclusive)` pelo Modelo 3 (`adaptive-v1`), retornando o snapshot normalizado autorizado com `Cache-Control: no-store`.
- Rate limit dedicado: 15 requisições/minuto por usuário.

## 3. Matriz de Classificação SAGER (`sager-matrix-v1`)

Todos os intervalos são classificados de forma mutuamente exclusiva nos 8 parâmetros ONS (`HP`, `HS`, `HRD`, `HDCE`, `HDP`, `HDF`, `HEDP`, `HEDF`), obedecendo à invariante `HP = HS + HRD + HDCE + HDP + HDF + HEDP + HEDF` com todos os valores finitos e `>= 0`:

| Estado | Condição | Origem | Alocação | Observação |
|---|---|---|---|---|
| `DAU`, `DEM` | — | Interna (`GUM`, `GGE`, `GTR`, `GOT`, `GAC`, `GAG`, `GRH`) | `HDF = d` | Desligamento forçado |
| `DAU`, `DEM` | — | Expurgada HRD (`GCI`, `GIS`, `GIC`, `GIM`, `GVO`, `GMP`, `GMT`) | `HRD = d` | Expurgo integral |
| `DAU`, `DEM` | — | Externa HDCE (`GHN`, `GHT`, `GHI`, `GHC`, `GRE`, `GRB`, `GOU`, `GOO`, `GHM`) | `HDCE = d` | Causa externa |
| `DPR`, `DUR` | — | Interna | `HDP = d` | Desligamento programado/urgência |
| `DPR`, `DUR` | — | Expurgada HRD / Externa HDCE | `HRD = d` / `HDCE = d` | Conforme grupo ONS |
| `DCO` | vazia / `NOR` | — | `HRD = d` | Reserva disponível ao despacho |
| `DCO` | `RFO` / `RPR` | Externa / Expurgada (`GRE`, `GRB`, `GIS`, etc.) | `HRD = d` | Sem dupla contagem |
| `DCO` | `RFO` / `RPR` | Interna (`GUM`, etc.) | `HEDF/HEDP = d*(P_nom-P_disp)/P_nom`; `HRD = d*(P_disp/P_nom)`; `HS = 0` | Regra oficial ONS RO-AO.BR.04 / ANEEL REN 614/2014 (verificada em `PERF_ONS_SAGER_PARAMETROS`, elimina HS negativa) |
| `LIG`, `LCS`, `LCC` | vazia / `NOR` | — | `HS = d` | Sincronizada em operação |
| `LIG`, `LCS`, `LCC` | `TST` / `NOT` | — | `HS = d` | Conforme apuração ONS (alerta se `P_disp < P_nom`) |
| `LIG`, `LCS`, `LCC` | `RFO` / `RPR` | Interna | `HEDF/HEDP = d*(P_nom-P_disp)/P_nom`; `HS = d - h_eq` | Mutuamente exclusivo, sem HS negativa |
| `LIG`, `LCS`, `LCC` | `RFO` / `RPR` | Externa / Expurgada | `HS = d` | Restrição externa não penaliza taxas |
| Qualquer outra | — | — | **BLOQUEADA** | Nunca classificada como `HS` por default |

## 4. Modelo Preditivo — Perfil Temporal Adaptativo (`adaptive-v1`)

1. Separa estritamente indisponibilidades físicas ativas no corte e manutenções futuras aprovadas no planejamento oficial (`PLAN_MANUTENCAO`, excluindo canceladas) do tempo disponível ao despacho.
2. Indisponibilidade ativa no corte sem retorno conhecido no planejamento é mantida conservadoramente até o fim do mês com aviso explícito (`ACTIVE_OUTAGE_NO_KNOWN_RETURN`).
3. Sobre o tempo disponível ao despacho, calibra `p_op = h_lig / (h_lig + h_res)` em 3 janelas sobrepostas encerradas no corte:
   - Mês acumulado: peso `0,30`
   - Últimos 7 dias válidos: peso `0,45`
   - Últimos 3 dias válidos: peso `0,25`
4. Fallback determinístico em 5 níveis (dia da semana × faixa 4h → tipo de dia × faixa → faixa → global na janela → global do mês/último estado), com suporte mínimo de `4 h` em `>= 2` dias distintos por faixa e `24 h` para perfil global.
5. **Nota de backtesting:** Os pesos iniciais (`0,30 / 0,45 / 0,25`) são parametrizados e **pendentes de homologação por backtesting histórico** sobre meses fechados reais com snapshots históricos de planejamento.

## 5. Cache Local do Navegador

- Armazenado exclusivamente em **IndexedDB** do navegador (com fallback automático para memória da aba se IndexedDB estiver indisponível).
- Nunca armazena o XLSX bruto, comentários, mensagens ONS ou tokens de autenticação.
- TTL fixo de **24 horas** a partir da criação (sem renovação silenciosa), segregado por `scopeKey` opaco e `permissionScopeHash`.
- Invalidado automaticamente em remoção, logout, revogação de permissão, troca de conta ou quando a competência for homologada na base oficial ONS.

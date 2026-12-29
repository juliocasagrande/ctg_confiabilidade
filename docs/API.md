# API do dashboard

O catálogo administrativo `GET /api/settings/user-access/:employeeId` inclui também
`permissions` e `rolePermissions`, usados para identificar as permissões vinculadas
nos ramos aplicação/módulo/UHE. A autorização desse endpoint continua exclusiva de ADMIN.

## Autorização operacional

ADMIN mantém acesso total. Para os demais, leitura exige VISUALIZAR e mutações exigem
VISUALIZAR + EDITAR no módulo GERAL e na UHE do registro. As aplicações são:
`/api/planning*`, `/api/availability*` e `/api/mpp-scheduler*` → PLANEJAMENTO;
`/api/forced-outages*` → FORCED_OUTAGES; `/api/forecast` e `/api/id-ref-projection` → KPIS;
`/api/risks*` → CONTROLE_RISCOS. GETs de formulários de edição também exigem EDITAR.
Sem permissão, inclusive em acesso direto, retorna 403; sem sessão, 401.

`/api/fid-simulator/*` usa ENGENHARIA / SIMULADOR_FID. Operações de cenário e efetivação exigem, conforme a rota, SALVAR_CENARIO e GRAVAR_PRODUCAO. `/api/ug-realtime/*` usa ENGENHARIA / FATOR_UTILIZACAO_UGS. O ajuste de horas requer EDITAR_HORAS na UHE correspondente.

O endpoint `GET /api/fid-simulator/stochastic-data` entrega a configuração disponível para as usinas autorizadas. `confiabilidade_ugs` aceita chaves com o número da UG e parâmetros opcionais `lambda` e `lambda_severa` em eventos por ano, `mttr_h` e `mttr_severo_h` em horas, e `rho` como fator de potência equivalente. Os objetos `original` e `modernizada` permitem sobrescrever parâmetros por estado da unidade. `confiabilidade_gsus` aceita `lambda` e `mttr_h`, com chave formada pelos números de UG do grupo em ordem crescente unidos por `+`, por exemplo `1+2`. Campos ausentes mantêm a calibração padrão. A potência equivalente calculada com `rho` preserva a base regulamentar de potência usada no FID.

Listagens e catálogos são limitados às UHEs permitidas. Transferências exigem edição
na origem e destino e a UHE de UG/evento é resolvida no servidor. Campos de UHE ou
permissões no JSON não ampliam o acesso. `/api/settings/*` exige ADMIN inclusive GET.
`/api/executive`, `/api/uhes`, `/api/dashboard` e `/api/ug-dashboard` continuam
disponíveis aos usuários autenticados para a visão executiva/detalhes somente leitura.

`GET /api/auth/session` inclui `user.access:{admin,permissions:[{application,module,
moduleId,plantId,permission}],sagerPlantIds:[number]}`. O frontend usa a fotografia para menus/ações; o
backend reconsulta RBAC em cada requisição operacional. Ver `CONTROLE_ACESSO.md`.
No Forecast, `ctg` fica vazio para usuários cuja visualização não cobre todas as
UHEs que compõem o consolidado no ano consultado.

### Prévia SAGER (`/api/forecast/sager/inspect` e `/api/forecast/sager/preview`)

Rotas **somente leitura** (`POST`, `Cache-Control: no-store`, limite de 5 MiB compactados / 8 MiB JSON base64, rate limit de 15 req/min por usuário) para simulação local de fechamento mensal na página `/forecast.html`:

- Exigem sessão autenticada, `KPIS/VISUALIZAR` e concessão individual explícita `ENGENHARIA/PREVIA_SAGER/SAGER_IMPORTAR` (sem bypass automático de `ADMIN`).
- `POST /api/forecast/sager/inspect`: valida assinatura ZIP/OOXML, rejeita macros/XLSM/fórmulas essenciais, filtra estritamente às UHEs autorizadas e retorna competência, último evento, cobertura por UHE/UG, distribuição de status e pendências de homologação (sem persistir o arquivo).
- `POST /api/forecast/sager/preview`: exige `cutoffConfirmed: true` e `cutoff` válido em `America/Sao_Paulo`; reconstrói intervalos `[monthStart, cutoff)` e projeta `[cutoff, monthEndExclusive)` pelo modelo `adaptive-v1`, retornando o snapshot normalizado (`unitHours`, `mensal`, `coverage`, `coveredPlants`, `blockedPlants`, `warnings`) para overlay exclusivo no cache local do navegador (IndexedDB, TTL 24h). Nunca grava no SQL Server nem aciona sincronizações. Ver `docs/SAGER_PREVIEW.md`.

## Forecast anual

`GET /api/forecast?year=2026` exige sessão autenticada. `year` é opcional:
ausente ou vazio usa `YEAR(SYSDATETIME())` do SQL Server. Valores fornecidos
devem ter quatro dígitos, entre 1000 e 9999; inválidos retornam HTTP 400.
Outros métodos retornam HTTP 405.

A resposta contém `year`, `currentYear`, `years`, `projectedMonths`, `fid`, `id` e `ctg`.
`projectedMonths` identifica, pelas chaves `JAN` a `DEZ`, os meses do ano selecionado após a competência-base do ONS usados para exibir projeções.
`years` lista os anos disponíveis na view. `fid` e `id` contêm `ORDEM`,
`UHE_ID`, `UHE_SIGLA`, `JAN` a `DEZ`, `80%`, `100%` e `120%`, com `UHE_ID > 0`,
ordenados por `ORDEM`, sigla e ID. `ctg` contém `KPI` (FID/ID), os mesmos meses
e metas. O histórico até o mês-base ONS e as metas vêm da view
`[Engenharia].[dbo].[vPERF_KPI_PARAMETROS_ANUAL]`. Os meses seguintes usam o
motor do Simulador FID com o plano oficial, expurgos e o ID de referência padrão.
Para esses meses, a CTG consolida as UHEs por potência instalada.
Os valores mantêm a escala decimal no JSON e são exibidos com seis casas na página.
IDs e `ORDEM` são metadados da API e não aparecem nas tabelas da tela.
Sem dados, os conjuntos são arrays vazios. A consulta usa `sql.Int` para
parametrizar o ano; não há gravações.

Base local: `http://localhost:3200`

Todas as respostas usam JSON UTF-8 e `Cache-Control: no-store`.

Com exceção de `/api/health` e dos endpoints de autenticação, todas as rotas
exigem o cookie de sessão emitido pelo backend. Requisições sem sessão válida
retornam HTTP 401. Leituras/gravações operacionais seguem a autorização por aplicação
e UHE acima; configurações exigem `ENG_USUARIOS.ADMIN = 1` em qualquer método.

## Endpoints

### `GET /api/forced-outages/:eventId` e `PUT /api/forced-outages/:eventId`

Exigem sessão válida. O GET carrega `{ item, catalogs }` para o evento DEM/DAU/DUR, com seus dados, registro associado em `PERF_DESLIG_FORCADO` e catálogos `states`, `causes`, `systems`, `equipment`, `failureModes` e `defectTypes` (`{ id, name }`). `defectTypes` consulta `PERF_DESLIG_FORCADO_TIPOS_DEFEITOS` (`ID`, `DESCRICAO`); a classificação salva é retornada em `item.TIPO_DEFEITO`.

O PUT atualiza o registro relacionado por `SAGER_ID` ou o cadastra quando ainda não existe. Aceita `ESTADO_ID`, `CONTABILIZADO_CTG` (0/1), `CHT_FALHA`, `OCORRENCIA`, `CAUSA_RAIZ`, `CAUSA_RAIZ_TIPO_ID`, `SISTEMA_ID`, `EQUIPAMENTO_ID`, `MODO_FALHA_ID`, `FATOR_CONTRIBUINTE`, `ROP_NUMERO`, `ROP_LINK` e `TIPO_DEFEITO`. Tipo de defeito é opcional: aceita um ID positivo do catálogo; vazio/nulo salva `NULL` (Não informado). Tipo de causa raiz e sistema são obrigatórios; CHT deve ser não negativo. Número ROP tem limite de 50 caracteres, link de 500 e textos de 20000.

O servidor impõe `ATIVO_UHE_ID = SG.UG_ID`, `SAGER_ID = SG.ID`, `DATA_INICIO = started` e `DATA_FINAL = finished`. Considera o início da sequência DEM/DAU e o próximo LIG, com a mesma regra da listagem. Datas e vínculo enviados pelo cliente são ignorados. Número ONS é apenas informativo e não é gravado na análise; eventos sem número ONS podem ser salvos.

A gravação usa transação com bloqueio do vínculo para evitar inserções concorrentes. Evento inexistente retorna 404, dados inválidos retornam 400 e duplicidade de registros para o mesmo `SAGER_ID` retorna 409. O PUT retorna `{ item: { id } }`. A coluna Validado indica a existência de uma análise vinculada por SAGER_ID, inclusive quando Contabilizado CTG é Não.

### `GET /api/forced-outages`

Exige sessão válida e retorna eventos `DEM`, `DAU` e `DUR` do ano atual em `America/Sao_Paulo`, usando `PERF_ONS_SAGER`, `PERF_DESLIG_FORCADO` e os cadastros de origem, condição, estado, UHE e UG.

| Parâmetro opcional | Conteúdo |
| --- | --- |
| `complex` | Nome exato do complexo (`POLO_NOME`). |
| `plant` | ID inteiro positivo da UHE. |
| `unit` | ID inteiro positivo da UG. |
| `state` | `DEM`, `DAU` ou `DUR`. Ausente ou vazio inclui todos; outros valores retornam HTTP 400. |
| `defectType` | ID inteiro positivo de `PERF_DESLIG_FORCADO_TIPOS_DEFEITOS`. Ausente ou vazio inclui todos, inclusive eventos sem classificação. |
| `validated` | `1` para somente validados; `0` para somente não validados. Ausente ou vazio inclui todos. |
| `countedCTG` | `1` para somente contabilizados CTG; `0` para somente não contabilizados. Ausente ou vazio inclui todos. |

Os filtros são combinados por AND. Exemplo: `/api/forced-outages?validated=1&countedCTG=0` lista eventos validados não contabilizados CTG. Valores diferentes de `0` e `1` nos filtros booleanos retornam HTTP 400. Eventos sem análise são não validados e não contabilizados. Os filtros de validação e contabilização não restringem os catálogos nem alteram o cálculo do término.

O filtro `state` considera o estado inicial da sequência DEM/DAU/DUR já agrupada, sem alterar o início ou o término do evento nem restringir os catálogos. Exemplo: `/api/forced-outages?state=DUR&validated=1`.

O filtro Tipo de defeito aparece logo após Estado e apresenta `ID - Descrição`. O catálogo completo é retornado em `defectTypes` (`{ id, name }`), independentemente dos filtros e da existência de eventos classificados. `defectType` combina com os demais filtros e também restringe os registros exportados. Exemplo: `/api/forced-outages?state=DEM&defectType=2`.

IDs inválidos retornam HTTP 400; métodos diferentes de GET retornam HTTP 405. Sem filtros, inclui todos os eventos do ano. Exemplo: `/api/forced-outages?plant=1&unit=10`.

A resposta contém `year`, `items`, `complexes`, `plants` e `units`. `items` mantém os aliases da consulta: `Id`, `complexName`, `plantId`, `plantShortName`, `unitId`, `unitName`, `started`, `finished`, `origin`, `condition`, `state`, `countedCTG`, `validated`, `comments`, `sagerNumber`, `unitNumbers`, `occurrence`, `ropNumber`, `ropLink`, `rootCause`, `equipment`, `unavailabilit` e `impactToAvailability`. Os IDs são internos e não aparecem na tabela. Os catálogos incluem somente entidades com eventos no ano: complexos `{ name }`; UHEs `{ id, name }` limitadas ao complexo; UGs `{ id, name, plantShortName }` limitadas ao complexo e à UHE.

Na tabela, Causa Raiz apresenta `rootCause` e Equipamento apresenta `equipment`, após Comentários. Logo após Equipamento, Tipo de defeito apresenta somente `defectTypeId` (`PERF_DESLIG_FORCADO.TIPO_DEFEITO`), também incluído no CSV. Comentários apresenta `occurrence`; complexo, origem e condição são omitidos. O filtro de complexo continua disponível. Indisponibilidade apresenta `unavailabilit` em horas com duas casas decimais. Impacto na disponibilidade apresenta `impactToAvailability` com oito casas decimais, sem conversão percentual. Valores ausentes aparecem como `—`. ROP é a última coluna antes das ações e apresenta `ropNumber` como hiperlink para `ropLink` (HTTP/HTTPS), aberto em nova aba. Sem link válido, o número permanece como texto.

`finished` busca o primeiro LIG da mesma UG posterior ao evento, considerando todos os anos. Sem LIG posterior, usa o primeiro dia do mes seguinte. A lista inclui apenas o inicio de cada sequencia DEM/DAU do ano selecionado. `countedCTG` usa zero na ausencia de valor; `validated` indica uma analise vinculada por `SAGER_ID`.

### `GET /api/availability`

A página seleciona inicialmente o ano atual do navegador. A API mantém a consulta a todos os anos quando `year` está ausente.

Consulta `dbo.vPERF_DISPONIBILIDADE_UGS` para listar a disponibilidade anual por UHE ou UG. Exige sessão válida.

#### `GET /api/availability/analytics`

Retorna a análise regulatória ONS (RO-AO.BR.04 Rev. 47) das paradas programadas em `dbo.vPLAN_MANUTENCAO_UGS`: KPIs consolidados (`totalEventos`, `horasBrutas`, `horasExpurgoOns`, `horasLiquidasHdp`, `taxaExpurgoPct`), série mensal por tipo (`MOD`, `MPP`, `Outras`, `Expurgadas ONS`), série por usina (`HDP Líquido` vs `Expurgo ONS`) e auditoria de franquias `GIM` (8.760 h/UG) e `GMT` (360 h × UGs). Exige `PLANEJAMENTO/VISUALIZAR`.

### Simulador FID (`/api/fid-simulator/*`)

Exigem `PLANEJAMENTO/VISUALIZAR` para leitura e `PLANEJAMENTO/EDITAR` (na UHE) para gravação:

- `GET /api/fid-simulator/data`: retorna base regulatória ONS 60 meses, conciliação ONS, planejamento mensal `vPLAN_MANUTENCAO_UGS`, auditoria de franquias e catálogos.
- `GET /api/fid-simulator/scenarios`: lista cenários salvos em `dbo.PERF_SIMULACAO_CENARIO` / `dbo.PERF_SIMULACAO_CENARIO_EVENTO`.
- `POST /api/fid-simulator/scenarios`, `PUT /api/fid-simulator/scenarios/:id`, `DELETE /api/fid-simulator/scenarios/:id`: CRUD transacional de cenários simulados (requer migração manual `npm run db:migrate:fid-scenarios`).
- `POST /api/fid-simulator/commit-planning`: grava eventos simulados selecionados em `dbo.PLAN_MANUTENCAO` + `dbo.PLAN_MANUTENCAO_PERIODO` em transação `SERIALIZABLE` com checagem RBAC de UHE.

### Projeção ID Ref (`/api/id-ref-projection`)

Exige `KPIS/VISUALIZAR`. Retorna a projeção quinquenal 2028 do SIN (5 faixas de potência unitária), histórico mensal de taxas SIN, reconstituição do Anexo I 2022 e UHEs CTG autorizadas.

### Sincronização ONS (`GET/POST /api/settings/ons-sync`)

Exclusivo `ADMIN`. `GET` consulta status do agendador, logs e conciliação ONS; `POST` dispara job assíncrono (`action`: `atualizar_ons`, `recalcular`, `somente_baixar`). A gravação em `PERF_KPI_PARAMETROS` só ocorre quando `ONS_SYNC_WRITE_SQL=true` (padrão `false`).

#### `GET /api/availability/schedules`

Retorna `{ items }` com as programações de `[Engenharia].[dbo].[vPLAN_MANUTENCAO_UGS]`, sempre com `plano = 'sim' AND baseline = 'sim'`. Exige sessão válida; aceita somente GET.

- `year`: obrigatório, inteiro de 1 a 9998, comparado à coluna `ANO`.
- `plant`: obrigatório, `UHE_ID` inteiro positivo.
- `unit`: opcional, `UG_ID` inteiro positivo; quando informado, é aplicado junto à UHE e ano.

Filtros ausentes obrigatórios ou inválidos retornam HTTP 400. Sem resultados, retorna `items: []`. Cada item contém `PLAN_ID`, `POLO`, `UHE_ID`, `UHE`, `UG_ID`, `UG`, `POTENCIA`, `CLASSIFICACAO`, `RETORNO_DIARIO`, `TIPO`, `DESCRICAO_COMPLETA`, `STATUS`, `OBSERVACAO`, `MES`, `ANO`, `INICIO`, `TERMINO`, `DURACAO_DIAS`, `EXPURGO_HORAS` e `INDISP_HORAS`, ordenados por início, UG e ID.

Exemplo: `GET /api/availability/schedules?year=2026&plant=1&unit=10`. A tela de programações envia UHE, ano e, quando aplicável, UG da linha selecionada. Mesmo com **Todos** os anos, cada linha corresponde a um ano específico. IDs, Polo, UHE, Potência e Retorno diário permanecem na resposta da API, mas não aparecem na visualização. O botão **Voltar** preserva os dados e filtros da tela anterior sem nova consulta.

#### Parâmetros e resposta de `GET /api/availability`

| Parâmetro | Regra |
| --- | --- |
| `year` | Opcional: inteiro entre 1 e 9998. Ausente ou vazio inclui todos os anos. |
| `plant` | Opcional: `UHE_ID` inteiro positivo até 2147483647. Ausente ou vazio inclui todas as UHEs. |
| `byUnit` | O valor textual `true` ativa o detalhamento por UG somente com `plant` informado. |

Exemplos:

```text
GET /api/availability
GET /api/availability?year=2026
GET /api/availability?year=2026&plant=1
GET /api/availability?year=2026&plant=1&byUnit=true
```

| Campo da resposta | Conteúdo |
| --- | --- |
| `items` | Registros com `UHE`, `ANO`, `JAN` a `DEZ`, `TotalHorasAno`, `INDISPONIBILIDADE` e `DISPONIBILIDADE`. Inclui `UHE_ID` e, somente no detalhamento, `UG` e `UG_ID`. |
| `years` | Anos da view em ordem decrescente, independentemente dos filtros. |
| `plants` | Catálogo `{ id, name }`, ordenado por `ORDEM` e nome, independentemente dos filtros. ID usado para selecionar a UHE. |
| `mode` | `plants` para consolidado; `units` para detalhamento. |

Os registros são ordenados por `ORDEM`, UHE e ano decrescente; no detalhamento, também por UG e seu ID. `UHE_ID`, `UG_ID`, `NR_UGS` e `ORDEM` não integram `items`.

Os meses e a indisponibilidade são somados em horas. `TotalHorasAno` usa `DATEDIFF` entre o início do ano e o início do seguinte, contemplando anos bissextos, multiplicado por `NR_UGS` na visualização por UHE. Por UG, retorna somente as horas do ano, sem multiplicação pelo número de unidades. A disponibilidade usa `(1 - INDISPONIBILIDADE / TotalHorasAno) * 100` em ambos os modos, pois o total retornado já considera a quantidade de UGs. Denominador zero resulta em `null`.

Filtros numéricos inválidos retornam HTTP 400. Sem registros, `items` é uma lista vazia. `byUnit=true` sem `plant` mantém o consolidado. Métodos diferentes de GET retornam HTTP 405.

### Autenticação

- `GET /api/auth/config`: fornece tenant, client ID, authority, URI de retorno e
  escopos públicos necessários ao MSAL Browser.
- `POST /api/auth/azure-login`: recebe `{ "idToken": "..." }`, valida o token
  Azure e cria a sessão HttpOnly quando a conta local estiver habilitada.
- `GET /api/auth/session`: retorna `{ authenticated, user }`; `user.admin`
  representa o campo global `ENG_USUARIOS.ADMIN` lido no momento da requisição.
- `POST /api/auth/logout`: expira o cookie local da aplicação.

### `GET /api/dashboard`

Retorna o payload completo e dinâmico da UHE ativa selecionada: identificação e foto cadastral, perfil, KPIs, status operacional, disponibilidade mensal, distribuição das paradas forçadas, unidades geradoras e modernizações.

O campo `meta.lastUpdate` corresponde ao registro operacional mais recente da usina em `vPERF_ONS_SAGER_PARAMETROS`; quando não existe telemetria, retorna `—`.

Aceita em `plant` o `UP_COD`, a sigla ou o slug do nome curto. Exemplos: `GET /api/dashboard?plant=1` e `GET /api/dashboard?plant=jupia`. Indicadores e séries usam as mesmas fontes SQL e critérios do painel executivo sempre que aplicável.

Aceita também `date` no formato `AAAA-MM-DD` para definir a data final do período YTD. O início permanece em 1º de janeiro do mesmo ano e as tendências são comparadas automaticamente com o mesmo intervalo do ano anterior. Datas inválidas ou futuras retornam HTTP 400. Exemplo: `GET /api/dashboard?plant=jupia&date=2025-05-26`.

### `GET /api/executive`

Retorna os indicadores consolidados, cadastro de usinas, séries históricas, ranking, resumo e composição da capacidade instalada. Os seis itens de `kpis` são consultados dinamicamente no SQL Server e incluem os valores usados nos minigráficos em `spark`. O campo `outageHistory` também vem do SQL Server e contém, por UHE, as paradas do ano atual, do ano anterior, da referência equivalente e as metas de 80%, 100% e 120%. A linha `CTG Brasil` apresenta a soma das demais UHEs em todos esses campos.

O campo `meta.lastUpdate` corresponde ao registro operacional mais recente das usinas ativas no contexto selecionado; quando não existe telemetria, retorna `—`.

Aceita `complex` na query string, por exemplo `GET /api/executive?complex=Jupi%C3%A1`. Quando informado, filtra cards, resumo, usinas, capacidade e séries por complexo. Os gráficos mantêm os dados consolidados da CTG como referência: `availabilityProjection` e `outageHistory` preservam a linha CTG, `availabilityHistory` inclui `ctgValues` e `ctgGoals`, e `ctgCapacity` mantém a composição total da companhia.

O campo `plants`, usado pela tabela **Desempenho por Usina**, vem do SQL Server. Ele consolida cadastro ativo, disponibilidade do mês atual, paradas forçadas, manutenções do ano, MTBF, MTTR e o ano da última modernização. Campos nulos são mantidos como `null` no JSON e exibidos como `NA` na tabela.

O campo `summary` também é dinâmico. Ele contém `periodCurrent`, `periodPrevious` e os indicadores consolidados de disponibilidade, paradas forçadas, horas de indisponibilidade, MTBF, MTTR e manutenções executadas, comparados com o período equivalente do ano anterior.

### `GET /api/uhes`

Consulta o SQL Server e retorna apenas registros de `dbo.ENG_UHES` com `ATIVO = 1`:

```json
{
  "items": [
    {
      "id": 1,
      "name": "Usina Hidrelétrica Exemplo",
      "shortName": "Exemplo",
      "acronym": "UHE-EX",
      "installedPower": 1000,
      "generatingUnits": 4,
      "river": "Rio Exemplo",
      "latitude": -22.1,
      "longitude": -51.2,
      "complexName": "Complexo Exemplo"
    }
  ],
  "complexes": ["Complexo Exemplo"],
  "total": 1
}
```

`complexes` corresponde aos valores distintos, não vazios, de `POLO_NOME`.

### `GET /api/ug-dashboard`

Retorna o payload da visão **Reliability Engineering Dashboard — Unidades Geradoras**. Aceita `period=AAAA-MM`, `plant=<UP_COD>`, `unit=<UG_COD>` e `system=<nome>`. Os filtros são opcionais e aplicados no SQL Server.

`filters.plants` é carregado do SQL Server com as UHEs de `dbo.ENG_UHES` em que `ATIVO = 1`. Cada item contém sua coleção `units`, obtida pela relação `ENG_ATIVOS_UHE.UHE_ID = ENG_UHES.UP_COD` e `ENG_ATIVOS_UHE.ATIVO_UHE_ID = ENG_UGS.UG_COD`.

Ao selecionar uma UHE, o front-end limita o dropdown de UG às unidades relacionadas a ela. MTBF, MTTR, disponibilidade, horas e quantidade de falhas, tendências mensais, causas, horas por sistema, manutenção, disponibilidade por usina e eventos recentes são dinâmicos. Permanecem como valores de apoio os campos que ainda exigem regra funcional: Health Index, taxa de falha, energia/impacto em MWh e backlog.

### Planejamento de manutenções

#### `GET /api/planning`

Lista os planejamentos que interceptam o ano solicitado e retorna também os catálogos `plants`, `types` e `states`. Aceita os filtros opcionais:

- `year=AAAA`: ano do cronograma; na ausência, usa o ano corrente;
- `plant=<UP_COD>`: UHE;
- `unit=<ATIVO_UHE_ID>`: unidade geradora;
- `type=<TIPO_ID>`: tipo de manutenção.

Cada item contém identificação da UHE/UG, `complexName` (Polo/complexo vindo de `ENG_UHES.POLO_NOME`), tipo, descrição, classificação, legenda, período, duração, estado atual e observação. O front-end usa a mesma coleção filtrada no Gantt, na tabela e na exportação XLSX.

#### `POST /api/planning`

Cria um planejamento e registra automaticamente seu primeiro período no estado **Planejado**. O JSON deve informar `unitId`, `typeId`, `description`, `classification`, `start` e `end`; `legend`, `fullDescription` e `observation` são opcionais.

#### `PUT /api/planning/:id`

Atualiza os dados principais e acrescenta um novo período ao histórico. Além dos campos do planejamento, exige `stateId`. A edição oferece os estados Programado, Reprogramado, Executado e Cancelado. Planejamentos já Executados ou Cancelados são terminais e não aceitam novos estados.

#### `POST /api/planning/:id/state`

Registra uma transição rápida de estado com `stateId`, `start`, `end` e `observation`. É usado pelas ações de execução e cancelamento da tabela.

Datas usam `AAAA-MM-DD`, o término não pode anteceder o início e IDs inexistentes retornam erro de validação. Estados terminais ou duplicados incompatíveis retornam HTTP 409.

### `GET /api/health`

Verificação simples de disponibilidade do servidor:

```json
{ "status": "ok", "timestamp": "2026-05-26T11:30:00.000Z" }
```

### Configuração de UHEs

- `GET /api/settings/uhes`: lista todas as UHEs, inclusive inativas, e as empresas disponíveis para o formulário.
- `GET /api/settings/uhes/:code/photo`: carrega sob demanda a foto cadastrada como uma URL Base64.
- `POST /api/settings/uhes`: insere um cadastro em `dbo.ENG_UHES`.
- `PUT /api/settings/uhes/:code`: atualiza o cadastro, mantendo `UP_COD` imutável.
- `GET /api/settings/empresas`: lista empresas ativas e inativas de `dbo.ENG_EMPRESAS`.
- `POST /api/settings/empresas`: insere uma empresa em `dbo.ENG_EMPRESAS`.
- `PUT /api/settings/empresas/:code`: atualiza uma empresa, mantendo `EMPRESA_COD` imutável.

As gravações aceitam JSON e validam obrigatoriedade, limites de texto, inteiros, coordenadas e foto Base64 de até 5 MB. O código da UHE é obrigatório também na inclusão porque `UP_COD` não é uma coluna `IDENTITY`.

### Configuração de áreas e vínculos com UHEs

Todos os endpoints exigem sessão autenticada com ADMIN, inclusive consultas.

- `GET /api/settings/areas`: retorna `{ items, uhes, total }`. Cada área em `items`
  contém `{ code, acronym, name, active, uheIds }`; `uheIds` é uma lista de códigos
  `UP_COD` distintos, vazia quando não há vínculos. `uhes` contém
  `{ id, name, acronym, active }`, incluindo UHEs inativas, ordenadas por `ORDEM`,
  nome e código. As áreas incluem inativas e seguem nome e código.
- `POST /api/settings/areas`: cria uma área em `dbo.ENG_AREAS` e seus vínculos
  em `dbo.ENG_AREA_UHE`; retorna HTTP 201 com `{ item }`.
- `PUT /api/settings/areas/:code`: atualiza a área identificada pela rota,
  preservando `AREA_COD`, e sincroniza os vínculos; retorna HTTP 200 com `{ item }`.

Exemplo de corpo para criação ou edição (os códigos devem existir no ambiente):

```json
{
  "code": 4,
  "acronym": "ENG",
  "name": "Engenharia",
  "active": true,
  "uheIds": [2, 3]
}
```

`code` é obrigatório na criação, inteiro positivo; na edição prevalece o código da
rota. `acronym` é obrigatória, limitada a 15 caracteres e convertida para maiúsculas;
`name` é obrigatório, limitado a 150 caracteres. Ambos têm espaços externos removidos.
Envie `active` como booleano.

Quando enviado, `uheIds` deve ser um array de inteiros positivos até `2147483647`;
valores numéricos em texto são normalizados e duplicatas são removidas. Todas as
UHEs precisam existir em `dbo.ENG_UHES`; UHEs inativas também são aceitas.
`uheIds: []` remove todos os vínculos. Omitir `uheIds` preserva os vínculos na edição
e cria a área sem vínculos na inclusão, mantendo compatibilidade com clientes anteriores.
O formulário sempre envia o array com a seleção atual.

Área e vínculos são gravados em uma transação `SERIALIZABLE`. A sincronização remove
somente vínculos desmarcados e insere os novos, preservando os mantidos. Qualquer falha
reverte a operação. UHE inexistente ou lista inválida retorna HTTP 400; área ausente
na edição retorna HTTP 404. O `item` de sucesso inclui os `uheIds` persistidos.

No cadastro de funcionários, somente áreas ativas vinculadas à UHE ativa selecionada
ficam disponíveis. Salvar uma área invalida o catálogo de funcionários no navegador,
que será recarregado ao acessar essa configuração.

### Configuração de funcionários

- `GET /api/settings/funcionarios`: lista somente funcionários ativos e retorna os catálogos de UHEs, empresas, áreas, cidades e estados usados pelo formulário.
- `GET /api/settings/funcionarios?includeInactive=true`: inclui funcionários inativos na listagem.
- `GET /api/settings/funcionarios/:code/photo`: carrega sob demanda a foto cadastrada como uma URL Base64.
- `POST /api/settings/funcionarios`: insere um cadastro em `dbo.ENG_FUNCIONARIOS`.
- `PUT /api/settings/funcionarios/:code`: atualiza o cadastro, mantendo `FUNCIONARIO_COD` imutável.

UHEs, empresas e áreas retornadas nos catálogos são sempre ativas. A área deve pertencer à UHE selecionada; a cidade é selecionada indiretamente por seu estado. As gravações validam os vínculos, os limites reais das colunas e fotos Base64 de até 5 MB.

## Erros

- `401`: sessão ausente/expirada ou token Azure inválido.
- `403`: conta não habilitada, origem externa ou tentativa de gravação por não administrador.
- `403`: tentativa de acessar um arquivo fora da pasta pública.
- `404`: rota ou arquivo inexistente.
- `405`: método HTTP não permitido.
- `409`: código ou chave exclusiva já cadastrada.
# Consulta de riscos de equipamentos

`GET /api/risks` exige sessão autenticada. Parâmetros opcionais: `plant` (ID da UHE ativa), `year` (ano de abertura) e `report` (`true` ou `false`). Identificadores/anos inválidos retornam HTTP 400. Sem `plant`, seleciona a primeira UHE ativa por `ORDEM` e `NOME_CURTO`; sem `year`, retorna todos os anos. `report=true` restringe a `PERF_CONTROLE_RISCO.CRITICIDADE = 1`.

A resposta contém `plants` (`id`, `name`), `years`, `selectedPlant`, `locations` (`plantId`, `systemId`, `systemName`, `locationId`, `locationName`, `subsystemId`, `subsystemName`) e `items` com os riscos e descrições dos catálogos relacionados, incluindo `subsystemId`. Cada linha de `locations` representa sistema/localização/subsistema. A consulta usa INNER JOIN entre localização, sistema, `ENG_ATIVOS_UHE` (`L.ATIVO_UHE_ID`), subsistema e `ENG_ATIVOS` (`SB.ATIVO_ID`), filtrando por UHE e ordenando pelos três nomes. Nomes de sistema/subsistema nulos ou vazios usam o nome do ativo correspondente, conforme a consulta fornecida. Assim, a árvore exibe somente as combinações que atendem a essas junções, independentemente dos filtros de ano/relatório/status.

A seleção ocorre na interface sobre os riscos já filtrados. No terceiro nível, combina localização e subsistema, evitando misturar o mesmo subsistema em locais diferentes. **Todos os riscos da UHE** remove essa seleção. Riscos sem localização permanecem na lista geral. O botão **+** de cada subsistema abre a inclusão com as quatro referências da árvore preenchidas; o sistema continua sendo derivado da localização na gravação.

O sistema é obtido por `PERF_CONTROLE_RISCO.LOCALIZACAO_ID → PERF_CONTROLE_RISCO_LOCALIZACAO.SISTEMA_ID`. Subsistema, especialidade, ação, consequência, classificação de risco, probabilidade, responsável e status são consultados por suas chaves na tabela principal. Cada item inclui `riskColor` (cor numérica RGB/ARGB do cadastro de riscos) e `evidence` (`EVIDENCIA_LINK`).

### Cadastro e edição de riscos

**Auditoria:** `POST /api/risks` grava `CRIADO_POR` (ID do funcionário em `request.auth.id`) e `CRIADO_EM` (UTC, `SYSUTCDATETIME()`). `PUT /api/risks/:id` preserva esses campos e grava `ALTERADO_POR` e `ALTERADO_EM` com o usuário autenticado e o instante da edição. Dados de auditoria enviados no JSON são ignorados; usuário ausente/inválido retorna 401. As alterações de auditoria pertencem à mesma transação do risco. `GET /api/risks/form?id=...` retorna esses quatro campos e `CRIADO_POR_NOME`/`ALTERADO_POR_NOME`, resolvidos por `ENG_FUNCIONARIOS.FUNCIONARIO_COD`. Não há histórico completo de versões: os campos de alteração representam a última edição.

A migração `npm run db:migrate:risks-audit` adiciona as colunas na tabela `PERF_CONTROLE_RISCO` de modo idempotente. Registros anteriores ficam com auditoria nula; sua próxima edição registra apenas a alteração. Os IDs não usam chave estrangeira para preservar a identificação histórica se o cadastro do funcionário for removido. O formulário mostra a auditoria somente para leitura, com horários convertidos para `America/Sao_Paulo`.

**Código automático:** execute `npm run db:migrate:risks` antes de habilitar novas inclusões. A migração cria o contador anual `PERF_CONTROLE_RISCO_NUMERACAO`, inicializado com o maior sufixo numérico de cada ano já cadastrado, e garante unicidade dos códigos com índice filtrado. A coluna `ID_RISCO` passa a aceitar 100 caracteres.

Na inclusão, `ID_RISCO` e `ANO_ABERTURA` enviados pelo cliente são ignorados. O servidor usa o ano atual no fuso `America/Sao_Paulo`, `ENG_UHES.SIGLA` e `PERF_CONTROLE_RISCO_ESPECIALIDADE.ABREV`, formando `RC-JUP-2026-ELE-119`, por exemplo. Especialidade, sigla da UHE e abreviação da especialidade são obrigatórias para gerar o código. O contador é compartilhado por todas as UHEs/especialidades do mesmo ano e começa em 001 quando ainda não há numeração. Após 999, mantém o número completo. Contador e risco são gravados na mesma transação: falhas não consomem números. Na edição, o código e o ano originais são preservados, inclusive quando UHE ou especialidade são alteradas.

`GET /api/risks/form` inclui `currentYear`, obtido no servidor, para preencher o ano de novos riscos sem usar o filtro de ano da lista. POST/PUT retornam `{ "id": 123, "code": "RC-JUP-2026-ELE-119", "year": 2026 }`.

A consulta `GET /api/risks` também aceita `status` (ID de `PERF_CONTROLE_RISCO_STATUS`). Ausente ou vazio, inclui todos os status; informado, combina `R.STATUS_ID = @status` com os demais filtros. A resposta inclui `statuses` (`id`, `name`) para preencher o seletor do cabeçalho.

- `GET /api/risks/form`: catálogos completos para um novo risco. Com `?id=293`, retorna também o registro bruto (`item`) para edição; ID inexistente retorna 404.
- `POST /api/risks`: insere um risco e retorna ID, código e ano com HTTP 201.
- `PUT /api/risks/:id`: atualiza o registro do ID da rota e retorna ID, código e ano com HTTP 200.

Todas as rotas exigem autenticação. O corpo JSON usa os nomes das colunas: `UHE_ID`, `STATUS_ID`, `OBS_STATUS`, `LOCALIZACAO_ID`, `SUBSISTEMA_ID`, `EQUIPAMENTO`, `DESVIO`, `ESPECIALIDADE_ID`, `RECOMENDACAO`, `PROBABILIDADE_ID`, `CONSEQUENCIA_ID`, `RISCO_ID`, `ACAO_ID`, `RASTREAMENTO_ACAO`, `RESPONSAVEL_ID`, `PRAZO_EXECUCAO`, `EVIDENCIA_LINK`, `CRITICIDADE_SUBSISTEMA`, `COMENTARIOS`, `EXPECTATIVA`, `SOBRESSALENTE` e `CRITICIDADE`. UHE ativa é obrigatória; novos riscos também exigem especialidade. Ano e código são controlados pelo servidor. Os dois campos booleanos aceitam booleanos JSON. Campos textuais respeitam os limites reais das colunas. Referências e compatibilidade entre UHE, localização e subsistema são verificadas antes da gravação. `SISTEMA_ID` é um filtro auxiliar do formulário e não é gravado na tabela principal.

`RISCO_ID` e `CRITICIDADE_SUBSISTEMA` são calculados pelo servidor; valores enviados pelo cliente nesses campos são ignorados. A criticidade vem de `PERF_CONTROLE_RISCO_SUBSISTEMAS.CRITICIDADE`. O risco multiplica `PONTUACAO` da probabilidade e da consequência pelo `PESO` da tabela `PERF_CONTROLE_RISCO_CRITICIDADE`, relacionando pela coluna `CRITICIDADE`, e encontra a faixa inclusiva `[MIN, MAX]` em `PERF_CONTROLE_RISCO_RISCOS`. As opções de ID zero (“Não Informada”) participam do cálculo com seus pesos cadastrados (6 e 10); com criticidade A, o resultado 300 pertence a “Muito Alto”, cujo máximo cadastrado é 999. Sem subsistema, probabilidade ou consequência selecionados, o risco fica nulo. Pesos ou faixas ausentes/inválidos impedem a gravação quando as três seleções estão presentes. O formulário recebe os pesos em `catalogs.CRITICIDADE_SUBSISTEMA` (colunas `CRITICIDADE` e `PESO`) e aplica a mesma regra ao abrir e alterar as seleções, com ambos os campos derivados somente leitura.

O ID da tabela não é identity: a inclusão reserva `MAX(ID)+1` sob bloqueio exclusivo dentro de uma transação. Falhas desfazem a transação; referências inválidas retornam 400, registros ausentes 404 e duplicidades 409. Não há exclusão de riscos nesta tela.

## Configuração da estrutura RBAC

Todos os endpoints desta seção exigem sessão autenticada e ADMIN, inclusive GET.

- `GET /api/settings/rbac`: retorna `applications`, `modules`, `permissions`, `roles` e `rolePermissions`, com campos de auditoria dos cadastros. Não retorna contas nem concessões de usuários.
- `POST /api/settings/rbac/applications` e `PUT /api/settings/rbac/applications/:id`: `{code, name, description, active}`.
- `POST /api/settings/rbac/modules` e `PUT /api/settings/rbac/modules/:id`: campos comuns e `applicationId`.
- `POST /api/settings/rbac/permissions` e `PUT /api/settings/rbac/permissions/:id`: campos comuns, `applicationId` e `moduleId`.
- `POST /api/settings/rbac/roles` e `PUT /api/settings/rbac/roles/:id`: campos comuns, `applicationId` e `permissionIds: []`.

O GET também retorna `roleAssignments: [{roleId, moduleId, grantCount}]`, com contagens
de concessões por perfil/módulo, incluindo bloqueadas/inativas; módulo nulo indica
escopo global. A consulta mantém compatibilidade com bases anteriores à migração de
módulos, retornando contagens globais nesse caso. Perfis continuam por aplicação e
podem conter permissões de vários módulos; o filtro visual não limita o payload.

Códigos: até 50 caracteres em aplicações/módulos e 80 em permissões/perfis; letras,
números, ponto, hífen ou sublinhado, normalizados em maiúsculas. Nome até 120;
descrição opcional até 500; active booleano obrigatório. `permissionIds` substitui
o conjunto do perfil, aceita até 1000 itens e vazio remove todas as associações.
A aplicação de registros existentes não pode mudar; módulos e permissões devem
pertencer à aplicação informada. Chaves são inteiros positivos do SQL Server.

POST retorna 201 e PUT 200 com `{item: {id}}`. Erros: 400 validação/referência,
401 sessão, 403 ausência de ADMIN, 404 cadastro inexistente, 405 método,
409 código duplicado no escopo. A autoria vem da sessão, nunca do corpo.
Requer a migração `db:migrate:access-audit` antes do uso.
## Acessos do usuário

- `GET /api/settings/user-access/:employeeId`: usuário selecionado (sem credenciais), aplicações, UHEs, perfis, concessões e vínculos, mais `modules` (catálogo completo) e `roleModules` (módulos com permissões de cada perfil). Funcionário sem conta retorna `user.hasAccount=false`.
- `POST /api/settings/user-access/:employeeId/grants`: cria uma concessão.
- `PUT /api/settings/user-access/:employeeId/grants/:id`: edita exclusivamente uma concessão desse usuário, preservando aplicação, módulo e UHE.
- `POST /api/settings/user-access/:employeeId/account`: cria a conta em `ENG_USUARIOS` (201).
- `PUT /api/settings/user-access/:employeeId/account`: salva as flags da conta existente (200), sem exigir concessão.

Os endpoints de conta exigem ADMIN e recebem `{admin:boolean,ssoEnabled:boolean,blocked:boolean}`.
Na criação, enviar também `login` obrigatório, com até 50 caracteres (espaços externos são removidos).
O login é fixo após a criação. O GET também inclui `user.login`, `user.email` e `user.blocked`.
Funcionário inexistente ou conta ausente no PUT retorna 404; conta/login duplicado no POST retorna 409;
campos inválidos ou SSO sem e-mail/identidade válida retorna 400. Nenhuma concessão é criada por esses endpoints.
Senha e identidade Azure enviadas pelo cliente são ignoradas. Criação registra CRIADO_EM/CRIADO_POR;
mudanças nas flags registram ALTERADO_EM/ALTERADO_POR. Autoria vem da sessão e usuário vem da URL.
Retorno `{item:{id,reauthenticate}}`: reauthenticate indica perda do próprio ADMIN, SSO ou bloqueio da própria conta.
A interface usa esses endpoints separadamente de **Salvar acesso**.

ADMIN obrigatório inclusive no GET. Corpo: `{applicationId, moduleId, uheId, active, blocked, validFrom, validUntil, roleIds: []}`.

O GET inclui `user.admin` e `user.ssoEnabled`. Por compatibilidade, para alterar as flags junto da concessão,
acrescentar `account:{admin:boolean,ssoEnabled:boolean}` ao POST/PUT (também no lote).
Ambos os campos são obrigatórios quando `account` é enviado; ausência do objeto
preserva as flags existentes. A operação atualiza somente ADMIN/SSO_HABILITADO e a
auditoria da conta da URL, na mesma transação do acesso. No lote, as flags são salvas
uma vez, mesmo se nenhuma UHE nova for criada. Resposta acrescenta `item.account` e
`item.reauthenticate`, este último verdadeiro quando o administrador altera a própria
conta e remove ADMIN ou desabilita SSO. O cliente deve atualizar a página/sessão após
o sucesso, sem tentar recarregar os dados administrativos usando a sessão antiga.

O catálogo `uhes` do GET contém apenas UHEs ativas. Novas concessões individuais para
UHEs inativas são rejeitadas. Registros históricos existentes não são apagados.

Para **Todas as UHEs**, enviar POST com `{applicationId, moduleId, allUhes:true,
uheId:null, active, blocked, validFrom, validUntil, roleIds:[]}`. Módulo obrigatório;
a seleção não pode ser combinada com um ID de UHE nem usada em PUT. O servidor cria
somente para UHEs ativas sem concessão modular ou global da aplicação naquele usuário,
preservando integralmente os demais acessos. Retorno 201:
`{item:{id:null, createdCount, skippedCount, activeCount}}`. Zero criações é sucesso,
inclusive se todas as UHEs ativas já tiverem concessão. O lote é transacional;
perfis e auditoria são gravados somente nas concessões novas.

`moduleId` identifica o módulo da aplicação; `null` mantém compatibilidade com concessões
globais anteriores. A tela cria concessões com módulo definido. Perfis de uma concessão
modular devem possuir permissões nesse módulo para novas atribuições. Um vínculo já
existente na mesma concessão pode ser mantido após a remoção das permissões do perfil,
permitindo continuar a manutenção de bloqueio/atividade sem criar novas permissões.
Escopos distintos não são atualizados
por um mesmo PUT. Requer `npm run db:migrate:access-modules` antes do uso.
Datas opcionais UTC ISO com milissegundos; os estados são booleanos. Lista vazia revoga
todos os perfis daquele escopo. POST retorna 201, PUT 200, ambos com `{item:{id}}`.
Erros: 400 validação/conta ausente/perfil de outra aplicação, 403 sem ADMIN, 404 usuário
ou concessão/escopo inexistente, 405 método, 409 duplicidade. IDs bigint trafegam como texto.

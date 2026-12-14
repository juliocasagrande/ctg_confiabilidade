# Dashboard Executivo — UHE Jupiá

Projeto responsivo com cinco visões operacionais: painel executivo multiusinas, detalhamento dinâmico da UHE selecionada, Reliability Engineering Dashboard das unidades geradoras, planejamento anual de manutenções e disponibilidade anual por UHE ou UG. O front-end utiliza HTML, CSS, JavaScript e Apache ECharts; o back-end HTTP é feito em Node.js e consulta o SQL Server.

## Executar

A tela `/forecast.html`, acessível pelo botão **Desempenho - Forecast** do
`index.html`, apresenta três cards: FID por UHE, ID por UHE e índices CTG.
O cabeçalho filtra por ano, iniciando no ano atual do SQL Server. Os dados
vêm de `[Engenharia].[dbo].[vPERF_KPI_PARAMETROS_ANUAL]`, com os 12 meses e
metas de 80%, 100% e 120%. As UHEs seguem `ORDEM`; IDs e o campo de ordenação
ficam ocultos. A tela exige sessão autenticada.
Consulte o contrato em `docs/API.md` e as funções em `docs/FUNCOES.md`.

Requisito: Node.js 18 ou superior e acesso ao SQL Server configurado no `.env`.

Na primeira execução, instale as dependências:

```powershell
npm install
```

```powershell
npm start
```

Abra [http://localhost:3000](http://localhost:3000) para acessar o painel executivo. ECharts, Leaflet e os ícones Lucide são servidos localmente.

A porta efetiva é definida por `PORT` no `.env` (neste ambiente, `3200`). O
acesso redireciona para `/login.html` e exige uma conta existente em
`ENG_USUARIOS`, não bloqueada, com `SSO_HABILITADO = 1`, vinculada a um
funcionário ativo. Consulte `docs/AUTENTICACAO_SSO.md` para registrar
`/blank.html` como URI de retorno no Microsoft Entra ID.

- `/` ou `/index.html`: visão executiva consolidada.
- `/uhe.html?plant=jupia`: visão detalhada da usina selecionada.
- `/UG.html`: visão de confiabilidade das unidades geradoras.
- `/planning.html`: planejamento de manutenções em Gantt e tabela.
- `/availability.html`: disponibilidade anual, acessível pelo botão Disponibilidade do menu lateral.
- `/forced-outages.html`: paradas forçadas do ano atual, com filtros por complexo, UHE e UG.

Para desenvolvimento com reinício automático:

```powershell
npm run dev
```

Para verificar a sintaxe dos arquivos do back-end:

```powershell
npm run check
```

O coletor PI e seu painel local ficam em `services/pi-ug-realtime`. Consulte [Situação UGs](docs/SITUACAO_UGS.md) para instalações existentes e [Implantação no servidor](docs/DEPLOY.md) para migrações e build. Os utilitários operacionais ficam em `scripts/ops`.

## Situação UGs

A página `/ug-status.html` apresenta horímetros e situações das UGs por polo, filtros, KPIs e comparação entre usinas. Os fatores iniciais são configurados manualmente; o modo **Automático (PI System)** passa a usar a base histórica mais as novas horas confirmadas pelo PI. As leituras são compartilhadas a cada 30 segundos. Consulte [a configuração, a fórmula e a operação do coletor](docs/SITUACAO_UGS.md).

## Estrutura

```text
Dashboard/
├── backend/
│   ├── controllers/dashboardController.js  # rotas e respostas da API
│   ├── config/database.js                   # pool e configuração SQL Server
│   ├── repositories/uheRepository.js        # consultas à ENG_UHES
│   ├── repositories/UGRepository.js         # catálogo hierárquico de UHEs e UGs
│   ├── repositories/plantDashboardRepository.js # detalhe dinâmico por UHE
│   ├── repositories/planningRepository.js   # planejamento e histórico de estados
│   ├── repositories/availabilityRepository.js # disponibilidade consolidada e por UG
│   ├── repositories/settingsRepository.js   # UHEs, empresas, áreas e vínculos área/UHE
│   ├── data/UGData.js                       # valores de apoio sem regra de negócio definida
│   ├── scripts/inspectUhesSchema.js          # diagnóstico do esquema
│   └── data/
│       ├── uhe.js                    # payload legado de compatibilidade
│       └── index.js                    # consolidação e cadastro de usinas
├── docs/
│   ├── API.md                               # contratos HTTP
│   └── FUNCOES.md                           # documentação das funções
├── public/
│   ├── assets/uhe-jupia.png                 # imagem local da usina
│   ├── assets/icons/                        # SVGs locais do Lucide
│   ├── vendor/echarts/echarts.min.js        # ECharts 5.5.1 local
│   ├── vendor/leaflet/                      # Leaflet 1.9.4 local
│   ├── css/styles.css                       # layout e tema escuro original
│   ├── css/settings.css                     # tela administrativa de configurações
│   ├── css/planning.css                     # Gantt, tabela e diálogos de planejamento
│   ├── css/availability.css                 # tabela e checkbox de disponibilidade
│   ├── css/UG.css                           # dashboard de unidades geradoras
│   ├── css/executive.css                    # componentes da visão executiva
│   ├── css/themes.css                       # paleta institucional e tema claro
│   ├── js/api.js                            # cliente HTTP
│   ├── js/app.js                            # renderização e interações
│   ├── js/charts.js                         # configurações ECharts
│   ├── js/index.js                          # painel consolidado e seus gráficos
│   ├── js/settings.js                       # cadastros administrativos e vínculos área/UHE
│   ├── js/planning.js                       # filtros, Gantt, edição e exportação XLSX
│   ├── js/availability.js                   # filtros, checkbox e tabela de disponibilidade
│   ├── js/UG.js                             # renderização e gráficos das UGs
│   ├── js/icons.js                          # carregador dos SVGs locais
│   ├── js/theme.js                          # alternância e persistência do tema
│   ├── index.html                           # visão principal multiusinas
│   ├── settings.html                        # configurações do sistema
│   ├── planning.html                        # planejamento anual de manutenções
│   ├── availability.html                    # disponibilidade anual por UHE ou UG
│   ├── UG.html                              # reliability dashboard das UGs
│   └── uhe.html                             # detalhe da usina selecionada
├── package.json
└── server.js
```

## Personalização dos dados

O card "Mapa das Usinas" e o segundo nível do menu Usinas consultam `GET /api/uhes`, alimentado por `dbo.ENG_UHES WHERE ATIVO = 1`. O endpoint `GET /api/executive` consulta a capacidade instalada, os indicadores anuais, o histórico de paradas forçadas e o desempenho por usina. A tela de detalhe consulta `GET /api/dashboard?plant=<código-ou-slug>&date=<AAAA-MM-DD>` e carrega cadastro, foto, disponibilidade, indisponibilidades, paradas, UGs e modernizações da UHE e do período selecionados.

No dashboard `UG.html`, os filtros e os indicadores com regra consolidada vêm do SQL Server pelo endpoint `GET /api/ug-dashboard`. Período, UHE, UG e sistema são enviados à API e atualizam MTBF, MTTR, disponibilidade, horas e quantidade de falhas, causas, manutenção, Pareto, disponibilidade por usina e eventos recentes. Health Index, taxa de falha, energia/impacto em MWh e backlog permanecem como valores de apoio até a definição das respectivas regras de negócio.

Em `planning.html`, os filtros de UHE, UG, tipo de manutenção e ano são aplicados por `GET /api/planning`. O Gantt agrupa todos os planejamentos da mesma UHE/UG em uma única linha e apresenta os detalhes de cada barra por tooltip. A tabela mantém uma linha por planejamento. Inclusões, edições e transições de estado são gravadas nas tabelas `PLAN_MANUTENCAO*`; a exportação gera localmente um arquivo `.xlsx` real com os registros já filtrados.

Em `availability.html`, os filtros de ano e UHE consultam `GET /api/availability`, alimentado por `dbo.vPERF_DISPONIBILIDADE_UGS`. A seleção inicial usa o ano atual do navegador e todas as UHEs. O checkbox **Listar por UG** aparece somente com uma UHE selecionada: desmarcado, mantém o consolidado da UHE; marcado, apresenta uma linha por UG e ano. Ao selecionar **Todas**, o checkbox fica oculto, desabilitado e desmarcado. A tabela exibe JAN–DEZ, horas do ano, indisponibilidade em horas e disponibilidade em percentual, ordenando por `ORDEM` sem mostrar IDs, `NR_UGS` ou `ORDEM`.

O total de horas do ano considera `horas do ano × NR_UGS` na visão por UHE e somente as horas do ano na visão por UG, incluindo o ajuste de anos bissextos.

## Recursos implementados

Em **Settings → Áreas**, os formulários **Nova área** e **Editar** permitem selecionar
múltiplas UHEs. A edição apresenta os vínculos existentes marcados; desmarcar uma UHE
remove o vínculo ao salvar. UHEs inativas também aparecem, identificadas no rótulo.
Os dados da área em `dbo.ENG_AREAS` e as relações em `dbo.ENG_AREA_UHE`
(`AREA_COD`, `UP_COD`) são salvos na mesma transação. A tela exige ADMIN.
Consulte [o contrato da API](docs/API.md#configuração-de-áreas-e-vínculos-com-uhes)
e [as funções do cadastro](docs/FUNCOES.md#cadastro-de-áreas-e-vínculos-com-uhes).

A lista de Paradas Forçadas oferece filtros independentes **Validado** e **Contabilizado CTG**, com opções Todos, Sim e Não. Eles podem ser combinados entre si e com complexo, UHE e UG, e permanecem selecionados após editar um evento.

Na lista de Paradas Forçadas, o botão **Editar** abre o formulário de análise em `PERF_DESLIG_FORCADO`. Início, fim e número ONS são somente leitura; ao salvar, o servidor copia as datas do evento e vincula `SAGER_ID` ao seu `ID`. O formulário permite alterar contabilização CTG, estado da análise, causa raiz, sistema, equipamento, modo de falha, CHT de falha, ocorrência, fator contribuinte e referências ROP. Eventos ainda sem análise recebem um novo registro ao salvar.

Em `forced-outages.html`, o botão **Paradas Forçadas** abre a listagem de eventos `DEM` e `DAU` do ano atual, consultados por `GET /api/forced-outages`. Os filtros de complexo, UHE e UG são encadeados. A tabela apresenta complexo, UHE, UG, início, término, origem, condição, estado, contabilização CTG, validação e comentários, sem IDs. A consulta agrupa sequencias DEM/DAU e calcula o termino no proximo LIG da UG; sem LIG posterior, usa o primeiro dia do mes seguinte.

- Layout escuro fiel à composição da referência, com sidebar recolhível em telas pequenas.
- Tema claro baseado na paleta institucional, com preferência persistida e gráficos sincronizados.
- Indicadores técnicos e operacionais alimentados pela API.
- Gráfico temporal, gráfico de rosca e barras horizontais em ECharts.
- Tabela com unidades geradoras e totalizadores.
- Dashboard de Reliability Engineering com KPIs, Health Index, Pareto, manutenção, falhas e eventos das UGs.
- Planejamento anual com Gantt agrupado por UHE/UG, tabela detalhada e filtros por UHE, UG, tipo e ano.
- Disponibilidade anual com filtros de ano e UHE e detalhamento opcional por UG.
- Em Disponibilidade, clique em uma linha ou use Enter/Espaço para abrir a tela de programações baseline daquela UHE ou UG e ano. A consulta usa `Engenharia.dbo.vPLAN_MANUTENCAO_UGS`, com `plano = 'sim'` e `baseline = 'sim'`, via `GET /api/availability/schedules`. A visualização omite IDs, Polo, UHE, Potência e Retorno diário. O botão **Voltar** restaura a disponibilidade com filtros, dados e posição de rolagem preservados, sem nova consulta.
- Fluxo de estados Programado, Reprogramado, Executado e Cancelado, preservando o histórico de períodos.
- Exportação XLSX dos planejamentos filtrados, com Polo, Unidade, UG e dados da manutenção.
- Histórico visual de modernizações.
- Seleção da data final do período YTD, com comparação automática ao mesmo intervalo do ano anterior.
- Atualização manual, navegação por âncoras, feedback por toast e modo de impressão.
- Navegação do menu Usinas, mapa, ranking e tabela para o detalhe da usina selecionada.
- Mapa OpenStreetMap com marcadores baseados em `LATITUDE` e `LONGITUDE`.
- Filtro de complexos gerado dinamicamente pelos valores distintos de `POLO_NOME`.
- Filtro de complexos aplicado aos cards, resumo, mapa, gráficos e tabela de desempenho, mantendo o consolidado CTG como referência visual.
- Legenda e marcadores coloridos dinamicamente de acordo com o campo `PREFIXO`.

## Observação sobre conectividade

Na primeira abertura, o navegador precisa de internet para carregar as fontes e os tiles públicos do OpenStreetMap. A imagem principal, ECharts, Leaflet, os ícones Lucide e todo o código da aplicação são locais.
# Controle de Riscos de equipamentos

A auditoria registra automaticamente criado por/em e última alteração por/em a partir da sessão autenticada. Ela aparece no formulário de edição; registros anteriores à implantação não recebem autoria retroativa. Para preparar outro ambiente, execute `npm run db:migrate:risks-audit`.

O código do risco é somente leitura e gerado ao salvar, no formato `RC-{SIGLA UHE}-{ANO ATUAL}-{ABREV ESPECIALIDADE}-{SEQUENCIAL ANUAL}` (ex.: `RC-JUP-2026-ELE-119`). Código e ano de abertura são preservados na edição. Para preparar outro ambiente, execute `npm run db:migrate:risks`: a migração cria o contador anual, aproveita a numeração existente e garante unicidade dos códigos.

Use o botão **+** ao lado de um subsistema no terceiro nível da árvore para cadastrar um risco com UHE, sistema, localização e subsistema preenchidos. O botão de inclusão foi removido do cabeçalho. Use **Editar** ou clique no código da linha para alterar um registro. O formulário oferece os catálogos relacionados e mantém localização/subsistema compatíveis com a UHE e o sistema. A tabela tem rolagem horizontal, colunas na ordem do cadastro e cor de fundo na célula de classificação de risco conforme o catálogo. Evidências HTTP/HTTPS abrem em nova aba.

Acesse **Controle de Riscos** no menu da página inicial (`/risks.html`). A tela abre com a primeira UHE ativa selecionada e todos os anos. Use os filtros de UHE, ano de abertura e **Para o Relatório** (campo `CRITICIDADE = 1`). Na árvore à esquerda, expanda sistemas e clique no sistema ou em uma localização para filtrar a lista à direita. Use **Voltar**, no cabeçalho, para retornar ao `index.html`. **Todos os riscos da UHE** restaura a listagem geral do recorte. Os dados são consultados via `/api/risks`; consulte `docs/API.md` e `docs/FUNCOES.md` para detalhes.

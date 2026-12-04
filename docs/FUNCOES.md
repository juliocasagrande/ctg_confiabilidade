# Documentação das funções

## Back-end

### Edição de paradas — `backend/repositories/forcedOutageEditRepository.js`

- `fail(message, statusCode)`: gera erro HTTP para validações esperadas.
- `id(value, required, minimum)`: valida identificadores; catálogos permitem zero e IDs de evento exigem valor positivo.
- `getForcedOutageForm(eventId)`: consulta evento, registro relacionado e catálogos, incluindo `defectTypes` de `PERF_DESLIG_FORCADO_TIPOS_DEFEITOS`; rejeita evento inexistente ou vínculo duplicado.
- `saveForcedOutage(eventId, payload)`: valida campos e cria/atualiza `PERF_DESLIG_FORCADO` em transação. Impõe ativo, datas e `SAGER_ID` a partir do evento, usando `PERF_ONS_SAGER.ID` para vinculação e `OUTER APPLY` para o término.

### Paradas Forçadas — `backend/repositories/forcedOutagesRepository.js`

- `parseFlag(value, name)`: valida os filtros `validated` e `countedCTG`, aceitando somente 0/1 ou vazio para todos; valores inválidos geram HTTP 400.
- `listForcedOutages` também aplica validação e contabilização com AND aos filtros de localização, depois do cálculo do término, sem limitar seus catálogos por essas opções.

- `parseId(value)`: valida IDs opcionais como inteiros positivos até 2147483647; inválidos geram HTTP 400.
- `listForcedOutages(filters = {})`: recebe `complex`, `plant`, `unit`, `state`, `validated` e `countedCTG`; consulta eventos DEM/DAU/DUR do ano atual em `America/Sao_Paulo`. O filtro `state` aceita DEM, DAU ou DUR e considera o estado inicial da sequência agrupada; vazio inclui todos. Calcula o término pelo próximo LIG/DCO antes dos filtros e retorna registros e catálogos dependentes. A tabela temporária é removida após a consulta.

`dashboardController.js` expõe `GET /api/forced-outages`; `server.js` exige sessão para `/forced-outages.html`.

### Disponibilidade — `backend/repositories/availabilityRepository.js`

| Função | Responsabilidade |
| --- | --- |
| `parseFilter(value, name, max)` | Converte filtro opcional em inteiro positivo; ausente ou vazio retorna `null`. Valores inválidos geram erro com `statusCode = 400`. |
| `listAvailability(filters = {})` | Consulta a view `vPERF_DISPONIBILIDADE_UGS` com ano e UHE parametrizados. Retorna `{ items, years, plants, mode }`. |
| `listAvailabilitySchedules(filters = {})` | Valida ano/UHE obrigatórios e UG opcional; consulta programações com plano e baseline sim usando parâmetros SQL tipados. Retorna `{ items }`. |

`listAvailability` aceita `year`, `plant` e `byUnit`. Detalha somente quando `plant` está informado e `byUnit === true`; caso contrário, consolida por UHE e ano. O denominador da disponibilidade usa horas do ano multiplicadas por `NR_UGS` no consolidado e somente horas do ano por UG. A ordenação usa `ORDEM`, UHE, ano decrescente e, quando aplicável, UG. `UHE_ID` e, no detalhamento, `UG_ID` são retornados para consultar programações, mas não aparecem na tabela. `NR_UGS` e `ORDEM` não aparecem nos registros. Os catálogos abrangem toda a view.

`TotalHorasAno` retorna as horas do ano multiplicadas por `NR_UGS` na visão por UHE e somente as horas de uma unidade na visão por UG. Esse total corresponde ao denominador usado no cálculo da disponibilidade.

O controller expõe `GET /api/availability`, convertendo `byUnit=true` em booleano. `server.js` protege `/availability.html` com validação de sessão.

### `sendJson(response, statusCode, payload)` — `server.js`

Serializa o payload e finaliza uma resposta HTTP JSON com o status informado. Desativa cache para manter os indicadores sempre atuais.

### `serveStatic(requestPath, response)` — `server.js`

Resolve um caminho dentro de `public`, valida que o destino não escapou da pasta pública e envia o arquivo com o MIME type adequado.

### `handleApiRequest(request, response, url, sendJson)` — `dashboardController.js`

Mapeia caminhos `/api/*` para as respectivas fatias de dados. Retorna `true` quando reconhece a rota e `false` para permitir que o servidor emita `404`.

## Cliente HTTP

### `getJson(endpoint)` — `public/js/api.js`

Executa uma requisição GET, valida o status HTTP e converte a resposta em objeto JavaScript.

### `fetchDashboard()` — `public/js/api.js`

Atalho sem parâmetros para obter o payload completo de `/api/dashboard`.

## Interface

### Paradas Forçadas — `public/js/forced-outages.js`

- `openEdit(event)`: abre o diálogo pelo botão Editar, carrega catálogos e campos, mantendo início, fim e número ONS somente leitura. À direita do Número ONS, apresenta Tipo de defeito (`TIPO_DEFEITO`), preenchido com a classificação salva ou Não informado. Bloqueia salvar durante o carregamento.
- `saveEdit(event)`: envia somente campos editáveis via PUT, apresenta erros no diálogo e recarrega a listagem após salvar.

- `setOptions(select, items, allLabel)`: atualiza catálogos preservando seleções válidas; identifica as UGs com o nome da UHE.
- `formatDate(value)`: apresenta datas em pt-BR usando UTC para preservar o horário SQL serializado, sem deslocamento pelo fuso do navegador.
- `formatIndicator(value, decimals)`: formata indicadores em pt-BR, com duas casas para indisponibilidade em horas e oito para impacto, sem conversão percentual; preserva zero e usa `—` para valores ausentes ou inválidos.
- `render(data)`: usa `occurrence` em Comentários, omite origem e condição e inclui `unavailabilit` e `impactToAvailability`. Apresenta Causa Raiz (`rootCause`) e Equipamento (`equipment`) após Comentários. Exibe `ropNumber` antes das ações, como link HTTP/HTTPS de `ropLink` em nova aba quando disponível; sem link válido, mantém o número como texto. Omite IDs, usa `textContent` nos textos, converte contabilização e validação em Sim/Não e atualiza contagem e horário da carga.
- `loadOutages()`: consulta a API com os filtros, incluindo `state` (Todos, DEM, DAU ou DUR), atualiza catálogos e tabela e ignora respostas antigas; informa erros e ausência de dados. A tabela omite a coluna Complexo, mantendo o filtro de complexo disponível.
- `exportOutagesCsv()`: o botão Exportar, à direita de Contabilizado CTG, baixa `paradas-forcadas-{ano}.csv` com os registros exibidos e os filtros atuais, sem nova consulta e sem a coluna Ações. Fica desabilitado durante a carga ou quando não há registros. O arquivo usa UTF-8 com BOM, separador `;`, datas e indicadores como exibidos, com escape de aspas e textos multilinha.
- `init()`: valida sessão e associa menu, atualização manual e filtros. Mudar complexo limpa UHE e UG; mudar UHE limpa UG.

### Disponibilidade — `public/js/availability.js`

| Função | Responsabilidade |
| --- | --- |
| `updateUnitToggle()` | Exibe e habilita **Listar por UG** com UHE selecionada; em **Todas**, oculta, desabilita e desmarca. |
| `setOptions(select, items, allLabel)` | Reconstrói opções usando `Option` e preserva a seleção. |
| `formatNumber(value, percent = false)` | Formata em pt-BR com duas casas, acrescenta `%` quando solicitado e mostra `—` para nulos ou valores inválidos. |
| `formatScheduleValue(key, value)` | Formata números e datas SQL da tela de programações; preserva o dia informado sem deslocamento de fuso e apresenta `—` para nulos. |
| `openSchedules(item, byUnit)` | Abre tela de programações na área principal, preservando a disponibilidade no DOM. Consulta por IDs e ano da linha, omite IDs, Polo, UHE, Potência e Retorno diário na tabela e informa carregamento, vazio ou erro. Ignora respostas obsoletas. |
| `returnToAvailability()` | Invalida consultas de programações pendentes, restaura a tela anterior, foco e rolagem sem recarregar dados ou filtros. |
| `render(data)` | Cria cabeçalhos e células com `textContent`: em `mode = units`, substitui a coluna UHE por UG; no consolidado, exibe UHE. Atualiza título, contagem, mensagem vazia e horário da carga. |
| `loadAvailability()` | Consulta filtros, atualiza catálogos e tabela, ignora respostas antigas e apresenta erros. Envia `byUnit=true` apenas com UHE selecionada e checkbox marcado. |
| `init()` | Inicializa ícones, menu, filtros, checkbox e atualização; valida a sessão antes da primeira carga. |

A seleção inicial inclui todas as UHEs e o ano atual do navegador, com checkbox oculto e desabilitado. Selecionar uma UHE permite escolher consolidado ou detalhamento. Voltar a **Todas** limpa a escolha por UG imediatamente. O horário da última atualização corresponde à carga da página, não à atualização do banco.

`render` associa clique, Enter e Espaço às linhas para abrir programações; `init` registra o botão **Voltar**. A navegação alterna duas telas na mesma página, mantendo filtros, checkbox, tabela e sua rolagem horizontal no DOM. Ao voltar, restaura foco e rolagem da janela sem consultar a API. `loadAvailability` retorna à disponibilidade antes de uma atualização explícita. O ano atual permanece nas opções mesmo sem registros. `availability.html` define as duas telas e `availability.css` define foco, destaque das linhas, botão Voltar e tabela com rolagem.

### `escapeHtml(value)` — `public/js/app.js`

Codifica caracteres especiais antes de inserir dados da API em templates HTML, evitando que conteúdo dinâmico seja interpretado como marcação.

### `showToast(message)`

Exibe feedback temporário no canto inferior direito e reinicia o temporizador caso outra mensagem chegue antes do fechamento.

### `waitForLibraries()`

Aguarda por até oito segundos a disponibilidade do ECharts, carregado do bundle local `public/vendor/echarts/echarts.min.js`.

### `replaceLocalIcons(root)` — `public/js/icons.js`

Substitui marcadores `data-local-icon` por elementos que usam os arquivos SVG de `public/assets/icons` como máscaras CSS. Dessa forma, os ícones são locais e herdam a cor visual do componente.

### `renderMetadata(meta)`

Atualiza título da usina, status, localização, período de análise, data selecionada e horário da última atualização.

### `renderProfile(items)`

Monta as linhas do perfil da usina e associa cada item a um ícone Lucide.

### `renderKpis(items)`

Gera os indicadores técnicos e aplica cores semânticas a disponibilidade, gaps e tendências.

### `renderOperational(items)`

Monta o status operacional. Quando o item possui `percent`, cria também uma barra de progresso.

### `renderGenerators(rows, totals)`

Preenche o corpo da tabela de unidades e a linha final de total/média.

### `renderModernizations(items)`

Transforma a lista de eventos em uma linha do tempo com ano, descrição, detalhe e status.

### `loadPlantSelector()` e `syncPlantSelector()`

Carregam as UHEs ativas da API e mantêm destacado o item correspondente ao dashboard exibido.

### `setPeriodSelectorOpen(open)`

Controla o seletor da data final do período YTD. A URL recebe o parâmetro `date` e a API compara automaticamente o intervalo com o ano anterior.

### `bindInteractions(reload)`

Registra eventos de menu responsivo, navegação lateral, seleção de usina, alteração do período, atualização e redimensionamento dos gráficos.

### `loadDashboard()`

Consulta a API e chama, em sequência, todas as funções de renderização de componentes.

### `init()`

Ponto de entrada: valida bibliotecas, carrega os dados, inicializa gráficos e ativa as interações.

## Painel executivo

As funções de `public/js/index.js` seguem a mesma separação por componente. `renderKpis` cria os seis cards e minigráficos; `renderSummary` e `renderFleet` cuidam das tabelas. `renderAvailabilityProjection`, `renderAvailabilityChart`, `renderOutageChart` e `renderCapacity` configuram os gráficos ECharts. `renderDashboard` coordena a renderização e `init` é o ponto de entrada da tela.

No back-end, `getSelectedDashboard(selector)` resolve código, sigla ou slug entre as UHEs ativas. `getPlantDashboard(plant)`, em `plantDashboardRepository.js`, consulta os dados cadastrais e operacionais que alimentam todos os cards, gráficos e tabelas do detalhe.

## Banco de dados e mapa de usinas

### `getPool()` — `backend/config/database.js`

Cria ou reutiliza um pool de conexões SQL Server configurado pelas variáveis do `.env`.

### `listActiveUhes()` — `backend/repositories/uheRepository.js`

Consulta `dbo.ENG_UHES`, restringe `ATIVO = 1` e normaliza identificação, potência, rio, coordenadas e complexo para o contrato da API.

### `listActiveComplexes()`

Retorna os valores distintos e não vazios de `POLO_NOME` das UHEs ativas.

### `ensurePlantMap()` — `public/js/index.js`

Inicializa o Leaflet uma única vez e adiciona a camada de tiles do OpenStreetMap com atribuição.

### `renderUheMap(plants)`

Substitui os marcadores atuais, enquadra as coordenadas disponíveis e atualiza a lista lateral do card.

### `normalizePrefix(prefix)` e `getPrefixColor(prefix)`

Normalizam o campo `PREFIXO` e atribuem uma cor estável para cada tipo de usina. `UHE` e `PCH` possuem cores fixas; novos tipos recebem uma cor determinística da paleta auxiliar.

### `renderMapLegend(plants)`

Cria uma legenda Leaflet com uma esfera e um label para cada valor distinto de `PREFIXO`. A mesma cor é aplicada aos marcadores e números da lista lateral.

### `renderComplexFilter(complexes)` e `applyComplexFilter()`

Preenchem o seletor de complexos a partir de `POLO_NOME` e filtram mapa e lista localmente ao selecionar uma opção.

### `loadUhes()`

Consulta `/api/uhes`, atualiza as opções do filtro e renderiza as UHEs ativas no mapa.

## Gráficos

### `percent(value)` — `public/js/charts.js`

Formata valores numéricos com duas casas decimais, vírgula decimal e símbolo `%`.

### `renderAvailabilityChart(element, data)`

Cria um gráfico de linhas com disponibilidade da UHE, meta e média CTG, incluindo labels, tooltip e eixo de 90% a 100%.

### `renderSystemsChart(element, systems, total)`

Cria a rosca de distribuição por sistema e calcula percentuais dinamicamente a partir do total.

### `renderCausesChart(element, causes, total)`

Cria barras horizontais por causa e mostra quantidade e participação percentual ao lado de cada barra.

### `resizeCharts()`

Solicita recálculo de dimensões de todas as instâncias ECharts após mudanças no viewport.

### `disposeCharts()`

Libera as instâncias ECharts existentes antes de recriá-las com a paleta do novo tema.

## Temas

### `getSavedTheme()` — `public/js/theme.js`

Lê a preferência persistida em `localStorage`. Na ausência de uma escolha, mantém `dark` como padrão para preservar a aparência original.

### `applyTheme(theme, persist)`

Aplica `data-theme` ao elemento raiz, ajusta `color-scheme`, a cor do navegador e o logotipo, e emite o evento `themechange` para atualizar os gráficos.

### `syncThemeElements(theme)`

Sincroniza label, acessibilidade, posição do seletor e versão clara ou escura do logotipo.

### `bindThemeControls()`

Registra os botões do rodapé das barras laterais e alterna entre `light` e `dark`.

## Dashboard de Unidades Geradoras

As funções abaixo pertencem a `public/js/UG.js`.

### `waitForEcharts()` e `getChartPalette()`

A primeira aguarda o bundle local do ECharts. A segunda fornece as cores adequadas aos temas claro e escuro para todos os gráficos da tela.

### `renderFilters(filters)`

Preenche o seletor de UHE com os registros ativos retornados pelo banco. Quando a página recebe `?plant=<código-ou-nome>`, seleciona automaticamente a usina originada da tela `uhe.html`.

### `renderUnitFilter(selectedPlantId)`

Reconstrói o dropdown de UG a partir da coleção real de unidades da UHE selecionada. Sem uma UHE específica, apresenta todas as UGs identificadas com o nome da usina.

### `normalizeFilterText(value)` e `getSelectedOptionData(selector, attribute)`

Normalizam nomes cadastrais e leem os metadados das opções para aplicar UHE e UG tanto aos dados dinâmicos quanto aos componentes que aguardam regra de negócio.

### `renderKpis(items)` e `renderKpiCharts(items, palette)`

Montam os seis indicadores superiores e seus minigráficos de tendência.

### `renderHealthIndex(items)`, `renderCriticalSystems(items)` e `renderEvents(items)`

Filtram e preenchem as três tabelas operacionais. A barra da coluna de impacto é dimensionada relativamente ao maior valor do ranking.

### `renderTotals()` e `renderFailurePeriods(items)`

Preenchem os totalizadores de falhas e manutenção, além da matriz mensal com escala de criticidade por cor.

### `renderReliabilityChart(data, palette)`

Cria o gráfico combinado de MTBF, MTTR e taxa de falha, usando três escalas para manter as séries legíveis.

### `renderCausesChart(items, palette)`

Cria a rosca de distribuição percentual das causas de falha com legenda vertical.

### `renderMaintenanceChart(maintenance, palette)`

Cria o medidor semicircular de cumprimento do plano de manutenção.

### `renderParetoChart(items, palette)`

Combina barras de horas indisponíveis com a curva de percentual acumulado.

### `renderAvailabilityChart(items, palette)`

Cria o ranking horizontal de disponibilidade e responde ao filtro de usina.

### `renderCharts()` e `disposeCharts()`

Coordenam a criação e a liberação das instâncias ECharts, inclusive durante troca de tema e aplicação de filtros.

### `getDashboardFilters()` e `reloadDashboard()`

Serializam período, UHE, UG e sistema e consultam novamente `/api/ug-dashboard`. Respostas antigas são descartadas quando o usuário troca filtros rapidamente.

### `exportReport()`

Gera um arquivo JSON local contendo o payload corrente e os filtros selecionados.

### `bindInteractions()` e `init()`

Registram menu responsivo, filtros, atualização, exportação, tema e redimensionamento; `init` coordena a carga inicial da API e a renderização completa.

### `getUgDashboard()` — `backend/data/UGData.js`

Entrega uma cópia segura dos valores de apoio usados apenas nos campos que ainda não possuem regra de negócio consolidada.

### `listUgFilterCatalog()` — `backend/repositories/UGRepository.js`

Consulta as UHEs ativas em `ENG_UHES` e agrupa as unidades encontradas por meio de `ENG_ATIVOS_UHE` e `ENG_UGS`, formando o catálogo hierárquico usado pelos dois dropdowns.

### `getUgDynamicData(filters)` — `backend/repositories/UGRepository.js`

Consulta SAGER, paradas forçadas, cadastro de sistemas e causas, planejamento de manutenção e KPI de disponibilidade. Retorna os indicadores, tendências e agregados compatíveis com o período, UHE, UG e sistema selecionados.

## Cadastro de áreas e vínculos com UHEs

### Repositório — `backend/repositories/settingsRepository.js`

- `normalizeArea(payload, codeOverride = null)`: valida código, sigla e nome,
  converte a sigla para maiúsculas e normaliza `uheIds` como inteiros positivos
  compatíveis com SQL `int`, sem duplicatas. Distingue campo omitido de lista vazia.
- `listConfiguredAreas()`: consulta `ENG_AREAS` e `ENG_AREA_UHE`, retornando áreas
  ativas e inativas ordenadas por nome/código, com `active` booleano e `uheIds`
  distintos. Áreas sem vínculos recebem `uheIds: []`.
- `listAreaUhes()`: retorna `{ id, name, acronym, active }` para todas as UHEs,
  inclusive inativas, ordenadas por `ORDEM`, nome e código.
- `saveConfiguredArea(area, editing)`: função interna que grava a área e sincroniza
  `ENG_AREA_UHE (AREA_COD, UP_COD)` na mesma transação `SERIALIZABLE`. Confere a
  existência das UHEs, remove vínculos desmarcados e insere novos sem recriar os
  mantidos. `uheIds` omitido preserva vínculos; `[]` remove todos. Usa parâmetros
  SQL e `OPENJSON`; retorna o cadastro com os vínculos persistidos. Falhas revertem
  a transação; UHE inexistente gera erro 400 e área ausente na edição gera 404.
- `createConfiguredArea(payload)`: normaliza e cria a área com vínculos opcionais.
- `updateConfiguredArea(code, payload)`: normaliza e atualiza a área usando o código
  da rota, que prevalece sobre o corpo da requisição.

### Rotas — `backend/controllers/dashboardController.js`

`handleSettingsRequest` exige ADMIN e atende `GET/POST /api/settings/areas` e
`PUT /api/settings/areas/:code`. O GET carrega áreas e catálogo de UHEs em paralelo
e retorna `{ items, uhes, total }`. POST e PUT retornam `{ item }` com HTTP 201 e
200, respectivamente. Consulte os campos e erros em [API.md](API.md#configuração-de-áreas-e-vínculos-com-uhes).

### Interface — `public/js/settings.js`

- `renderAreaTable()`: filtra código, nome e sigla, exibe a situação e associa a
  ação Editar ao cadastro selecionado.
- `loadAreas()`: carrega `/api/settings/areas`, atualiza `state.areas` e
  `state.areaUhes`, renderiza a tabela e habilita o botão Nova área.
- `openAreaDialog(code = null)`: abre inclusão com seleção vazia ou edição com
  `uheIds` existentes marcados. Renderiza checkboxes com nome/sigla e indicador
  de UHE inativa; mantém o código bloqueado na edição.
- `saveArea(event)`: valida o formulário e envia POST ou PUT com os dados da área
  e `uheIds` marcados, incluindo array vazio. Após sucesso, fecha o modal,
  recarrega a lista e define `state.employeesLoaded = false` para atualizar os
  catálogos de funcionários na próxima abertura. Exibe falhas no formulário.

`public/settings.html` contém o grupo **UHEs vinculadas** (`#area-uhe-options`)
nos formulários de inclusão e edição. `public/css/settings.css` define o campo,
os checkboxes e a lista com rolagem.

### Verificação — `tests/area-settings.test.js`

Execute `node --test tests/area-settings.test.js`. Os testes usam mocks para
verificar listagem com e sem vínculos, normalização, sincronização transacional,
remoção de todos os vínculos, compatibilidade com campo omitido, validação de IDs,
rollback e seleção/envio no formulário. Não gravam no banco real. A checagem de
sintaxe dos arquivos de produção está incluída em `npm run check`.

## Planejamento de manutenções

### `listPlanningCatalogs(pool)` e `listPlannings(filters)` — `backend/repositories/planningRepository.js`

A primeira função monta os catálogos de UHE/UG, tipos e estados. A segunda consulta `vPLAN_MANUTENCAO_UGS`, aplica ano, UHE, UG e tipo, associa `ENG_UHES.POLO_NOME` como Polo e devolve somente planejamentos que interceptam o período anual.

### `createPlanning(payload)`, `updatePlanning(id, payload)` e `changePlanningState(id, payload)`

Executam as gravações de planejamento em transações SQL. A inclusão cria o estado Planejado; a edição atualiza os campos principais e acrescenta um período; a alteração rápida acrescenta somente um novo estado/período. Referências, datas, transições terminais e duplicidades são validadas antes do commit.

### `renderGantt()` — `public/js/planning.js`

Agrupa os itens filtrados por UHE/UG e cria uma única linha anual por máquina. Cada manutenção continua sendo uma barra independente, identificada por cor de estado e padrão do tipo. Barras podem ser abertas por clique e expõem descrição, tipo, classificação, período, duração, estado e observação no tooltip.

### `bindGanttTooltips(container)` e `ganttTooltipContent(item)`

Criam um tooltip único no `body`, posicionam-no dentro do viewport e o atualizam em eventos de mouse ou foco do teclado. O tooltip é ocultado ao sair da barra, perder foco ou rolar o cronograma.

### `renderTable()` e `renderAll()`

`renderTable` mantém uma linha por planejamento e limita textos extensos à célula. `renderAll` sincroniza legendas, resumo, Gantt, tabela, ícones e horário da última atualização.

### `loadPlanning()` e funções de filtros

Serializam ano, UHE, UG e tipo, consultam `/api/planning`, preservam opções válidas e renderizam novamente as duas visualizações. A seleção de UHE restringe localmente as UGs disponíveis.

### `openNewDialog()`, `openEditDialog(id)` e `savePlanning(event)`

Controlam o diálogo centralizado de inclusão e edição. Na edição, a lista permite Programado, Reprogramado, Executado e Cancelado; o salvamento escolhe POST ou PUT e recarrega os dados após a confirmação.

### `openStateDialog(id, stateName)` e `saveState(event)`

Atendem às transições rápidas para Executado ou Cancelado e registram período e observação pelo endpoint de estado.

### `buildPlanningSheetXml()`, `createZip(files)` e `buildPlanningWorkbook()`

Geram no navegador uma planilha OOXML e empacotam seus componentes em um ZIP compatível com `.xlsx`, incluindo CRC-32 e diretório central. A planilha contém apenas Polo, Unidade, Unid. Geradora, Tipo de manutenção, Descrição, Classificação, Início, Término, Duração, Status e Observação.

### `exportPlanningToExcel()`

Baixa um `.xlsx` real usando os itens já filtrados, independentemente de a visualização ativa ser Gantt ou Tabela. Quando não há registros, apenas apresenta uma mensagem ao usuário.

## Desempenho - Forecast

### `listForecast(value)` — `backend/repositories/forecastRepository.js`

Valida o ano opcional antes de acessar o banco e o envia como `sql.Int`.
Usa o ano atual de `SYSDATETIME()` quando o filtro está ausente. Consulta
FID e ID por UHE (`UHE_ID > 0`), ordenados por `ORDEM`, e índices CTG
(`UHE_ID = 0`) com `UNION`, além do catálogo de anos da view anual.
Retorna `{ year, currentYear, years, fid, id, ctg }`, preservando a escala
original dos números e os valores nulos. Não grava dados.

### Funções de `public/js/forecast.js`

- `formatValue(value)`: formata números em pt-BR com duas a quatro casas,
  preserva zero e mostra `—` para valores ausentes; não converte em percentual.
- `renderCard(key, items, year)`: monta cabeçalho e linhas usando `textContent`,
  exibindo sigla/KPI, os 12 meses e metas; oculta IDs e `ORDEM`, preservando
  a ordenação recebida. Informa quando não há registros no ano selecionado.
- `loadForecast()`: consulta `/api/forecast`, atualiza os três cards e o filtro
  com os anos disponíveis, incluindo ano atual e selecionado. Limpa dados
  anteriores, apresenta erros e ignora respostas de solicitações antigas.
- `init()`: valida a sessão e configura ícones, menu móvel, filtro anual e
  atualização manual antes da carga inicial.

`public/forecast.html` usa três seções semânticas e tabelas com rolagem
horizontal própria. `public/css/forecast.css` separa os cards e destaca as
metas, respeitando os temas existentes. `server.js` protege a nova página;
`handleApiRequest()` expõe a rota autenticada de consulta.

## Autenticação e autorização

### `getAuthConfig()` — `backend/config/auth.js`

Valida tenant, client ID, segredo e duração da sessão. Também constrói os
endereços específicos do tenant para authority, issuer e JWKS.

### `verifyAzureIdToken(idToken)` — `backend/services/authService.js`

Valida o ID token usando RS256 e as chaves públicas remotas do tenant, incluindo
issuer, audience, tenant e expiração.

### `authenticateAzureUser(idToken)`

Resolve primeiro `AZURE_TENANT_ID + AZURE_OID`; usa UPN/e-mail somente para uma
conta ainda não vinculada e nunca cria usuário automaticamente. Exige
funcionário ativo, usuário não bloqueado e SSO habilitado.

### `createSessionToken(user)` e `verifySessionToken(token)`

Emitem e validam o JWT interno. Após validar sua assinatura, a segunda função
relê o usuário no SQL Server para aplicar imediatamente bloqueio, inatividade e
alterações no campo ADMIN.

### `handleAuthRequest()` — `backend/controllers/authController.js`

Roteia configuração pública, login, consulta de sessão e logout; também cria e
remove o cookie HttpOnly.

### `authenticateRequest(request)`

Extrai o cookie e devolve o usuário local revalidado. `server.js` usa essa função
para proteger páginas e APIs e restringir gravações a administradores.

### `initializeAuthenticatedPage()` — `public/js/auth-session.js`

Confirma a sessão antes de carregar cada dashboard, preenche o nome do usuário e
registra os botões de logout.

### `initLogin()` — `public/js/auth-login.js`

Inicializa o MSAL Browser, processa o redirect, envia o ID token ao backend e
retorna ao destino interno solicitado originalmente.

As tabelas de disponibilidade usam exclusivamente as classes availability-data-table e availability-table-wrap, definidas em availability.css. planning.css permanece para a estrutura da página. As tabelas ocupam 100% da largura disponível com quebra de textos; em telas até 700px, a rolagem horizontal fica limitada ao contêiner da tabela para preservar a leitura.
# Controle de Riscos

- `backend/migrations/003_add_risk_audit.sql` / `backend/scripts/runRiskAuditMigration.js`: adicionam `CRIADO_POR` e `ALTERADO_POR` (`int`, ID do funcionário), `CRIADO_EM` e `ALTERADO_EM` (`datetime2(3)`, UTC), sem preencher dados históricos desconhecidos. Comando: `npm run db:migrate:risks-audit`.
- `riskEditRepository.saveRisk(id, payload, user)`: exige o usuário autenticado passado pelo controller, ignora auditoria fornecida no corpo e registra criação/última edição na transação. `getRiskForm` retorna auditoria e nomes de funcionários. `public/js/risk-form.js` apresenta esses dados sem campos editáveis e converte a exibição de horário para São Paulo.

- `backend/migrations/002_create_risk_numbering.sql` e `backend/scripts/runRiskNumberingMigration.js`: criam `PERF_CONTROLE_RISCO_NUMERACAO` (`ANO`, `ULTIMO_NUMERO`), inicializam cada ano pelo maior sufixo numérico dos códigos existentes, ampliam `ID_RISCO` para 100 caracteres e criam índice único para códigos não nulos. Execução idempotente: `npm run db:migrate:risks`.
- `riskEditRepository.currentRiskYear` usa o ano civil de São Paulo no servidor. `saveRisk` ignora código/ano enviados pelo cliente: novos riscos recebem o ano atual e `RC-{SIGLA}-{ANO}-{ABREV}-{SEQUÊNCIA}`, com no mínimo três dígitos; edições preservam código e ano originais. A sequência é única por ano entre todas as UHEs/especialidades e avança na mesma transação da inclusão, sob bloqueio. O formulário exibe código/ano somente leitura e exige especialidade no cadastro.

O filtro de status no cabeçalho usa o catálogo `PERF_CONTROLE_RISCO_STATUS`, inicia em **Todos** e mantém a seleção nas atualizações. `load` envia `status` à API e `listRisks` valida e aplica o ID com parâmetro SQL, combinado com UHE, ano e relatório.

- `backend/repositories/riskRepository.js`: `optionalInteger` valida identificadores e ano; `listRisks` consulta UHEs ativas, anos de abertura, sistemas/localizações e riscos com todos os catálogos relacionados. Usa parâmetros SQL e junções externas para preservar registros sem referências opcionais.
- `public/js/risks.js`: `load` atualiza filtros e dados e descarta respostas antigas; `renderTree` agrupa sistema → localização → subsistema e adiciona o botão **+** por subsistema; `renderRows` filtra pelo sistema, localização ou pelo par localização/subsistema; `element` insere textos sem interpretar HTML do banco.
- `backend/scripts/inspectRiskSchema.js`: inspeção somente leitura de colunas e chaves estrangeiras das tabelas de riscos e de `ENG_UHES`.
- `backend/repositories/riskEditRepository.js`: `getRiskForm` carrega registro e catálogos; `bindRisk` valida tipos e tamanhos e vincula parâmetros; `saveRisk` valida referências e grava em transação, reservando o ID durante a inclusão.
- `public/js/risk-form.js`: `initializeRiskForm` monta o diálogo de inclusão/edição, filtra localização/subsistema, preenche valores existentes e envia POST/PUT com tratamento de erros. A função retornada `open(id, defaults)` aceita o contexto da árvore para novos registros (UHE, sistema, localização, subsistema e nomes resolvidos por ativo); a edição usa os valores do registro carregado.
- `public/js/risks.js`: `riskColor` converte RGB/ARGB numérico para CSS. `renderRows` aplica a cor à classificação de risco, cria links HTTP/HTTPS para evidências e adiciona a ação Editar por registro.
- A página `/risks.html` exige autenticação e é aberta pelo botão **Controle de Riscos** do `index.html`.

## Cadastros estruturais RBAC

- `rbacSettingsRepository.listRbacStructure()`: consulta aplicações, módulos, permissões, perfis e matriz de permissões, resolvendo autoria via funcionários. Não consulta contas ou concessões.
- `normalizeRbacEntity(kind, payload)`: valida código, nome, descrição, estado, chaves e lista de permissões, conforme o tipo de cadastro.
- `saveRbacEntity(kind, key, payload, actorId)`: insere ou altera um cadastro da estrutura, valida escopo, atualiza auditoria e sincroniza a matriz do perfil em transação SERIALIZABLE. Identificadores SQL vêm de um catálogo fixo; valores usam parâmetros.
- `handleSettingsRequest`: roteia `/api/settings/rbac`, exige ADMIN também para leitura e traduz erros de validação, unicidade e referências.
- `settings-rbac.loadRbacSettings(isAdmin)`: carrega a estrutura e apresenta aplicações à esquerda e árvore de módulos/perfis à direita. `renderRows` filtra aplicação e busca nos pais/filhos, monta ramos recolhíveis e vincula ações; `openEditor(item, kind, defaults)` abre formulários, pré-seleciona o módulo de novas permissões e oferece modo `linkOnly` para editar a matriz do perfil preservando os demais dados.
- `scripts/checkRbacLayout.js`: verifica no Chrome headless os painéis e modais em 1440, 1024, 768 e 390 pixels, usando servidor local com dados fictícios, capturas temporárias e gravação simulada de vínculo. Executar `node scripts/checkRbacLayout.js` no Windows com Chrome instalado; não acessa o banco.
- `runAccessAuditMigration`: aplica o SQL aditivo e idempotente `004_add_access_audit.sql`; não preenche autoria histórica desconhecida.
## Acessos individuais

- `settings-user-access.openUserAccess(employeeId)`: modal com árvore aplicação/módulo/UHE acionado por `[data-edit-permissions]` na lista de funcionários; mantém todos os catálogos e mostra apenas UHEs configuradas nos ramos. `moduleGrants` combina concessões globais e específicas sem duplicar UHEs; `chooseUhe` seleciona edição específica ou criação a partir da global. O formulário filtra perfis por módulo, preserva o escopo e converte datas local/UTC.
- `userAccessRepository.getUserAccess`: consulta funcionário/conta selecionada e seus vínculos; nunca retorna credenciais.
- `normalizeGrant`: valida estados booleanos, datas UTC reais, intervalo e até 1000 perfis.
- `saveUserGrant`: salva em transação SERIALIZABLE, fixa usuário/autor, valida aplicação/módulo/UHE e permissões dos perfis no módulo, preserva criação e sincroniza vínculos. Usuário ausente e referências inválidas não produzem gravação parcial.
- `runUserAccessModuleMigration`: aplica `005_add_user_access_module.sql`, adicionando módulo opcional, FK composta e unicidade modular, preservando concessões globais com módulo nulo. Comando `npm run db:migrate:access-modules`.

### ADMIN e SSO da conta

- `getUserAccess`: inclui `user.ssoEnabled` além de `user.admin`.
- `normalizeGrant`: valida o objeto opcional `account:{admin,ssoEnabled}` com booleanos estritos; omiti-lo preserva a conta.
- `saveUserGrant`: atualiza ADMIN/SSO_HABILITADO com auditoria se houver mudança, na transação do salvamento individual ou em lote. Retorna as flags e `reauthenticate` para mudanças do próprio administrador que afetem sua sessão.
- `settings-user-access.accountDraft`: preserva os checkboxes do cabeçalho ao navegar pelos ramos. O submit envia as flags junto do acesso; sucesso na própria conta recarrega a página ou encaminha ao login quando necessário. Sem **Novo acesso**, selecionar o módulo prepara a inclusão de outra UHE.

### Seleção de UHEs ativas e criação em lote

- `getUserAccess`: filtra `ENG_UHES.ATIVO=1` no catálogo; mantém concessões históricas na resposta, mas a árvore exibe somente UHEs ativas.
- `normalizeGrant`: aceita `allUhes:true` somente com UHE vazia/nula e módulo definido; valida booleanos sem coerção.
- `saveUserGrant`: permite todas as UHEs apenas em inclusão. O lote insere UHEs ativas sem concessão modular/global existente, usando `UPDLOCK/HOLDLOCK` em transação SERIALIZABLE; `OUTPUT INTO` captura os novos IDs para vincular perfis. Retorna contagens criadas/preservadas/ativas e faz rollback integral em falha. Novas concessões individuais também validam atividade da UHE.
- `settings-user-access`: disponibiliza **Todas as UHEs** em novos acessos, preserva os campos ao mudar essa seleção, mostra a estimativa do lote e apresenta as contagens retornadas pelo servidor.

## Impacto dos módulos no cadastro dos perfis

- `listRbacStructure`: acrescenta `roleAssignments` com contagens por perfil/módulo para avisos informativos; usa consulta compatível com concessões globais quando a coluna de módulo ainda não existe.
- `settings-rbac.openEditor/updateSelection`: mantém perfis por aplicação, filtra a matriz sem perder seleções ocultas, atualiza contadores e exibe impacto ao retirar o último vínculo de um módulo. `renderRows` identifica módulos no perfil e em cada permissão filha.
- `saveUserGrant`: permite preservar uma atribuição anterior cujo perfil perdeu permissões, exclusivamente no mesmo usuário/escopo/concessão; novas atribuições exigem permissões no módulo. A tela identifica o vínculo para permitir manutenção ou remoção.
## Autorização operacional por aplicação, módulo e UHE

- `authorizationRepository.listUserPermissions`: consulta permissões efetivas, descartando bloqueios, expiração e cadastros inativos; concessão modular, mesmo negada, impede fallback global.
- `getRecordPlant`: resolve a UHE real de risco, planejamento, UG ou evento SAGER com consultas fixas e parâmetros tipados.
- `authorizationService.loadAuthorization/can/allowedPlants/assertPermission/assertRecord/authorizePage`: mantém bypass administrativo, exige visualização/edição no mesmo módulo e UHE e protege navegação direta. Reconsulta o banco por requisição operacional.
- `auth-session.canAccess/applyAccessVisibility`: usa a sessão para ocultar menus/ações, com Preditiva em qualquer módulo. Não substitui validações da API.
- `dashboardController.handleApiRequest`: autoriza operações e transmite UHEs permitidas aos repositórios; transferências validam origem/destino. Formulários de edição exigem EDITAR.
- Repositórios de planejamento, paradas, riscos e forecast: restringem consultas/catálogos por parâmetro interno `allowedPlantIds`; gravações revalidam a UHE na transação. O consolidado CTG do Forecast só é retornado quando todas as UHEs da composição são permitidas.
- `checkAuthorizationRead.js`: executa apenas consultas para validar SQL e o recorte vazio, sem modificar registros persistidos.
Os ramos da configuração individual usam os SVGs locais de aplicações, módulos, UHEs
e permissões via `replaceLocalIcons`. `settings-user-access.grantPermissions` resolve
as permissões dos perfis vinculados à concessão, filtrando por aplicação/módulo e
sem repetir permissões compartilhadas por mais de um perfil.

# Documentação das funções

## Back-end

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

### `escapeHtml(value)` — `public/js/app.js`

Codifica caracteres especiais antes de inserir dados da API em templates HTML, evitando que conteúdo dinâmico seja interpretado como marcação.

### `showToast(message)`

Exibe feedback temporário no canto inferior direito e reinicia o temporizador caso outra mensagem chegue antes do fechamento.

### `waitForLibraries()`

Aguarda por até oito segundos a disponibilidade de ECharts e Lucide, carregados via CDN.

### `renderMetadata(meta)`

Atualiza título da usina, status, localização, períodos de análise e horário da última atualização.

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

### `exportDashboard()`

Serializa o estado atual em um Blob e inicia o download do arquivo `dashboard-uhe-jupia.json`.

### `bindInteractions(reload)`

Registra eventos de menu responsivo, navegação lateral, atualização, exportação, filtro e redimensionamento dos gráficos.

### `loadDashboard()`

Consulta a API e chama, em sequência, todas as funções de renderização de componentes.

### `init()`

Ponto de entrada: valida bibliotecas, carrega os dados, inicializa gráficos e ativa as interações.

## Painel executivo

As funções de `public/js/executive.js` seguem a mesma separação por componente. `renderKpis` cria os seis cards e minigráficos; `renderMap` monta o SVG navegável; `renderRanking`, `renderHighlights`, `renderSummary` e `renderFleet` cuidam das listas e tabelas. `renderAvailabilityChart`, `renderOutageChart` e `renderCapacity` configuram os gráficos ECharts. `renderDashboard` coordena a renderização e `init` é o ponto de entrada da nova tela.

No back-end, `getSelectedDashboard(slug)` cria o payload de detalhe de acordo com a usina selecionada no painel principal.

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

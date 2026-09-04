# Dashboard Executivo — UHE Jupiá

Projeto responsivo com duas visões operacionais: um painel executivo multiusinas e o detalhamento da UHE selecionada. O front-end utiliza HTML, CSS, JavaScript e Apache ECharts; o back-end HTTP é feito em Node.js. Todos os números são fictícios e ficam centralizados em `backend/data`.

## Executar

Requisito: Node.js 18 ou superior e acesso ao SQL Server configurado no `.env`.

Na primeira execução, instale as dependências:

```powershell
npm install
```

```powershell
npm start
```

Abra [http://localhost:3000](http://localhost:3000) para acessar o painel executivo. ECharts, Leaflet e os ícones Lucide são servidos localmente.

- `/` ou `/index.html`: visão executiva consolidada.
- `/uhe.html?plant=jupia`: visão detalhada da usina selecionada.

Para desenvolvimento com reinício automático:

```powershell
npm run dev
```

Para verificar a sintaxe dos arquivos do back-end:

```powershell
npm run check
```

## Estrutura

```text
Dashboard/
├── backend/
│   ├── controllers/dashboardController.js  # rotas e respostas da API
│   ├── config/database.js                   # pool e configuração SQL Server
│   ├── repositories/uheRepository.js        # consultas à ENG_UHES
│   ├── repositories/settingsRepository.js   # configuração e gravação de UHEs
│   ├── scripts/inspectUhesSchema.js          # diagnóstico do esquema
│   └── data/
│       ├── uhe.js                    # detalhe operacional fictício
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
│   ├── css/executive.css                    # componentes da visão executiva
│   ├── css/themes.css                       # paleta institucional e tema claro
│   ├── js/api.js                            # cliente HTTP
│   ├── js/app.js                            # renderização e interações
│   ├── js/charts.js                         # configurações ECharts
│   ├── js/index.js                          # painel consolidado e seus gráficos
│   ├── js/settings.js                       # listagem e formulário de UHEs
│   ├── js/icons.js                          # carregador dos SVGs locais
│   ├── js/theme.js                          # alternância e persistência do tema
│   ├── index.html                           # visão principal multiusinas
│   ├── settings.html                        # configurações do sistema
│   └── uhe.html                             # detalhe da usina selecionada
├── package.json
└── server.js
```

## Personalização dos dados

O card "Mapa das Usinas" consulta `GET /api/uhes`, alimentado por `dbo.ENG_UHES WHERE ATIVO = 1`. O endpoint `GET /api/executive` consulta a capacidade instalada na `ENG_UHES`, os indicadores anuais na `vPERF_KPI_PARAMETROS_ANUAL`, o histórico de paradas forçadas nas tabelas `PERF_FORCED_OUTAGES` e `PERF_METAS_CTG` e os valores da tabela "Desempenho por Usina". Os demais indicadores ainda usam dados fictícios em `backend/data`. A tela de detalhe consulta `GET /api/dashboard?plant=<slug>`.

## Recursos implementados

- Layout escuro fiel à composição da referência, com sidebar recolhível em telas pequenas.
- Tema claro baseado na paleta institucional, com preferência persistida e gráficos sincronizados.
- Indicadores técnicos e operacionais alimentados pela API.
- Gráfico temporal, gráfico de rosca e barras horizontais em ECharts.
- Tabela com unidades geradoras e totalizadores.
- Histórico visual de modernizações.
- Exportação dos dados atuais para JSON.
- Atualização manual, navegação por âncoras, feedback por toast e modo de impressão.
- Navegação do mapa, ranking e tabela para o detalhe da usina selecionada.
- Mapa OpenStreetMap com marcadores baseados em `LATITUDE` e `LONGITUDE`.
- Filtro de complexos gerado dinamicamente pelos valores distintos de `POLO_NOME`.
- Filtro de complexos aplicado aos cards, resumo, mapa, gráficos e tabela de desempenho, mantendo o consolidado CTG como referência visual.
- Legenda e marcadores coloridos dinamicamente de acordo com o campo `PREFIXO`.

## Observação sobre conectividade

Na primeira abertura, o navegador precisa de internet para carregar as fontes e os tiles públicos do OpenStreetMap. A imagem principal, ECharts, Leaflet, os ícones Lucide e todo o código da aplicação são locais.

# Dashboard Executivo — UHE Jupiá

Projeto responsivo com duas visões operacionais: um painel executivo multiusinas e o detalhamento da UHE selecionada. O front-end utiliza HTML, CSS, JavaScript e Apache ECharts; o back-end HTTP é feito em Node.js. Todos os números são fictícios e ficam centralizados em `backend/data`.

## Executar

Requisito: Node.js 18 ou superior.

```powershell
npm start
```

Abra [http://localhost:3000](http://localhost:3000) para acessar o painel executivo. O projeto não exige instalação de pacotes: o servidor usa apenas módulos nativos do Node.js. ECharts, Lucide e as fontes são carregados por CDN no navegador.

- `/` ou `/dashboard.html`: visão executiva consolidada.
- `/index.html?plant=jupia`: visão detalhada da usina selecionada.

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
│   └── data/
│       ├── dashboard.js                    # detalhe operacional fictício
│       └── executive.js                    # consolidação e cadastro de usinas
├── docs/
│   ├── API.md                               # contratos HTTP
│   └── FUNCOES.md                           # documentação das funções
├── public/
│   ├── assets/uhe-jupia.png                 # imagem local da usina
│   ├── css/styles.css                       # tema e layout responsivo
│   ├── css/executive.css                    # componentes da visão executiva
│   ├── js/api.js                            # cliente HTTP
│   ├── js/app.js                            # renderização e interações
│   ├── js/charts.js                         # configurações ECharts
│   ├── js/executive.js                      # painel consolidado e seus gráficos
│   ├── dashboard.html                       # visão principal multiusinas
│   └── index.html                           # detalhe da usina selecionada
├── package.json
└── server.js
```

## Personalização dos dados

Edite `backend/data/executive.js` para o painel consolidado e `backend/data/dashboard.js` para o detalhe. A tela de detalhe consulta `GET /api/dashboard?plant=<slug>`; a interface executiva usa `GET /api/executive`.

## Recursos implementados

- Layout escuro fiel à composição da referência, com sidebar recolhível em telas pequenas.
- Indicadores técnicos e operacionais alimentados pela API.
- Gráfico temporal, gráfico de rosca e barras horizontais em ECharts.
- Tabela com unidades geradoras e totalizadores.
- Histórico visual de modernizações.
- Exportação dos dados atuais para JSON.
- Atualização manual, navegação por âncoras, feedback por toast e modo de impressão.
- Navegação do mapa, ranking e tabela para o detalhe da usina selecionada.

## Observação sobre conectividade

Na primeira abertura, o navegador precisa de internet para carregar ECharts, Lucide e as fontes externas. A imagem principal e todo o código da aplicação são locais.

# Implantação no servidor

## Migrações SQL Server e componentes auxiliares

`npm run db:migrate:prod:check` consulta o estado das migrações e mantém o diagnóstico do deploy. `npm run db:migrate -- 023.1 --dry-run` consulta só a migração selecionada. Para aplicar versões explicitamente em produção, informe `--confirm-prod` após confirmar o backup e a janela. O runner registra versão, arquivo, SHA-256 e data em `dbo.schema_migrations`. Uma versão registrada com o mesmo conteúdo é ignorada em nova execução. Um checksum divergente exige revisão.

Os dois arquivos históricos de número 023 mantêm seus nomes. O identificador `023.1` é a jornada parcial e `023.2` é a criação do catálogo de preparação do Lakehouse. A criação desse catálogo e a remoção de tabelas na versão 025 exigem seleção explícita no runner. A partir da versão 027, use pares `NNN_nome.up.sql` e `NNN_nome.down.sql`. O rollback usa `npm run db:migrate -- NNN --rollback` com a confirmação apropriada ao ambiente.

O instalador Windows está em `scripts/ops/install-service.ps1`. O pacote inclui o coletor e seu painel em `services/pi-ug-realtime`. Em instalações com coleta ativa, siga a transferência descrita em [Situação UGs](SITUACAO_UGS.md).

O pacote web do Lakehouse continua versionado porque a CI copia `public/lakehouse` diretamente para a distribuição. Para atualizá-lo, execute `npm run build:ctg --prefix lakehouse/frontend` com as dependências do frontend instaladas. O build substitui o conteúdo gerado após a compilação. A instalação nativa gera o SQL de seed a partir de `lakehouse/shared/pi_points_seed.json`. Para gerar o arquivo isoladamente, execute `node lakehouse/scripts/generate-pi-catalog-seed.mjs`.

Os Parquets ONS continuam no pacote. A CI verifica `REFERENCIAS_FID.parquet` e a inicialização usa os arquivos locais via `ONS_DATA_DIR`. Retirar os Parquets do Git exige provisionar uma cópia inicial nesse diretório em todos os ambientes.

## Distribuição

Copie todo o conteúdo de `dist` para uma pasta própria no servidor, incluindo
`node_modules` e `.env.example`. O pacote contém o backend, frontend, bibliotecas
locais, dependências Node.js e migrações SQL. O banco de dados é externo e não
está incluído. Não hospede somente a pasta `public`: a aplicação exige o servidor Node.js.

## Requisitos

- Node.js 24 LTS com npm (versão usada na validação do pacote: 24.21.0).
- Acesso do servidor ao SQL Server configurado e a `login.microsoftonline.com`.
- HTTPS no endereço público, por proxy reverso ou infraestrutura equivalente.
- O banco existente da aplicação, com tabelas e views documentadas em `API.md`.
  As migrações incluídas são incrementais e não criam o banco completo.

## Configurar e iniciar

1. Preserve o `.env` existente no servidor. Na primeira implantação, crie-o a partir de `.env.example`:
   - Windows PowerShell: `Copy-Item .env.example .env`
   - Linux: `cp .env.example .env`
2. Preencha `SQL_SERVER`, `SQL_DATABASE`, `SQL_USER` e `SQL_PASSWORD`.
   Ajuste `SQL_ENCRYPT` e `SQL_TRUST_SERVER_CERTIFICATE` ao certificado do SQL Server.
3. Configure `ENG_AZURE_TENANT_ID`, `ENG_AZURE_CLIENT_ID` e
   `AZURE_REDIRECT_URI=https://seu-dominio/blank.html`. Registre exatamente essa
   URI como retorno SPA no Microsoft Entra ID; veja `docs/AUTENTICACAO_SSO.md`.
4. Gere um segredo com o comando abaixo e use o resultado em `ENG_SESSION_SECRET`:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
   ```

5. Use `NODE_ENV=production`, `DEV_AUTH_BYPASS=false` e
   `ENG_SESSION_COOKIE_SECURE=true`. Ajuste `ENG_PORT` e `HOST`;
   use `HOST=127.0.0.1` quando o proxy reverso estiver no mesmo servidor.
6. Execute `npm start` na pasta copiada. As dependências já estão incluídas.
   Se precisar reinstalá-las no destino, use `npm ci --omit=dev` (requer acesso
   ao registro npm). A aplicação não requer compilação.

Valide `http://127.0.0.1:3000/api/health` (ajuste a porta). Esse endpoint verifica
o processo HTTP; valide também o login e uma página com dados para confirmar
Entra ID, permissões e SQL Server. O usuário deve existir no banco, estar ativo,
não bloqueado e com SSO habilitado.

## Banco e operação contínua

Se ainda não aplicada no banco de destino, a migração de cenários simulados do Simulador FID está disponível em `npm run db:migrate:fid-scenarios` (cria `dbo.PERF_SIMULACAO_CENARIO` e `dbo.PERF_SIMULACAO_CENARIO_EVENTO`). Para diagnosticar o mapeamento de UHEs/UGs e parâmetros ONS em modo somente leitura, utilize `npm run db:inspect:ons`.

A sincronização automática dos Parquets públicos do ONS é controlada por `ONS_AUTO_UPDATE_HOURS` (padrão `24`; `0` desativa) e armazena os arquivos em `ONS_DATA_DIR` (padrão `./data/ons`). A escrita automática em `dbo.PERF_KPI_PARAMETROS` permanece desativada por padrão (`ONS_SYNC_WRITE_SQL=false`) para proteger o banco de produção.

Se ainda não aplicada no banco de destino, a migração de numeração de riscos
está disponível em `npm run db:migrate:risks`. A migração
`npm run db:migrate:access` trata o controle de acesso legado ESCOVAS; consulte
`docs/CONTROLE_ACESSO.md` e avalie sua aplicabilidade antes de executá-la.
Nenhuma migração é executada automaticamente pelo pacote.

Configure um serviço do sistema (Windows Service ou systemd, conforme o servidor)
para executar `node server.js`, com diretório de trabalho apontando para a pasta
copiada, inicialização automática e reinício em caso de falha. O `npm start`
manual permanece ativo somente enquanto seu processo estiver em execução.
No proxy HTTPS, encaminhe todas as rotas para a porta Node.js, incluindo `/api/`.
Restrinja o acesso ao `.env` à conta que executa o serviço.

O navegador precisa alcançar o Microsoft Entra ID para login. Fontes e tiles
do OpenStreetMap também usam internet; scripts, ícones e bibliotecas visuais
estão incluídos localmente.

## Gerar um novo pacote

Na cópia de desenvolvimento, execute `npm run dist`. A pasta `dist` deve estar
ausente; renomeie um pacote anterior antes de gerar outro. O `.env` de
desenvolvimento e arquivos de testes não são copiados.

## Cadastro de áreas e vínculos com UHEs

O cadastro em **Settings → Áreas** utiliza as tabelas existentes `dbo.ENG_AREAS`,
`dbo.ENG_UHES` e `dbo.ENG_AREA_UHE`. A relação usa as colunas inteiras obrigatórias
`AREA_COD` e `UP_COD`; esta funcionalidade não introduz uma migração de esquema.
A conta SQL da aplicação precisa consultar as três tabelas, inserir/atualizar
`ENG_AREAS` e inserir/remover relações em `ENG_AREA_UHE`.

A sincronização usa `OPENJSON`, exigindo SQL Server com compatibilidade >= 130.
Área e vínculos são gravados na mesma transação `SERIALIZABLE`. A tela e suas APIs
exigem ADMIN. Atualize backend e frontend juntos para disponibilizar o catálogo
de UHEs e a seleção múltipla nos formulários. Consulte [API.md](API.md#configuração-de-áreas-e-vínculos-com-uhes).

## Implantação dos cadastros RBAC

Antes de usar **Settings → Perfis**, criar as tabelas de acesso com a migração existente
se necessário (`npm run db:migrate:access`) e executar `npm run db:migrate:access-audit`.
Essa migração requer permissão de ALTER TABLE e deve ser validada em homologação.
O serviço precisa ler os catálogos RBAC/funcionários e inserir/editar os quatro
cadastros estruturais, além de inserir/remover relações de perfil-permissão.
Requer SQL Server com OPENJSON (compatibilidade >= 130). A tela não altera concessões
de usuários nem os acessos legados. Consulte `CONTROLE_ACESSO.md` para o escopo da auditoria.

Para a configuração individual pelo botão **Perfil** da lista de funcionários,
executar também `npm run db:migrate:access-modules`. Essa migração adiciona o módulo
ao escopo, preserva concessões globais anteriores e permite várias concessões para
uma mesma aplicação/UHE em módulos diferentes. Atualizar consumidores RBAC para
considerar esse escopo, conforme `CONTROLE_ACESSO.md`. O cadastro individual escreve
nas concessões e nos vínculos de perfis; precisa das permissões correspondentes no banco.
## Ativação da autorização operacional

As consultas RBAC de usuários não administradores requerem as tabelas de acesso,
auditoria e o escopo de módulo (`npm run db:migrate:access-modules`). ADMIN permanece
com bypass. As aplicações devem usar os códigos PLANEJAMENTO, FORCED_OUTAGES, KPIS,
ROTEWEB, PREDITIVA e CONTROLE_RISCOS e permissões VISUALIZAR/EDITAR; as telas locais
usam GERAL. Usuários sem perfil continuam no index, sem menus operacionais.
Não há criação automática de perfis ou concessões. Alterações exigem reiniciar o
serviço para carregar o backend e atualizar os arquivos públicos. O usuário do SQL
precisa ler as tabelas RBAC e de origem dos registros para autorização.

## Segurança HTTP e desempenho

Use HTTPS no endereço configurado em AZURE_REDIRECT_URI e ENG_SESSION_COOKIE_SECURE=true
em produção. O .env existente não é alterado pela atualização. Os padrões novos de
conexão são SQL_ENCRYPT=true e SQL_TRUST_SERVER_CERTIFICATE=false; o SQL Server precisa
apresentar certificado válido e confiável. Configurações explícitas antigas prevalecem:
revise o .env de produção antes da implantação. Nunca habilite DEV_AUTH_BYPASS em um
servidor acessível por usuários. O usuário do serviço deve ter permissão de escrita em `ONS_DATA_DIR`.

Todas as mutações verificam Origin contra a origem de AZURE_REDIRECT_URI e recusam
Sec-Fetch-Site: cross-site. POST/PUT/PATCH de dados exigem application/json; clientes
sem navegador podem omitir Origin, mas devem usar sessão e a mídia correta. As regras
de ADMIN, RBAC e UHE continuam aplicadas. Host/URL inválidos retornam 400. O servidor
limita cabeçalhos a 15 s e recebimento da requisição a 60 s. O proxy pode impor limites
mais restritos, compressão gzip/Brotli e limites de requisições por cliente.

O portal revalida sessão e permissões antes de consultar os caches de leitura. O
painel executivo, o Forecast e os catálogos reaproveitam leituras simultâneas.
Catálogos e Forecast incluem o escopo de UHEs na chave. O Forecast também inclui o
ano e a revisão da base de entrada. Mutações de planejamento, KPIs e cadastros
invalidam os caches dependentes. Os caches pertencem a cada processo e mudanças
externas podem levar até o TTL da leitura para aparecer. ENG_READ_CACHE_TTL_MS
define a base de 15.000 ms, com máximo de 60.000 ms. O valor 0 desativa os caches de leitura.

O worker ONS prepara o snapshot antes da publicação. A troca do arquivo ocorre
depois da etapa de sincronização SQL quando ela está habilitada. Para voltar ao
processamento no próprio Node HTTP, defina ENG_ONS_WORKER=false e reinicie o portal.
Para desativar a reutilização temporária da inspeção SAGER, defina
ENG_SAGER_INSPECTION_CACHE=false e reinicie. O navegador reenviará o arquivo na
confirmação. O reinício do portal aplica essas opções.

Para coletar a linha de base em homologação, habilite ENG_PERF_METRICS=true no portal.
O log engineering_performance registra p50, p95 e p99 por operação, etapas de
sessão e permissões, espera por conexão, consultas SQL, bytes de respostas com
Content-Length, contadores de cache e atraso do event loop. ENG_PERF_INTERVAL_MS
controla a janela de agregação, com padrão de 60 segundos. O log usa nomes de
rotas agrupados e exclui identificadores, parâmetros e textos de consultas.
No Lakehouse, acompanhe lakehouse_sse_slow_disconnects_total junto com conexões
e latência. Desative ENG_PERF_METRICS e reinicie o portal para encerrar a coleta.

Arquivos HTML usam no-store. Assets usam ETag, revalidação e HEAD, evitando transferir
novamente arquivos sem alteração. Os cabeçalhos nosniff, Referrer-Policy, SAMEORIGIN
e uma CSP parcial restringem objetos, base, formulários e enquadramento, preservando
a ponte de retorno MSAL. Essa CSP não substitui escapar dados ao renderizar HTML.

A importação Excel aceita até 5 MiB comprimidos, 16 MiB efetivamente descomprimidos,
256 entradas ZIP, 16 abas, 10000 linhas no total, 64 colunas, 100000 células e 500000
elementos XML. ZIPs multipartes, criptografados e ZIP64 não são suportados. O zlib
limita a saída real, inclusive se o arquivo mentir sobre o tamanho. O XML é validado
antes da construção do workbook, rejeitando DTD, índices esparsos e intervalos excessivos. Arquivos com nomes definidos (definedName)
são recusados; use a planilha exportada pelo simulador como modelo. Mesclagens e
validações não são necessárias para ler os valores e são ignoradas na importação.
A exportação aceita até 5000 eventos. Há uma operação Excel por processo; outra
operação simultânea recebe 429 e pode ser repetida após a conclusão da atual.

## Validação de consultas em homologação

As alterações preservam os períodos e critérios dos indicadores. O filtro de KPI por
ano/mês evita construir uma data para cada linha, e o agregado de SAGER do desempenho
é restringido às UGs das UHEs selecionadas antes de agrupar. A escolha efetiva dos
índices e o ganho de CPU/leituras dependem dos planos e da distribuição dos dados.

Antes de criar índices, obtenha os planos reais e STATISTICS IO/TIME em homologação
para os filtros mais usados. Avalie os índices já existentes de ENG_ATIVOS_UHE
(UHE_ID, ATIVO_UHE_ID), PERF_KPI_PARAMETROS (UHE_ID, ANO, MES), PERF_ONS_SAGER
(UG_ID, INICIO) e PERF_DESLIG_FORCADO (ATIVO_UHE_ID, DATA_INICIO). Valide colunas,
seletividade, custo de escrita e redundância antes de qualquer DDL. Nenhuma migração
ou índice é criado automaticamente por esta atualização. Compare resultados dos
indicadores, latência p50/p95 e leituras lógicas antes/depois com o mesmo volume
e a mesma concorrência. Os testes locais usam dados fictícios; não comprovam ganho
quantitativo em produção, nem validam o certificado SQL ou o fluxo real Entra ID.

Referências: [HTTP Node.js](https://nodejs.org/docs/latest-v24.x/api/http.html),
[node-mssql](https://tediousjs.github.io/node-mssql/),
[JSZip](https://stuk.github.io/jszip/documentation/limitations.html).

## API de leitura do Lakehouse

O menu **Lakehouse → API de leitura** abre `/lakehouse-api.html`. O acesso exige a permissão **Lakehouse & Dados** e o escopo de usinas é aplicado pelo servidor. A correspondência com o catálogo Lakehouse usa o prefixo da UHE ativa em `ENG_UHES`. Prefixos ausentes ou ambíguos ficam fora do escopo.

Publique a aplicação por HTTPS. No servidor local, o proxy reverso encaminha para o Node.js pelo loopback. Se usar IIS, mantenha `ENG_TRUST_IIS_PROXY=true` e faça o proxy sobrescrever `X-Eng-Client-IP` conforme `web.config`, para o limite por IP considerar o cliente. A API usa a integração existente entre a aplicação e o serviço Lakehouse, configurada por `LAKEHOUSE_API_URL` e pelo mesmo `LAKEHOUSE_PROXY_SECRET` nos dois serviços.

Os limites iniciais são 30 consultas por usuário/minuto, 90 tentativas por IP/minuto, 120 consultas e 300 tentativas totais por minuto e duas requisições simultâneas por instância. As consultas usam o PostgreSQL local em transações de leitura, com limite de dois segundos por instrução e até 100 linhas por página. A amostragem local de 10 pares concorrentes teve mediana de 10 ms e máximo de 117 ms por par, em baixa carga. As cotas e chaves ficam em memória por instância e as chaves são invalidadas no reinício. Em uma implantação com múltiplas instâncias, seria necessário compartilhar esse estado para preservar as cotas globais.

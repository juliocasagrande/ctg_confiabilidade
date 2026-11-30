# Plano de Migração para Produção — Dashboard de Confiabilidade CTG Brasil

> **Versão do pacote:** `1.0.0` (Release Novembro/2026 — Consolidação 24/11 a 29/11/2026)  
> **Ambiente alvo:** SQL Server `JUPFPMDMHM` / Banco `Engenharia` (SQL Server 2016 SP1 Standard — compatibilidade `130`)  
> **Modelo de implantação principal:** Pacote tradicional (`npm run dist` + Serviço Node.js 24 LTS atrás de proxy HTTPS), mantendo suporte pronto para Docker (`Dockerfile` + `docker-compose.yml`).  
> **Estratégia `PERF_ONS_PARAMETROS`:** Substituição integral dos valores oficiais ONS de **2020–2026** (5.576 registros validados dos Parquets oficiais), **preservando os 4.086 registros históricos de 2014–2019**.

---

## 1. Diagnóstico Comparativo Atual (`Engenharia` vs `Engenharia_Teste`)

Levantamento somente leitura executado em `JUPFPMDMHM` antes da virada:

| Item / Objeto | Produção (`Engenharia`) | Homologação (`Engenharia_Teste`) | Ação na Virada |
| --- | --- | --- | --- |
| Baseline RBAC & Riscos (`001`–`005`) | Aplicado | Aplicado | Validado automaticamente (pré-requisito) |
| Migration `006` (`PERF_SIMULACAO_CENARIO*`) | **Pendente** (`0/2` tabelas) | Aplicado (`2/2`) | Criar 2 tabelas + 2 índices (idempotente) |
| Migration `007` (5 Views ONS/KPI ponderadas) | **Pendente** (fórmula antiga + hardcode `[Engenharia]`) | Aplicado (`5/5` views) | Atualizar 5 views via `CREATE OR ALTER VIEW` |
| Migration `008` (`PLAN_MPP_*`) | **Pendente** (`0/3` tabelas) | Aplicado (`3/3`) | Criar 3 tabelas de parâmetros/rastreio MPP |
| Migration `009` (Módulo RBAC **Simulador FID**: `VISUALIZAR`, `SALVAR_CENARIO`, `GRAVAR_PRODUCAO`) | **Pendente** (`0/2` perm., `0/2` perfis) | Aplicado (`2/2`, `2/2`) | Cadastrar permissões e perfis `SIMULADOR` / `PUBLICADOR_FID` |
| Migration `010` (14 índices não-redundantes) | **Pendente** (`0/14` índices) | Aplicado e validado (`14/14`) | Criar 14 índices nonclustered (deduplicados contra `sys.indexes`) |
| `PERF_ONS_PARAMETROS` (`< 2020`) | **4.086 linhas** (`2014-10` a `2019-12`) | `0` linhas | **Preservar integralmente** |
| `PERF_ONS_PARAMETROS` (`>= 2020`) | **5.576 linhas** (`77` divergentes dos Parquets ONS) | `5.576` linhas oficiais | **Substituir pelos valores oficiais ONS (`2020-01` a `2026-10`)** |
| `PERF_ONS_TAXAS` | `1.641` linhas (`1` divergente) | `1.641` linhas oficiais | Upsert oficial ONS (`TAXA_TEIF_TEIP.parquet`) |
| `PERF_PROJECOES_TAXAS` (`>= 2023`) | `600` linhas divergentes da Portaria MME 709/2022 | Alinhado MME 709/2022 | Alinhar `TEIF`, `IP` e `ID_REF` oficiais MME |
| `PERF_KPI_PARAMETROS` | `1.383` linhas divergentes (`924` ONS, `447` PROJ, `12` SAGER) | Recalculado e alinhado | Upsert 60m ponderado, YTD ponderado e alinhamento `ID_REF`/`IDv`/`FID` |

> **Conciliação ONS verificada (`mes_base = 2026-10`):** 12 UHEs CTG, 68 UGs, **0 registros inválidos** na auditoria de fechamento (13 ressalvas auditadas Ilha Solteira mai/2021), **22/24 taxas exatas** (apenas Jurumirim 2026-10 com microdiferença de 0,0035 p.p. em TEIFA e 0,0002 p.p. em TEIP) e universo SIN 2028 completo (164 usinas / 5 faixas).

---

## 2. Pré-requisitos e Janela de Manutenção

- **Janela recomendada:** 30 a 45 minutos (tempo efetivo estimado de execução: 5 a 10 minutos; restante reservado para backup, validações e smoke tests).
- **Runtime no servidor:** Node.js **24 LTS** (validado em Node 24.x; mínimo `>= 18`).
- **Permissões da conta SQL durante a migração:**
  - `CREATE TABLE`, `ALTER VIEW` / `CREATE VIEW`, `CREATE INDEX` no schema `dbo` de `Engenharia`.
  - `SELECT`, `INSERT`, `UPDATE`, `DELETE` nas tabelas `PERF_ONS_PARAMETROS`, `PERF_ONS_TAXAS`, `PERF_PROJECOES_TAXAS`, `PERF_KPI_PARAMETROS`, `ENG_ACESSO_*`.
  - Em operação contínua, a conta da aplicação precisa apenas das permissões DML/leitura já existentes + DML nas 5 tabelas novas (`PERF_SIMULACAO_CENARIO*`, `PLAN_MPP_*`).
- **Conectividade de rede:**
  - Servidor → SQL Server `JUPFPMDMHM`.
  - Navegadores e servidor → `https://login.microsoftonline.com` (SSO Microsoft Entra ID / JWKS).
  - Servidor → `https://ons-aws-prod-opendata.s3.amazonaws.com` (opcional no dia da virada porque os Parquets validados até `2026-10` já acompanham `dist/data/ons`; necessário para atualização periódica automática).
- **Microsoft Entra ID:** confirmar que a URI de retorno SPA em produção (`https://<seu-dominio>/blank.html`) está registrada exatamente igual ao valor de `AZURE_REDIRECT_URI` no `.env`.
- **SQL Server Standard Edition:** a Migration `010` **não** usa `WITH (ONLINE = ON)` (exclusivo de Enterprise), portanto a criação dos 14 índices deve ser executada na janela de manutenção com o serviço da aplicação parado para evitar bloqueios de leitura/escrita.

---

## 3. Execução Automatizada em 1 Comando (CI/CD + Banco + Pacote + Dual-Push)

O repositório está configurado permanentemente com **dual-push simultâneo** em `origin` (validado pelo hook `.githooks/pre-push` e replicável com `node scripts/setup-git-remotes.js`):

1. **Gitea interno:** `http://jupfpeamon:3000/masilva/Reliability_Dashboard`
2. **GitHub:** `https://github.com/juliocasagrande/reliability_dashboard`

A partir de qualquer commit futuro, um `git push` padrão envia automaticamente para os dois endereços e aciona os pipelines `.github/workflows/ci.yml` e `.github/workflows/docker-verify.yml` (compatíveis com GitHub Actions e Gitea Actions).

### Comando Único de Virada (após parar o serviço de produção e garantir o BACKUP FULL)

```powershell
# 1. Opcional — simulação completa sem alterar banco nem Git:
node scripts/deploy-production.js --dry-run

# 2. Execução única oficial (CI local + Migrações 006-010 + ONS 2020-2026 + dist + commit & push nos 2 repositórios):
node scripts/deploy-production.js --confirm-prod
```

> **Opções úteis no mesmo comando:**
> - Incluir backup automático antes de migrar: `--backup-sql=D:\SQLBackups\Engenharia_PreMigracao.bak`
> - Baixar Parquets ONS mais recentes antes de sincronizar: `--download-ons`
> - Já copiar `dist/` para a pasta do servidor preservando o `.env` de produção: `--deploy-dir=C:\Apps\reliability_dashboard`
> - Criar e publicar tag de versão nos 2 repositórios: `--tag=v1.0.0-20261130`
> - Atalho Windows equivalente: `.\deploy-prod.cmd --confirm-prod`

---

## 4. Procedimento Detalhado Passo a Passo da Virada

### Fase 0 — Congelamento e Backup Obrigatório (Infra / DBA)

1. **Parar o serviço atual** da aplicação em produção (Windows Service / NSSM / PM2 / systemd) para garantir consistência durante a criação de índices e atualização de dados ONS.
2. **Fazer backup da pasta atual da aplicação** no servidor (incluindo o `.env` vigente):
   ```powershell
   $stamp = Get-Date -Format "yyyyMMdd-HHmm"
   Copy-Item -Recurse -Force "C:\Apps\reliability_dashboard" "C:\Apps\reliability_dashboard_bkp_$stamp"
   ```
3. **Executar BACKUP FULL do banco `Engenharia` no SQL Server (`JUPFPMDMHM`)** antes de qualquer DDL/DML:
   ```sql
   BACKUP DATABASE [Engenharia]
   TO DISK = N'D:\SQLBackups\Engenharia_PreMigracao_20261129.bak'
   WITH COMPRESSION, CHECKSUM, COPY_ONLY, STATS = 10,
        NAME = N'Engenharia - Backup Pre-Migracao Reliability Dashboard Nov/2026';
   GO
   RESTORE VERIFYONLY FROM DISK = N'D:\SQLBackups\Engenharia_PreMigracao_20261129.bak' WITH CHECKSUM;
   GO
   ```
   *(Ajuste o caminho `D:\SQLBackups\...` para o diretório padrão de backups do servidor SQL.)*

---

### Fase 1 — Implantação do Pacote `dist` e Revisão do `.env`

1. Copie **todo o conteúdo** da pasta `dist/` gerada no ambiente de preparação para o diretório de produção no servidor (ex.: `C:\Apps\reliability_dashboard`).
   - O pacote já inclui: `server.js`, `backend/` (incluindo `migrations/` e `scripts/`), `public/` (incluindo PWA, ícones e bibliotecas locais), `data/ons/` (Parquets oficiais ONS + seed MME `REFERENCIAS_FID.parquet` + `ons_snapshot.json`), `docs/`, `scripts/`, `node_modules/`, `.env.example`, `.env.production.example`, `Dockerfile` e `docker-compose.yml`.
   - Não copia `.env` de desenvolvimento, testes nem pastas temporárias de revisão.
2. **Preservar ou criar o `.env` de produção** usando `.env.production.example` como referência e revisando obrigatoriamente:
   - `SQL_SERVER=JUPFPMDMHM`
   - `SQL_DATABASE=Engenharia`
   - `SQL_USER` e `SQL_PASSWORD` (credenciais de produção)
   - `SQL_ENCRYPT` e `SQL_TRUST_SERVER_CERTIFICATE`: **atenção!** O código novo adota padrão seguro `SQL_ENCRYPT=true` e `SQL_TRUST_SERVER_CERTIFICATE=false`. Se o SQL Server `JUPFPMDMHM` ainda não possuir certificado assinado por CA confiável, defina explicitamente `SQL_ENCRYPT` / `SQL_TRUST_SERVER_CERTIFICATE` conforme a configuração já validada em produção.
   - `NODE_ENV=production`
   - `ENG_PORT=3000` (ou a porta já encaminhada pelo proxy reverso) e `HOST=127.0.0.1` (quando atrás de proxy local)
   - `ENG_AZURE_TENANT_ID`, `ENG_AZURE_CLIENT_ID`, `AZURE_REDIRECT_URI=https://<dominio-producao>/blank.html`
   - `ENG_SESSION_SECRET`: mínimo 32 bytes e alta entropia (gere um novo segredo caso necessário: `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`)
   - `ENG_SESSION_COOKIE_NAME=Engenharia_Session`
   - `ENG_SESSION_COOKIE_SECURE=true` (obrigatório em produção com HTTPS; ativa também cabeçalho `Strict-Transport-Security`)
   - **Nunca** definir `DEV_AUTH_BYPASS=true`
   - `ENG_READ_CACHE_TTL_MS=15000`
   - `ONS_AUTO_UPDATE_HOURS=24`, `ONS_YEAR_START=2020`, `ONS_SYNC_WRITE_SQL=false` (ou `true` se desejar sincronização SQL automática diária pelo agendador; a migração via CLI funciona independentemente desta flag).
3. **Permissões de sistema de arquivos:**
   - Restringir leitura do arquivo `.env` somente à conta que executa o serviço Node.js.
   - Garantir permissão de escrita em `data/ons/` para a conta do serviço (necessária para o agendador de Parquets ONS e atualização de `ons_snapshot.json`).

---

### Fase 2 — Diagnóstico Pré-Migração no Banco `Engenharia` (Somente Leitura)

Dentro da pasta de produção já com o `.env` apontando para `SQL_DATABASE=Engenharia`, execute o diagnóstico somente leitura:

```powershell
cd C:\Apps\reliability_dashboard
node backend/scripts/runProductionMigration.js --dry-run
```

**Resultado esperado:**
- Confirma `JUPFPMDMHM / Engenharia`, `Compat: 130`, baseline `001`–`005` presente.
- Lista `006`, `007`, `008`, `009` e `010` como `PENDENTE`.
- Confirma `PERF_ONS_PARAMETROS`: `4086 linhas <2020 + 5576 linhas >=2020`.
- Valida os Parquets locais (`mes_base=2026-10`, `22/24 OK`, `5576` horas válidas, `0` inválidas).
- Finaliza sem realizar nenhuma alteração no banco.

---

### Fase 3 — Execução da Migração Completa de Banco + Substituição ONS

> **Confirme que o BACKUP FULL da Fase 0 foi verificado (`RESTORE VERIFYONLY`) antes de executar este comando.**

Execute o orquestrador único de produção (a flag `--confirm-prod` é obrigatória como trava de segurança contra execução acidental em produção):

```powershell
node backend/scripts/runProductionMigration.js --confirm-prod --report=.\migration-prod-report.json
```

**O que este comando executa automaticamente em sequência:**

1. **Migration `006`** (`006_create_fid_simulator_scenarios.sql`): cria `dbo.PERF_SIMULACAO_CENARIO` e `dbo.PERF_SIMULACAO_CENARIO_EVENTO` com FKs, check constraints e índices.
2. **Migration `007`** (`007_fix_ons_views_and_calculations.sql`): atualiza as 5 views regulatórias (`vPERF_ONS_PARAMETROS_TOTAL_MES`, `vPERF_PARAMETROS_60_MESES`, `vPERF_KPI_PARAMETROS_ANUAL`, `vPERF_KPI_PARAMETROS_MENSAL`, `vPERF_KPI_CONSUMO_HORAS`) com ponderação por potência efetiva (ONS RO-AO.BR.04 Rev. 47) e sem referências fixas cross-database.
3. **Migration `008`** (`008_create_mpp_parameters.sql`): cria `dbo.PLAN_MPP_CONFIG_UHE`, `dbo.PLAN_MPP_CONFIG_UG` e `dbo.PLAN_MPP_AUTO_ORIGEM`.
4. **Migration `009`** (`009_add_planning_granular_permissions.sql`): cria o módulo **Simulador FID** em `PLANEJAMENTO` (visível em *Usuário e acessos*) com as permissões `VISUALIZAR`, `SALVAR_CENARIO` e `GRAVAR_PRODUCAO` e os perfis `SIMULADOR` e `PUBLICADOR_FID`, sem alterar concessões atuais.
5. **Migration `010`** (`010_performance_indexes_and_view_sargability.sql`): cria os 14 índices nonclustered não-redundantes nas tabelas de desligamentos forçados, SAGER, KPIs, planejamento, horímetros, riscos, ativos e RBAC.
6. **Sincronização ONS → SQL Server** (`runOnsSqlSync.js`, modo padrão `replaceParameters = false`): em **transação ACID única**, substitui todos os valores de `2020–2026` em `dbo.PERF_ONS_PARAMETROS` pelos 5.576 registros validados dos Parquets oficiais (**preservando os 4.086 registros de 2014–2019**), atualiza `dbo.PERF_ONS_TAXAS`, alinha `dbo.PERF_PROJECOES_TAXAS` (Portaria MME 709/2022) e recalcula/alinha `dbo.PERF_KPI_PARAMETROS` (ONS, SAGER e PROJ).
7. **Validação automática pós-migração:** verifica existência de todas as 5 tabelas, 5 views atualizadas, 2 permissões, 2 perfis, 14 índices, contagens de `PERF_ONS_PARAMETROS` (`4086 <2020 + 5576 >=2020`), executa `SELECT TOP 1` em cada uma das 5 views e grava o recibo `migration-prod-report.json`.

#### Opções adicionais (se necessário)

- Para baixar os Parquets mais recentes diretamente do S3 do ONS durante a migração:
  ```powershell
  node backend/scripts/runProductionMigration.js --confirm-prod --download-ons --report=.\migration-prod-report.json
  ```
- Caso o DBA prefira executar etapa por etapa individualmente:
  ```powershell
  node backend/scripts/runFidScenariosMigration.js
  node backend/scripts/runOnsViewsMigration.js
  node backend/scripts/runMppParametersMigration.js
  node backend/scripts/runPlanningPermissionsMigration.js
  node backend/scripts/runPerformanceIndexesMigration.js
  node backend/scripts/runOnsSqlSync.js
  ```

---

### Fase 4 — Inicialização do Serviço e Proxy Reverso

#### Opção A (Padrão) — Serviço Node.js (Windows Service / Linux systemd)

1. Inicie o serviço configurado para executar `node server.js` com diretório de trabalho `C:\Apps\reliability_dashboard`.
2. Valide os logs iniciais: deve registrar `Dashboard disponível em http://localhost:<ENG_PORT>` sem erros de `.env`, autenticação ou agendamento ONS.
3. No proxy reverso HTTPS (IIS ARR / Nginx / Apache):
   - Encaminhe todas as rotas para `http://127.0.0.1:<ENG_PORT>`, preservando cabeçalhos `Host`, `Origin`, `Cookie`, `Accept-Encoding` e `Sec-Fetch-Site`.
   - Não cacheie documentos `.html` nem `/api/*` no proxy (a aplicação já envia `Cache-Control: no-store` para HTML/API, `no-cache` para `/sw.js` e `ETag` + Brotli/Gzip para assets).
   - Garanta limite de corpo do proxy de pelo menos `8 MB` para suportar upload de fotos (5 MB) e importação XLSX (5 MiB).

#### Opção B (Alternativa Pronta) — Docker / Docker Compose

1. Na pasta de produção com `.env` configurado:
   ```sh
   docker compose build --no-cache
   docker compose up -d
   docker compose ps
   ```
2. Garanta que o volume `ons_data` montado em `/app/data/ons` permita escrita pelo UID `1000` (`node`). O container executa com `read_only: true`, `cap_drop: ALL`, `no-new-privileges: true` e healthcheck automático em `/api/health`.

---

### Fase 5 — Smoke Tests Pós-Virada (Checklist de Aceite)

Execute os testes abaixo antes de liberar o acesso geral:

- [ ] **Healthcheck:** `GET https://<dominio>/api/health` retorna `200 OK` com `{ "status": "ok", "timestamp": "..." }`.
- [ ] **Cabeçalhos de segurança:** verificar na aba Network do navegador presença de `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin` e `Content-Encoding: br` (ou `gzip`) em JS/CSS.
- [ ] **SSO Microsoft Entra ID:** realizar login completo com usuário real em `/login.html`, validar redirecionamento via `/blank.html`, carregamento do avatar/sessão em `/index.html` e testar **Logout** (confirmando revogação imediata da sessão).
- [ ] **Painel Executivo, UHE e UG:** abrir `/index.html`, `/uhe.html` e `/UG.html`, confirmar números de disponibilidade/ID/FID, gráficos, mapa e ausência de erros `4xx`/`5xx` no console.
- [ ] **Forecast & Projeção ID Ref 2028:** abrir `/forecast.html` e `/id-ref-projection.html`, confirmar valores ponderados ONS/MME 2026 e tabela das 5 faixas do SIN.
- [ ] **Planejamento & Agendador Automático de MPP:** abrir `/planning.html`, confirmar Gantt/tabela, abrir o modal de cálculo automático de MPP (pré-visualização).
- [ ] **Paradas Programadas & Simulador FID:** abrir `/availability.html` (incluindo análise regulatória e franquias GIM/GMT/GIS) e `/fid-simulator.html` (simular cenário, testar exportação/importação XLSX e salvamento de cenário de teste — excluir o cenário de teste após validar).
- [ ] **Paradas Forçadas & Controle de Riscos:** abrir `/forced-outages.html` e `/risks.html`, validar filtros e listagens.
- [ ] **Configurações (ADMIN):** abrir `/settings.html`, conferir abas de **Parâmetros MPP**, **Sincronização ONS** (verificar resumo SQL `2014-10` a `2026-10` em `PERF_ONS_PARAMETROS` com `9.662` linhas totais = `4.086` pré-2020 + `5.576` de 2020–2026), **Perfis RBAC** (verificar `SALVAR_CENARIO`, `GRAVAR_PRODUCAO`, `SIMULADOR`, `PUBLICADOR_FID`) e **Usuários**.
- [ ] **PWA:** verificar `/manifest.webmanifest` (`200 OK`) e registro ativo do Service Worker `/sw.js` em DevTools → Application.
- [ ] **Consulta de integridade RBAC (opcional):** `node scripts/checkAuthorizationRead.js` (somente leitura).

---

### Fase 6 — Governança Pós-Virada (Perfis RBAC)

As concessões atuais dos usuários **não são alteradas** pela migração. Após a virada, administradores podem atribuir em **Configurações → Funcionários → Usuário e acessos** os novos perfis da aplicação `PLANEJAMENTO`, concedidos no módulo **Simulador FID** (por UHE):

- **`SIMULADOR`**: concede `VISUALIZAR` + `SALVAR_CENARIO` (permite salvar cenários simulados no Simulador FID sem alterar o planejamento oficial).
- **`PUBLICADOR_FID`**: concede `VISUALIZAR` + `SALVAR_CENARIO` + `GRAVAR_PRODUCAO` (permite efetivar eventos simulados no planejamento oficial de produção).
- Usuários com `EDITAR` continuam com permissão de manutenção/MPP oficial e administradores (`ADMIN=1`) mantêm acesso total.

---

## 4. Plano de Rollback (Contingência)

### 4.1 Rollback Apenas da Aplicação (caso de problema no código/HTTP/SSO)

As migrações `006`, `008`, `009` e `010` são puramente aditivas e compatíveis com a versão anterior da aplicação.

1. Parar o serviço Node.js.
2. Restaurar a pasta `C:\Apps\reliability_dashboard_bkp_<timestamp>` sobre `C:\Apps\reliability_dashboard`.
3. Iniciar o serviço e validar `/api/health` e login.

### 4.2 Rollback Completo do Banco de Dados (incluindo Views `007` e dados ONS)

Caso seja necessário reverter também as views `007` ou os valores substituídos em `PERF_ONS_PARAMETROS` / `PERF_KPI_PARAMETROS`:

1. Parar o serviço da aplicação.
2. Restaurar o backup FULL da Fase 0 no SQL Server (`JUPFPMDMHM`):
   ```sql
   USE master;
   GO
   ALTER DATABASE [Engenharia] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
   GO
   RESTORE DATABASE [Engenharia]
   FROM DISK = N'D:\SQLBackups\Engenharia_PreMigracao_20261129.bak'
   WITH REPLACE, RECOVERY, STATS = 10;
   GO
   ALTER DATABASE [Engenharia] SET MULTI_USER;
   GO
   ```
3. Restaurar a pasta anterior da aplicação (4.1) e reiniciar o serviço.

### 4.3 Remoção Seletiva Apenas dos Índices da Migration `010` (se necessário)

Caso algum índice específico apresente impacto inesperado em carga de escrita (sem necessidade de restaurar o banco), basta removê-lo individualmente com `DROP INDEX <nome> ON dbo.<tabela>;` — nenhum código da aplicação depende nominalmente desses índices.

---

## 5. Operação Contínua e Rotina Pós-Produção

- **Atualização ONS:** com `ONS_AUTO_UPDATE_HOURS=24`, o servidor verifica a idade do Parquet local ao iniciar e atualiza periodicamente os arquivos em `data/ons/`. Com `ONS_SYNC_WRITE_SQL=false`, a gravação no SQL Server fica protegida até que um administrador dispare a sincronização controlada ou habilite `ONS_SYNC_WRITE_SQL=true`.
- **Cache em memória:** `/api/executive` utiliza cache curto (`ENG_READ_CACHE_TTL_MS=15000`, máx. `60000`) com invalidação imediata em mutações autenticadas.
- **Evidência da virada:** arquivar o arquivo `migration-prod-report.json` gerado na Fase 3 junto ao registro de mudança (GMUD).

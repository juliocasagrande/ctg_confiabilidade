# Pacote de Migração — Lakehouse dentro do `ctg_confiabilidade`

Este pacote ZIP contém **todos os arquivos de frontend, backend, banco de dados, pipelines e scripts** necessários para implantar a aplicação **Lakehouse (Supervisório Industrial ISA-95)** integrada ao repositório **`ctg_confiabilidade`** (`ctg_disponibilidade`), preservando integralmente a hierarquia de permissões (configurada no `ctg_disponibilidade`), a árvore ISA-95, a paleta de cores CTG Brasil (claro/escuro) e a navegação em sidebar com subpáginas no padrão do **Simulador FID**.

---

## Estrutura deste Pacote

```text
lakehouse-para-ctg-confiabilidade/
├── INSTRUCOES_INSTALACAO.md              # Este guia passo a passo
├── 01_arquivos_para_ctg_confiabilidade/  # Arquivos prontos para copiar no repositório ctg_confiabilidade
│   ├── server.js                         # Roteamento /lakehouse*.html, CSP e proxy /lakehouse-api/*
│   ├── backend/
│   │   ├── migrations/020_add_lakehouse_access_control.sql
│   │   ├── scripts/runLakehouseAccessMigration.js
│   │   └── services/
│   │       ├── authorizationService.js   # Proteção das 4 subpáginas por aplicação e módulo RBAC
│   │       └── lakehouseProxyService.js  # Proxy autenticado + assinatura HMAC-SHA256 + SSE sem buffer
│   ├── public/
│   │   ├── js/auth-session.js            # Visibilidade dos itens Lakehouse na sidebar por permissão RBAC
│   │   ├── lakehouse/                    # Bundle React/Vite JÁ COMPILADO (base=/lakehouse/, api=/lakehouse-api)
│   │   └── snippets/sidebar-lakehouse-group.html
│   └── scripts/
│       └── patch-ctg-sidebars.js         # Script idempotente que adiciona o menu expansível às 12 páginas HTML
└── 02_servico_lakehouse/                 # Código-fonte completo do serviço Lakehouse (back, front, DB, ingestão, Dagster)
    ├── .env.example
    ├── scripts/
    ├── backend/
    ├── frontend/
    ├── database/
    ├── ingestion/
    └── dagster_pipelines/
```

---

## Hierarquia de Permissões (Configurada em `ctg_disponibilidade`)

A migração `020_add_lakehouse_access_control.sql` cria a aplicação **`LAKEHOUSE`** no RBAC do SQL Server (`Configurações > Perfis` e `Configurações > Grupos`):

| Perfil em `ctg_disponibilidade` | Módulos / Permissões | Equivalente no Lakehouse | Acesso liberado |
| :--- | :--- | :--- | :--- |
| **`VISUALIZADOR`** | `GERAL / VISUALIZAR` | `VIEWER` | Supervisão em Tempo Real, Saúde PI & MDM, Análise Estática & Relatórios, exportações CSV/JSON |
| **`ADMINISTRADOR_CATALOGO`** | `GERAL / VISUALIZAR` + `GERAL / GERENCIAR_CATALOGO` | `ADMIN` | Tudo do Visualizador + criar, editar, calibrar, mover e excluir ativos na árvore ISA-95 e tags |
| **`SUPERADMIN_LAKEHOUSE`** | `GERAL/*` + `LAKEHOUSE_DADOS / VISUALIZAR` + `LAKEHOUSE_DADOS / ADMINISTRAR_LAKEHOUSE` | `SUPERADMIN` | Tudo do Administrador + subpágina **Lakehouse & Dados** (Medallion, FinOps, MLOps, Dagster, SQL Studio, Endpoints, XLSX) e controle do Simulador |
| **`ADMIN` Global** (`ENG_USUARIOS.ADMIN = 1`) | Automático | `SUPERADMIN` | Acesso total + ícone de Configurações (`/settings.html`) |

> Quando hospedado no `ctg_confiabilidade`, a gestão local de usuários do Lakehouse é bloqueada automaticamente (`403` na API e aba oculta na UI), centralizando todo o controle de acesso no `ctg_disponibilidade`.

---

## Subpáginas na Sidebar (Padrão Simulador FID)

O grupo expansível **Lakehouse** entra na seção **Engenharia** da sidebar:

- `/lakehouse.html` — **Supervisório Lakehouse** (Supervisão em Tempo Real + Árvore ISA-95)
- `/lakehouse-health.html` — **Saúde PI & MDM**
- `/lakehouse-analysis.html` — **Análise Estática**
- `/lakehouse-data.html` — **Lakehouse & Dados** *(protegida pelo módulo `LAKEHOUSE_DADOS`)*

---

## Passo a Passo de Implantação

### 1. Gerar segredo compartilhado entre as duas aplicações

Execute no PowerShell para gerar uma chave HMAC-SHA256 forte (64 caracteres hex):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Guarde o valor gerado (chamaremos abaixo de `<SEGREDO_HMAC>`).

---

### 2. Subir o serviço Lakehouse (`02_servico_lakehouse/`)

1. Extraia a pasta `02_servico_lakehouse/` no servidor Windows onde o Lakehouse será executado. Instale Node.js, Python e os binários do PostgreSQL nesse servidor.
2. Crie o `.env` a partir de `.env.example` dentro de `02_servico_lakehouse/` e configure:
   ```env
   STORAGE_BACKEND=local
   PIPELINE_ENGINE=native
   AUTH_MODE=CTG_PROXY
   LAKEHOUSE_PROXY_SECRET=<SEGREDO_HMAC>
   AUTH_SECRET=<outro-segredo-aleatorio-32-chars>
   ```
   *(Se quiser manter também login local temporariamente durante testes, use `AUTH_MODE=HYBRID`.)*
3. Na pasta `02_servico_lakehouse/`, prepare e inicie o PostgreSQL, a API e o worker de ingestão:
   ```powershell
   .\scripts\setup-native-windows.ps1
   .\scripts\start-native.ps1
   ```
4. Verifique se a API está saudável na porta `4000`:
   ```powershell
   Invoke-RestMethod http://127.0.0.1:4000/health
   ```

---

### 3. Integrar os arquivos no repositório `ctg_confiabilidade`

Supondo que o repositório local do `ctg_confiabilidade` esteja em `$CTG = "C:\caminho\para\ctg_confiabilidade"` e o pacote extraído em `$PKG = "C:\caminho\para\lakehouse-para-ctg-confiabilidade"`:

1. **Copie os arquivos prontos** (backend, `server.js`, `auth-session.js` e bundle `public/lakehouse/`):
   ```powershell
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\server.js" "$CTG\server.js" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\backend\migrations\020_add_lakehouse_access_control.sql" "$CTG\backend\migrations\" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\backend\scripts\runLakehouseAccessMigration.js" "$CTG\backend\scripts\" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\backend\services\authorizationService.js" "$CTG\backend\services\" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\backend\services\lakehouseProxyService.js" "$CTG\backend\services\" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\public\js\auth-session.js" "$CTG\public\js\" -Force
   Copy-Item "$PKG\01_arquivos_para_ctg_confiabilidade\public\lakehouse" "$CTG\public\" -Recurse -Force
   ```

2. **Adicione as variáveis no `.env` do `ctg_confiabilidade`**:
   ```env
   LAKEHOUSE_API_URL=http://127.0.0.1:4000
   LAKEHOUSE_PROXY_SECRET=<SEGREDO_HMAC>
   ```
   *(Se o serviço Lakehouse rodar em outro host/IP da rede interna, ajuste `LAKEHOUSE_API_URL`.)*

3. **Aplique o menu expansível Lakehouse na sidebar das telas existentes do `ctg_confiabilidade`**:
   ```powershell
   # Simulação (não altera arquivos)
   node "$PKG\01_arquivos_para_ctg_confiabilidade\scripts\patch-ctg-sidebars.js" "$CTG" --dry-run

   # Aplicação efetiva (idempotente — atualiza as 12 telas com sidebar)
   node "$PKG\01_arquivos_para_ctg_confiabilidade\scripts\patch-ctg-sidebars.js" "$CTG"
   ```

4. **Execute a migração RBAC no SQL Server** (dentro de `$CTG`):
   ```powershell
   Set-Location $CTG
   node backend/scripts/runLakehouseAccessMigration.js
   ```

5. **Reinicie o `ctg_confiabilidade`** (`npm start` ou serviço Windows):
   ```powershell
   npm run check
   npm start
   ```

---

### 4. Configurar Acessos no `ctg_disponibilidade`

1. Acesse `/settings.html` com uma conta **ADMIN**.
2. Em **Perfis**, confirme que a aplicação **Lakehouse & Supervisório Industrial (`LAKEHOUSE`)** exibe os módulos **Supervisão & Análise (`GERAL`)** e **Lakehouse & Engenharia de Dados (`LAKEHOUSE_DADOS`)**, além dos 3 perfis prontos (`VISUALIZADOR`, `ADMINISTRADOR_CATALOGO`, `SUPERADMIN_LAKEHOUSE`).
3. Em **Grupos** ou **Funcionários / Usuários e acessos**, conceda o perfil desejado por UHE ou grupo.

---

### 5. Checklist de Validação Pós-Implantação

- [ ] **Usuário sem acesso a `LAKEHOUSE`**: o grupo Lakehouse não aparece na sidebar e `/lakehouse.html` retorna `403`.
- [ ] **Perfil `VISUALIZADOR`**: acessa `/lakehouse.html`, `/lakehouse-health.html` e `/lakehouse-analysis.html` em modo leitura; `/lakehouse-data.html` retorna `403` e fica oculto na sidebar.
- [ ] **Perfil `ADMINISTRADOR_CATALOGO`**: pode criar/editar/mover/excluir nós da árvore ISA-95 e calibrar tags; `/lakehouse-data.html` permanece bloqueado (`403`).
- [ ] **Perfil `SUPERADMIN_LAKEHOUSE` ou `ADMIN` global**: acessa todas as 4 subpáginas incluindo `/lakehouse-data.html` e o botão Iniciar/Parar Simulador.
- [ ] **Tema Claro/Escuro**: alternar o tema na sidebar de qualquer página sincroniza automaticamente entre `ctg_confiabilidade` e Lakehouse.
- [ ] **SSE em Tempo Real**: selo `Tempo Real` aparece conectado no cabeçalho e rodapé da sidebar, atualizando valores e gráficos ao vivo.

---

### 6. Como Recompilar o Frontend no Futuro

Sempre que alterar o código React em `02_servico_lakehouse/frontend/`:

```powershell
Set-Location 02_servico_lakehouse\frontend
npm install
npm run build:ctg
```

O comando gera automaticamente o bundle pronto em `migration/ctg_confiabilidade/public/lakehouse/`, bastando copiá-lo para `ctg_confiabilidade/public/lakehouse/`.

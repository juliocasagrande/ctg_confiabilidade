# Guia de Migração — Lakehouse integrado ao `ctg_confiabilidade`

Este pacote contém todos os arquivos prontos para integrar a aplicação **Lakehouse (Supervisório Industrial ISA-95)** dentro do repositório **`ctg_confiabilidade`** (`ctg_disponibilidade`), preservando:

1. **Hierarquia de permissões (3 níveis)** configurada exclusivamente pelo RBAC do `ctg_disponibilidade` (`Configurações > Perfis` e `Configurações > Grupos`).
2. **Padrão visual CTG Brasil** (`themes-CTG.css` claro/escuro sincronizado via `ctg-dashboard-theme`), com a antiga `Navbar` superior transferida para a **sidebar lateral** e subpáginas expansíveis no mesmo padrão do **Simulador FID**.
3. **Árvore ISA-95, drag-and-drop, menu radial, gráficos e relatórios A4** integralmente preservados.

---

## 1. Mapeamento da Hierarquia de Permissões (RBAC)

A migração SQL `020_add_lakehouse_access_control.sql` registra a aplicação **`LAKEHOUSE`** no SQL Server do `ctg_confiabilidade`:

| Perfil em `ctg_disponibilidade` | Módulos & Permissões concedidas | Papel equivalente no Lakehouse | Telas / Ações liberadas |
| :--- | :--- | :--- | :--- |
| **`VISUALIZADOR`** *(Operador)* | `GERAL / VISUALIZAR` | `VIEWER` | Supervisão em Tempo Real, Saúde PI & MDM, Análise Estática & Relatórios, Exportação CSV/JSON |
| **`ADMINISTRADOR_CATALOGO`** *(Engenharia)* | `GERAL / VISUALIZAR` + `GERAL / GERENCIAR_CATALOGO` | `ADMIN` | Tudo do Visualizador + Criar/Editar/Mover/Excluir nós na árvore ISA-95 e calibrar tags |
| **`SUPERADMIN_LAKEHOUSE`** *(Arquiteto Lakehouse)* | `GERAL / VISUALIZAR` + `GERAL / GERENCIAR_CATALOGO` + `LAKEHOUSE_DADOS / VISUALIZAR` + `LAKEHOUSE_DADOS / ADMINISTRAR_LAKEHOUSE` | `SUPERADMIN` | Tudo do Administrador + subpágina **Lakehouse & Dados** (Medallion, FinOps, MLOps, Dagster, SQL Studio, Endpoints, Catálogo XLSX) e controle do Simulador |
| **`ADMIN` Global** (`ENG_USUARIOS.ADMIN = 1`) | Automático (todas) | `SUPERADMIN` | Acesso irrestrito + ícone de Configurações (`/settings.html`) |

> **Observação:** Quando hospedado no `ctg_confiabilidade`, a gestão local de usuários do Lakehouse é automaticamente desabilitada (`403` no backend e aba oculta no frontend) para manter `ctg_disponibilidade` como fonte única de verdade.

---

## 2. Subpáginas criadas (padrão Simulador FID)

No grupo expansível **Lakehouse** (seção **Engenharia** da sidebar):

- `/lakehouse.html` — **Supervisório Lakehouse** (Supervisão em Tempo Real + Árvore ISA-95)
- `/lakehouse-health.html` — **Saúde PI & MDM** (Diagnóstico de pontos Bad/Stale/Not Good)
- `/lakehouse-analysis.html` — **Análise Estática** (Histórico DuckDB/Parquet e relatórios A4)
- `/lakehouse-data.html` — **Lakehouse & Dados** (Medallion, FinOps, MLOps, Dagster, SQL Studio, Endpoints e Excel — protegido pelo módulo `LAKEHOUSE_DADOS`)

Todas as 4 URLs passam por `isProtectedPage()` + `authorizePage()` no `server.js` e alternam instantaneamente via `history.pushState` sem reconectar o SSE nem perder o nó selecionado na árvore.

---

## 3. Passo a Passo para Migração

### Passo 1 — Configurar variáveis de ambiente (`.env`)

Gere um segredo compartilhado forte (mín. 32 caracteres hex):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

No **`.env` do `ctg_confiabilidade`**:
```env
LAKEHOUSE_API_URL=http://127.0.0.1:4000
LAKEHOUSE_PROXY_SECRET=<mesmo-segredo-gerado-acima>
```

No **`.env` do `Lakehouse`** (serviço backend):
```env
AUTH_MODE=CTG_PROXY
LAKEHOUSE_PROXY_SECRET=<mesmo-segredo-gerado-acima>
```
*(Para permitir acesso local durante transição, use `AUTH_MODE=HYBRID`.)*

### Passo 2 — Copiar arquivos prontos para o repositório `ctg_confiabilidade`

Copie o conteúdo da pasta `migration/ctg_confiabilidade/` preservando a estrutura:

| Origem (`Lakehouse/migration/ctg_confiabilidade/...`) | Destino (`ctg_confiabilidade/...`) |
| :--- | :--- |
| `backend/migrations/020_add_lakehouse_access_control.sql` | `backend/migrations/020_add_lakehouse_access_control.sql` |
| `backend/scripts/runLakehouseAccessMigration.js` | `backend/scripts/runLakehouseAccessMigration.js` |
| `backend/services/lakehouseProxyService.js` | `backend/services/lakehouseProxyService.js` |
| `backend/services/authorizationService.js` | `backend/services/authorizationService.js` |
| `server.js` | `server.js` |
| `public/js/auth-session.js` | `public/js/auth-session.js` |
| `public/lakehouse/*` | `public/lakehouse/*` |

*(Opcional: para reconstruir `public/lakehouse/` após alterações futuras no Lakehouse, execute `npm run build:ctg` em `Lakehouse/frontend`.)*

### Passo 3 — Atualizar a sidebar nas páginas HTML existentes de `ctg_confiabilidade`

Execute o script idempotente de patch (faça um `--dry-run` primeiro para conferir):

```powershell
node migration/ctg_confiabilidade/scripts/patch-ctg-sidebars.js C:\caminho\para\ctg_confiabilidade --dry-run
node migration/ctg_confiabilidade/scripts/patch-ctg-sidebars.js C:\caminho\para\ctg_confiabilidade
```

### Passo 4 — Executar a migração RBAC no SQL Server

Dentro do repositório `ctg_confiabilidade`:

```powershell
node backend/scripts/runLakehouseAccessMigration.js
```

Em seguida, abra **`Configurações > Perfis`** e **`Configurações > Grupos`** (`/settings.html`) no `ctg_disponibilidade` e atribua os perfis (`VISUALIZADOR`, `ADMINISTRADOR_CATALOGO` ou `SUPERADMIN_LAKEHOUSE`) aos usuários ou grupos desejados por UHE.

### Passo 5 — Verificação

1. Configure `AUTH_MODE=CTG_PROXY` e `LAKEHOUSE_PROXY_SECRET` no Lakehouse e inicie o serviço nativo na porta `4000`, conforme o [guia de instalação](LAKEHOUSE_INSTALACAO.md#2-subir-o-serviço-lakehouse-02_servico_lakehouse).
2. Suba o `ctg_confiabilidade` (`npm start`).
3. Faça login via Microsoft Entra ID no `ctg_confiabilidade`:
   - Usuário sem permissão em `LAKEHOUSE`: grupo Lakehouse não aparece na sidebar e `/lakehouse.html` retorna `403`.
   - Usuário com `VISUALIZADOR`: acessa Supervisão, Saúde PI & MDM e Análise Estática em modo leitura; `/lakehouse-data.html` retorna `403` e subpágina **Lakehouse & Dados** fica oculta.
   - Usuário com `ADMINISTRADOR_CATALOGO`: consegue criar/editar/mover/calibrar nós e tags na árvore ISA-95; `/lakehouse-data.html` permanece bloqueado.
   - Usuário com `SUPERADMIN_LAKEHOUSE` (ou `ADMIN` global): acesso completo incluindo **Lakehouse & Dados** e controle do simulador.
   - Alternar tema Claro/Escuro em qualquer tela reflete imediatamente no Lakehouse e vice-versa.

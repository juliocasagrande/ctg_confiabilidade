# Implantação no servidor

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

1. Dentro da pasta copiada, crie `.env` a partir de `.env.example`:
   - Windows PowerShell: `Copy-Item .env.example .env`
   - Linux: `cp .env.example .env`
2. Preencha `SQL_SERVER`, `SQL_DATABASE`, `SQL_USER` e `SQL_PASSWORD`.
   Ajuste `SQL_ENCRYPT` e `SQL_TRUST_SERVER_CERTIFICATE` ao certificado do SQL Server.
3. Configure `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` e
   `AZURE_REDIRECT_URI=https://seu-dominio/blank.html`. Registre exatamente essa
   URI como retorno SPA no Microsoft Entra ID; veja `docs/AUTENTICACAO_SSO.md`.
4. Gere um segredo com o comando abaixo e use o resultado em `SESSION_SECRET`:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
   ```

5. Defina `SESSION_COOKIE_SECURE=true` para HTTPS. Ajuste `PORT` e `HOST`;
   use `HOST=127.0.0.1` quando o proxy reverso estiver no mesmo servidor.
6. Execute `npm start` na pasta copiada. As dependências já estão incluídas.
   Se precisar reinstalá-las no destino, use `npm ci --omit=dev` (requer acesso
   ao registro npm). A aplicação não requer compilação.

Valide `http://127.0.0.1:3000/api/health` (ajuste a porta). Esse endpoint verifica
o processo HTTP; valide também o login e uma página com dados para confirmar
Entra ID, permissões e SQL Server. O usuário deve existir no banco, estar ativo,
não bloqueado e com SSO habilitado.

## Banco e operação contínua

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

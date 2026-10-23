# Controle de acesso

## Configuração de acesso por usuário

Na lista de Funcionários em Settings, **Perfil** abre os acessos daquele funcionário.
O modal permite cadastrar concessões por aplicação/UHE, selecionar múltiplos perfis,
bloquear/inativar e definir validade opcional em horário local (persistida em UTC).
Selecionar um acesso existente permite editar seus estados, datas e perfis; aplicação
e UHE ficam fixas. Para outro escopo, use **Novo acesso**. Escopo duplicado retorna 409.
Sem conta em `ENG_USUARIOS`, a tela informa a ausência e desabilita a concessão.
Contas não são criadas automaticamente; ADMIN e bloqueio global não são alterados.
Perfis inativos são identificados e podem ser mantidos no cadastro.

O servidor exige ADMIN para leitura/escrita, fixa usuário pela URL e autor pela sessão,
valida pertencimento dos perfis à aplicação e salva concessão e vínculos em transação.
A escrita usa `ENG_ACESSO_USUARIO_APLICACAO_UHE` e `ENG_ACESSO_USUARIO_PERFIS`, sem
sincronização reversa em `ENG_ACESSO`. A autoria original é preservada; edição atualiza
ALTERADO_EM/POR da concessão e novas associações recebem criação/autor. Vínculos removidos
são excluídos; não há histórico completo. Requer a migração de auditoria já documentada.
O cadastro não muda as regras de autorização das rotas operacionais existentes.

## Configuração da estrutura RBAC

O botão **Perfis** em `settings.html` abre o cadastro da estrutura de acesso:

1. **Aplicações**: inserir e editar código, nome, descrição e estado ativo.
2. **Módulos**: cadastrar agrupamentos funcionais da aplicação selecionada.
3. **Permissões e regras**: cadastrar ações identificadas por código e associadas a um módulo.
4. **Perfis**: cadastrar conjuntos nomeados e selecionar suas permissões em uma matriz por módulo.

O painel esquerdo lista as aplicações, com **Nova aplicação** no cabeçalho e **Editar**
à direita de cada item. Selecionar uma aplicação carrega sua estrutura no painel direito.
Os botões **Módulos** e **Perfis** alternam a árvore: módulos mostram suas permissões
como filhos, com edição em cada nível e **Nova permissão** no módulo; perfis mostram
as permissões vinculadas, com **Editar** e **Vincular permissão** em cada perfil.
O vínculo abre a matriz de permissões já marcadas, preservando os dados do perfil.
As árvores permitem recolher ramos e buscar também pelo texto das permissões filhas.
Em telas menores os painéis se empilham e as ações se acomodam abaixo do conteúdo.
O fluxo permite começar com um catálogo vazio. Cadastros existentes podem ser inativados.
A aplicação de um módulo, permissão ou perfil existente é imutável; uma permissão pode
mudar de módulo dentro da mesma aplicação. Códigos são normalizados em maiúsculas.
Regras são permissões identificadas por código, não expressões SQL ou scripts executáveis.

Esta tela não atribui perfis a usuários. `ENG_USUARIOS` continua fornecendo a sessão e
o indicador ADMIN; `ENG_ACESSO`, `ENG_ACESSO_USUARIO_APLICACAO_UHE` e
`ENG_ACESSO_USUARIO_PERFIS` permanecem pertencentes aos fluxos de concessão de usuários.
A edição da estrutura escreve nas tabelas `ENG_ACESSO_APLICACOES`, `ENG_ACESSO_MODULOS`,
`ENG_ACESSO_PERMISSOES`, `ENG_ACESSO_PERFIS` e `ENG_ACESSO_PERFIL_PERMISSOES`.

Leitura e escrita desta administração exigem ADMIN no backend. A alteração da matriz
de um perfil afeta todos os usuários que o utilizam nas aplicações que consomem RBAC.
Os endpoints operacionais deste dashboard continuam usando suas regras atuais de sessão/ADMIN.

### Auditoria e implantação

Executar `npm run db:migrate:access-audit` após criar as tabelas RBAC. A migração
`004_add_access_audit.sql` complementa as colunas de criação e alteração nas nove tabelas
de acesso de forma aditiva e idempotente. Os dados históricos de autoria desconhecida
permanecem nulos. A migração não é executada automaticamente na inicialização.

Os cadastros estruturais gravam CRIADO_EM/CRIADO_POR ao inserir e
ALTERADO_EM/ALTERADO_POR ao editar, usando UTC e o funcionário da sessão autenticada.
Campos de auditoria enviados no corpo são ignorados. A listagem exibe datas no horário
local e o nome do autor, com o identificador como alternativa.
Associações perfil-permissão mantidas preservam criação; novas recebem data e autor;
as desmarcadas são removidas, e o perfil recebe a alteração. Esses campos representam
criação e última alteração, não um histórico completo de revogações.
Os campos adicionais das tabelas de usuários/legado ficam disponíveis para seus fluxos
de manutenção, sem escrita por esta tela.

Cada salvamento é transacional (SERIALIZABLE), com parâmetros tipados e verificação
de pertencimento à aplicação. SQL Server deve oferecer OPENJSON (compatibilidade >= 130).

O modelo usa RBAC (controle baseado em perfis) com escopo por aplicação e UHE.
As tabelas legadas `ENG_ACESSO` e `ENG_ESCOVAS_PERFIS` permanecem disponíveis
durante a transição.

## Estrutura

- `ENG_ACESSO_APLICACOES`: catálogo de aplicações.
- `ENG_ACESSO_MODULOS`: módulos funcionais de cada aplicação.
- `ENG_ACESSO_PERMISSOES`: ações atômicas verificadas pelo backend.
- `ENG_ACESSO_PERFIS`: perfis pertencentes a uma aplicação.
- `ENG_ACESSO_PERFIL_PERMISSOES`: permissões concedidas por perfil.
- `ENG_ACESSO_USUARIO_APLICACAO_UHE`: autorização de entrada do usuário em uma aplicação/UHE.
- `ENG_ACESSO_USUARIO_PERFIS`: perfis atribuídos à autorização.

As colunas redundantes `APLICACAO_ID` nas tabelas associativas fazem parte das
chaves estrangeiras compostas. Elas impedem, no próprio banco, que um perfil ou
uma permissão de uma aplicação seja relacionado a outra aplicação.

## Permissões migradas de escovas

- `VISUALIZAR`
- `REGISTRAR_MEDICAO`
- `IMPORTAR_PLANILHA`
- `RECONHECER_ALERTA`
- `ADMINISTRAR_ACESSOS`

Os perfis `CONSULTA`, `TECNICO`, `IMPORTADOR` e `ADMINISTRADOR` foram migrados
com suas combinações de permissões. Os vínculos existentes em
`ENG_ACESSO.ESCOVAS_PERFIL_ID` foram migrados com o respectivo usuário, UHE e
estado de bloqueio.

## Execução

```powershell
npm run db:migrate:access
```

`runAccessMigration` lê o SQL versionado, executa-o como um lote e valida os
perfis e vínculos migrados. A migração é idempotente e usa uma transação com
`XACT_ABORT`; uma falha reverte integralmente a execução.

## Avaliação futura no backend

A página de Disponibilidade, `GET /api/availability` e `GET /api/availability/schedules` seguem atualmente a validação de sessão das consultas operacionais. Não exigem perfil administrativo. O filtro de UHE seleciona dados da consulta; ele não implementa a autorização por UHE descrita nesta avaliação futura.

1. Negar se o funcionário estiver inativo ou o usuário global estiver bloqueado.
2. Permitir se `ENG_USUARIOS.ADMIN = 1`.
3. Localizar a concessão ativa para usuário, aplicação e UHE.
4. Negar se ela não existir, estiver bloqueada ou fora da validade.
5. Unir as permissões de todos os perfis ativos atribuídos à concessão.
6. Autorizar apenas quando o código da permissão solicitada estiver presente.

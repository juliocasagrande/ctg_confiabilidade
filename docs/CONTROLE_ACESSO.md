# Controle de acesso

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

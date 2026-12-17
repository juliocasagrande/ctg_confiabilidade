# Controle de acesso

A árvore de configuração individual identifica aplicações com `app-window.svg`, módulos
com `combine.svg`, UHEs com `building-gear.svg` e permissões vinculadas abaixo da UHE
com `user-round-check.svg`. As permissões são deduplicadas entre os perfis atribuídos e
limitadas ao módulo do ramo. Essa listagem representa a configuração dos perfis;
atividade, bloqueio e validade continuam determinando a autorização efetiva.

O cabeçalho do modal permanece visível. A árvore e o painel de configuração têm
rolagem vertical independente; em telas estreitas, os painéis ficam empilhados,
compartilhando a altura disponível e mantendo cada um sua própria rolagem.

## Autorização aplicada nas telas e APIs

`ENG_USUARIOS.ADMIN=1` mantém acesso total, sem exigir concessões RBAC. Qualquer usuário
autenticado pode consultar o index e seus indicadores executivos, mesmo sem perfil.
Configurações e todos os endpoints `/api/settings/*` exigem ADMIN, incluindo consultas
e acesso direto ao HTML.

| Navegação / tela | Aplicação | Permissão para visualizar |
| --- | --- | --- |
| Planejamento, Paradas Programadas e Simulador FID | PLANEJAMENTO | VISUALIZAR (`EDITAR` altera planejamento/MPP; `SALVAR_CENARIO` salva cenários FID; `GRAVAR_PRODUCAO` grava eventos simulados em produção) |
| Análise de Falhas | `ENGENHARIA/ANALISE_FALHAS` | `VISUALIZAR` |
| Paradas forçadas do ano (em Análise de Falhas) | `ENGENHARIA/ANALISE_FALHAS` ou `FORCED_OUTAGES/GERAL` | `VISUALIZAR` por UHE e `EDITAR` no mesmo módulo e UHE para classificar |
| Desempenho - Forecast e Projeção ID Ref | KPIS | VISUALIZAR |
| Rotas Off-line | ROTEWEB | VISUALIZAR |
| Preditiva | PREDITIVA | VISUALIZAR em ao menos um módulo |
| Controle de Riscos | CONTROLE_RISCOS | VISUALIZAR |

Os códigos são os das permissões, não os nomes dos perfis. A navegação exige ao menos
uma UHE com visualização efetiva na aplicação. As telas locais usam o módulo GERAL;
a navegação de Preditiva considera qualquer módulo. ADMIN ignora essas restrições.
Qualquer ação operacional (`EDITAR`, `SALVAR_CENARIO`, `GRAVAR_PRODUCAO`) exige
`VISUALIZAR` no mesmo módulo e UHE; nenhuma permissão de escrita concede visualização sozinha.
## Módulo Simulador FID (PLANEJAMENTO/SIMULADOR_FID)

O **Simulador FID** é um módulo próprio da aplicação PLANEJAMENTO e aparece na árvore
**Aplicação → Módulo → UHE** de *Usuário e acessos* (Settings → Funcionários), tornando
explícito quem pode efetivar simulações no planejamento real. Permissões do módulo:
`VISUALIZAR` (pré-requisito), `SALVAR_CENARIO` (salvar/editar/excluir cenários) e
`GRAVAR_PRODUCAO` (efetivar eventos simulados no planejamento real). Perfis prontos:
`SIMULADOR` (visualizar + salvar cenário) e `PUBLICADOR_FID` (+ efetivar no planejamento).
A consulta e o uso do simulador continuam liberados por `PLANEJAMENTO/GERAL` + `VISUALIZAR`;
somente salvar e efetivar exigem concessão no módulo `SIMULADOR_FID` da UHE.
A migração `009` cria o módulo e move para ele as permissões criadas em versões anteriores
(`npm run db:migrate:planning-permissions`).

`authorizationRepository.listUserPermissions` considera funcionário, conta, UHE,
aplicação, módulo, perfil e permissão ativos, ausência de bloqueio e validade UTC.
Uma concessão específica do módulo/UHE prevalece sobre a global mesmo que esteja
bloqueada, inativa, vazia ou fora da validade; não há retorno ao acesso global.
Sem concessão específica, usa-se a global, limitada às permissões de cada módulo.
As regras são reconsultadas em cada requisição protegida, sem cache de sessão.

Consultas operacionais filtram registros e catálogos por UHE permitida. Na tela de
Riscos, a UHE inicial é a primeira permitida; o formulário inclui apenas UHEs editáveis.
Transferências de planejamento/risco exigem edição na origem e no destino. A UHE de
planejamentos/eventos é obtida do registro/UG real, não do JSON. Gravações também
verificam o escopo dentro da transação. Forecast omite o consolidado CTG quando sua
composição inclui UHEs sem visualização, sem recalcular o indicador.

`GET /api/auth/session` fornece a fotografia de permissões para ocultar menus e ações;
a API revalida cada operação. Alterar o HTML ou chamar endpoints diretamente não
concede acesso. Páginas protegidas retornam 403 sem permissão. Index, detalhe de UHE
e dashboard de UGs mantêm as consultas de sessão existentes; seus links às telas
protegidas seguem as regras acima.

Rotas Off-line aponta para um serviço externo: este código controla seu botão,
sem substituir a autorização daquele servidor. Preditiva está sem destino no HTML
atual; sua visibilidade já considera os módulos com permissão.

`node --test tests/authorization.test.js` valida regras e acesso direto.
`node scripts/checkRbacLayout.js` confere navegação e edição por UHE com dados fictícios.
`node scripts/checkAuthorizationRead.js` valida consultas no banco configurado sem
alterar dados persistidos. Requer estrutura RBAC e migração de módulos 005.

## Configuração de acesso por usuário

Na lista de Funcionários em Settings, **Usuário e acessos** abre a conta e os acessos daquele funcionário.
O modal apresenta à esquerda a árvore **Aplicação → Módulo → UHE**. Todas as aplicações
e todos os módulos são listados, mesmo sem acesso configurado; apenas UHEs com concessão
aparecem no terceiro nível. Concessões bloqueadas, inativas, agendadas ou expiradas
continuam visíveis com seu estado, para permitir manutenção. Ramos podem ser recolhidos.
À direita, selecionar um módulo permite escolher uma UHE do catálogo e criar acesso;
selecionar uma UHE da árvore carrega sua configuração existente. Aplicação e módulo
acompanham a seleção da árvore. Os perfis disponíveis são os que possuem permissões
nesse módulo. Um perfil com permissões em vários módulos só é atribuído ao módulo
do escopo da concessão.

O modal permite cadastrar concessões por aplicação/módulo/UHE, selecionar múltiplos perfis,
bloquear/inativar e definir validade opcional em horário local (persistida em UTC).
Selecionar um acesso existente permite editar seus estados, datas e perfis; aplicação
e módulo/UHE ficam fixos. Para configurar outra UHE, selecione novamente o módulo
na árvore e escolha a UHE no formulário. Escopo duplicado retorna 409.
Sem conta em `ENG_USUARIOS`, a tela informa a ausência e desabilita a concessão.
Na seção **Conta de usuário**, **Habilitar como usuário** cria explicitamente uma conta
em `ENG_USUARIOS`, vinculada ao funcionário. Login obrigatório com até 50 caracteres,
inicialmente sugerido pelo e-mail quando couber; após a criação, fica somente para leitura.
Administrador geral, SSO e bloqueio começam desmarcados. Para habilitar o SSO, é necessário
um e-mail válido no funcionário ou uma identidade Microsoft já vinculada à conta.
A criação registra autor/data e rejeita conta ou login duplicados, sem criar concessões.
Senha e identidade Azure não são cadastradas nem alteradas por esse formulário.

**Salvar conta** altera **Administrador geral**, **SSO habilitado** e **Conta bloqueada**,
com auditoria, independentemente de aplicação, módulo ou UHE. Essas marcações pendentes
são preservadas ao navegar pela árvore. **Salvar acesso** grava somente a concessão/perfis
e preserva as alterações pendentes da conta. Cada operação é transacional e exige ADMIN.
O botão **Novo acesso** foi removido porque selecionar o módulo já limpa a concessão
selecionada e disponibiliza a configuração de outra UHE.

Ao remover o próprio ADMIN, a tela recarrega a lista como usuário sem privilégios.
Ao desabilitar o próprio SSO ou bloquear a própria conta, redireciona para o login após o salvamento confirmado.
A validação existente da sessão consulta esses campos nas próximas requisições.
Perfis inativos são identificados e podem ser mantidos no cadastro.

A seleção de UHEs e a árvore mostram somente UHEs ativas. Concessões históricas de
UHEs inativas permanecem no banco, sem serem apagadas. Novas concessões individuais
também validam no servidor se a UHE continua ativa no momento do salvamento.

Ao selecionar um módulo, a opção **Todas as UHEs** cria uma concessão por UHE ativa que
ainda não tenha configuração para o usuário/aplicação/módulo selecionados. Perfis,
bloqueio, atividade e validade informados são aplicados somente aos novos registros.
Concessões existentes são preservadas, inclusive bloqueadas, inativas ou expiradas.
Uma concessão global da aplicação também faz a UHE ser ignorada, pois já cobre o módulo.
A seleção não representa acesso automático a UHEs que forem ativadas no futuro.

A criação em lote usa a mesma transação SERIALIZABLE das concessões, com bloqueios
de faixa na verificação de existência, auditoria de criação e vínculos de perfis
apenas para os IDs inseridos. Qualquer falha desfaz todo o lote. Repetir a operação
não altera os acessos já configurados. A tela informa quantidades criadas e preservadas;
o número prévio exibido é estimativo e o servidor revalida o estado no salvamento.

O servidor exige ADMIN para leitura/escrita, fixa usuário pela URL e autor pela sessão,
valida pertencimento dos perfis à aplicação e salva concessão e vínculos em transação.
A escrita usa `ENG_ACESSO_USUARIO_APLICACAO_UHE` e `ENG_ACESSO_USUARIO_PERFIS`, sem
sincronização reversa em `ENG_ACESSO`. A autoria original é preservada; edição atualiza
ALTERADO_EM/POR da concessão e novas associações recebem criação/autor. Vínculos removidos
são excluídos; não há histórico completo. Requer a migração de auditoria já documentada.
As concessões são consumidas pela autorização das telas e rotas operacionais descrita acima.

### Migração do escopo por módulo

Executar `npm run db:migrate:access-modules` após as migrações de estrutura e auditoria.
`005_add_user_access_module.sql` adiciona `MODULO_ID` opcional à concessão, FK composta
para módulo/aplicação e unicidade por usuário/aplicação/módulo/UHE. A execução é
transacional e idempotente. Não é aplicada automaticamente pela aplicação.

Concessões antigas mantêm `MODULO_ID=NULL` e representam toda a aplicação. São exibidas
sob todos os módulos daquela aplicação, com o rótulo **Toda a aplicação**. Selecioná-las
permite criar uma concessão específica para o módulo, sem alterar ou revogar a original.
Uma concessão específica é preferida para exibição quando há ambas para a mesma UHE.
As aplicações consumidoras de RBAC precisam consultar o escopo do módulo ao avaliar
acesso; não podem assumir uma única concessão por aplicação/UHE. Neste dashboard,
a configuração específica sempre prevalece: bloquear o módulo nega seu acesso mesmo
com uma concessão global. A global é preservada para os demais módulos. Serviços
externos precisam aplicar essa política em seus respectivos backends.

## Configuração da estrutura RBAC

### Perfis com permissões em vários módulos

O perfil continua pertencendo à aplicação, sem uma coluna MODULO_ID em
`ENG_ACESSO_PERFIS`. Cada permissão já identifica seu módulo; um perfil pode reunir
permissões de vários módulos. O bloqueio do usuário é mantido na concessão
usuário/aplicação/módulo/UHE, separado da definição do perfil.

A árvore de perfis identifica os módulos abrangidos e o módulo de cada permissão.
Nos formulários de criação/edição e vínculo, o filtro **Exibir módulo** apenas oculta
grupos: as marcações dos outros módulos são preservadas e enviadas no salvamento.
Os contadores por módulo e o resumo mostram o conjunto completo selecionado, inclusive
permissões inativas (não representam um cálculo de autorização efetiva).

A tela informa quantas concessões têm o perfil atribuído, incluindo bloqueadas e
inativas. Ao desmarcar a última permissão de um módulo, mostra que o perfil deixará de
estar disponível para novas atribuições nesse módulo, sem excluir vínculos existentes.
O aviso é informativo e representa a consulta carregada ao abrir o formulário;
alterações concorrentes nas concessões podem mudar a contagem. Perfis vazios podem
ser salvos para posterior configuração, mas não têm permissões para conceder.

Se uma atribuição existente perder suas permissões no módulo após editar o perfil,
seu vínculo continua visível e pode ser mantido ou removido. O servidor permite
manter esse vínculo somente na mesma concessão, usuário, aplicação, módulo e UHE,
para que o administrador ainda possa bloquear/inativar o acesso. Novas atribuições
continuam exigindo permissões no módulo selecionado. Manter o vínculo não cria
permissões; uma futura edição do perfil pode voltar a disponibilizá-las.

A autorização operacional deve intersectar as permissões dos perfis com o módulo
da concessão e aplicar atividade, bloqueio e validade. Esta tela define os dados;
as aplicações consumidoras continuam responsáveis por essa avaliação.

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
Os endpoints operacionais aplicam a autorização RBAC por UHE/módulo descrita acima.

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

## Ordem de avaliação no backend

A página de Disponibilidade, `GET /api/availability` e `GET /api/availability/schedules`
exigem VISUALIZAR de PLANEJAMENTO/GERAL nas UHEs retornadas. O parâmetro de filtro não
amplia o acesso; uma UHE explícita sem permissão retorna 403.

1. Negar se o funcionário estiver inativo ou o usuário global estiver bloqueado.
2. Permitir se `ENG_USUARIOS.ADMIN = 1`.
3. Selecionar a concessão do módulo/UHE, usando a global apenas se não houver específica.
4. Negar se ela não existir, estiver bloqueada ou fora da validade.
5. Unir as permissões de todos os perfis ativos atribuídos à concessão.
6. Autorizar apenas quando o código da permissão solicitada estiver presente.

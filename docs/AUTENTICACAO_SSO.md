# Autenticação SSO Microsoft Entra ID

## Fluxo

A página `/availability.html` exige sessão SSO e redireciona ao login quando necessário. Sua inicialização usa `initializeAuthenticatedPage`; as consultas `GET /api/availability` e `GET /api/availability/schedules` exigem o cookie de sessão e retornam HTTP 401 quando ele estiver ausente ou expirado.

1. `login.html` consulta `GET /api/auth/config` e inicializa o MSAL Browser local.
2. O navegador usa redirect com os escopos `openid`, `profile` e `email`.
3. `blank.html` atua como ponte do redirect e devolve a resposta à tela de login.
4. O frontend envia o `idToken` para `POST /api/auth/azure-login`.
5. O backend valida assinatura RS256 pelo JWKS do tenant, emissor, audiência,
   tenant e expiração.
6. A conta é localizada primeiro por `AZURE_TENANT_ID + AZURE_OID`. Para contas
   ainda não vinculadas (OID e tenant nulos), todos os identificadores textuais do
   token validado (`preferred_username`, `email`, `unique_name`, `upn`) são comparados
   com `AZURE_UPN`, `LOGIN_REDE` e `ENG_FUNCIONARIOS.EMAIL`. A busca exige uma única
   conta no conjunto dos identificadores; correspondências com funcionários distintos
   impedem o login. UPN diferente do e-mail não descarta a claim `email`.
7. Nenhuma conta é criada. O acesso exige funcionário ativo, usuário não
   bloqueado e `SSO_HABILITADO = 1`.
   Após essas verificações, o primeiro login preenche OID e tenant e registra o UPN
   e o último login SSO. Campos Azure nulos antes desse login são esperados.
8. O backend emite um JWT próprio em cookie `HttpOnly`, `SameSite=Lax` e, em
   HTTPS, `Secure`.

## Regra provisória de autorização

- Todo usuário autenticado pode consultar páginas e endpoints GET.
- Somente `ENG_USUARIOS.ADMIN = 1` pode executar alterações nos endpoints de
  configurações.
- O status de bloqueio, atividade, habilitação SSO e ADMIN é relido do banco em
  cada requisição protegida.

## Configuração do Entra ID

Na aplicação registrada como SPA, cadastre exatamente as URIs usadas pelo
dashboard:

```text
http://localhost:3000/blank.html
https://dashboard-hml.seudominio/blank.html
```

Em homologação/produção, configure no servidor:

```env
AZURE_TENANT_ID=<tenant da organização>
AZURE_CLIENT_ID=<client ID da aplicação SPA>
AZURE_REDIRECT_URI=https://dashboard-hml.seudominio/blank.html
SESSION_SECRET=<segredo aleatório exclusivo desta aplicação>
ENG_SESSION_COOKIE_SECURE=true
SESSION_DURATION_HOURS=8
```

O servidor precisa alcançar `login.microsoftonline.com` para obter e atualizar
as chaves públicas do JWKS. Nunca reutilize `SESSION_SECRET` entre aplicações.

## Endpoints

- `GET /api/auth/config`: configuração pública necessária ao MSAL.
- `POST /api/auth/azure-login`: valida o ID token e cria a sessão local.
- `GET /api/auth/session`: informa usuário, papel administrativo e permissões efetivas por aplicação/módulo/UHE. ADMIN ignora RBAC; operações administrativas e operacionais revalidam a sessão e as permissões no servidor.
- `POST /api/auth/logout`: remove somente a sessão do dashboard.

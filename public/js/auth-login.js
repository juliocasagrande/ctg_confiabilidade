const statusElement = document.querySelector('#login-status');
const loginButton = document.querySelector('#azure-login-button');

/** Aceita somente caminhos locais como destino depois do login. */
function getReturnTo() {
  const value = new URLSearchParams(window.location.search).get('returnTo') || '/index.html';
  return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/login') && !value.startsWith('/blank')
    ? value
    : '/index.html';
}

/** Mostra o andamento do fluxo sem expor detalhes de tokens ou claims. */
function showStatus(message, isError = false) {
  statusElement.textContent = message;
  statusElement.classList.toggle('error', isError);
}

/** Aguarda o bundle local do MSAL antes de construir o cliente Azure. */
async function waitForMsal() {
  const deadline = Date.now() + 8000;
  while (!window.msal?.PublicClientApplication && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (!window.msal?.PublicClientApplication) throw new Error('A biblioteca de autenticação não foi carregada.');
}

/** Troca o ID token validado no backend por um cookie de sessão HttpOnly. */
async function createApplicationSession(idToken) {
  const response = await fetch('/api/auth/azure-login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ idToken })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a sessão do dashboard.');
  return data;
}

/** Inicializa MSAL, processa o retorno do Azure e habilita a entrada interativa. */
async function initLogin() {
  try {
    const [configResponse, sessionResponse] = await Promise.all([
      fetch('/api/auth/config', { headers: { Accept: 'application/json' } }),
      fetch('/api/auth/session', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    ]);
    if (!configResponse.ok) throw new Error('A configuração do SSO não está disponível.');
    const [config, session] = await Promise.all([
      configResponse.json(),
      sessionResponse.json().catch(() => ({ authenticated: false }))
    ]);

    if (session.authenticated) {
      window.location.replace(getReturnTo());
      return;
    }

    await waitForMsal();
    const msalInstance = new window.msal.PublicClientApplication({
      auth: {
        clientId: config.clientId,
        authority: config.authority,
        redirectUri: config.redirectUri,
        navigateToLoginRequestUrl: true
      },
      cache: { cacheLocation: 'sessionStorage' }
    });
    await msalInstance.initialize();
    const result = await msalInstance.handleRedirectPromise();

    if (result?.idToken) {
      showStatus('Validando seu acesso no sistema...');
      await createApplicationSession(result.idToken);
      window.location.replace(getReturnTo());
      return;
    }

    loginButton.disabled = false;
    showStatus('Use sua conta corporativa para continuar.');
    loginButton.addEventListener('click', async () => {
      loginButton.disabled = true;
      showStatus('Redirecionando para a Microsoft...');
      try {
        await msalInstance.loginRedirect({ scopes: config.scopes });
      } catch (error) {
        console.error(error);
        loginButton.disabled = false;
        showStatus('Não foi possível abrir a autenticação Microsoft.', true);
      }
    });
  } catch (error) {
    console.error(error);
    loginButton.disabled = true;
    showStatus(error.message || 'Não foi possível iniciar o login.', true);
  }
}

initLogin();

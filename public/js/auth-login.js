import { fetchWithRetry } from './http.js';

const statusElement = document.querySelector('#login-status');
const loginButton = document.querySelector('#azure-login-button');
const loginButtonLabel = loginButton.querySelector('span:last-child');
let pendingIdToken = null;

/** Aceita somente caminhos locais como destino depois do login. */
function getReturnTo() {
  const value = new URLSearchParams(window.location.search).get('returnTo') || '/index.html';
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\x00-\x20\x7f]/.test(value)) return '/index.html';
  try {
    const target = new URL(value, window.location.origin);
    const pathname = decodeURIComponent(target.pathname).toLowerCase();
    if (target.origin !== window.location.origin || /[\\\x00-\x20\x7f]/.test(pathname)
      || pathname.startsWith('//') || pathname.startsWith('/login') || pathname.startsWith('/blank')) return '/index.html';
    return target.pathname + target.search + target.hash;
  } catch { return '/index.html'; }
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

/** Remove tokens e contas temporárias do MSAL do sessionStorage após emitir o cookie HttpOnly. */
function clearMsalSessionStorage() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key && /msal|login\.windows|login\.microsoftonline/i.test(key)) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignora restrições de storage.
  }
}

/** Troca o ID token validado no backend por um cookie de sessão HttpOnly. */
async function createApplicationSession(idToken) {
  const response = await fetchWithRetry('/api/auth/azure-login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ idToken })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if ([400, 401, 403].includes(response.status)) pendingIdToken = null;
    throw new Error(data.error || 'Não foi possível iniciar a sessão do dashboard.');
  }
  clearMsalSessionStorage();
  return data;
}

/** Inicializa MSAL, processa o retorno do Azure e habilita a entrada interativa. */
async function initLogin() {
  loginButton.disabled = true;
  loginButton.onclick = null;
  showStatus('Preparando autenticação segura...');
  let stage = 'consulta da configuração e da sessão local';
  try {
    const [configResponse, sessionResponse] = await Promise.all([
      fetchWithRetry('/api/auth/config', { headers: { Accept: 'application/json' } }),
      fetchWithRetry('/api/auth/session', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    ]);
    if (!configResponse.ok) throw new Error('A configuração do SSO não está disponível.');
    const [config, session] = await Promise.all([
      configResponse.json(),
      sessionResponse.json().catch(() => ({ authenticated: false }))
    ]);

    if (session.authenticated) {
      pendingIdToken = null;
      window.location.replace(getReturnTo());
      return;
    }

    // O retorno MSAL é consumido uma única vez; preserva o token em memória
    // para uma nova tentativa manual se a criação da sessão perder a conexão.
    if (pendingIdToken) {
      stage = 'criação da sessão local';
      showStatus('Validando seu acesso no sistema...');
      await createApplicationSession(pendingIdToken);
      pendingIdToken = null;
      window.location.replace(getReturnTo());
      return;
    }

    stage = 'carregamento da biblioteca Microsoft';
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
    stage = 'inicialização da autenticação Microsoft';
    await msalInstance.initialize();
    stage = 'processamento do retorno Microsoft';
    const result = await msalInstance.handleRedirectPromise();

    if (result?.idToken) {
      stage = 'criação da sessão local';
      showStatus('Validando seu acesso no sistema...');
      pendingIdToken = result.idToken;
      await createApplicationSession(pendingIdToken);
      pendingIdToken = null;
      window.location.replace(getReturnTo());
      return;
    }

    loginButton.disabled = false;
    loginButtonLabel.textContent = 'Entrar com a Microsoft';
    showStatus('Use sua conta corporativa para continuar.');
    loginButton.onclick = async () => {
      loginButton.disabled = true;
      showStatus('Redirecionando para a Microsoft...');
      try {
        await msalInstance.loginRedirect({ scopes: config.scopes });
      } catch (error) {
        console.error('Falha ao redirecionar para a autenticação Microsoft.', error);
        loginButton.disabled = false;
        showStatus('Não foi possível abrir a autenticação Microsoft.', true);
      }
    };
  } catch (error) {
    console.error(`Falha no login durante ${stage}.`, error);
    loginButton.disabled = false;
    loginButtonLabel.textContent = 'Tentar novamente';
    loginButton.onclick = initLogin;
    showStatus(error.message || 'Não foi possível iniciar o login.', true);
  }
}

initLogin();

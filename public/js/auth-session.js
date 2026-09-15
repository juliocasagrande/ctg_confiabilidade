/** Redireciona para o login preservando apenas destinos internos do dashboard. */
export function redirectToLogin() {
  const returnTo = `${window.location.pathname}${window.location.search}`;
  window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
}

/** Consulta a sessão HttpOnly e atualiza os elementos de usuário presentes na tela. */
export async function initializeAuthenticatedPage() {
  const response = await fetch('/api/auth/session', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin'
  });
  const session = await response.json().catch(() => ({ authenticated: false }));
  if (!response.ok || !session.authenticated || !session.user) {
    redirectToLogin();
    throw new Error('Sessão ausente ou expirada.');
  }

  document.querySelectorAll('#username, [data-auth-user-name]').forEach((element) => {
    element.textContent = session.user.name || session.user.email || 'Usuário';
  });
  document.querySelectorAll('[data-auth-user-email]').forEach((element) => {
    element.textContent = session.user.email || '';
  });
  document.documentElement.dataset.userAdmin = String(Boolean(session.user.admin));

  document.querySelectorAll('#logout-button, [data-auth-logout]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      button.setAttribute('aria-busy', 'true');
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          credentials: 'same-origin'
        });
      } finally {
        window.location.replace('/login.html');
      }
    });
  });

  return session.user;
}


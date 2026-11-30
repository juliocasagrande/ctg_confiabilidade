window.msalRedirectBridge.broadcastResponseToMainFrame().catch(function () {
  window.location.replace('/login.html?error=redirect');
});

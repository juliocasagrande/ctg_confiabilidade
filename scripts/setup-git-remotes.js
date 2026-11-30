const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REMOTES = {
  gitea: 'http://jupfpeamon:3000/masilva/Reliability_Dashboard',
  github: 'https://github.com/juliocasagrande/reliability_dashboard'
};

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  } catch (error) {
    if (allowFail) return null;
    const stderr = error.stderr ? String(error.stderr).trim() : error.message;
    throw new Error(`git ${args.join(' ')} falhou: ${stderr}`);
  }
}

/**
 * Configura de forma idempotente o padrão permanente de dual-push simultâneo:
 *  - origin (fetch: Gitea interno; push: Gitea interno + GitHub simultaneamente)
 *  - gitea  (http://jupfpeamon:3000/masilva/Reliability_Dashboard)
 *  - github (https://github.com/juliocasagrande/reliability_dashboard)
 *  - core.hooksPath = .githooks (garante verificação de dual-push e proteção de .env em commits futuros)
 */
function setupDualRemotes({ quiet = false } = {}) {
  const existingRemotes = new Set((git(['remote'], { allowFail: true }) || '').split(/\r?\n/).filter(Boolean));

  if (existingRemotes.has('origin')) {
    git(['remote', 'set-url', 'origin', REMOTES.gitea]);
    // Limpa pushurls antigos e recria exatamente os dois endereços oficiais
    git(['config', '--unset-all', 'remote.origin.pushurl'], { allowFail: true });
  } else {
    git(['remote', 'add', 'origin', REMOTES.gitea]);
  }
  git(['remote', 'set-url', '--add', '--push', 'origin', REMOTES.gitea]);
  git(['remote', 'set-url', '--add', '--push', 'origin', REMOTES.github]);

  for (const [name, url] of Object.entries(REMOTES)) {
    if (existingRemotes.has(name)) {
      git(['remote', 'set-url', name, url]);
    } else {
      git(['remote', 'add', name, url]);
    }
  }

  git(['config', 'core.hooksPath', '.githooks']);

  const pushUrls = (git(['remote', 'get-url', '--push', '--all', 'origin']) || '')
    .split(/\r?\n/)
    .map((u) => u.trim())
    .filter(Boolean);

  if (!pushUrls.includes(REMOTES.gitea) || !pushUrls.includes(REMOTES.github)) {
    throw new Error(`Falha ao configurar dual-push em origin. URLs atuais: ${pushUrls.join(', ')}`);
  }

  if (!quiet) {
    console.log('Remotes configurados com padrão dual-push simultâneo:');
    console.log(git(['remote', '-v']));
    console.log('Hooks Git ativados em: .githooks');
  }

  return { remotes: REMOTES, pushUrls };
}

if (require.main === module) {
  try {
    setupDualRemotes({ quiet: false });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { setupDualRemotes, REMOTES };

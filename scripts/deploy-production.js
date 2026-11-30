const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const { setupDualRemotes, REMOTES } = require('./setup-git-remotes');

const ROOT = path.resolve(__dirname, '..');
const NODE_BIN = process.execPath;

function timestampSlug() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const getValue = (prefix, fallback = null) => {
    const item = args.find((a) => a.startsWith(prefix));
    return item ? item.slice(prefix.length) : fallback;
  };
  return {
    dryRun: args.includes('--dry-run'),
    confirmProd: args.includes('--confirm-prod'),
    db: getValue('--db=', 'Engenharia'),
    downloadOns: args.includes('--download-ons'),
    backupSql: getValue('--backup-sql=', null),
    deployDir: getValue('--deploy-dir=', null),
    message: getValue(
      '--message=',
      'Release produção: migrações 006-010, sincronização ONS 2020-2026, segurança, performance e PWA'
    ),
    tag: getValue('--tag=', null),
    skipDb: args.includes('--skip-db'),
    skipDist: args.includes('--skip-dist'),
    skipGit: args.includes('--skip-git'),
    help: args.includes('--help') || args.includes('-h')
  };
}

function printHelp() {
  console.log(`
Uso:
  node scripts/deploy-production.js --dry-run
  node scripts/deploy-production.js --confirm-prod [opções]

Opções:
  --dry-run                Executa CI local, diagnóstico somente leitura no banco e checagem Git sem alterar nada.
  --confirm-prod           Confirma execução real (migrações 006-010 + ONS 2020-2026 + build dist + commit/push duplo).
  --db=<nome>              Banco SQL Server alvo (padrão: Engenharia). Não altera seu .env local.
  --backup-sql=<arquivo>   Executa BACKUP DATABASE ... WITH CHECKSUM + RESTORE VERIFYONLY antes das migrações.
  --download-ons           Baixa os Parquets mais recentes do S3 do ONS antes de sincronizar o SQL Server.
  --deploy-dir=<pasta>     Copia dist/ para a pasta do servidor de produção preservando o .env existente lá.
  --message="<texto>"      Mensagem personalizada do commit Git.
  --tag=<vX.Y.Z>           Cria tag anotada e envia para ambos os repositórios.
  --skip-db                Pula a etapa de migração/sincronização do banco de dados.
  --skip-dist              Pula a recriação da pasta dist/.
  --skip-git               Pula commit e dual-push nos repositórios Git.
`);
}

function runProcess(command, args, { env = process.env, inherit = true, label = command } = {}) {
  const res = spawnSync(command, args, {
    cwd: ROOT,
    env,
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8'
  });
  if (res.error) throw new Error(`${label} falhou ao iniciar: ${res.error.message}`);
  if (res.status !== 0) {
    const extra = !inherit && res.stderr ? `\n${String(res.stderr).trim()}` : '';
    throw new Error(`${label} falhou com código ${res.status}.${extra}`);
  }
  return res.stdout ? String(res.stdout).trim() : '';
}

function git(args, { inherit = false } = {}) {
  return runProcess('git', args, { inherit, label: `git ${args[0]}` });
}

function runSyntaxChecks() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const checkCmd = String(pkg.scripts?.check || '');
  const files = [...checkCmd.matchAll(/node\s+--check\s+([^\s&]+)/g)].map((m) => m[1]);
  if (!files.length) throw new Error('Nenhum arquivo encontrado no script check de package.json.');
  for (const rel of files) {
    execFileSync(NODE_BIN, ['--check', rel], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
  }
  console.log(`Sintaxe validada em ${files.length} arquivos.`);
}

function runUnitTests() {
  const testDir = path.join(ROOT, 'tests');
  const testFiles = fs.readdirSync(testDir)
    .filter((f) => f.endsWith('.test.js'))
    .sort()
    .map((f) => path.join('tests', f));
  runProcess(NODE_BIN, ['--test', ...testFiles], { inherit: true, label: 'node --test' });
}

function runSqlBackup(dbName, backupPath) {
  if (!/^[A-Za-z0-9_]+$/.test(dbName)) throw new Error(`Nome de banco inválido: ${dbName}`);
  const escapedPath = backupPath.replace(/'/g, "''");
  const script = `
    process.env.SQL_REQUEST_TIMEOUT_MS = '300000';
    const { getPool, closePool } = require('./backend/config/database');
    (async () => {
      const pool = await getPool();
      try {
        console.log('Executando BACKUP FULL de [${dbName}] em ${escapedPath}...');
        await pool.request().batch(\`
          BACKUP DATABASE [${dbName}]
          TO DISK = N'${escapedPath}'
          WITH COMPRESSION, CHECKSUM, COPY_ONLY, STATS = 20;
        \`);
        await pool.request().batch(\`
          RESTORE VERIFYONLY FROM DISK = N'${escapedPath}' WITH CHECKSUM;
        \`);
        console.log('Backup FULL criado e verificado com sucesso.');
      } finally {
        await closePool();
      }
    })().catch((e) => { console.error(e.message); process.exit(1); });
  `;
  runProcess(NODE_BIN, ['-e', script], {
    env: { ...process.env, SQL_DATABASE: dbName },
    inherit: true,
    label: 'BACKUP DATABASE'
  });
}

function verifyDistPackage() {
  const distDir = path.join(ROOT, 'dist');
  const forbidden = ['.env', 'tests', 'review-security-performance-20261129'];
  for (const rel of forbidden) {
    if (fs.existsSync(path.join(distDir, rel))) {
      throw new Error(`Arquivo/pasta proibido encontrado em dist/: ${rel}`);
    }
  }
  const required = [
    'server.js',
    '.env.example',
    '.env.production.example',
    'Dockerfile',
    'docker-compose.yml',
    'LEIA-ME-DEPLOY.md',
    'docs/PLANO_MIGRACAO_PRODUCAO.md',
    'docs/RESUMO_ALTERACOES_PRODUCAO.html',
    'backend/migrations/006_create_fid_simulator_scenarios.sql',
    'backend/migrations/007_fix_ons_views_and_calculations.sql',
    'backend/migrations/008_create_mpp_parameters.sql',
    'backend/migrations/009_add_planning_granular_permissions.sql',
    'backend/migrations/010_performance_indexes_and_view_sargability.sql',
    'backend/scripts/runProductionMigration.js',
    'backend/scripts/runOnsSqlSync.js',
    'backend/scripts/runPerformanceIndexesMigration.js',
    'data/ons/mme/REFERENCIAS_FID.parquet'
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(distDir, rel)));
  if (missing.length) {
    throw new Error(`Arquivos obrigatórios ausentes em dist/: ${missing.join(', ')}`);
  }
  console.log('Pacote dist/ validado (0 arquivos ausentes, 0 arquivos sensíveis).');
}

function syncDistToDeployDir(deployDir) {
  const target = path.resolve(deployDir);
  const distDir = path.join(ROOT, 'dist');
  fs.mkdirSync(target, { recursive: true });
  const envBackup = fs.existsSync(path.join(target, '.env'))
    ? fs.readFileSync(path.join(target, '.env'))
    : null;
  for (const entry of fs.readdirSync(distDir)) {
    fs.cpSync(path.join(distDir, entry), path.join(target, entry), { recursive: true, force: true });
  }
  if (envBackup !== null) {
    fs.writeFileSync(path.join(target, '.env'), envBackup);
  }
  console.log(`Pacote dist/ sincronizado em ${target} (.env de produção preservado).`);
}

function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    printHelp();
    return;
  }
  if (!opts.dryRun && !opts.confirmProd) {
    console.error('ERRO: Informe --dry-run (para simular) ou --confirm-prod (para executar a migração e deploy reais).');
    printHelp();
    process.exitCode = 1;
    return;
  }

  const stamp = timestampSlug();
  const reportFile = `migration-prod-report-${stamp}.json`;

  console.log('========================================================================');
  console.log('ORQUESTRADOR DE MIGRAÇÃO, BUILD E DEPLOY DUAL-REPO — CTG BRASIL');
  console.log(`Modo: ${opts.dryRun ? 'DRY-RUN (nenhuma alteração)' : 'PRODUÇÃO REAL'}`);
  console.log(`Banco alvo: ${opts.skipDb ? '(ignorado via --skip-db)' : opts.db}`);
  console.log(`Repositórios destino:\n  1. ${REMOTES.gitea}\n  2. ${REMOTES.github}`);
  console.log('========================================================================\n');

  // 1. Remotes + CI local
  console.log('[1/5] Validando remotes dual-push, sintaxe e testes unitários...');
  setupDualRemotes({ quiet: true });
  const trackedEnv = spawnSync('git', ['ls-files', '--error-unmatch', '.env'], { cwd: ROOT, stdio: 'ignore' });
  if (trackedEnv.status === 0) {
    throw new Error('O arquivo .env está rastreado no Git! Remova com "git rm --cached .env" antes de continuar.');
  }
  runSyntaxChecks();
  runUnitTests();

  // 2. Migração SQL + ONS (2020-2026 preservando 2014-2019)
  if (opts.skipDb) {
    console.log('\n[2/5] Etapa de banco de dados ignorada (--skip-db).');
  } else {
    console.log(`\n[2/5] ${opts.dryRun ? 'Diagnóstico pré-migração (--dry-run)' : 'Executando migrações 006->010 e substituição ONS'} no banco ${opts.db}...`);
    if (!opts.dryRun && opts.backupSql) {
      runSqlBackup(opts.db, opts.backupSql);
    }
    const migArgs = ['backend/scripts/runProductionMigration.js'];
    if (opts.dryRun) {
      migArgs.push('--dry-run');
    } else {
      migArgs.push('--confirm-prod', `--report=${reportFile}`);
      if (opts.downloadOns) migArgs.push('--download-ons');
    }
    runProcess(NODE_BIN, migArgs, {
      env: { ...process.env, SQL_DATABASE: opts.db },
      inherit: true,
      label: 'runProductionMigration'
    });
  }

  // 3. Build do pacote dist/
  if (opts.skipDist) {
    console.log('\n[3/5] Etapa de empacotamento dist/ ignorada (--skip-dist).');
  } else if (opts.dryRun) {
    console.log('\n[3/5] [DRY-RUN] Empacotamento dist/ validado (execução real move dist/ anterior para dist_prev_<data> e recria dist/).');
  } else {
    console.log('\n[3/5] Gerando pacote limpo de produção (dist/)...');
    const distDir = path.join(ROOT, 'dist');
    if (fs.existsSync(distDir)) {
      const backupDist = path.join(ROOT, `dist_prev_${stamp}`);
      fs.renameSync(distDir, backupDist);
      console.log(`Pacote anterior preservado em: ${backupDist}`);
    }
    runProcess(NODE_BIN, ['scripts/build-dist.js'], { inherit: true, label: 'build-dist' });
    verifyDistPackage();
    if (opts.deployDir) {
      syncDistToDeployDir(opts.deployDir);
    }
  }

  // 4. Commit & Push simultâneo nos 2 repositórios
  if (opts.skipGit) {
    console.log('\n[4/5] Etapa Git ignorada (--skip-git).');
    console.log('[5/5] Verificação de repositórios ignorada (--skip-git).');
  } else {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch !== 'main') {
      throw new Error(`Branch atual é "${branch}". Troque para "main" antes de executar o deploy de produção.`);
    }
    const statusLines = git(['status', '--porcelain']).split(/\r?\n/).filter(Boolean);
    if (opts.dryRun) {
      console.log(`\n[4/5] [DRY-RUN] Branch "${branch}" com ${statusLines.length} arquivo(s) pendente(s) para commit e dual-push em:`);
      console.log(`  - ${REMOTES.gitea}`);
      console.log(`  - ${REMOTES.github}`);
      console.log('[5/5] [DRY-RUN] Verificando conectividade dos 2 repositórios (somente leitura)...');
      const giteaRef = git(['ls-remote', 'gitea', 'refs/heads/main']);
      const githubRef = git(['ls-remote', 'github', 'refs/heads/main']);
      console.log(`  Gitea  refs/heads/main: ${giteaRef || '(vazio)'}`);
      console.log(`  GitHub refs/heads/main: ${githubRef || '(vazio)'}`);
    } else {
      console.log('\n[4/5] Criando commit e enviando simultaneamente para Gitea e GitHub...');
      git(['add', '-A']);
      const stagedEnv = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: ROOT, encoding: 'utf8' });
      const stagedList = String(stagedEnv.stdout || '').split(/\r?\n/).filter(Boolean);
      if (stagedList.includes('.env')) {
        git(['reset', 'HEAD', '.env']);
        throw new Error('Bloqueado: .env apareceu no staging! Verifique .gitignore.');
      }
      if (stagedList.length > 0) {
        git(['commit', '-m', opts.message], { inherit: true });
      } else {
        console.log('Nenhuma alteração nova para commitar; prosseguindo com o push do HEAD atual.');
      }

      if (opts.tag) {
        git(['tag', '-a', opts.tag, '-m', opts.message], { inherit: true });
      }

      // Push simultâneo usando os 2 pushurls permanentes de origin
      git(['push', '-u', 'origin', 'main'], { inherit: true });
      if (opts.tag) {
        git(['push', 'origin', opts.tag], { inherit: true });
      }

      // 5. Confirmação de sincronia entre local, Gitea e GitHub
      console.log('\n[5/5] Confirmando sincronismo dos 2 repositórios...');
      const localSha = git(['rev-parse', 'HEAD']);
      const giteaSha = (git(['ls-remote', 'gitea', 'refs/heads/main']).split(/\s+/)[0] || '').trim();
      const githubSha = (git(['ls-remote', 'github', 'refs/heads/main']).split(/\s+/)[0] || '').trim();
      console.log(`  Local  HEAD: ${localSha}`);
      console.log(`  Gitea  main: ${giteaSha}`);
      console.log(`  GitHub main: ${githubSha}`);
      if (giteaSha !== localSha || githubSha !== localSha) {
        throw new Error('Divergência detectada após o push entre local, Gitea e GitHub!');
      }
      console.log('Sincronismo confirmado 100% entre Gitea interno e GitHub.');
    }
  }

  console.log('\n========================================================================');
  if (opts.dryRun) {
    console.log('DRY-RUN CONCLUÍDO COM SUCESSO — PRONTO PARA A VIRADA DE PRODUÇÃO.');
  } else {
    console.log('MIGRAÇÃO, EMPACOTAMENTO E DEPLOY DUAL-REPO CONCLUÍDOS COM SUCESSO!');
    if (!opts.skipDb) console.log(`Relatório da migração SQL: ${path.join(ROOT, reportFile)}`);
    if (!opts.skipDist) console.log(`Pacote de produção pronto: ${path.join(ROOT, 'dist')}`);
  }
  console.log('========================================================================');
}

try {
  main();
} catch (error) {
  console.error(`\nERRO NO DEPLOY DE PRODUÇÃO: ${error.message}`);
  process.exitCode = 1;
}

SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 035: Reestrutura a aplicação ENGENHARIA para espelhar os menus e submenus
 * da sidebar do portal, com controle granular por página (Supervisão / Edição / Administrador).
 *
 * - Cria os módulos por página em ENGENHARIA:
 *     Manutenção: MANUTENCAO_CRONOGRAMA, MANUTENCAO_INDICADORES, MANUTENCAO_BACKLOG, MANUTENCAO_HORIMETRO_UGS
 *     Análise de Eventos: ANALISE_PARADAS, ANALISE_FALHAS (existente), BANCO_FALHAS (existente)
 *     Desempenho: DESEMPENHO_DISPONIBILIDADE, PREVIA_SAGER (existente), DESEMPENHO_PROJECAO_AJI
 *     Simulador ID: SIMULADOR_FID (existente), SIMULADOR_COMPARADOR, SIMULADOR_PLANEJAMENTO,
 *                   SIMULADOR_ESTOCASTICA, SIMULADOR_OTIMIZADOR
 *     Engenharia: FATOR_UTILIZACAO_UGS (existente), CONTROLE_RISCOS, LAKEHOUSE (existente)
 * - Padroniza nomes de perfis para Supervisão / Edição / Administrador (quando aplicável).
 * - Migra concessões existentes de usuários e grupos de PLANEJAMENTO, KPIS, CONTROLE_RISCOS
 *   e SIMULADOR_FID para os novos módulos equivalentes em ENGENHARIA, mantendo intactas
 *   as aplicações legadas no banco para sistemas externos.
 *
 * Idempotente e transacional.
 */
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @eng int;

    /* 1. Garante a aplicação raiz ENGENHARIA */
    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ENGENHARIA')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            'ENGENHARIA',
            N'Engenharia',
            N'Portal de Engenharia e Confiabilidade organizado conforme menus e submenus da sidebar.',
            1
        );
    ELSE
        UPDATE dbo.ENG_ACESSO_APLICACOES
        SET NOME = N'Engenharia',
            DESCRICAO = N'Portal de Engenharia e Confiabilidade organizado conforme menus e submenus da sidebar.',
            ATIVO = 1
        WHERE CODIGO = 'ENGENHARIA';

    SELECT @eng = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'ENGENHARIA';

    /* 2. Módulos (páginas) sob ENGENHARIA */
    DECLARE @modules TABLE (
        CODIGO    varchar(50) NOT NULL PRIMARY KEY,
        NOME      nvarchar(120) NOT NULL,
        DESCRICAO nvarchar(500) NOT NULL
    );

    INSERT @modules (CODIGO, NOME, DESCRICAO) VALUES
        ('MANUTENCAO_CRONOGRAMA',      N'Cronograma',           N'Manutenção · Cronograma de manutenção e recalculador MPP.'),
        ('MANUTENCAO_INDICADORES',     N'Indicadores',          N'Manutenção · Indicadores de execução e desempenho de manutenção.'),
        ('MANUTENCAO_BACKLOG',         N'Backlog',              N'Manutenção · Gestão de backlog de manutenção.'),
        ('MANUTENCAO_HORIMETRO_UGS',   N'Horímetro UGs',        N'Manutenção · Simulador e acompanhamento de horímetro das UGs.'),
        ('ANALISE_PARADAS',            N'Análise de Paradas',   N'Análise de Eventos · Análise de paradas e disponibilidade.'),
        ('ANALISE_FALHAS',             N'Análise de Falhas',    N'Análise de Eventos · Análise de falhas das unidades geradoras.'),
        ('BANCO_FALHAS',               N'Banco de Falhas',      N'Análise de Eventos · Consulta e classificação dos eventos de parada forçada.'),
        ('DESEMPENHO_DISPONIBILIDADE', N'Disponibilidade',      N'Desempenho · Projeções de disponibilidade, metas e ID Ref.'),
        ('PREVIA_SAGER',               N'Prévia SAGER',         N'Desempenho · Importação local de arquivo XLSX bruto do SAGER na página Disponibilidade.'),
        ('DESEMPENHO_PROJECAO_AJI',    N'Projeção de AjI',      N'Desempenho · Projeção e simulação de AjI para Ilha Solteira e Jupiá.'),
        ('SIMULADOR_FID',              N'Simulador ID',         N'Simulador ID · Simulador de ID em 60 meses, cenários e efetivação no planejamento.'),
        ('SIMULADOR_COMPARADOR',       N'Comparador Cenários',  N'Simulador ID · Comparador de cenários simulados.'),
        ('SIMULADOR_PLANEJAMENTO',     N'Planejamento',         N'Simulador ID · Planejamento de cenários simulados.'),
        ('SIMULADOR_ESTOCASTICA',      N'Análise Estocástica',  N'Simulador ID · Análise estocástica de disponibilidade e risco.'),
        ('SIMULADOR_OTIMIZADOR',       N'Otimizador Manut',     N'Simulador ID · Otimizador de calendário de manutenção.'),
        ('FATOR_UTILIZACAO_UGS',       N'Fator Utilização UGs', N'Engenharia · Supervisão e ajuste manual de horas das UGs.'),
        ('CONTROLE_RISCOS',            N'Controle de Riscos',   N'Engenharia · Controle de riscos e criticidade.'),
        ('LAKEHOUSE',                  N'Lakehouse',            N'Engenharia · Supervisório Industrial Lakehouse (restrito ao proprietário).');

    INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @eng, m.CODIGO, m.NOME, m.DESCRICAO, 1
    FROM @modules m
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS destino
        WHERE destino.APLICACAO_ID = @eng AND destino.CODIGO = m.CODIGO
    );

    UPDATE destino
    SET destino.NOME = m.NOME,
        destino.DESCRICAO = m.DESCRICAO,
        destino.ATIVO = 1
    FROM dbo.ENG_ACESSO_MODULOS destino
    JOIN @modules m ON m.CODIGO = destino.CODIGO
    WHERE destino.APLICACAO_ID = @eng;

    /* 3. Permissões atômicas por módulo */
    DECLARE @permissions TABLE (
        MODULO_CODIGO varchar(50) NOT NULL,
        CODIGO        varchar(80) NOT NULL,
        NOME          nvarchar(120) NOT NULL,
        DESCRICAO     nvarchar(500) NOT NULL,
        PRIMARY KEY (MODULO_CODIGO, CODIGO)
    );

    INSERT @permissions (MODULO_CODIGO, CODIGO, NOME, DESCRICAO) VALUES
        ('MANUTENCAO_CRONOGRAMA',      'VISUALIZAR',     N'Supervisão',                N'Visualiza o cronograma de manutenção e o recalculador MPP.'),
        ('MANUTENCAO_CRONOGRAMA',      'EDITAR',         N'Edição',                    N'Cria, edita, altera estado de planejamentos e aplica MPP.'),
        ('MANUTENCAO_INDICADORES',     'VISUALIZAR',     N'Supervisão',                N'Visualiza os indicadores de manutenção.'),
        ('MANUTENCAO_BACKLOG',         'VISUALIZAR',     N'Supervisão',                N'Visualiza a página de backlog de manutenção.'),
        ('MANUTENCAO_HORIMETRO_UGS',   'VISUALIZAR',     N'Supervisão',                N'Visualiza o horímetro das UGs.'),
        ('ANALISE_PARADAS',            'VISUALIZAR',     N'Supervisão',                N'Visualiza a análise de paradas.'),
        ('DESEMPENHO_DISPONIBILIDADE', 'VISUALIZAR',     N'Supervisão',                N'Visualiza projeções de disponibilidade, metas e ID Ref.'),
        ('DESEMPENHO_PROJECAO_AJI',    'VISUALIZAR',     N'Supervisão',                N'Visualiza a projeção e simulação de AjI.'),
        ('SIMULADOR_COMPARADOR',       'VISUALIZAR',     N'Supervisão',                N'Visualiza e compara cenários no Comparador Cenários.'),
        ('SIMULADOR_PLANEJAMENTO',     'VISUALIZAR',     N'Supervisão',                N'Visualiza cenários no Planejamento do Simulador ID.'),
        ('SIMULADOR_PLANEJAMENTO',     'SALVAR_CENARIO', N'Edição',                    N'Salva e edita cenários no Planejamento do Simulador ID.'),
        ('SIMULADOR_ESTOCASTICA',      'VISUALIZAR',     N'Supervisão',                N'Visualiza e executa simulações na Análise Estocástica.'),
        ('SIMULADOR_OTIMIZADOR',       'VISUALIZAR',     N'Supervisão',                N'Visualiza e executa o Otimizador de Manutenção.'),
        ('SIMULADOR_OTIMIZADOR',       'SALVAR_CENARIO', N'Edição',                    N'Salva cenários gerados pelo Otimizador de Manutenção.'),
        ('CONTROLE_RISCOS',            'VISUALIZAR',     N'Supervisão',                N'Visualiza registros de Controle de Riscos.'),
        ('CONTROLE_RISCOS',            'EDITAR',         N'Edição',                    N'Cadastra e edita registros de Controle de Riscos.');

    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @eng, m.MODULO_ID, p.CODIGO, p.NOME, p.DESCRICAO, 1
    FROM @permissions p
    JOIN dbo.ENG_ACESSO_MODULOS m
      ON m.APLICACAO_ID = @eng AND m.CODIGO = p.MODULO_CODIGO
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = m.MODULO_ID AND destino.CODIGO = p.CODIGO
    );

    /* 4. Perfis padronizados por página (Supervisão / Edição / Administrador) */
    DECLARE @roles TABLE (
        CODIGO    varchar(80) NOT NULL PRIMARY KEY,
        NOME      nvarchar(120) NOT NULL,
        DESCRICAO nvarchar(500) NOT NULL
    );

    INSERT @roles (CODIGO, NOME, DESCRICAO) VALUES
        ('MANUTENCAO_CRONOGRAMA_SUPERVISAO',     N'Supervisão',                               N'Somente visualização do Cronograma de Manutenção.'),
        ('MANUTENCAO_CRONOGRAMA_EDICAO',         N'Edição',                                   N'Visualiza e edita o Cronograma de Manutenção e aplica MPP.'),
        ('MANUTENCAO_INDICADORES_SUPERVISAO',    N'Supervisão',                               N'Visualiza os Indicadores de Manutenção.'),
        ('MANUTENCAO_BACKLOG_SUPERVISAO',        N'Supervisão',                               N'Visualiza o Backlog de Manutenção.'),
        ('MANUTENCAO_HORIMETRO_UGS_SUPERVISAO',  N'Supervisão',                               N'Visualiza o Horímetro UGs.'),
        ('ANALISE_PARADAS_SUPERVISAO',           N'Supervisão',                               N'Visualiza a Análise de Paradas.'),
        ('ANALISE_FALHAS_VISUALIZACAO',          N'Supervisão',                               N'Visualiza indicadores, gráficos e eventos em Análise de Falhas.'),
        ('ANALISE_FALHAS_EDITOR',                N'Edição',                                   N'Visualiza e edita classificações de eventos em Análise de Falhas.'),
        ('ANALISE_FALHAS_ADMINISTRADOR',         N'Administrador',                            N'Acesso completo em Análise de Falhas, incluindo edição e sincronização ONS/CCEE.'),
        ('BANCO_FALHAS_VISUALIZACAO',            N'Supervisão',                               N'Consulta eventos e classificações no Banco de Falhas.'),
        ('BANCO_FALHAS_EDITOR',                  N'Edição',                                   N'Consulta e edita classificações no Banco de Falhas.'),
        ('DESEMPENHO_DISPONIBILIDADE_SUPERVISAO',N'Supervisão',                               N'Visualiza projeções de Disponibilidade e metas.'),
        ('DESEMPENHO_PROJECAO_AJI_SUPERVISAO',   N'Supervisão',                               N'Visualiza a Projeção de AjI.'),
        ('SIMULADOR_FID_SUPERVISAO',             N'Supervisão',                               N'Visualiza o Simulador ID sem salvar cenários.'),
        ('SIMULADOR',                            N'Edição (Simulador de Cenários)',           N'Visualiza e salva cenários simulados sem alterar o planejamento oficial.'),
        ('PUBLICADOR_FID',                       N'Administrador (Efetivar no Planejamento)', N'Visualiza, salva cenários e efetiva simulações no planejamento real.'),
        ('SIMULADOR_COMPARADOR_SUPERVISAO',      N'Supervisão',                               N'Visualiza e compara cenários simulados.'),
        ('SIMULADOR_PLANEJAMENTO_SUPERVISAO',    N'Supervisão',                               N'Visualiza cenários no Planejamento do Simulador ID.'),
        ('SIMULADOR_PLANEJAMENTO_EDICAO',        N'Edição',                                   N'Visualiza e salva cenários no Planejamento do Simulador ID.'),
        ('SIMULADOR_ESTOCASTICA_SUPERVISAO',     N'Supervisão',                               N'Visualiza a Análise Estocástica.'),
        ('SIMULADOR_OTIMIZADOR_SUPERVISAO',      N'Supervisão',                               N'Visualiza o Otimizador de Manutenção.'),
        ('SIMULADOR_OTIMIZADOR_EDICAO',          N'Edição',                                   N'Visualiza e salva cenários no Otimizador de Manutenção.'),
        ('FATOR_UG_SUPERVISAO',                  N'Supervisão',                               N'Somente visualização em Fator Utilização UGs.'),
        ('FATOR_UG_CONFIGURACAO',                N'Edição (Configuração)',                    N'Visualiza e ajusta manualmente as horas das UGs.'),
        ('CONTROLE_RISCOS_SUPERVISAO',           N'Supervisão',                               N'Visualiza registros em Controle de Riscos.'),
        ('CONTROLE_RISCOS_EDICAO',               N'Edição',                                   N'Visualiza, cadastra e edita registros em Controle de Riscos.');

    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @eng, r.CODIGO, r.NOME, r.DESCRICAO, 1
    FROM @roles r
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @eng AND destino.CODIGO = r.CODIGO
    );

    UPDATE destino
    SET destino.NOME = r.NOME,
        destino.DESCRICAO = r.DESCRICAO,
        destino.ATIVO = 1
    FROM dbo.ENG_ACESSO_PERFIS destino
    JOIN @roles r ON r.CODIGO = destino.CODIGO
    WHERE destino.APLICACAO_ID = @eng;

    /* 5. Matriz Perfil -> Permissão */
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @eng
    FROM (VALUES
        ('MANUTENCAO_CRONOGRAMA_SUPERVISAO',      'MANUTENCAO_CRONOGRAMA',      'VISUALIZAR'),
        ('MANUTENCAO_CRONOGRAMA_EDICAO',          'MANUTENCAO_CRONOGRAMA',      'VISUALIZAR'),
        ('MANUTENCAO_CRONOGRAMA_EDICAO',          'MANUTENCAO_CRONOGRAMA',      'EDITAR'),
        ('MANUTENCAO_INDICADORES_SUPERVISAO',     'MANUTENCAO_INDICADORES',     'VISUALIZAR'),
        ('MANUTENCAO_BACKLOG_SUPERVISAO',         'MANUTENCAO_BACKLOG',         'VISUALIZAR'),
        ('MANUTENCAO_HORIMETRO_UGS_SUPERVISAO',   'MANUTENCAO_HORIMETRO_UGS',   'VISUALIZAR'),
        ('ANALISE_PARADAS_SUPERVISAO',            'ANALISE_PARADAS',            'VISUALIZAR'),
        ('DESEMPENHO_DISPONIBILIDADE_SUPERVISAO', 'DESEMPENHO_DISPONIBILIDADE', 'VISUALIZAR'),
        ('DESEMPENHO_PROJECAO_AJI_SUPERVISAO',    'DESEMPENHO_PROJECAO_AJI',    'VISUALIZAR'),
        ('SIMULADOR_FID_SUPERVISAO',              'SIMULADOR_FID',              'VISUALIZAR'),
        ('SIMULADOR_COMPARADOR_SUPERVISAO',       'SIMULADOR_COMPARADOR',       'VISUALIZAR'),
        ('SIMULADOR_PLANEJAMENTO_SUPERVISAO',     'SIMULADOR_PLANEJAMENTO',     'VISUALIZAR'),
        ('SIMULADOR_PLANEJAMENTO_EDICAO',         'SIMULADOR_PLANEJAMENTO',     'VISUALIZAR'),
        ('SIMULADOR_PLANEJAMENTO_EDICAO',         'SIMULADOR_PLANEJAMENTO',     'SALVAR_CENARIO'),
        ('SIMULADOR_ESTOCASTICA_SUPERVISAO',      'SIMULADOR_ESTOCASTICA',      'VISUALIZAR'),
        ('SIMULADOR_OTIMIZADOR_SUPERVISAO',       'SIMULADOR_OTIMIZADOR',       'VISUALIZAR'),
        ('SIMULADOR_OTIMIZADOR_EDICAO',           'SIMULADOR_OTIMIZADOR',       'VISUALIZAR'),
        ('SIMULADOR_OTIMIZADOR_EDICAO',           'SIMULADOR_OTIMIZADOR',       'SALVAR_CENARIO'),
        ('CONTROLE_RISCOS_SUPERVISAO',            'CONTROLE_RISCOS',            'VISUALIZAR'),
        ('CONTROLE_RISCOS_EDICAO',                'CONTROLE_RISCOS',            'VISUALIZAR'),
        ('CONTROLE_RISCOS_EDICAO',                'CONTROLE_RISCOS',            'EDITAR')
    ) mapa (PERFIL_CODIGO, MODULO_CODIGO, PERMISSAO_CODIGO)
    JOIN dbo.ENG_ACESSO_PERFIS perfil
      ON perfil.APLICACAO_ID = @eng AND perfil.CODIGO = mapa.PERFIL_CODIGO
    JOIN dbo.ENG_ACESSO_MODULOS modulo
      ON modulo.APLICACAO_ID = @eng AND modulo.CODIGO = mapa.MODULO_CODIGO
    JOIN dbo.ENG_ACESSO_PERMISSOES permissao
      ON permissao.APLICACAO_ID = @eng AND permissao.MODULO_ID = modulo.MODULO_ID AND permissao.CODIGO = mapa.PERMISSAO_CODIGO
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES existente
        WHERE existente.PERFIL_ID = perfil.PERFIL_ID
          AND existente.PERMISSAO_ID = permissao.PERMISSAO_ID
    );

    /* 6. Migração de concessões de usuários e grupos (preserva aplicações antigas intactas) */
    DECLARE @migrationMap TABLE (
        SRC_APP          varchar(50) NOT NULL,
        SRC_MOD          varchar(50) NOT NULL,
        DST_MOD          varchar(50) NOT NULL,
        VIEW_ROLE        varchar(80) NOT NULL,
        EDIT_PERM        varchar(80) NULL,
        EDIT_ROLE        varchar(80) NULL
    );

    INSERT @migrationMap (SRC_APP, SRC_MOD, DST_MOD, VIEW_ROLE, EDIT_PERM, EDIT_ROLE) VALUES
        ('PLANEJAMENTO',    'GERAL',         'MANUTENCAO_CRONOGRAMA',      'MANUTENCAO_CRONOGRAMA_SUPERVISAO',      'EDITAR',         'MANUTENCAO_CRONOGRAMA_EDICAO'),
        ('PLANEJAMENTO',    'GERAL',         'MANUTENCAO_INDICADORES',     'MANUTENCAO_INDICADORES_SUPERVISAO',     NULL,             NULL),
        ('PLANEJAMENTO',    'GERAL',         'MANUTENCAO_BACKLOG',         'MANUTENCAO_BACKLOG_SUPERVISAO',         NULL,             NULL),
        ('PLANEJAMENTO',    'GERAL',         'MANUTENCAO_HORIMETRO_UGS',   'MANUTENCAO_HORIMETRO_UGS_SUPERVISAO',   NULL,             NULL),
        ('PLANEJAMENTO',    'GERAL',         'ANALISE_PARADAS',            'ANALISE_PARADAS_SUPERVISAO',            NULL,             NULL),
        ('KPIS',            'GERAL',         'DESEMPENHO_DISPONIBILIDADE', 'DESEMPENHO_DISPONIBILIDADE_SUPERVISAO', NULL,             NULL),
        ('KPIS',            'GERAL',         'DESEMPENHO_PROJECAO_AJI',    'DESEMPENHO_PROJECAO_AJI_SUPERVISAO',    NULL,             NULL),
        ('CONTROLE_RISCOS', 'GERAL',         'CONTROLE_RISCOS',            'CONTROLE_RISCOS_SUPERVISAO',            'EDITAR',         'CONTROLE_RISCOS_EDICAO'),
        ('ENGENHARIA',      'SIMULADOR_FID', 'SIMULADOR_COMPARADOR',       'SIMULADOR_COMPARADOR_SUPERVISAO',       NULL,             NULL),
        ('ENGENHARIA',      'SIMULADOR_FID', 'SIMULADOR_PLANEJAMENTO',     'SIMULADOR_PLANEJAMENTO_SUPERVISAO',     'SALVAR_CENARIO', 'SIMULADOR_PLANEJAMENTO_EDICAO'),
        ('ENGENHARIA',      'SIMULADOR_FID', 'SIMULADOR_ESTOCASTICA',      'SIMULADOR_ESTOCASTICA_SUPERVISAO',      NULL,             NULL),
        ('ENGENHARIA',      'SIMULADOR_FID', 'SIMULADOR_OTIMIZADOR',       'SIMULADOR_OTIMIZADOR_SUPERVISAO',       'SALVAR_CENARIO', 'SIMULADOR_OTIMIZADOR_EDICAO'),
        ('ENGENHARIA',      'SIMULADOR_FID', 'DESEMPENHO_PROJECAO_AJI',    'DESEMPENHO_PROJECAO_AJI_SUPERVISAO',    NULL,             NULL);

    /* 6a. Concessões individuais por usuário/UHE */
    DECLARE @userSrcGrants TABLE (
        FUNCIONARIO_COD bigint NOT NULL,
        DST_MODULO_ID   int NOT NULL,
        UP_COD          int NOT NULL,
        VALIDO_DE       datetime2(0) NULL,
        VALIDO_ATE      datetime2(0) NULL,
        BLOQUEADO       bit NOT NULL,
        ATIVO           bit NOT NULL,
        TARGET_ROLE_ID  int NOT NULL
    );

    INSERT @userSrcGrants (FUNCIONARIO_COD, DST_MODULO_ID, UP_COD, VALIDO_DE, VALIDO_ATE, BLOQUEADO, ATIVO, TARGET_ROLE_ID)
    SELECT
        g.FUNCIONARIO_COD,
        dstMod.MODULO_ID,
        g.UP_COD,
        MIN(g.VALIDO_DE),
        MAX(g.VALIDO_ATE),
        CAST(MAX(CAST(g.BLOQUEADO AS int)) AS bit),
        CAST(MIN(CAST(g.ATIVO AS int)) AS bit),
        CASE
            WHEN mm.EDIT_ROLE IS NOT NULL AND MAX(CASE WHEN p.CODIGO = mm.EDIT_PERM THEN 1 ELSE 0 END) = 1
                THEN editRole.PERFIL_ID
            ELSE viewRole.PERFIL_ID
        END
    FROM @migrationMap mm
    JOIN dbo.ENG_ACESSO_APLICACOES srcApp ON srcApp.CODIGO = mm.SRC_APP AND srcApp.ATIVO = 1
    JOIN dbo.ENG_ACESSO_MODULOS srcMod ON srcMod.APLICACAO_ID = srcApp.APLICACAO_ID AND srcMod.CODIGO = mm.SRC_MOD AND srcMod.ATIVO = 1
    JOIN dbo.ENG_ACESSO_MODULOS dstMod ON dstMod.APLICACAO_ID = @eng AND dstMod.CODIGO = mm.DST_MOD
    JOIN dbo.ENG_ACESSO_PERFIS viewRole ON viewRole.APLICACAO_ID = @eng AND viewRole.CODIGO = mm.VIEW_ROLE
    LEFT JOIN dbo.ENG_ACESSO_PERFIS editRole ON editRole.APLICACAO_ID = @eng AND editRole.CODIGO = mm.EDIT_ROLE
    JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
      ON g.APLICACAO_ID = srcApp.APLICACAO_ID
     AND (
         g.MODULO_ID = srcMod.MODULO_ID
         OR (g.MODULO_ID IS NULL AND NOT EXISTS (
             SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE spec
             WHERE spec.FUNCIONARIO_COD = g.FUNCIONARIO_COD
               AND spec.APLICACAO_ID = srcApp.APLICACAO_ID
               AND spec.MODULO_ID = srcMod.MODULO_ID
               AND spec.UP_COD = g.UP_COD
         ))
     )
    JOIN dbo.ENG_ACESSO_USUARIO_PERFIS up
      ON up.USUARIO_APLICACAO_UHE_ID = g.USUARIO_APLICACAO_UHE_ID
     AND up.APLICACAO_ID = srcApp.APLICACAO_ID
    JOIN dbo.ENG_ACESSO_PERFIS r
      ON r.PERFIL_ID = up.PERFIL_ID AND r.APLICACAO_ID = srcApp.APLICACAO_ID AND r.ATIVO = 1
    JOIN dbo.ENG_ACESSO_PERFIL_PERMISSOES rp
      ON rp.PERFIL_ID = r.PERFIL_ID AND rp.APLICACAO_ID = srcApp.APLICACAO_ID
    JOIN dbo.ENG_ACESSO_PERMISSOES p
      ON p.PERMISSAO_ID = rp.PERMISSAO_ID AND p.MODULO_ID = srcMod.MODULO_ID AND p.ATIVO = 1
    GROUP BY g.FUNCIONARIO_COD, dstMod.MODULO_ID, g.UP_COD, mm.EDIT_ROLE, editRole.PERFIL_ID, viewRole.PERFIL_ID
    HAVING MAX(CASE WHEN p.CODIGO = 'VISUALIZAR' THEN 1 ELSE 0 END) = 1;

    INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD, APLICACAO_ID, MODULO_ID, UP_COD, VALIDO_DE, VALIDO_ATE, BLOQUEADO, ATIVO)
    SELECT
        s.FUNCIONARIO_COD,
        @eng,
        s.DST_MODULO_ID,
        s.UP_COD,
        MIN(s.VALIDO_DE),
        MAX(s.VALIDO_ATE),
        CAST(MAX(CAST(s.BLOQUEADO AS int)) AS bit),
        CAST(MIN(CAST(s.ATIVO AS int)) AS bit)
    FROM @userSrcGrants s
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE dest
        WHERE dest.FUNCIONARIO_COD = s.FUNCIONARIO_COD
          AND dest.APLICACAO_ID = @eng
          AND dest.MODULO_ID = s.DST_MODULO_ID
          AND dest.UP_COD = s.UP_COD
    )
    GROUP BY s.FUNCIONARIO_COD, s.DST_MODULO_ID, s.UP_COD;

    INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID, PERFIL_ID, APLICACAO_ID)
    SELECT DISTINCT dest.USUARIO_APLICACAO_UHE_ID, s.TARGET_ROLE_ID, @eng
    FROM @userSrcGrants s
    JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE dest
      ON dest.FUNCIONARIO_COD = s.FUNCIONARIO_COD
     AND dest.APLICACAO_ID = @eng
     AND dest.MODULO_ID = s.DST_MODULO_ID
     AND dest.UP_COD = s.UP_COD
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
        WHERE up.USUARIO_APLICACAO_UHE_ID = dest.USUARIO_APLICACAO_UHE_ID
          AND up.PERFIL_ID = s.TARGET_ROLE_ID
    );

    /* 6b. Concessões de grupos (ENG_ACESSO_GRUPO_PERFIS) */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_PERFIS', N'U') IS NOT NULL
    BEGIN
        INSERT dbo.ENG_ACESSO_GRUPO_PERFIS (GRUPO_ID, APLICACAO_ID, MODULO_ID, UP_COD, PERFIL_ID)
        SELECT DISTINCT
            gp.GRUPO_ID,
            @eng,
            dstMod.MODULO_ID,
            gp.UP_COD,
            CASE
                WHEN mm.EDIT_ROLE IS NOT NULL AND MAX(CASE WHEN p.CODIGO = mm.EDIT_PERM THEN 1 ELSE 0 END) = 1
                    THEN editRole.PERFIL_ID
                ELSE viewRole.PERFIL_ID
            END
        FROM @migrationMap mm
        JOIN dbo.ENG_ACESSO_APLICACOES srcApp ON srcApp.CODIGO = mm.SRC_APP AND srcApp.ATIVO = 1
        JOIN dbo.ENG_ACESSO_MODULOS srcMod ON srcMod.APLICACAO_ID = srcApp.APLICACAO_ID AND srcMod.CODIGO = mm.SRC_MOD AND srcMod.ATIVO = 1
        JOIN dbo.ENG_ACESSO_MODULOS dstMod ON dstMod.APLICACAO_ID = @eng AND dstMod.CODIGO = mm.DST_MOD
        JOIN dbo.ENG_ACESSO_PERFIS viewRole ON viewRole.APLICACAO_ID = @eng AND viewRole.CODIGO = mm.VIEW_ROLE
        LEFT JOIN dbo.ENG_ACESSO_PERFIS editRole ON editRole.APLICACAO_ID = @eng AND editRole.CODIGO = mm.EDIT_ROLE
        JOIN dbo.ENG_ACESSO_GRUPO_PERFIS gp
          ON gp.APLICACAO_ID = srcApp.APLICACAO_ID AND gp.MODULO_ID = srcMod.MODULO_ID
        JOIN dbo.ENG_ACESSO_PERFIS r
          ON r.PERFIL_ID = gp.PERFIL_ID AND r.APLICACAO_ID = srcApp.APLICACAO_ID AND r.ATIVO = 1
        JOIN dbo.ENG_ACESSO_PERFIL_PERMISSOES rp
          ON rp.PERFIL_ID = r.PERFIL_ID AND rp.APLICACAO_ID = srcApp.APLICACAO_ID
        JOIN dbo.ENG_ACESSO_PERMISSOES p
          ON p.PERMISSAO_ID = rp.PERMISSAO_ID AND p.MODULO_ID = srcMod.MODULO_ID AND p.ATIVO = 1
        GROUP BY gp.GRUPO_ID, dstMod.MODULO_ID, gp.UP_COD, mm.EDIT_ROLE, editRole.PERFIL_ID, viewRole.PERFIL_ID
        HAVING MAX(CASE WHEN p.CODIGO = 'VISUALIZAR' THEN 1 ELSE 0 END) = 1
           AND NOT EXISTS (
               SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_PERFIS dest
               WHERE dest.GRUPO_ID = gp.GRUPO_ID
                 AND dest.APLICACAO_ID = @eng
                 AND dest.MODULO_ID = dstMod.MODULO_ID
                 AND ((dest.UP_COD IS NULL AND gp.UP_COD IS NULL) OR dest.UP_COD = gp.UP_COD)
                 AND dest.PERFIL_ID = CASE
                     WHEN mm.EDIT_ROLE IS NOT NULL AND MAX(CASE WHEN p.CODIGO = mm.EDIT_PERM THEN 1 ELSE 0 END) = 1
                         THEN editRole.PERFIL_ID
                     ELSE viewRole.PERFIL_ID
                 END
           );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 033: Cadastra a permissão individual SAGER_IMPORTAR ("Importar SAGER / Prévia de fechamento")
 * na aplicação KPIS / módulo GERAL, com perfil dedicado SAGER_PREVIA (sem conceder VISUALIZAR,
 * garantindo que a permissão SAGER não amplie o escopo de UHEs e permaneça desabilitada por padrão
 * para todos os usuários existentes, inclusive administradores).
 */

DECLARE @kpis int = (SELECT APLICACAO_ID FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'KPIS');

IF @kpis IS NULL
BEGIN
    INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES ('KPIS', N'Indicadores Operacionais', N'Indicadores de disponibilidade, projeções e metas.', 1);
    SET @kpis = CONVERT(int, SCOPE_IDENTITY());
END;

DECLARE @geral int = (
    SELECT MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @kpis AND CODIGO = 'GERAL'
);

IF @geral IS NULL
BEGIN
    INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (@kpis, 'GERAL', N'Indicadores', N'Módulo geral de indicadores de disponibilidade.', 1);
    SET @geral = CONVERT(int, SCOPE_IDENTITY());
END;

IF NOT EXISTS (
    SELECT 1
    FROM dbo.ENG_ACESSO_PERMISSOES
    WHERE APLICACAO_ID = @kpis AND MODULO_ID = @geral AND CODIGO = 'SAGER_IMPORTAR'
)
BEGIN
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @kpis,
        @geral,
        'SAGER_IMPORTAR',
        N'Importar SAGER / Prévia de fechamento',
        N'Permite importar arquivo XLSX bruto do SAGER para simular prévia local de fechamento na página de Indicadores (sem gravar no banco).',
        1
    );
END
ELSE
BEGIN
    UPDATE dbo.ENG_ACESSO_PERMISSOES
    SET NOME = N'Importar SAGER / Prévia de fechamento',
        DESCRICAO = N'Permite importar arquivo XLSX bruto do SAGER para simular prévia local de fechamento na página de Indicadores (sem gravar no banco).',
        ATIVO = 1
    WHERE APLICACAO_ID = @kpis AND MODULO_ID = @geral AND CODIGO = 'SAGER_IMPORTAR';
END;

IF NOT EXISTS (
    SELECT 1
    FROM dbo.ENG_ACESSO_PERFIS
    WHERE APLICACAO_ID = @kpis AND CODIGO = 'SAGER_PREVIA'
)
BEGIN
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @kpis,
        'SAGER_PREVIA',
        N'Importar SAGER / Prévia de fechamento',
        N'Habilita exclusivamente a importação local de prévia SAGER para as UHEs já autorizadas em KPIS (não concede acesso a novas UHEs).',
        1
    );
END;

DECLARE @perfil int = (SELECT PERFIL_ID FROM dbo.ENG_ACESSO_PERFIS WHERE APLICACAO_ID = @kpis AND CODIGO = 'SAGER_PREVIA');
DECLARE @permissao int = (
    SELECT PERMISSAO_ID
    FROM dbo.ENG_ACESSO_PERMISSOES
    WHERE APLICACAO_ID = @kpis AND MODULO_ID = @geral AND CODIGO = 'SAGER_IMPORTAR'
);

IF @perfil IS NOT NULL AND @permissao IS NOT NULL
   AND NOT EXISTS (
       SELECT 1
       FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES
       WHERE PERFIL_ID = @perfil AND PERMISSAO_ID = @permissao
   )
BEGIN
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    VALUES (@perfil, @permissao, @kpis);
END;

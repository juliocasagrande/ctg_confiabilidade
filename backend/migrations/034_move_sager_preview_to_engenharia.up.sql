SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 034: Move a permissão individual SAGER_IMPORTAR e o perfil SAGER_PREVIA
 * da aplicação KPIS/GERAL para um módulo dedicado PREVIA_SAGER ("Prévia SAGER")
 * dentro da aplicação ENGENHARIA.
 */

DECLARE @eng int = (SELECT APLICACAO_ID FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ENGENHARIA');

IF @eng IS NULL
BEGIN
    INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES ('ENGENHARIA', N'Engenharia', N'Ferramentas de engenharia, confiabilidade e simulações.', 1);
    SET @eng = CONVERT(int, SCOPE_IDENTITY());
END;

/* Remove cadastro anterior sob KPIS (migration 033) */
DECLARE @oldKpis int = (SELECT APLICACAO_ID FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'KPIS');
IF @oldKpis IS NOT NULL
BEGIN
    DECLARE @oldPerfil int = (SELECT PERFIL_ID FROM dbo.ENG_ACESSO_PERFIS WHERE APLICACAO_ID = @oldKpis AND CODIGO = 'SAGER_PREVIA');
    DECLARE @oldPerm int = (SELECT PERMISSAO_ID FROM dbo.ENG_ACESSO_PERMISSOES WHERE APLICACAO_ID = @oldKpis AND CODIGO = 'SAGER_IMPORTAR');
    IF @oldPerfil IS NOT NULL
    BEGIN
        DELETE FROM dbo.ENG_ACESSO_GRUPO_PERFIS WHERE PERFIL_ID = @oldPerfil;
        DELETE FROM dbo.ENG_ACESSO_USUARIO_PERFIS WHERE PERFIL_ID = @oldPerfil;
        DELETE FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES WHERE PERFIL_ID = @oldPerfil;
        DELETE FROM dbo.ENG_ACESSO_PERFIS WHERE PERFIL_ID = @oldPerfil;
    END;
    IF @oldPerm IS NOT NULL
    BEGIN
        DELETE FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES WHERE PERMISSAO_ID = @oldPerm;
        DELETE FROM dbo.ENG_ACESSO_PERMISSOES WHERE PERMISSAO_ID = @oldPerm;
    END;
END;

DECLARE @mod int = (
    SELECT MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @eng AND CODIGO = 'PREVIA_SAGER'
);

IF @mod IS NULL
BEGIN
    INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @eng,
        'PREVIA_SAGER',
        N'Prévia SAGER',
        N'Importação local de arquivo XLSX bruto do SAGER na página de Indicadores (Disponibilidade), sem gravação no banco.',
        1
    );
    SET @mod = CONVERT(int, SCOPE_IDENTITY());
END
ELSE
BEGIN
    UPDATE dbo.ENG_ACESSO_MODULOS
    SET NOME = N'Prévia SAGER',
        DESCRICAO = N'Importação local de arquivo XLSX bruto do SAGER na página de Indicadores (Disponibilidade), sem gravação no banco.',
        ATIVO = 1
    WHERE MODULO_ID = @mod;
END;

IF NOT EXISTS (
    SELECT 1
    FROM dbo.ENG_ACESSO_PERMISSOES
    WHERE APLICACAO_ID = @eng AND MODULO_ID = @mod AND CODIGO = 'SAGER_IMPORTAR'
)
BEGIN
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @eng,
        @mod,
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
    WHERE APLICACAO_ID = @eng AND MODULO_ID = @mod AND CODIGO = 'SAGER_IMPORTAR';
END;

IF NOT EXISTS (
    SELECT 1
    FROM dbo.ENG_ACESSO_PERFIS
    WHERE APLICACAO_ID = @eng AND CODIGO = 'SAGER_PREVIA'
)
BEGIN
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @eng,
        'SAGER_PREVIA',
        N'Importar SAGER / Prévia de fechamento',
        N'Habilita exclusivamente a importação local de prévia SAGER para as UHEs já autorizadas em Indicadores (KPIS).',
        1
    );
END;

DECLARE @perfil int = (SELECT PERFIL_ID FROM dbo.ENG_ACESSO_PERFIS WHERE APLICACAO_ID = @eng AND CODIGO = 'SAGER_PREVIA');
DECLARE @permissao int = (
    SELECT PERMISSAO_ID
    FROM dbo.ENG_ACESSO_PERMISSOES
    WHERE APLICACAO_ID = @eng AND MODULO_ID = @mod AND CODIGO = 'SAGER_IMPORTAR'
);

IF @perfil IS NOT NULL AND @permissao IS NOT NULL
   AND NOT EXISTS (
       SELECT 1
       FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES
       WHERE PERFIL_ID = @perfil AND PERMISSAO_ID = @permissao
   )
BEGIN
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    VALUES (@perfil, @permissao, @eng);
END;

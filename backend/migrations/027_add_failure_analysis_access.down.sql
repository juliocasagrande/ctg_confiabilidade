SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Rollback Migration 027: remove o módulo ANALISE_FALHAS e seus perfis/permissões/concessões
 * sob a aplicação ENGENHARIA.
 */

DECLARE @EngenhariaId int;
DECLARE @ModAnaliseFalhasId int;

SELECT @EngenhariaId = APLICACAO_ID
FROM dbo.ENG_ACESSO_APLICACOES
WHERE CODIGO = 'ENGENHARIA';

IF @EngenhariaId IS NOT NULL
BEGIN
    SELECT @ModAnaliseFalhasId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'ANALISE_FALHAS';

    IF @ModAnaliseFalhasId IS NOT NULL
    BEGIN
        DELETE up
        FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
        INNER JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
            ON g.USUARIO_APLICACAO_UHE_ID = up.USUARIO_APLICACAO_UHE_ID
        WHERE g.APLICACAO_ID = @EngenhariaId
          AND g.MODULO_ID = @ModAnaliseFalhasId;

        DELETE FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE
        WHERE APLICACAO_ID = @EngenhariaId
          AND MODULO_ID = @ModAnaliseFalhasId;

        DELETE up
        FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
        INNER JOIN dbo.ENG_ACESSO_PERFIS r ON r.PERFIL_ID = up.PERFIL_ID
        WHERE r.APLICACAO_ID = @EngenhariaId
          AND r.CODIGO IN ('ANALISE_FALHAS_VISUALIZACAO', 'ANALISE_FALHAS_EDITOR', 'ANALISE_FALHAS_ADMINISTRADOR');

        IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_PERFIS', N'U') IS NOT NULL
        BEGIN
            EXEC sys.sp_executesql N'
                DELETE gp
                FROM dbo.ENG_ACESSO_GRUPO_PERFIS gp
                INNER JOIN dbo.ENG_ACESSO_PERFIS r ON r.PERFIL_ID = gp.PERFIL_ID
                WHERE r.APLICACAO_ID = @EngenhariaId
                  AND r.CODIGO IN (''ANALISE_FALHAS_VISUALIZACAO'', ''ANALISE_FALHAS_EDITOR'', ''ANALISE_FALHAS_ADMINISTRADOR'');
            ', N'@EngenhariaId int', @EngenhariaId;
        END;

        IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_ESCOPO', N'U') IS NOT NULL
        BEGIN
            EXEC sys.sp_executesql N'
                DELETE FROM dbo.ENG_ACESSO_GRUPO_ESCOPO
                WHERE APLICACAO_ID = @EngenhariaId
                  AND MODULO_ID = @ModAnaliseFalhasId;
            ', N'@EngenhariaId int, @ModAnaliseFalhasId int', @EngenhariaId, @ModAnaliseFalhasId;
        END;

        DELETE rp
        FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES rp
        INNER JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID = rp.PERMISSAO_ID
        WHERE p.APLICACAO_ID = @EngenhariaId
          AND p.MODULO_ID = @ModAnaliseFalhasId;

        DELETE FROM dbo.ENG_ACESSO_PERFIS
        WHERE APLICACAO_ID = @EngenhariaId
          AND CODIGO IN ('ANALISE_FALHAS_VISUALIZACAO', 'ANALISE_FALHAS_EDITOR', 'ANALISE_FALHAS_ADMINISTRADOR');

        DELETE FROM dbo.ENG_ACESSO_PERMISSOES
        WHERE APLICACAO_ID = @EngenhariaId
          AND MODULO_ID = @ModAnaliseFalhasId;

        DELETE FROM dbo.ENG_ACESSO_MODULOS
        WHERE MODULO_ID = @ModAnaliseFalhasId;
    END;
END;

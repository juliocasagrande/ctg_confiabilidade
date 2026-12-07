SET NOCOUNT ON;
SET XACT_ABORT ON;

BEGIN TRY
  BEGIN TRANSACTION;

  DROP VIEW IF EXISTS dbo.ENG_ACESSO_PERMISSOES_GRUPO;

  -- Bloqueia alterações concorrentes durante a verificação. Se houver dados,
  -- a reaplicação da migração reativa os grupos com a configuração gravada.
  DECLARE @keepData bit=0;

  IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPOS', N'U') IS NOT NULL
    EXEC sys.sp_executesql N'IF EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_GRUPOS WITH (TABLOCKX,HOLDLOCK)) SET @keepData=1;',
      N'@keepData bit OUTPUT', @keepData OUTPUT;

  IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_USUARIOS', N'U') IS NOT NULL
    EXEC sys.sp_executesql N'IF EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_USUARIOS WITH (TABLOCKX,HOLDLOCK)) SET @keepData=1;',
      N'@keepData bit OUTPUT', @keepData OUTPUT;

  IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_PERFIS', N'U') IS NOT NULL
    EXEC sys.sp_executesql N'IF EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_PERFIS WITH (TABLOCKX,HOLDLOCK)) SET @keepData=1;',
      N'@keepData bit OUTPUT', @keepData OUTPUT;

  IF @keepData=0 BEGIN
    DROP TABLE IF EXISTS dbo.ENG_ACESSO_GRUPO_PERFIS;
    DROP TABLE IF EXISTS dbo.ENG_ACESSO_GRUPO_USUARIOS;
    DROP TABLE IF EXISTS dbo.ENG_ACESSO_GRUPOS;
  END;

  COMMIT TRANSACTION;
  SELECT @keepData AS groupsPreserved;
END TRY
BEGIN CATCH
  IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;

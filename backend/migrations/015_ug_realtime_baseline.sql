-- Base durável de integração PI. Não altera fatores ou modos já configurados.
IF OBJECT_ID('dbo.PLAN_MPP_CONFIG_UG', 'U') IS NULL
  THROW 50001, 'Execute primeiro as migrações MPP 008 e 014.', 1;
GO
IF COL_LENGTH('dbo.PLAN_MPP_CONFIG_UG', 'PI_BASELINE_JSON') IS NULL
  ALTER TABLE dbo.PLAN_MPP_CONFIG_UG ADD PI_BASELINE_JSON NVARCHAR(MAX) NULL;
GO

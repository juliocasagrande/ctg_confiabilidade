SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.fin_execucoes_snapshot', N'U') IS NOT NULL
  DROP TABLE dbo.fin_execucoes_snapshot;

IF OBJECT_ID(N'dbo.fin_auditoria_alteracoes', N'U') IS NOT NULL
  DROP TABLE dbo.fin_auditoria_alteracoes;

IF OBJECT_ID(N'dbo.fin_aji_ciclos', N'U') IS NOT NULL
  DROP TABLE dbo.fin_aji_ciclos;

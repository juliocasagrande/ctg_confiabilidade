SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 028: adiciona o estado 'Em andamento' na tabela dbo.PLAN_MANUTENCAO_ESTADOS.
 * Idempotente: não duplica caso o registro já exista.
 */
IF NOT EXISTS (
    SELECT 1
    FROM dbo.PLAN_MANUTENCAO_ESTADOS
    WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'EM ANDAMENTO'
)
BEGIN
    DECLARE @NextEstadoId int = ISNULL((SELECT MAX(ESTADO_ID) FROM dbo.PLAN_MANUTENCAO_ESTADOS), 0) + 1;
    INSERT INTO dbo.PLAN_MANUTENCAO_ESTADOS (ESTADO_ID, ESTADO_NOME)
    VALUES (@NextEstadoId, N'Em andamento');
END;

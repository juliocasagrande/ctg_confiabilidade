SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Rollback Migration 028: remove o estado 'Em andamento' de dbo.PLAN_MANUTENCAO_ESTADOS
 * somente se não houver períodos referenciando este estado.
 */
DELETE E
FROM dbo.PLAN_MANUTENCAO_ESTADOS AS E
WHERE UPPER(LTRIM(RTRIM(E.ESTADO_NOME))) = N'EM ANDAMENTO'
  AND NOT EXISTS (
      SELECT 1
      FROM dbo.PLAN_MANUTENCAO_PERIODO AS P
      WHERE P.ESTADO_ID = E.ESTADO_ID
  );

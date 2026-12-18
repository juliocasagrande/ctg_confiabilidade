SET NOCOUNT ON;
SET XACT_ABORT ON;

UPDATE dbo.fin_aji_ciclos
SET gag_brl_ano = 453967355.49,
    updated_at = SYSUTCDATETIME(),
    updated_by = N'MIGRATION_032'
OUTPUT 'fin_aji_ciclos',
       CONCAT(inserted.cod_ceg, '|', CONVERT(char(10), inserted.ciclo_inicio, 23), '|v', inserted.versao),
       'gag_brl_ano',
       CONVERT(nvarchar(40), deleted.gag_brl_ano),
       CONVERT(nvarchar(40), inserted.gag_brl_ano),
       N'Correção da GAG de Ilha Solteira para o ciclo 2026/27 conforme planilha de referência',
       N'MIGRATION_032'
INTO dbo.fin_auditoria_alteracoes (
  tabela, registro_chave, campo, valor_anterior, valor_novo, motivo_ato, usuario
)
WHERE cod_ceg = 'UHE.PH.SP.001120-7.01'
  AND ciclo_inicio = '2026-07-01'
  AND is_ativo = 1
  AND gag_brl_ano = 464379322.27;

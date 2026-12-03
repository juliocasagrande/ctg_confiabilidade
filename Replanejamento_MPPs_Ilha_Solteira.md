# Replanejamento de Manutenções MPP0, MPP1 e MPP2 — UHE Ilha Solteira (2027–2046)

- **Horizonte de replanejamento:** `01/01/2027` a `31/12/2046`
- **Base de comparação:** `Catalogo_Manutencoes_Ilha_Solteira.xlsx` (aba `Ilha Solteira`, 87 MPPs com término em ou após 2027, sendo 1 em andamento iniciada em 2026 na UG-17)
- **Base de consulta (somente leitura):** Banco SQL Server de Engenharia (`dbo.PLAN_HORIMETRO_MANUTENCOES`, `dbo.vPLAN_HORIMETROS`, `dbo.PLAN_MANUTENCAO`, `dbo.PLAN_MANUTENCAO_PERIODO`, `dbo.PLAN_MPP_CONFIG_UG`, `dbo.PLAN_MPP_CONFIG_UHE`, `dbo.PERF_ONS_PARAMETROS`, `dbo.PERF_ONS_SAGER_PARAMETROS`, `dbo.PERF_SIMULACAO_CENARIO_EVENTO`)
- **Resumo das alterações:** **133** alterações (**89** inclusões, **40** reprogramações, **0** ajustes exclusivos de duração, **4** retiradas). **42** MPPs existentes no catálogo foram preservadas sem alteração (excluídas da tabela abaixo), além da parada em andamento `MPP1+RTVX` da UG-17 (linha 4858, 17/08/2026 a 05/02/2027). Total no plano revisado (2027–2046): **171** MPPs programadas + 1 em andamento.

---

## 1. Tabela de Alterações Necessárias

| UG | MPP | Ação | Linha XLSX | Início atual | Término atual | Novo início | Novo término | Motivo |
| -- | --- | ---- | ---------- | ------------ | ------------- | ----------- | ------------ | ------ |
| UG-01 | MPP0 | INCLUIR | — | — | — | 25/01/2031 | 29/01/2031 | Intervalo entre manutenções excedia 30 meses (limite 25/01/2031) |
| UG-01 | MPP0 | INCLUIR | — | — | — | 30/07/2033 | 03/08/2033 | Intervalo entre manutenções excedia 30 meses (limite 30/07/2033) |
| UG-01 | MPP0 | INCLUIR | — | — | — | 06/10/2039 | 10/10/2039 | Intervalo entre manutenções excedia 30 meses (limite 06/10/2039) |
| UG-01 | MPP0 | INCLUIR | — | — | — | 11/04/2042 | 15/04/2042 | Intervalo entre manutenções excedia 30 meses (limite 11/04/2042) |
| UG-01 | MPP0 | INCLUIR | — | — | — | 22/09/2045 | 26/09/2045 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 22/09/2045) |
| UG-02 | MPP0 | INCLUIR | — | — | — | 13/02/2032 | 17/02/2032 | Intervalo entre manutenções excedia 30 meses (limite 13/02/2032) |
| UG-02 | MPP2 | REPROGRAMAR | 5199 | 01/09/2037 | 30/10/2037 | 06/08/2037 | 04/10/2037 | Intervalo desde manutenção anterior excedia 30 meses (limite 06/08/2037) por 26 dia(s); antecipada para cumprir janela |
| UG-02 | MPP0 | INCLUIR | — | — | — | 05/04/2040 | 09/04/2040 | Intervalo entre manutenções excedia 30 meses (limite 05/04/2040) |
| UG-02 | MPP0 | INCLUIR | — | — | — | 10/10/2042 | 14/10/2042 | Intervalo entre manutenções excedia 30 meses (limite 10/10/2042) |
| UG-02 | MPP1 | INCLUIR | — | — | — | 15/04/2045 | 29/04/2045 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 08/10/2045); alinhada ao limite de 30 meses (15/04/2045) |
| UG-03 | MPP0 | REPROGRAMAR | 4882 | 15/02/2027 | 19/02/2027 | 01/01/2027 | 05/01/2027 | Prazo de 30 meses venceu antes de 2027 (23/10/2026); antecipada para 1ª janela livre em 2027; preservado escopo combinado (MPP0+Manutenção bienal SMF, 5d) |
| UG-03 | MPP2 | REPROGRAMAR | 5010 | 01/02/2030 | 01/04/2030 | 06/07/2029 | 03/09/2029 | Excedia limite de 90.000 h efetivas (03/10/2029); alinhada ao limite de 30 meses (06/07/2029) |
| UG-03 | MPP0 | REPROGRAMAR | 5064 | 18/06/2032 | 22/06/2032 | 04/03/2032 | 08/03/2032 | Intervalo excedia 30 meses (limite 04/03/2032) |
| UG-03 | MPP1 | REPROGRAMAR | 5146 | 01/10/2035 | 15/10/2035 | 09/09/2034 | 23/09/2034 | Excedia limite de 45.000 h efetivas (27/11/2034); alinhada ao limite de 30 meses (09/09/2034) |
| UG-03 | MPP0 | REPROGRAMAR | 5222 | 01/04/2038 | 05/04/2038 | 24/03/2037 | 28/03/2037 | Intervalo excedia 30 meses (limite 24/03/2037) |
| UG-03 | MPP2 | REPROGRAMAR | 5238 | 05/04/2041 | 03/06/2041 | 29/09/2039 | 27/11/2039 | Excedia limite de 90.000 h efetivas (19/02/2040); alinhada ao limite de 30 meses (29/09/2039) |
| UG-03 | MPP0 | INCLUIR | — | — | — | 28/05/2042 | 01/06/2042 | Intervalo entre manutenções excedia 30 meses (limite 28/05/2042) |
| UG-03 | MPP1 | INCLUIR | — | — | — | 02/12/2044 | 16/12/2044 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 19/02/2045); alinhada ao limite de 30 meses (02/12/2044) |
| UG-04 | MPP0 | INCLUIR | — | — | — | 12/06/2028 | 16/06/2028 | Intervalo entre manutenções excedia 30 meses (limite 12/06/2028) |
| UG-04 | MPP2 | REPROGRAMAR | 5117 | 01/06/2034 | 30/07/2034 | 06/10/2033 | 04/12/2033 | Excedia limite de 90.000 h efetivas (28/05/2034); alinhada ao limite de 30 meses (06/10/2033) |
| UG-04 | MPP0 | REPROGRAMAR | 5175 | 01/11/2036 | 05/11/2036 | 05/06/2036 | 09/06/2036 | Intervalo excedia 30 meses (limite 05/06/2036) |
| UG-04 | MPP1 | INCLUIR | — | — | — | 10/12/2038 | 24/12/2038 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 31/05/2039); alinhada ao limite de 30 meses (10/12/2038) |
| UG-04 | MPP0 | INCLUIR | — | — | — | 25/06/2041 | 29/06/2041 | Intervalo entre manutenções excedia 30 meses (limite 25/06/2041) |
| UG-04 | MPP0 | INCLUIR | — | — | — | 30/12/2043 | 03/01/2044 | Intervalo entre manutenções excedia 30 meses (limite 30/12/2043) |
| UG-04 | MPP2 | INCLUIR | — | — | — | 24/11/2044 | 22/01/2045 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 24/11/2044) |
| UG-05 | MPP0 | REPROGRAMAR | 4880 | 11/01/2027 | 29/01/2027 | 07/01/2027 | 25/01/2027 | Prazo de 30 meses venceu antes de 2027 (16/11/2026); antecipada para 1ª janela livre em 2027; preservado escopo combinado (MPP0+bypass montante+pendências+módulos RV, 19d) |
| UG-05 | MPP2 | REPROGRAMAR | 4988 | 01/08/2029 | 29/09/2029 | 26/07/2029 | 23/09/2029 | Intervalo desde manutenção anterior excedia 30 meses (limite 26/07/2029) por 6 dia(s); antecipada para cumprir janela |
| UG-05 | MPP0 | RETIRAR | 5041 | 25/10/2031 | 29/10/2031 | — | — | Sobreposição com a modernização (01/07/2031 a 29/06/2032) |
| UG-05 | MPP0 | INCLUIR | — | — | — | 16/02/2039 | 20/02/2039 | Intervalo entre manutenções excedia 30 meses (limite 16/02/2039) |
| UG-05 | MPP0 | INCLUIR | — | — | — | 21/08/2041 | 25/08/2041 | Intervalo entre manutenções excedia 30 meses (limite 21/08/2041) |
| UG-05 | MPP0 | INCLUIR | — | — | — | 26/02/2044 | 01/03/2044 | Intervalo entre manutenções excedia 30 meses (limite 26/02/2044) |
| UG-05 | MPP0 | INCLUIR | — | — | — | 02/09/2046 | 06/09/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 02/09/2046) |
| UG-06 | MPP2 | REPROGRAMAR | 5036 | 01/03/2031 | 29/04/2031 | 01/01/2031 | 01/03/2031 | Intervalo desde manutenção anterior excedia 30 meses (limite 01/01/2031) por 59 dia(s); antecipada para cumprir janela |
| UG-06 | MPP0 | REPROGRAMAR | 5091 | 25/07/2033 | 29/07/2033 | 26/06/2033 | 30/06/2033 | Conflito com Curto mono/bifásico (01/07/2033 a 28/09/2033); antecipada para janela livre anterior mais próxima |
| UG-06 | MPP0 | INCLUIR | — | — | — | 06/10/2038 | 10/10/2038 | Intervalo entre manutenções excedia 30 meses (limite 06/10/2038) |
| UG-06 | MPP0 | INCLUIR | — | — | — | 11/04/2041 | 15/04/2041 | Intervalo entre manutenções excedia 30 meses (limite 11/04/2041) |
| UG-06 | MPP0 | INCLUIR | — | — | — | 16/10/2043 | 20/10/2043 | Intervalo entre manutenções excedia 30 meses (limite 16/10/2043) |
| UG-06 | MPP1 | INCLUIR | — | — | — | 21/04/2046 | 05/05/2046 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 07/08/2046); alinhada ao limite de 30 meses (21/04/2046) |
| UG-07 | MPP1 | REPROGRAMAR | 4897 | 19/07/2027 | 30/07/2027 | 01/01/2027 | 15/01/2027 | Limite de 45.000 h efetivas venceu antes de 2027 (07/01/2026); antecipada para 1ª janela livre em 2027; duração ajustada de 12 para 15 dias |
| UG-07 | MPP0 | INCLUIR | — | — | — | 16/07/2029 | 20/07/2029 | Intervalo entre manutenções excedia 30 meses (limite 16/07/2029) |
| UG-07 | MPP2 | REPROGRAMAR | 5144 | 01/07/2035 | 29/08/2035 | 27/10/2032 | 25/12/2032 | Excedia limite de 90.000 h efetivas (22/11/2032); janela anterior livre devido a MPAIE (L.5074) |
| UG-07 | MPP0 | INCLUIR | — | — | — | 26/06/2035 | 30/06/2035 | Intervalo entre manutenções excedia 30 meses (limite 26/06/2035) |
| UG-07 | MPP1 | INCLUIR | — | — | — | 11/11/2039 | 25/11/2039 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 11/11/2039) |
| UG-07 | MPP0 | INCLUIR | — | — | — | 26/05/2042 | 30/05/2042 | Intervalo entre manutenções excedia 30 meses (limite 26/05/2042) |
| UG-07 | MPP0 | INCLUIR | — | — | — | 30/11/2044 | 04/12/2044 | Intervalo entre manutenções excedia 30 meses (limite 30/11/2044) |
| UG-07 | MPP2 | INCLUIR | — | — | — | 26/09/2046 | 24/11/2046 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 26/09/2046) |
| UG-08 | MPP1 | REPROGRAMAR | 4888 | 05/04/2027 | 23/04/2027 | 07/01/2027 | 25/01/2027 | Intervalo desde última manutenção excedia 30 meses (limite 07/01/2027); antecipada preservando escopo combinado (MPP1+SMF+Upgrade RV+Inspeção pré-distribuidor, 19d) |
| UG-08 | MPP0 | INCLUIR | — | — | — | 26/07/2029 | 30/07/2029 | Intervalo entre manutenções excedia 30 meses (limite 26/07/2029) |
| UG-08 | MPP0 | INCLUIR | — | — | — | 31/07/2039 | 04/08/2039 | Intervalo entre manutenções excedia 30 meses (limite 31/07/2039) |
| UG-08 | MPP0 | INCLUIR | — | — | — | 05/02/2042 | 09/02/2042 | Intervalo entre manutenções excedia 30 meses (limite 05/02/2042) |
| UG-08 | MPP0 | INCLUIR | — | — | — | 10/08/2044 | 14/08/2044 | Intervalo entre manutenções excedia 30 meses (limite 10/08/2044) |
| UG-08 | MPP1 | REPROGRAMAR | 5225 | 01/11/2038 | 15/11/2038 | 06/11/2045 | 20/11/2045 | Ciclo reiniciado pela modernização (retorno 31/01/2037); MPP1 reprogramada para novo ciclo (limite 45.000 h em 06/11/2045) |
| UG-09 | MPP1 | REPROGRAMAR | 5016 | 09/09/2030 | 23/09/2030 | 08/09/2030 | 22/09/2030 | Intervalo desde manutenção anterior excedia 30 meses (limite 08/09/2030) por 1 dia(s); antecipada para cumprir janela |
| UG-09 | MPP0 | REPROGRAMAR | 5114 | 01/04/2034 | 05/04/2034 | 23/03/2033 | 27/03/2033 | Intervalo excedia 30 meses (limite 23/03/2033) |
| UG-09 | MPP0 | INCLUIR | — | — | — | 28/09/2035 | 02/10/2035 | Intervalo entre manutenções excedia 30 meses (limite 28/09/2035) |
| UG-09 | MPP0 | INCLUIR | — | — | — | 03/04/2038 | 07/04/2038 | Intervalo entre manutenções excedia 30 meses (limite 03/04/2038) |
| UG-09 | MPP0 | INCLUIR | — | — | — | 08/10/2040 | 12/10/2040 | Intervalo entre manutenções excedia 30 meses (limite 08/10/2040) |
| UG-09 | MPP2 | REPROGRAMAR | 5240 | 29/01/2044 | 28/03/2044 | 14/08/2041 | 12/10/2041 | Excedia limite de 90.000 h efetivas (14/08/2041) |
| UG-09 | MPP0 | INCLUIR | — | — | — | 13/04/2044 | 17/04/2044 | Intervalo entre manutenções excedia 30 meses (limite 13/04/2044) |
| UG-09 | MPP0 | INCLUIR | — | — | — | 18/10/2046 | 22/10/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 18/10/2046) |
| UG-10 | MPP0 | REPROGRAMAR | 5088 | 01/03/2033 | 05/03/2033 | 10/02/2033 | 14/02/2033 | Intervalo excedia 30 meses (limite 10/02/2033) |
| UG-10 | MPP0 | INCLUIR | — | — | — | 15/08/2035 | 19/08/2035 | Intervalo entre manutenções excedia 30 meses (limite 15/08/2035) |
| UG-10 | MPP0 | INCLUIR | — | — | — | 06/02/2041 | 10/02/2041 | Intervalo entre manutenções excedia 30 meses (limite 06/02/2041) |
| UG-10 | MPP0 | INCLUIR | — | — | — | 11/08/2043 | 15/08/2043 | Intervalo entre manutenções excedia 30 meses (limite 11/08/2043) |
| UG-10 | MPP0 | INCLUIR | — | — | — | 16/02/2046 | 20/02/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 16/02/2046) |
| UG-11 | MPP0 | INCLUIR | — | — | — | 10/01/2033 | 14/01/2033 | Intervalo entre manutenções excedia 30 meses (limite 10/01/2033) |
| UG-11 | MPP1 | RETIRAR | 5090 | 17/04/2033 | 01/05/2033 | — | — | Sobreposição com a modernização (01/03/2033 a 28/02/2034) |
| UG-11 | MPP0 | INCLUIR | — | — | — | 15/08/2038 | 19/08/2038 | Intervalo entre manutenções excedia 30 meses (limite 15/08/2038) |
| UG-11 | MPP0 | INCLUIR | — | — | — | 20/02/2041 | 24/02/2041 | Intervalo entre manutenções excedia 30 meses (limite 20/02/2041) |
| UG-11 | MPP1 | INCLUIR | — | — | — | 15/06/2043 | 29/06/2043 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 15/06/2043) |
| UG-11 | MPP0 | INCLUIR | — | — | — | 30/12/2045 | 03/01/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 30/12/2045) |
| UG-12 | MPP2 | INCLUIR | — | — | — | 16/03/2028 | 14/05/2028 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 16/03/2028 antes da modernização (01/06/2029)) |
| UG-12 | MPP0 | INCLUIR | — | — | — | 10/03/2035 | 14/03/2035 | Intervalo entre manutenções excedia 30 meses (limite 10/03/2035) |
| UG-12 | MPP0 | INCLUIR | — | — | — | 03/03/2038 | 07/03/2038 | Intervalo entre manutenções excedia 30 meses (limite 03/03/2038) |
| UG-12 | MPP2 | INCLUIR | — | — | — | 08/09/2040 | 06/11/2040 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 21/12/2040); alinhada ao limite de 30 meses (08/09/2040) |
| UG-12 | MPP0 | INCLUIR | — | — | — | 07/05/2043 | 11/05/2043 | Intervalo entre manutenções excedia 30 meses (limite 07/05/2043) |
| UG-12 | MPP1 | INCLUIR | — | — | — | 12/11/2045 | 26/11/2045 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 17/02/2046); alinhada ao limite de 30 meses (12/11/2045) |
| UG-13 | MPP0 | REPROGRAMAR | 4886 | 15/03/2027 | 19/03/2027 | 01/01/2027 | 05/01/2027 | Prazo de 30 meses venceu antes de 2027 (20/11/2026); antecipada para 1ª janela livre em 2027 |
| UG-13 | MPP0 | REPROGRAMAR | 4990 | 10/09/2029 | 14/09/2029 | 06/07/2029 | 10/07/2029 | Intervalo excedia 30 meses (limite 06/07/2029) |
| UG-13 | MPP0 | REPROGRAMAR | 5087 | 01/01/2033 | 05/01/2033 | 11/01/2032 | 15/01/2032 | Intervalo excedia 30 meses (limite 11/01/2032) |
| UG-13 | MPP1 | REPROGRAMAR | 5172 | 01/06/2036 | 15/06/2036 | 16/07/2034 | 30/07/2034 | Excedia limite de 45.000 h efetivas (22/09/2034); alinhada ao limite de 30 meses (16/07/2034) |
| UG-13 | MPP0 | INCLUIR | — | — | — | 31/01/2037 | 04/02/2037 | Intervalo entre manutenções excedia 30 meses (limite 31/01/2037) |
| UG-13 | MPP0 | INCLUIR | — | — | — | 05/08/2039 | 09/08/2039 | Intervalo entre manutenções excedia 30 meses (limite 05/08/2039) |
| UG-13 | MPP0 | INCLUIR | — | — | — | 10/02/2042 | 14/02/2042 | Intervalo entre manutenções excedia 30 meses (limite 10/02/2042) |
| UG-13 | MPP2 | INCLUIR | — | — | — | 15/08/2044 | 13/10/2044 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 25/01/2045); alinhada ao limite de 30 meses (15/08/2044) |
| UG-13 | MPP1 | RETIRAR | 5242 | 15/09/2046 | 29/09/2046 | — | — | Desnecessária no ciclo revisado (ciclo reiniciado por MPP2/modernização anterior; limite 45.000 h além do horizonte) |
| UG-14 | MPP0 | INCLUIR | — | — | — | 01/01/2027 | 05/01/2027 | Prazo de 30 meses venceu em 08/09/2026 (antes de 2027); incluída MPP0 na 1ª janela livre |
| UG-14 | MPP0 | REPROGRAMAR | 5039 | 11/05/2031 | 15/05/2031 | 30/10/2030 | 03/11/2030 | Intervalo excedia 30 meses (limite 30/10/2030) |
| UG-14 | MPP0 | REPROGRAMAR | 5115 | 01/04/2034 | 05/04/2034 | 04/05/2033 | 08/05/2033 | Intervalo excedia 30 meses (limite 04/05/2033) |
| UG-14 | MPP0 | INCLUIR | — | — | — | 09/11/2035 | 13/11/2035 | Intervalo entre manutenções excedia 30 meses (limite 09/11/2035) |
| UG-14 | MPP0 | INCLUIR | — | — | — | 16/01/2041 | 20/01/2041 | Intervalo entre manutenções excedia 30 meses (limite 16/01/2041) |
| UG-14 | MPP0 | INCLUIR | — | — | — | 21/07/2043 | 25/07/2043 | Intervalo entre manutenções excedia 30 meses (limite 21/07/2043) |
| UG-14 | MPP0 | INCLUIR | — | — | — | 26/01/2046 | 30/01/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 26/01/2046) |
| UG-15 | MPP0 | REPROGRAMAR | 4899 | 09/08/2027 | 20/08/2027 | 19/06/2027 | 30/06/2027 | Conflito com Curto mono/bifásico (01/07/2027 a 28/09/2027); antecipada para janela livre anterior mais próxima; preservado escopo combinado (MPP0+Atualização módulos Reivax (G1 p/ G2), 12d) |
| UG-15 | MPP0 | INCLUIR | — | — | — | 01/02/2032 | 05/02/2032 | Intervalo entre manutenções excedia 30 meses (limite 01/02/2032) |
| UG-15 | MPP0 | REPROGRAMAR | 5119 | 01/09/2034 | 05/09/2034 | 06/08/2034 | 10/08/2034 | Intervalo excedia 30 meses (limite 06/08/2034) |
| UG-15 | MPP0 | INCLUIR | — | — | — | 11/02/2037 | 15/02/2037 | Intervalo entre manutenções excedia 30 meses (limite 11/02/2037) |
| UG-15 | MPP0 | INCLUIR | — | — | — | 16/09/2040 | 20/09/2040 | Intervalo entre manutenções excedia 30 meses (limite 16/09/2040) |
| UG-15 | MPP0 | INCLUIR | — | — | — | 21/03/2043 | 25/03/2043 | Intervalo entre manutenções excedia 30 meses (limite 21/03/2043) |
| UG-15 | MPP0 | INCLUIR | — | — | — | 26/09/2045 | 30/09/2045 | Intervalo entre manutenções excedia 30 meses (limite 26/09/2045) |
| UG-15 | MPP2 | INCLUIR | — | — | — | 02/11/2046 | 31/12/2046 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 10/11/2046); antecipada para caber integralmente até 31/12/2046 |
| UG-16 | MPP2 | REPROGRAMAR | 5040 | 01/07/2031 | 29/08/2031 | 25/01/2031 | 25/03/2031 | Excedia limite de 90.000 h efetivas (14/03/2031); alinhada ao limite de 30 meses (25/01/2031) |
| UG-16 | MPP0 | REPROGRAMAR | 5093 | 01/10/2033 | 05/10/2033 | 26/09/2033 | 30/09/2033 | Intervalo excedia 30 meses (limite 26/09/2033) |
| UG-16 | MPP0 | INCLUIR | — | — | — | 30/09/2038 | 04/10/2038 | Intervalo entre manutenções excedia 30 meses (limite 30/09/2038) |
| UG-16 | MPP0 | INCLUIR | — | — | — | 05/04/2041 | 09/04/2041 | Intervalo entre manutenções excedia 30 meses (limite 05/04/2041) |
| UG-16 | MPP1 | REPROGRAMAR | 5196 | 05/02/2037 | 19/02/2037 | 30/12/2041 | 13/01/2042 | Ciclo reiniciado pela modernização (retorno 31/03/2036); MPP1 reprogramada para novo ciclo (limite 45.000 h em 30/12/2041) |
| UG-16 | MPP0 | INCLUIR | — | — | — | 14/07/2044 | 18/07/2044 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 14/07/2044) |
| UG-17 | MPP2 | INCLUIR | — | — | — | 04/01/2030 | 04/03/2030 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 27/01/2030 antes da modernização (05/03/2030)); janela anterior livre devido a Modernização (L.5011) |
| UG-17 | MPP0 | REPROGRAMAR | 5170 | 01/04/2036 | 05/04/2036 | 09/03/2036 | 13/03/2036 | Intervalo excedia 30 meses (limite 09/03/2036) |
| UG-17 | MPP1 | REPROGRAMAR | 5237 | 15/01/2039 | 29/01/2039 | 13/08/2038 | 27/08/2038 | Excedia limite de 45.000 h efetivas (13/08/2038) |
| UG-17 | MPP0 | INCLUIR | — | — | — | 28/02/2041 | 04/03/2041 | Intervalo entre manutenções excedia 30 meses (limite 28/02/2041) |
| UG-17 | MPP0 | INCLUIR | — | — | — | 05/09/2043 | 09/09/2043 | Intervalo entre manutenções excedia 30 meses (limite 05/09/2043) |
| UG-17 | MPP2 | INCLUIR | — | — | — | 20/01/2046 | 20/03/2046 | Inclusão de MPP2 no ciclo (limite 90.000 h efetivas em 20/01/2046) |
| UG-18 | MPP1 | REPROGRAMAR | 4896 | 05/07/2027 | 16/07/2027 | 01/01/2027 | 15/01/2027 | Limite de 45.000 h efetivas venceu antes de 2027 (15/11/2025); antecipada para 1ª janela livre em 2027; duração ajustada de 12 para 15 dias; preservado escopo combinado (MPP1+Inspeção pré-distribuidor) |
| UG-18 | MPP0 | REPROGRAMAR | 5063 | 01/04/2032 | 05/04/2032 | 11/01/2032 | 15/01/2032 | Intervalo excedia 30 meses (limite 11/01/2032) |
| UG-18 | MPP2 | RETIRAR | 5143 | 01/03/2035 | 29/04/2035 | — | — | Ciclo reiniciado pela modernização (retorno 01/05/2033); MPP2 não aplicável neste prazo |
| UG-18 | MPP0 | INCLUIR | — | — | — | 01/11/2035 | 05/11/2035 | Intervalo entre manutenções excedia 30 meses (limite 01/11/2035) |
| UG-18 | MPP0 | INCLUIR | — | — | — | 06/05/2038 | 10/05/2038 | Intervalo entre manutenções excedia 30 meses (limite 06/05/2038) |
| UG-18 | MPP0 | INCLUIR | — | — | — | 11/11/2040 | 15/11/2040 | Intervalo entre manutenções excedia 30 meses (limite 11/11/2040) |
| UG-18 | MPP1 | INCLUIR | — | — | — | 04/11/2041 | 18/11/2041 | Inclusão de MPP1 no ciclo (limite 45.000 h efetivas em 04/11/2041) |
| UG-18 | MPP0 | INCLUIR | — | — | — | 19/05/2044 | 23/05/2044 | Intervalo entre manutenções excedia 30 meses (limite 19/05/2044) |
| UG-18 | MPP0 | INCLUIR | — | — | — | 24/11/2046 | 28/11/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 24/11/2046) |
| UG-19 | MPP0 | INCLUIR | — | — | — | 29/02/2028 | 04/03/2028 | Intervalo entre manutenções excedia 30 meses (limite 29/02/2028) |
| UG-19 | MPP0 | INCLUIR | — | — | — | 01/09/2041 | 05/09/2041 | Intervalo entre manutenções excedia 30 meses (limite 01/09/2041) |
| UG-19 | MPP0 | INCLUIR | — | — | — | 06/03/2044 | 10/03/2044 | Intervalo entre manutenções excedia 30 meses (limite 06/03/2044) |
| UG-19 | MPP0 | INCLUIR | — | — | — | 11/09/2046 | 15/09/2046 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 11/09/2046) |
| UG-20 | MPP0 | REPROGRAMAR | 4904 | 25/10/2027 | 29/10/2027 | 08/10/2027 | 12/10/2027 | Intervalo excedia 30 meses (limite 08/10/2027) |
| UG-20 | MPP1 | REPROGRAMAR | 5013 | 03/06/2030 | 17/06/2030 | 09/04/2030 | 23/04/2030 | Excedia limite de 45.000 h efetivas (09/04/2030) |
| UG-20 | MPP0 | REPROGRAMAR | 5089 | 17/03/2033 | 21/03/2033 | 24/10/2032 | 28/10/2032 | Intervalo excedia 30 meses (limite 24/10/2032) |
| UG-20 | MPP0 | INCLUIR | — | — | — | 29/04/2035 | 03/05/2035 | Intervalo entre manutenções excedia 30 meses (limite 29/04/2035) |
| UG-20 | MPP2 | REPROGRAMAR | 5241 | 13/07/2044 | 10/09/2044 | 18/07/2039 | 15/09/2039 | Excedia limite de 90.000 h efetivas (18/07/2039) |
| UG-20 | MPP0 | INCLUIR | — | — | — | 16/03/2042 | 20/03/2042 | Intervalo entre manutenções excedia 30 meses (limite 16/03/2042) |
| UG-20 | MPP0 | INCLUIR | — | — | — | 21/09/2044 | 25/09/2044 | Intervalo entre a última parada e o fim do horizonte (31/12/2046) excedia 30 meses (limite 21/09/2044) |

---

## 2. Fatores de Utilização e Marcos Históricos por UG

### 2.1 Fonte e vigência do fator de utilização

- **Cadastro de planejamento:** As tabelas `dbo.PLAN_MPP_CONFIG_UG` e `dbo.PLAN_MPP_CONFIG_UHE` estão vazias (`0` registros). Portanto, não há fator de utilização de planejamento cadastrado no banco.
- **Estimativa adotada (conforme regra):** Razão entre o somatório das horas efetivas em serviço (`SUM(HS)`) e o somatório das horas corridas do período (`SUM(HP)`) na tabela oficial consolidada do ONS `dbo.PERF_ONS_PARAMETROS` (confirmada por `dbo.vPERF_ONS_ULTIMA_COLETA`, última competência completa `10/2026`).
- **Vigência / período disponível utilizado:** **`01/11/2025` a `31/10/2026`** (**12 meses completos** de dados realizados; `SUM(HP) = 8.760,00 h` por UG; razão entre somas, sem média simples dos percentuais mensais). A tabela `dbo.PERF_ONS_SAGER_PARAMETROS` possui eventos parciais em novembro/2026 apenas até `24/11/2026` (mês incompleto), razão pela qual se adotou o ciclo fechado de 12 meses até outubro/2026.

### 2.2 Quadro consolidado por UG (fatores, limites corridos, marcos históricos e modernizações)

| UG | ∑HS 12m (h) | ∑HP 12m (h) | Fator (%) | Limite MPP1 (h / d) | Limite MPP2 (h / d) | Último marco (MPP2/MOD < 2027) | Retorno marco | MPPs executadas desde o marco | Modernização no horizonte (término / retorno) |
| -- | ----------- | ----------- | --------- | ------------------- | ------------------- | ------------------------------ | ------------- | ----------------------------- | --------------------------------------------- |
| UG-01 | 2.964,47 | 8.760,00 | 33,84% | 132.975 h / 5.540 d | 265.950 h / 11.081 d | MOD (28/04/2025–20/06/2026, DB #106) | 21/06/2026 | Nenhuma | Já modernizada |
| UG-02 | 5.613,65 | 8.760,00 | 64,08% | 70.222 h / 2.925 d | 140.443 h / 5.851 d | MPP2 (31/08/2015–11/12/2015) | 11/12/2015 | MPP1 (11/02/2024); MPP0 (11/02/2024) | 01/07/2026 a 30/06/2027 (ret. 01/07/2027) |
| UG-03 | 8.597,60 | 8.760,00 | 98,15% | 45.850 h / 1.910 d | 91.700 h / 3.820 d | MOD (07/12/2017–19/04/2019) | 19/04/2019 | MPP1 (06/12/2022); MPP0 (23/04/2024) | Já modernizada |
| UG-04 | 8.196,52 | 8.760,00 | 93,57% | 48.094 h / 2.003 d | 96.187 h / 4.007 d | MOD (25/03/2022–08/06/2023) | 08/06/2023 | MPP0 (12/12/2025) | Já modernizada |
| UG-05 | 4.754,37 | 8.760,00 | 54,27% | 82.913 h / 3.454 d | 165.827 h / 6.909 d | MPP2 (01/03/2011–30/09/2011) | 30/09/2011 | MPP1 (16/05/2024); MPP0 (16/05/2024) | 01/07/2031 a 29/06/2032 (ret. 30/06/2032) |
| UG-06 | 4.019,95 | 8.760,00 | 45,89% | 98.061 h / 4.085 d | 196.122 h / 8.171 d | MPP2 (16/07/2012–08/12/2013) | 08/12/2013 | MPP1 (07/05/2017); MPP0 (24/02/2025); MPP1 (21/11/2026) | 01/06/2034 a 31/05/2035 (ret. 01/06/2035) |
| UG-07 | 6.540,45 | 8.760,00 | 74,66% | 60.271 h / 2.511 d | 120.542 h / 5.022 d | MOD (09/11/2017–22/02/2019) | 22/02/2019 | MPP0 (02/04/2022); MPP0 (06/02/2026) | Já modernizada |
| UG-08 | 5.130,66 | 8.760,00 | 58,57% | 76.832 h / 3.201 d | 153.664 h / 6.402 d | MPP2 (04/03/2013–22/08/2013) | 22/08/2013 | MPP1 (19/03/2019); MPP0 (07/07/2024) | 01/02/2036 a 30/01/2037 (ret. 31/01/2037) |
| UG-09 | 4.468,52 | 8.760,00 | 51,01% | 88.217 h / 3.675 d | 176.434 h / 7.351 d | MOD (29/07/2019–29/06/2021) | 29/06/2021 | MPP0 (28/05/2022); MPP0 (05/10/2025) | Já modernizada |
| UG-10 | 3.623,62 | 8.760,00 | 41,37% | 108.786 h / 4.532 d | 217.573 h / 9.065 d | MPP2 (05/01/2012–06/06/2012) | 06/06/2012 | MPP1 (12/04/2023); MPP0 (20/04/2025) | 01/05/2037 a 30/04/2038 (ret. 01/05/2038) |
| UG-11 | 4.840,03 | 8.760,00 | 55,25% | 81.446 h / 3.393 d | 162.891 h / 6.787 d | MPP2 (25/09/2016–05/12/2016) | 05/12/2016 | MPP0 (30/10/2018); MPP1 (01/04/2019); MPP0 (23/08/2020); MPP0 (05/02/2022); MPP1 (02/12/2023); MPP0 (12/07/2025) | 01/03/2033 a 28/02/2034 (ret. 01/03/2034) |
| UG-12 | 8.518,87 | 8.760,00 | 97,25% | 46.274 h / 1.928 d | 92.548 h / 3.856 d | MPP2 (21/05/2017–25/08/2017) | 25/08/2017 | MPP1 (04/11/2023); MPP0 (29/06/2025) | 01/06/2029 a 31/05/2030 (ret. 01/06/2030) |
| UG-13 | 4.347,63 | 8.760,00 | 49,63% | 90.670 h / 3.777 d | 181.340 h / 7.555 d | MOD (03/04/2023–20/05/2024) | 20/05/2024 | Nenhuma | Já modernizada |
| UG-14 | 4.261,73 | 8.760,00 | 48,65% | 92.498 h / 3.854 d | 184.995 h / 7.708 d | MPP2 (13/11/2006–05/04/2007) | 05/04/2007 | MPP0 (13/08/2021); MPP1 (08/03/2024) | 01/05/2027 a 29/04/2028 (ret. 30/04/2028) |
| UG-15 | 5.205,66 | 8.760,00 | 59,43% | 75.725 h / 3.155 d | 151.451 h / 6.310 d | MPP2 (05/11/2011–22/06/2012) | 22/06/2012 | MPP1 (28/10/2016); MPP0 (12/07/2023); MPP1 (29/05/2025) | 01/08/2028 a 31/07/2029 (ret. 01/08/2029) |
| UG-16 | 7.820,33 | 8.760,00 | 89,27% | 50.407 h / 2.100 d | 100.814 h / 4.200 d | MPP2 (06/06/2019–13/09/2019) | 13/09/2019 | MPP0 (30/07/2021); MPP1 (22/01/2026) | 01/04/2035 a 30/03/2036 (ret. 31/03/2036) |
| UG-17 | 6.045,23 | 8.760,00 | 69,01% | 65.208 h / 2.717 d | 130.417 h / 5.434 d | MPP2 (16/12/2013–13/03/2015) | 13/03/2015 | MPP1 (10/07/2019); MPP0 (19/11/2023); MPP1+RTVX (em andamento até 05/02/2027) | 05/03/2030 a 05/03/2031 (ret. 06/03/2031) *(provisória)* |
| UG-18 | 5.282,50 | 8.760,00 | 60,30% | 74.624 h / 3.109 d | 149.248 h / 6.218 d | MPP2 (07/12/2016–12/05/2017) | 12/05/2017 | MPP0 (14/06/2024) | 01/05/2032 a 30/04/2033 (ret. 01/05/2033) |
| UG-19 | 4.083,82 | 8.760,00 | 46,62% | 96.527 h / 4.021 d | 193.055 h / 8.043 d | MPP2 (10/12/2008–31/08/2011) | 31/08/2011 | MPP0 (19/06/2023); MPP1 (30/08/2025) | 01/03/2038 a 28/02/2039 (ret. 01/03/2039) |
| UG-20 | 4.849,35 | 8.760,00 | 55,36% | 81.289 h / 3.387 d | 162.578 h / 6.774 d | MOD (29/04/2019–30/12/2020) | 30/12/2020 | MPP0 (08/04/2025) | Já modernizada |

---

## 3. Origem das Datas de Modernização e Divergências Identificadas

1. **UG-17 — Divergência entre anexo/banco e cronograma do enunciado (`05/03/2030` vs `abr/2030`):**
   - No anexo (`Catalogo_Manutencoes_Ilha_Solteira.xlsx`, linha `5011`, tipo `MOD`), a modernização consta de **`05/03/2030` a `05/03/2031`** (366 dias, retorno em **`06/03/2031`**).
   - No banco (`dbo.PLAN_MANUTENCAO`, `PLAN_ID = 2242`, `IDX = 3`), constam exatamente as mesmas datas (`05/03/2030` a `05/03/2031`), porém em status **`Planejado`** (não aprovado/programado). Registros antigos (`PLAN_ID = 550` e `1656`, de 2031/2032) estão cancelados/superados e **não há nenhum registro aprovado no banco com início em `abr/2030`**.
   - **Decisão adotada:** Conforme diretriz, foram utilizadas provisoriamente as datas completas do anexo (**`05/03/2030` a `05/03/2031`**, retorno **`06/03/2031`**).
   - **MPPs da UG-17 que dependem dessa definição:**
     - **MPP2 incluída (`04/01/2030` a `04/03/2030`):** limite de 90.000 h vence em `27/01/2030` (antes da modernização em qualquer dos cenários), mas foi antecipada em 23 dias para encerrar antes de `05/03/2030`; se a modernização iniciar em `abr/2030`, poderá ser alocada até `27/01/2030` a `27/03/2030`.
     - **MPP0 preservada (linha `5092`, `04/09/2033` a `08/09/2033`):** atende ao limite de 30 meses após `06/03/2031` (`06/09/2033`); permaneceria válida se o retorno da modernização for em `abr/2031`.
     - **MPP0 reprogramada (linha `5170`, `09/03/2036` a `13/03/2036`):** depende da sequência pós-modernização a partir da linha `5092`.
     - **MPP1 reprogramada (linha `5237`, `13/08/2038` a `27/08/2038`):** prazo de 45.000 h (`2.717` dias corridos) calculado diretamente a partir do retorno provisório `06/03/2031`; caso o retorno passe a `01/04/2031`, o limite desloca-se para `08/09/2038`.
     - **MPP0 incluídas (`28/02/2041` a `04/03/2041` e `05/09/2043` a `09/09/2043`):** encadeadas a cada 30 meses após a MPP1 de 2038.
     - **MPP2 incluída (`20/01/2046` a `20/03/2046`):** prazo de 90.000 h (`5.434` dias corridos) calculado diretamente a partir do retorno provisório `06/03/2031`; caso o retorno passe a `01/04/2031`, o limite desloca-se para `15/02/2046`.

2. **Lotes 5º, 6º e 7º (UG-05, UG-18, UG-11, UG-06, UG-16, UG-08, UG-10 e UG-19):**
   - No banco operacional `dbo.PLAN_MANUTENCAO`, permanecem registros antigos/parcialmente cancelados da revisão anterior do PMO (por exemplo, UG-05 em mar/2033, UG-11 em mar/2034, UG-06 em abr/2035, UG-16 em fev/2036, UG-08 em fev/2037 e UG-10 em mar/2038).
   - As datas mais recentes constam nas **linhas 4849 a 4856 do anexo** (com coluna `Tipo` em branco e `Descrição = "Modernização"`) e no cenário ativo mais recente do Simulador FID (`dbo.PERF_SIMULACAO_CENARIO_EVENTO`, `CENARIO_ID = 18` — *Ilha Solteira - Cenário 02*, atualizado em `02/12/2026`), coincidindo integralmente com a tabela de lotes do enunciado. Essas datas foram adotadas integralmente.

3. **UG-02 (3º Lote — em andamento):**
   - Confirmada de forma consistente no anexo (linha `4857`), em `dbo.PLAN_MANUTENCAO` (`PLAN_ID = 364`, `IDX = 8`, Programado) e em `dbo.PLAN_HORIMETRO_MANUTENCOES`: `01/07/2026` a `30/06/2027` (365 dias), com retorno à operação em **`01/07/2027`**.

4. **UG-14, UG-15 e UG-12 (4º Lote):**
   - Confirmadas sem divergência entre o anexo (linhas `4890`, `4964` e `4986`), `dbo.PLAN_MANUTENCAO` (`PLAN_ID = 403`, `2236` e `1654`) e o cronograma do enunciado.

5. **Divergências pontuais de cadastro histórico em `dbo.PLAN_HORIMETRO_MANUTENCOES`:**
   - **UG-01 (MOD 2025/2026):** `PLAN_HORIMETRO_MANUTENCOES` registra término em `28/04/2026` (`IDX = 6` antigo), enquanto `PLAN_MANUTENCAO` (`PLAN_ID = 106`, `IDX = 8`, `Executado`) registra `28/04/2025` a `20/06/2026` (retorno **`21/06/2026`**) e o ONS SAGER confirma retorno à sincronização em `23/06/2026`. Adotado o retorno de `21/06/2026` (a diferença de 2 dias não altera nenhuma data do plano).
   - **UG-06 (`MPP1+RTVX` 2026):** `PLAN_HORIMETRO_MANUTENCOES` contém erro de digitação no ano de término (`19/11/2027`), corrigido por `PLAN_MANUTENCAO` (`PLAN_ID = 625`, `IDX = 10`, `Executado`: `13/10/2026` a `20/11/2026`, retorno **`21/11/2026`**), anexo linha `4859` e SAGER (retorno em `20/11/2026 14:58`).
   - **UG-17 (`MPP1+RTVX` em execução):** `PLAN_HORIMETRO_MANUTENCOES` registra término anterior `07/01/2027` (`IDX = 7`), superado por `PLAN_MANUTENCAO` (`PLAN_ID = 632`, `IDX = 8`, `Executado`) e anexo linha `4858`: `17/08/2026` a `05/02/2027` (173 dias, retorno **`06/02/2027`**). Parada preservada integralmente sem alteração.

---

## 4. Escopos Combinados Verificados e Tratamento de Restrições

Antes de propor qualquer encurtamento ou retirada, o campo `DESCRICAO_COMPLETA` em `dbo.PLAN_MANUTENCAO` foi inspecionado para todas as MPPs do catálogo:

| UG | Linha XLSX | Tipo | Período atual | Duração atual | Escopo associado no banco (`DESCRICAO_COMPLETA`) | Tratamento adotado |
| -- | ---------- | ---- | ------------- | ------------- | ------------------------------------------------ | ------------------ |
| UG-03 | 4882 | MPP0 | 15/02/2027 a 19/02/2027 | 5 d | Roteiro de MPP0 + Manutenção bienal SMF | Reprogramada para 01/01/2027 a 05/01/2027 (5 d; passivo pré-2027) |
| UG-05 | 4880 | MPP0 | 11/01/2027 a 29/01/2027 | 19 d | Roteiro de MPP0 + manutenção tubulação bypass montante + retirada de pendências + atualização módulos RV | Reprogramada para 07/01/2027 a 25/01/2027 preservando os 19 d (após MPAIE 05–06/01/2027) |
| UG-08 | 4888 | MPP1 | 05/04/2027 a 23/04/2027 | 19 d | Roteiro de MPP1 + Manutenção bienal SMF + Upgrade RV + Inspeção de trincas no pré-distribuidor | Reprogramada para 07/01/2027 a 25/01/2027 preservando os 19 d (limite 30 meses em 07/01/2027) |
| UG-10 | 4903 | MPP0 | 18/10/2027 a 22/10/2027 | 5 d | Roteiro de MPP0 + Inspeção de trincas no pré-distribuidor | Preservada sem alteração |
| UG-12 | 4906 | MPP0 | 16/11/2027 a 30/11/2027 | 15 d | Roteiro de MPP0 + Atualização módulos Reivax (G1 p/ G2) | Preservada sem alteração (15 d); incluída MPP2 em 16/03/2028 |
| UG-15 | 4899 | MPP0 | 09/08/2027 a 20/08/2027 | 12 d | Roteiro de MPP0 + Atualização módulos Reivax (G1 p/ G2) | Reprogramada para 19/06/2027 a 30/06/2027 preservando os 12 d (conflito com curto 2027) |
| UG-17 | 4858 | MPP1 | 17/08/2026 a 05/02/2027 | 173 d | Roteiro de MPP1 + Substituição servomotor comporta emergência + Upgrade RV + Frenagem + Pré-distribuidor | Em execução; preservada integralmente sem alteração |
| UG-18 | 4896 | MPP1 | 05/07/2027 a 16/07/2027 | 12 d | Roteiro de MPP1 + Inspeção de trincas no pré-distribuidor | Reprogramada para 01/01/2027 a 15/01/2027 com ampliação para duração mínima de 15 d (MPP1) |

- **Parada pura com duração insuficiente identificada:** **UG-07** linha `4897` (`MPP1`, `19/07/2027` a `30/07/2027`, 12 dias, `DESCRICAO_COMPLETA = "Roteiro de MPP1"`), reprogramada para `01/01/2027` a `15/01/2027` com 15 dias inclusivos (ação única `REPROGRAMAR`, pois data e duração mudaram juntas).
- **Bloqueios considerados na conferência:** todas as 13 modernizações em andamento/previstas, todas as 11 janelas de falhas simuladas de julho (`01/07` a `14/08` para curto monofásico e `01/07` a `28/09` para curto bifásico), todas as 274 paradas `MPAIE` e `PRED` com datas definidas no catálogo/banco (`2027` a `2038`), e a parada em andamento da UG-17 (`17/08/2026` a `05/02/2027`). As 4.840 linhas mensais agregadas de `HDF` não foram tratadas como bloqueio contínuo.

---

## 5. Pendências, Ressalvas e Validação Final

### 5.1 Pendências e ressalvas operacionais

1. **Confirmação pendente da modernização da UG-17:** Definir formalmente no banco se o início aprovado é `05/03/2030` (anexo L.5011 / `PLAN_ID = 2242` em status `Planejado`) ou `abr/2030` (tabela de lotes). Caso confirmado `abr/2030`, revisar as 7 MPPs dependentes listadas na Seção 3.
2. **Passivos de prazo herdados anteriores a `01/01/2027`:** Seis UGs entram no horizonte com prazo já vencido em 2025/2026 — **UG-03** (`MPP0`, vencia `23/10/2026`), **UG-05** (`MPP0`, vencia `16/11/2026`), **UG-07** (`MPP1`, vencia `07/01/2026`), **UG-13** (`MPP0`, vencia `20/11/2026`), **UG-14** (`MPP0`, vencia `08/09/2026`) e **UG-18** (`MPP1`, vencia `15/11/2025`, e `MPP0`, vencia `14/12/2026`). Por não existir janela viável anterior dentro de 2027–2046, todas foram alocadas na **primeira janela livre disponível a partir de `01/01/2027`** (`07/01/2027` na UG-05 devido à `MPAIE` de `05–06/01/2027`).
3. **Ausência de fator de utilização cadastrado (`PLAN_MPP_CONFIG_UG`) e efeito de paradas longas em `11/2025–10/2026`:** Os fatores foram estimados rigorosamente pela fórmula `∑HS / ∑HP` nos últimos 12 meses completos realizados (`11/2025–10/2026`). Ressalva-se que quatro unidades sofreram paradas prolongadas nessa janela, reduzindo o fator de 12 meses abaixo do regime operacional típico: **UG-01** (`33,84%`, em modernização até jun/2026), **UG-02** (`64,08%`, em modernização desde jul/2026), **UG-11** (`55,25%`, desligamento forçado/reserva entre mar–ago/2026) e **UG-17** (`69,01%`, em `MPP1+RTVX` desde ago/2026). Recomenda-se o cadastro formal dos fatores nominais de planejamento em `dbo.PLAN_MPP_CONFIG_UG` para revisões futuras.
4. **Divergência informativa entre fórmula de horas corridas e horímetro acumulado (`CHT_ATUAL`) em UGs pré-modernização:** Na **UG-14**, o horímetro acumulado desde a MPP2 de 2007 indica `107.527 h` (> `90.000 h`), embora pela conversão `90.000 / 0,4865` o vencimento caia em `12/05/2028` (após o início da modernização em `01/05/2027`, motivo pelo qual não se inseriu MPP2 antes da modernização). Nas **UG-06** (`68.726 h`) e **UG-11** (`80.369 h`), a preservação das MPP2s já previstas antes das modernizações (2031 e 2028, respectivamente) mantém aderência tanto à regra de preservação quanto ao horímetro acumulado.

### 5.2 Conferência e validação automatizada

Antes de salvar este arquivo, o cronograma consolidado das 20 UGs (2027–2046) foi validado integralmente por rotina determinística:

- **Durações inclusivas:** `100%` conformes (`5 dias` para MPP0, `15 dias` para MPP1, `60 dias` para MPP2, preservadas as durações maiores de escopos combinados confirmados no banco).
- **Prazos de 30 meses, 45.000 h efetivas e 90.000 h efetivas:** `0` violações dentro do horizonte `01/01/2027`–`31/12/2046` (ressalvados os 6 passivos pré-2027 já vencidos antes de `01/01/2027` e alocados na 1ª janela livre de janeiro/2027).
- **Sequência dos ciclos:** `0` violações (reinício correto após cada MPP2 ou modernização; ausência de MPP2 sem MPP1 no ciclo; ausência de paradas redundantes após modernizações).
- **Ausência de sobreposição na mesma UG:** `0` sobreposições entre MPPs e entre qualquer MPP e modernizações, falhas simuladas de julho (curto monofásico e bifásico), `MPAIE`, `PRED` ou parada em andamento.
- **Integridade da tabela de alterações:** todas as 86 linhas editáveis do catálogo (término ≥ 2027, excluindo a parada em andamento da UG-17) foram conciliadas 1-para-1 (42 preservadas e excluídas da tabela + 40 reprogramadas + 4 retiradas; somadas às 89 inclusões = **133 linhas** na tabela).

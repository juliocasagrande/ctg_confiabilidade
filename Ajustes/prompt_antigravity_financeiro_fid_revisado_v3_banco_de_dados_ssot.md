# Corrigir e auditar o motor financeiro do Simulador FID (Revisão v3 — Antigravity / SQL Server SSOT)

## Objetivo

Implementar um motor financeiro único e auditável no repositório `juliocasagrande/ctg_confiabilidade` para que a **Análise Estocástica**, o **Otimizador de Manutenção**, **Paradas Forçadas** (ou eventual tela de Análise de Falhas) e toda exportação consumam as **mesmas funções de domínio determinísticas**, lendo **exclusivamente do banco de dados SQL Server**.

> **Regra arquitetural (Database-First / SSOT):** O **SQL Server é a única fonte de verdade** em tempo de execução. A aplicação **nunca** deve ler planilhas Excel ou arquivos estáticos para calcular indicadores. A planilha **`Base_Financeira_FID_Revisada.xlsx`** deve ser utilizada **apenas como contrato de carga inicial (seed)**, importação em lote opcional e massa de validação para os testes automatizados. Todos os parâmetros, ciclos, status e valores devem ser editáveis e versionáveis diretamente no banco (via API/UI administrativa com trilha de auditoria), permitindo que o usuário atualize valores e promova status (ex.: `PROJETADO_FCST` → `HOMOLOGADO`) conforme os atos oficiais da ANEEL/ONS/CCEE forem publicados.

Antes de editar qualquer arquivo, leia as instruções do repositório (`README`, convenções e testes) e confira a revisão atual de trabalho — a auditoria abaixo tomou como base o commit `e1071b57c29932e3cc69695e508b910d7474c47b` da branch `main`.

---

## Auditoria do código atual

| Componente | Comportamento observado (commit `e1071b57`) | Correção esperada |
| --- | --- | --- |
| **Análise Estocástica** | `public/js/fid-stochastic-finance.mjs` (linhas 53–75) habilita AjI por `pct_cotas`, usa `(IDv − IDr) / IDr` limitado a `−10% / +2,5%`, multiplica por um único GAG estático e rotula o fechamento de dezembro no ciclo do mesmo ano. Além disso, usa o `IDr` técnico da ROGF 2022 em vez da referência contratual do AjI. No ciclo 2025/26, esse erro subestima o AjI conjunto de ILS+JUP de R$ 29,95 mi para R$ 4,40 mi (erro de −R$ 25,56 mi). | Habilitação regulatória estrita por CEG lida do banco, diferença absoluta `IDv − ID_ref_AjI`, referência contratual própria, arredondamento auditado em 4 casas decimais no fator (configurável), GAG por ciclo tarifário vindo do SQL Server (distinguindo `HOMOLOGADO`, `HOMOLOGADO_CORP`, `HISTORICO_CORP` e `PROJETADO_FCST`) e defasagem tarifária `dez/Y → jul/(Y+1)–jun/(Y+2)`. |
| **Premissas** | `backend/config/plants_stochastic_config.json` (linhas 83–126) grava GAG estático de 2025/26 e pares TEIF/IP de `1,591% / 3,707%` (ILS) e `3,190% / 5,923%` (JUP) — que são os valores da **ROGF 2022 (Portaria MME nº 709/2022)** para Garantia Física/MRA, não para AjI. `public/js/fid-stochastic-input.mjs` (linhas 18–38) fixa GSF médio de 84% e PLD mediano de R$ 145/MWh. | Migrar a resolução de parâmetros para o SQL Server por fonte, vigência e contexto, eliminando dependência de JSON estático para dados financeiros. Separar estritamente `ID_ref_AjI` (Portaria MME nº 256/2015) de `ID_ref_GF` (Portaria MME nº 709/2022, completa para as 12 UHEs). Tratar cenários manuais em tela apenas como overrides temporários rotulados como estimativas. |
| **MRA na Estocástica** | `public/js/fid-stochastic-finance.mjs` (linhas 15–24 e 77–95) sorteia um único par GSF/PLD por trajetória, reutiliza-o em todos os meses/anos, aplica correlação e limites fixos, descarta anos incompletos e usa `GF × (1 − cotas) × horas × máx(0; 1 − IDv/IDr) × GSF × PLD` sem submercado nem posição comercial. | Calcular por competência, perfil e submercado (`SUL` para Garibaldi; `SE/CO` para as demais 11 UHEs) a partir das tabelas do SQL Server. Suportar três modos explícitos (`OFICIAL_CCEE`, `PROJECAO_GSF` e `FORA_MRE`), fração societária em consórcios (Canoas I e II), posição comercial e compra de cobertura. Rotular aproximação marginal ao PLD separadamente da exposição efetiva no MCP. |
| **Gráficos e exportação** | `public/js/fid-stochastic.js` (linhas 306–356) e `public/js/fid-stochastic-charts.mjs` (linhas 410–575) escolhem AjI ou MRA por `pct_cotas` e exibem apenas o último ciclo/ano. `public/js/fid-scenario-export.mjs` (linhas 66–111) exporta resumos com granularidade desigual. | Permitir seleção explícita de período/ciclo, separar visualmente valores homologados de projeções (`PROJETADO_FCST`) e alimentar cartões, gráficos, tabelas, contrafactuais e JSON de exportação a partir do mesmo resultado determinístico/estocástico. |
| **Otimizador Manut** | `public/js/fid-calendar-optimizer-model.mjs` (linhas 95–114) repete a fórmula limitada e `public/js/fid-calendar-optimizer.js` (linhas 274–293) soma fatores antes de multiplicar por um único GAG. | Consumir o motor compartilhado e aplicar o GAG específico de cada ciclo (`2025/26`, `2026/27`, `2027/28`, etc.) lido do banco **antes** de somar receitas. Exibir objetivo financeiro de AjI apenas para ILS e JUP; identificar explicitamente quando o otimizador usar objetivo técnico. |
| **Falhas / Paradas Forçadas** | `public/forced-outages.html`, `public/js/forced-outages.js` e `backend/repositories/forcedOutagesRepository.js` registram eventos e indicadores técnicos sem valoração financeira. | Verificar se existe tela de Análise de Falhas na revisão atual; se o fluxo permanecer em Paradas Forçadas, adicionar ação para estimar o impacto financeiro (contrafactual com vs. sem evento ou conjunto selecionado) usando o motor compartilhado. |

---

## 1. Motor de AjI na RAG (Contrato nº 01/2016, Portaria MME nº 256/2015 e REN nº 1.033/2022)

### 1.1 Elegibilidade, vigência e referências contratuais
- **Escopo estrito por CEG:** Apenas **Ilha Solteira (`UHE.PH.SP.001120-7.01`)** e **Jupiá (`UHE.PH.SP.001282-3.01`)** são elegíveis ao AjI nesta base. Valide no motor e no backend via cadastro de aplicabilidade com vigência no SQL Server; editar `pct_cotas` na interface jamais habilita AjI em qualquer outra usina.
- **Parcela de cotas contratual:** Contrato nº 01/2016 estabelece 100% em cotas no ano civil de 2016 e **70% ACR / 30% ACL** a partir de `2017-01-01`. Os GAGs homologados pela ANEEL já correspondem à parcela em cotas — **nunca** multiplique o GAG homologado novamente por `0,70`.
- **Referência contratual exclusiva do AjI:**
  $$ID_{\text{ref,AjI}} = (1 - 0{,}02533) \times (1 - 0{,}08091) = 0{,}8958094503$$
  (Portaria MME nº 256/2015, válida para ILS e JUP). Mantenha `teif_ref_aji` e `ip_ref_aji` em colunas completamente isoladas de `teif_ref_gf` e `ip_ref_gf` (Portaria MME nº 709/2022 — ROGF 2022).

### 1.2 Fórmula, defasagem tarifária e precisão verificada
- **Apuração de $ID_v$:** $ID_v = (1 - \text{TEIFa}) \times (1 - \text{TEIP})$ sobre a janela móvel de 60 meses do ONS (`taxa_teif_teip`, persistindo `num_versao` e `din_calculo` em banco) com expurgos regulatórios elegíveis (art. 34 da REN nº 1.033/2022). Quando a série já fornecer o $ID_v$ móvel de 60 meses, capture o fechamento de **dezembro** uma única vez.
- **Defasagem tarifária:** O fechamento de **dezembro do ano $Y$** define o AjI do ciclo tarifário de **1º de julho de $Y+1$ a 30 de junho de $Y+2$** (ex.: dez/2024 → ciclo 2025/26; dez/2025 → ciclo 2026/27; dez/2026 → ciclo 2027/28).
- **Regra de fator sem teto e sem piso transitório:** Para todos os ciclos ativos de ILS e JUP (2020/21 em diante, confirmado empiricamente inclusive pelo fator de `+4,25%` em ILS já no ciclo 2020/21), aplique a diferença absoluta sem teto de `+2,5%` e sem piso de `−10%`. Considere também a atualização da REN nº 1.100/2024 (revogação dos §§ 5º e 7º do art. 15 e art. 26 da REN nº 1.033/2022). Apenas o ciclo `2019/20` possui status `HOMOLOGADO_CARENCIA` (AjI = R$ 0,00).
- **Precisão auditada na série real (24 de 24 registros entre 2020/21 e 2031/32):**
  - Em todos os 12 ciclos (2020 a 2031) de ILS e JUP na base oficial/corporativa, a razão $\text{AjI} / \text{GAG}$ é exata em **4 casas decimais** (ou seja, 2 casas percentuais, passo de `0,01%`) com diferença de **R$ 0,00** em 100% dos casos.
  - Defina como padrão do motor:
    $$\text{fator\_aji} = \text{ROUND}(ID_v - ID_{\text{ref,AjI}},\ 4)$$
    $$\text{aji\_brl\_usina} = \text{ROUND}(\text{gag\_brl\_ano} \times \text{fator\_aji},\ 2)$$
  - **Regra de agregação de totais:** Some os valores de `aji_brl_usina` já arredondados em centavos (evitando divergências de R$ 0,01 por soma de floats não arredondados — ex.: no ciclo 2026/27, `29.255.897,30 + 6.782.983,28 = 36.038.880,58`, enquanto a planilha interna exibe `36.038.880,59` por somar casas decimais ocultas).
  - Suporte parâmetro opcional `fator_precisao` (`4` como padrão auditado; `6` ou `FULL` para análise de sensibilidade), registrando explicitamente a convenção usada na memória de cálculo.

### 1.3 Carga inicial (seed) de GAG e AjI no banco (2019/20 a 2031/32) e ciclo de vida de status
Popule inicialmente a tabela de ciclos no SQL Server a partir da aba `AjI_Ciclos` de `Base_Financeira_FID_Revisada.xlsx`, permitindo que qualquer linha seja posteriormente editada ou versionada no banco conforme novos atos sejam publicados:

| Ciclo (jul–jun) | Corte IDv | Status inicial (seed) | GAG ILS (R$) | Fator ILS | AjI ILS (R$) | GAG JUP (R$) | Fator JUP | AjI JUP (R$) | Total AjI arred. (R$) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2019/20 | 2018-12-31 | `HOMOLOGADO_CARENCIA` | 316.424.737,53 | 0,00% | 0,00 | 136.741.897,38 | 0,00% | 0,00 | 0,00 |
| 2020/21 | 2019-12-31 | `HISTORICO_CORP` | 323.172.233,64 | 4,25% | 13.734.819,93 | 139.657.805,37 | 1,94% | 2.709.361,42 | 16.444.181,35 |
| 2021/22 | 2020-12-31 | `HISTORICO_CORP` | 350.147.653,86 | 4,78% | 16.737.057,85 | 151.315.143,45 | 1,84% | 2.784.198,64 | 19.521.256,49 |
| 2022/23 | 2021-12-31 | `HISTORICO_CORP` | 391.769.248,97 | 5,78% | 22.644.262,59 | 169.301.777,28 | 1,57% | 2.658.037,90 | 25.302.300,49 |
| 2023/24 | 2022-12-31 | `HISTORICO_CORP` | 404.154.930,75 | 6,10% | 24.653.450,78 | 174.654.208,44 | 3,85% | 6.724.187,02 | 31.377.637,80 |
| 2024/25 | 2023-12-31 | `HISTORICO_CORP` | 421.241.224,53 | 5,89% | 24.811.108,12 | 182.037.993,44 | 3,25% | 5.916.234,79 | 30.727.342,91 |
| **2025/26** | **2024-12-31** | **`HOMOLOGADO`** | **443.783.044,00** | **5,73%** | **25.428.768,42** | **191.779.365,72*** | **2,36%** | **4.525.993,03** | **29.954.761,45** |
| **2026/27** | **2025-12-31** | **`HOMOLOGADO_CORP`** | **464.379.322,27** | **6,30%** | **29.255.897,30** | **200.679.978,84** | **3,38%** | **6.782.983,28** | **36.038.880,58\*\*** |
| 2027/28 | 2026-12-31 | `PROJETADO_FCST` | 480.853.638,07 | 6,00% | 28.851.218,28 | 207.799.299,59 | 3,49% | 7.252.195,56 | 36.103.413,84 |
| 2028/29 | 2027-12-31 | `PROJETADO_FCST` | 498.956.299,82 | 5,61% | 27.991.448,42 | 215.622.304,63 | 2,69% | 5.800.239,99 | 33.791.688,41 |
| 2029/30 | 2028-12-31 | `PROJETADO_FCST` | 517.734.744,54 | 5,98% | 30.960.537,72 | 223.737.347,03 | 2,87% | 6.421.261,86 | 37.381.799,58 |
| 2030/31 | 2029-12-31 | `PROJETADO_FCST` | 536.634.787,39 | 6,44% | 34.559.280,31 | 231.904.937,65 | 4,07% | 9.438.530,96 | 43.997.811,27 |
| 2031/32 | 2030-12-31 | `PROJETADO_FCST` | 556.224.781,27 | 6,51% | 36.210.233,26 | 240.370.688,32 | 4,34% | 10.432.087,87 | 46.642.321,13 |

*\*Jupiá 2025/26:* preservado o valor oficial homologado na REH nº 3.506/2025 (`R$ 191.779.365,72`); a planilha interna Fcst 1&11 traz `R$ 191.779.365,71` (diferença de R$ 0,01 sem efeito no AjI).  
*\*\*Ciclo 2026/27:* os valores batem com o IPCA oficial jun/2026 (`4,64%`) e com a divulgação pública de ~R$ 36 mi do Despacho nº 2.744/2026; poderá ser promovido diretamente no banco de `HOMOLOGADO_CORP` para `HOMOLOGADO` após conferência final da tabela da NT nº 131/2026-STR/ANEEL.  
*Regra de UI/Exportação:* Ciclos com status `PROJETADO_FCST` devem carregar explicitamente a badge/flag **`PROJETADO`** em cartões, gráficos, otimizador e JSON; para ciclos sem GAG cadastrado no banco, retornar `PENDENTE` (ou exigir projeção IPCA explícita com premissa registrada).

---

## 2. Usinas no MRE, Submercados, Consórcios e Exposição Comercial

Implemente o cálculo mensal por **competência, perfil de agente, parcela e submercado**, respeitando o enquadramento das 12 UHEs persistido no banco:
- **Submercado obrigatório:** **Garibaldi (`UHE.PH.SC.030415-8.01`) pertence ao submercado `SUL`**; as outras 11 UHEs pertencem ao `SE/CO`. Bloqueie no motor qualquer cruzamento entre uma posição de um submercado e uma curva de PLD de submercado diferente (`ERRO_SUBM`).
- **Regra regulatória:** Todas as 12 UHEs da base atual são despachadas centralizadamente e enquadradas no **art. 50 da REN nº 1.033/2022**. Mantenha o suporte estrutural ao **art. 33-A** (atualizado pela REN nº 1.085/2024 — REE/SMI para usinas não despachadas centralizadamente) para extensibilidade futura.
- **Participação societária em consórcios e repactuação GSF:** Respeite `pct_participacao_ctg` (sinalizando pendência/alerta em **Canoas I e Canoas II** até confirmação da fração societária exata da CTG Brasil na tabela de posição) e preserve campo extensível `repactuacao_gsf_classe` (Lei nº 13.203/2015) a ser preenchido no banco pela área Comercial/Regulatória antes de modelar efeitos de proteção hidrológica.
- **Separação de parcelas em ILS e JUP:** Na parcela cotista (70%), o risco hidrológico é suportado pelas distribuidoras; na parcela livre (30%), trate a exposição própria conforme posição comercial aprovada, sem duplicar volumes ou perdas.

### Regras de cálculo mensal (3 modos explícitos em `modo_alocacao`)
1. **Corte físico por disponibilidade (`FID`):** Para usinas no MRE (art. 50), calcule $\text{FID} = \min(1,\ ID_v / ID_{\text{ref,GF}})$ utilizando os pares TEIF/IP da Portaria MME nº 709/2022 cadastrados no banco (`teif_ref_gf`, `ip_ref_gf`). Converta MWmed em MWh usando as horas reais da competência (incluindo fevereiro bissexto = 696 h).
2. **Alocação de energia (sem dupla contagem):**
   - `OFICIAL_CCEE`: consome `mre_alocado_oficial_mwh` diretamente como energia alocada do cenário, **sem** reaplicar FID ou GSF.
   - `FORA_MRE`: consome `geracao_liquida_mwh` diretamente, **sem** aplicar FID ou GSF do MRE.
   - `PROJECAO_GSF`: calcula $\text{GF}_{\text{apurada}} = \text{GF}_{\text{base}} \times \text{FID}$, $\text{Aloc}_{\text{FID}=1} = \text{GF}_{\text{base}} \times \text{GSF}$, $\text{Aloc}_{\text{cenário}} = \text{GF}_{\text{apurada}} \times \text{GSF}$ e $\text{Perda}_{\text{FID}} = \text{Aloc}_{\text{FID}=1} - \text{Aloc}_{\text{cenário}}$. Documente que o GSF primário é aproximação da alocação primária e trate energia secundária separadamente (sem duplicidade).
3. **Saldo, cobertura contratual e exposição MCP:**
   - $\text{Recursos} = \text{Alocação (ou Geração líquida)} + \text{Compras} + \text{Outros recursos}$
   - $\text{Saldo} = \text{Recursos} - \text{Vendas}$ (exibir assinado em MWh)
   - $\text{Déficit líquido} = \max(0,\ -\text{Saldo})$
   - $\text{Exposição MCP} = \text{ROUND}(\text{Déficit líquido} \times \text{PLD}_{\text{submercado}},\ 2)$
   - $\text{Custo compra} = \text{ROUND}(\text{Compras} \times \text{Preço compra},\ 2)$ (se compras = 0, custo = 0; se compras ausente, diferenciar de zero)
   - $\text{Total cobertura + MCP} = \text{Exposição MCP} + \text{Custo compra}$ (exibidos separadamente e somados apenas uma vez).
   - Na ausência de posição de vendas (`vendas_mwh` nulo), não calcule exposição MCP; exiba apenas `Perda por FID (MWh)` e `Perda ao PLD (R$)` com rótulo explícito de **valor de referência do corte ao PLD**.
4. **Análise contrafactual de falhas (Paradas Forçadas):** Rode o mesmo conjunto de meses com e sem o(s) evento(s) selecionado(s), mantendo mercado, vendas, compras e demais eventos fixos, usando a união de indisponibilidades do motor técnico para evitar duplicidade em falhas sobrepostas. Calcule o impacto conjunto em uma única execução para eventos múltiplos que atravessem meses ou afetem mais de um ciclo tarifário.
5. **Simulação de risco (Monte Carlo):** Gere trajetórias consistentes de GSF e PLD por competência e submercado (amostragem em blocos históricos comparáveis ou cenários aprovados), mantendo sementes e trajetórias de mercado idênticas entre caso-base e contrafactuais. Para métricas anuais (VaR/CVaR), agregue primeiro dentro de cada trajetória e explicite cauda, nível de confiança, sinal e tamanho de amostra. Remova limites/parâmetros fixos legados tratados como regulatórios.

---

## 3. Persistência SQL Server (SSOT), Manutenção (CRUD), Ingestão e Memória Auditável

Reutilize a infraestrutura SQL Server e o padrão de migrações existente no repositório. Use `DECIMAL` para valores monetários e taxas, competência como `DATE` (`YYYY-MM-01`), intervalos sem sobreposição para parâmetros vigentes e chaves únicas com versão.

### 3.1 Modelo de tabelas (Fonte Única de Verdade)
| Tabela lógica (SQL Server) | Grão, chaves e colunas principais | Origem inicial (seed) |
| --- | --- | --- |
| `fin_usinas_parametros` | `cod_ceg` + `vigencia_inicio` (`aplica_aji`, `pct_cotas_contratual`, `mre_vigente`, `regra_mre`, `submercado_recursos`, `teif_ref_gf`, `ip_ref_gf`, `gf_mwmed_rogf2022`, `pct_participacao_ctg`, `repactuacao_gsf_classe`, `status_cadastro`, `updated_by`, `updated_at`). Alias do repositório mantido apenas para mapeamento de importação. | Aba `Usinas` |
| `fin_aji_ciclos` | `cod_ceg` + `ciclo_inicio` + `versao` (`ciclo_fim`, `corte_idv`, `teif_ref_aji`, `ip_ref_aji`, `gag_brl_ano`, `aji_referencia_brl`, `fator_aji_esperado`, `ipca_tabela_ref`, `status`, `fonte_gag_aji`, `ato_versao`, `is_ativo`, `updated_by`, `updated_at`). | Aba `AjI_Ciclos` |
| `fin_mercado_gsf` / `fin_mercado_pld` | Normalizado por série/competência/versão para `GSF` e por submercado/competência/versão para `PLD` (suportando também PLD horário por período de comercialização). | Aba `Mercado` |
| `fin_posicao_mensal` | `cod_ceg` + `perfil_agente` + `parcela` + `submercado` + `modo_alocacao` + `competencia` + `versao`. | Aba `Posicao_Mensal` |
| `ons_taxa_teif_teip` | `cod_ceg` + `din_mes` + `nom_taxa` + `num_versao` + `din_calculo` (preservando histórico de reprocessamentos SAMUG). | Dataset aberto ONS |
| `fin_auditoria_alteracoes` | `id`, `tabela`, `registro_chave`, `campo`, `valor_anterior`, `valor_novo`, `motivo_ato`, `usuario`, `created_at` (trilha de auditoria de todas as edições manuais e promoções de status). | Gerada pela API |

### 3.2 Manutenção contínua no banco (CRUD + Promoção de Status)
- **Edição direta sem depender de planilhas:** Exponha endpoints REST autenticados (com controle de permissão administrativa/financeira) para listar, criar, atualizar e versionar registros em `fin_usinas_parametros`, `fin_aji_ciclos`, `fin_mercado_*` e `fin_posicao_mensal`.
- **Ciclo de vida de status em `fin_aji_ciclos`:** Permita promover um ciclo no banco (ex.: `PENDENTE` → `PROJETADO_FCST` → `HOMOLOGADO_CORP` → `HOMOLOGADO`), atualizando `gag_brl_ano`, `aji_referencia_brl`, `ato_versao` e `fonte_gag_aji`. Ao atualizar um ciclo já utilizado em simulações passadas, **crie nova versão** (`versao + 1`, marcando `is_ativo = 1` na nova e `0` na anterior) ou grave snapshot imutável, garantindo reprodutibilidade histórica e registrando a alteração em `fin_auditoria_alteracoes`.
- **Invalidação automática de cache:** Qualquer `POST`/`PUT`/`PATCH` nessas tabelas ou conclusão de importação em lote deve invalidar imediatamente o cache de `/api/fid-simulator/stochastic-data` (e endpoints financeiros equivalentes), refletindo os novos valores na próxima execução do Simulador, Otimizador e Paradas Forçadas.
- **Importação inicial e em lote (opcional):** Forneça script/endpoint de importação da `Base_Financeira_FID_Revisada.xlsx` com prévia, validação de chaves/unidades/submercado, checagem de duplicidade, transação, hash do arquivo e bloqueio estrito de registros `DEMO` em ambiente de produção.
- **Permissões, motor único e reprodutibilidade:** Controle o acesso a preços e posições comerciais internas separadamente da visibilidade técnica. Mantenha uma única implementação das fórmulas determinísticas importável pelo backend, pelos workers e pelos testes. Entregue um snapshot já resolvido do banco ao worker. Registre `execution_id`, `calc_version`, `data_revision`, `fator_precisao`, `status_dados`, `seed`, `market_method`, overrides e códigos distintos para **dado ausente (`MISSING`)**, **não aplicável (`NA`)** e **zero calculado (`0`)**.
- **Compatibilidade de exportação:** Versione o esquema do JSON de exportação preservando a leitura de cenários legados (rotulados pela versão que os produziu) e garanta que HTML, cartões, gráficos, tabelas e JSON consumam exatamente os mesmos números.

---

## 4. Testes de Aceite Determinísticos

Implemente testes automatizados cobrindo todos os cenários abaixo e atualize as expectativas legadas em `tests/fid-stochastic.test.js`:

1. **Elegibilidade de AjI:** Apenas ILS (`UHE.PH.SP.001120-7.01`) e JUP (`UHE.PH.SP.001282-3.01`) calculam AjI. Rosana e demais 9 usinas retornam `NA` mesmo com override manual de `pct_cotas`.
2. **Reconciliação histórica e oficial de AjI (4 casas decimais no fator):**
   - `IDv = 0,8958094503` → fator `0,0000` → AjI `R$ 0,00`.
   - Ciclo **2025/26 (`HOMOLOGADO`, corte dez/2024)**:
     - ILS (`GAG = R$ 443.783.044,00`, `IDv = 0,9531094503`) → fator `0,0573` → **`R$ 25.428.768,42`**.
     - JUP (`GAG = R$ 191.779.365,72`, `IDv = 0,9194094503`) → fator `0,0236` → **`R$ 4.525.993,03`**.
   - Ciclo **2026/27 (`HOMOLOGADO_CORP`, corte dez/2025)**:
     - ILS (`GAG = R$ 464.379.322,27`, `IDv = 0,9588094503`) → fator `0,0630` → **`R$ 29.255.897,30`**.
     - JUP (`GAG = R$ 200.679.978,84`, `IDv = 0,9296094503`) → fator `0,0338` → **`R$ 6.782.983,28`**.
     - Total somado após arredondamento por usina = **`R$ 36.038.880,58`** (documentando divergência de R$ 0,01 frente à soma não arredondada `36.038.880,59`).
   - Ciclo **2019/20 (`HOMOLOGADO_CARENCIA`)** → AjI `R$ 0,00`.
   - Ciclo **2020/21 (`HISTORICO_CORP`)** → ILS fator `0,0425` (> 2,5%) → **`R$ 13.734.819,93`** (valida ausência de teto `+2,5%`).
   - Ciclo **2027/28 (`PROJETADO_FCST`, corte dez/2026)** → ILS (`GAG = R$ 480.853.638,07`, fator `0,0600`) → **`R$ 28.851.218,28`** com flag `PROJETADO`.
3. **Atualização e versionamento no banco (CRUD + cache):** Teste a promoção de um ciclo de `PROJETADO_FCST` para `HOMOLOGADO` com novo GAG via API/repositório, verificando: criação de nova versão ativa, preservação da versão anterior, registro em `fin_auditoria_alteracoes`, invalidação do cache e reflexo imediato no cálculo do motor.
4. **Otimizador multi-ciclo:** Avalie simultaneamente 2025/26, 2026/27 e 2027/28 com GAGs distintos lidos do banco e confirme que o otimizador calcula `GAG_ciclo × fator_ciclo` individualmente antes de somar receitas.
5. **Casos mensais MRE (`Base_Financeira_FID_Revisada.xlsx` → `Memoria_MRE`):**
   - `Falha com déficit` (SE/CO, GF 10.000, FID 0,95, GSF 0,80, Vendas 7.900, PLD 250): alocação `7.600 MWh`, perda FID `400 MWh` (`R$ 100.000,00` ao PLD), déficit `300 MWh`, exposição MCP **`R$ 75.000,00`**.
   - `FID igual a 1` (Vendas 9.000): perda FID `0 MWh` (`R$ 0,00`), déficit `1.000 MWh`, exposição MCP **`R$ 250.000,00`** (déficit puramente hidrológico/comercial).
   - `Cobertura parcial` (Compras 200 MWh a R$ 180/MWh): déficit residual `100 MWh`, MCP `R$ 25.000,00`, custo compra `R$ 36.000,00`, total **`R$ 61.000,00`**.
   - `Sem posição de venda`: perda ao PLD `R$ 100.000,00`; exposição MCP e total = `MISSING` (`Vendas a informar`).
   - `PLD pendente`: saldo `−300 MWh` e déficit `300 MWh` calculados; valores em R$ = `MISSING` (`PLD a informar`).
   - `Segundo mês` (Fev/2027, GSF 0,90, PLD 150, Vendas 9.000): perda FID `450 MWh`, déficit `450 MWh`, MCP **`R$ 67.500,00`**.
   - `Submercado Sul (Garibaldi)` (SUL, PLD 190): perda FID `400 MWh` (`R$ 76.000,00` ao PLD), déficit `300 MWh`, MCP **`R$ 57.000,00`**; teste negativo bloqueando uso de PLD `SE/CO` em usina `SUL`.
   - `Alocação oficial CCEE` (`OFICIAL_CCEE`, `mre_alocado_oficial_mwh = 7.650`): déficit `250 MWh`, MCP **`R$ 62.500,00`** sem reaplicar FID ou GSF.
   - `Usina fora do MRE` (`FORA_MRE`, `geracao_liquida_mwh = 7.200`, Vendas 7.500): déficit `300 MWh`, MCP **`R$ 75.000,00`** sem aplicar GSF.
6. **Casos de borda e regressão:** Fevereiro bissexto (2028 = 696 h), ausência vs. zero de compras, falta de GAG em ciclo > 2031/32 (`PENDENTE`), `IDv > ID_ref_GF` (`FID` travado em `1,0`), horizonte parcial, falha atravessando virada de mês/ano, falhas sobrepostas (união técnica) e ausência de eventos. Confirme consistência entre UI, gráficos, memória e JSON.
7. **Validação final:** Execute `npm test` e os testes focados de Simulador, Otimizador, Paradas Forçadas, exportação, migração/importação, CRUD/auditoria e autorização. Ao concluir, entregue um resumo objetivo com: arquivos alterados, migrações SQL Server criadas, novos endpoints (leitura, CRUD e importação inicial), instruções para rodar o seed com `Base_Financeira_FID_Revisada.xlsx`, resultados dos testes e pendências comerciais restantes (fração societária Canoas I/II, perfis CCEE, repactuação GSF e conferência final da NT 131/2026-STR).

---

## Fontes para validação

- ANEEL, **REN nº 1.033/2022** (consolidada, arts. 15–17, 24, 33-A, 34 e 50), atualizada pela **REN nº 1.085/2024** (art. 33-A / SMI) e pela **REN nº 1.100/2024**.
- MME, **Contrato de Concessão nº 01/2016** (cláusulas Quinta, Sexta e Oitava) e **Portaria MME nº 256/2015** (TEIF/IP contratuais do AjI).
- MME, **Portaria nº 709/GM/MME/2022** (ROGF 2022 — TEIF, IP e GF de referência vigentes desde 01/01/2023 para as 12 UHEs).
- ANEEL, **NT nº 163/2025-STR** e **REH nº 3.506/2025** (ciclo 2025/26); **Despacho nº 2.744/2026** e **NT nº 131/2026-STR** (ciclo 2026/27); **REA nº 16.467/2025** (CEGs).
- ONS, **Dados Abertos — `taxa_teif_teip`** (janela móvel 60m, `num_versao`, `din_calculo`).
- CCEE, Regras de Comercialização (MRE, Medição Física, Balanço Energético, MCP) e datasets abertos `MRE_MENSAL`, `MRE_GF_MODULADA_USINA`, `PLD_MEDIA_MENSAL` e `PLD_HORARIO`.
- **Lei nº 13.203/2015** (repactuação de risco hidrológico).
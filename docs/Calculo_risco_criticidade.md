# Controle de Riscos - Criticidade

## Calssificação do Risco
Tabela: ```PERF_CONTROLE_RISCO_RISCOS```
- Muito Baixo
- Baixo
- Médio
- Alto
- Muito Alto

A classificação do risco é resultado da multiplicação dos pesos da  Probabilidade, Consequência e Criticidade.
    
O resultado deve ser comparado:

|Pontuação|Classificação|
|---:|:---:|
|<= 45|Muito Baixo|
|<= 90|Baixo|
|<= 135|Médio|
|<= 180|Alto|
|<= 225|Muito Alto|
    
## Pesos das classificações:

### Probabilidade:
Tabela: ```PERF_CONTROLE_RISCO_PROBABILIDADE```
|Classificação|Peso|
|---:|:---:|
|Raro|1|
|Improvável|2|
|Possível|3| 
|Provável|4|
|Muito Provável|5|

### Consequência:
Tabela: ```PERF_CONTROLE_RISCO_CONSEQUENCIA```
|Classificação|Peso|
|---:|:---:|
|Aceitável|1|
|Moderado|3|
|Importante|5|
|Crítico|7|
|Muito Crítico|9|

### Grau de Criticidade:
Tabela: ```PERF_CONTROLE_RISCO_CRITICIDADE```
|Classificação|Peso|
|:---:|:---:|
|A|5|
|B|4|
|C|3|
|D|2|
|E|1|

### Exemplo de aplicação:

    Probabilidade = Possível = 3
    Consequência = Muito Crítico = 9
    Grau de Criticidade = A = 5
    
> $3 \times 9 \times 5 = 135$
    
    135 equivale <= 135 que classifica o erro em **Médio**


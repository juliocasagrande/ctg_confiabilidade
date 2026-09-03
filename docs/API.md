# API do dashboard

Base local: `http://localhost:3000`

Todas as respostas usam JSON UTF-8 e `Cache-Control: no-store`.

## Endpoints

### `GET /api/dashboard`

Retorna o payload completo da tela: identificação da usina, perfil, KPIs, status operacional, séries dos gráficos, unidades geradoras e modernizações.

Aceita `plant` na query string. Exemplo: `GET /api/dashboard?plant=salto-santiago`.

### `GET /api/executive`

Retorna os indicadores consolidados, cadastro de usinas, séries históricas, ranking, resumo e composição da capacidade instalada. Os seis itens de `kpis` são consultados dinamicamente no SQL Server e incluem os valores usados nos minigráficos em `spark`. O campo `outageHistory` também vem do SQL Server e contém, por UHE, as paradas do ano atual, do ano anterior, da referência equivalente e as metas de 80%, 100% e 120%. A linha `CTG Brasil` apresenta a soma das demais UHEs em todos esses campos.

Aceita `complex` na query string, por exemplo `GET /api/executive?complex=Jupi%C3%A1`. Quando informado, filtra cards, resumo, usinas, capacidade e séries por complexo. Os gráficos mantêm os dados consolidados da CTG como referência: `availabilityProjection` e `outageHistory` preservam a linha CTG, `availabilityHistory` inclui `ctgValues` e `ctgGoals`, e `ctgCapacity` mantém a composição total da companhia.

O campo `plants`, usado pela tabela **Desempenho por Usina**, vem do SQL Server. Ele consolida cadastro ativo, disponibilidade do mês atual, paradas forçadas, manutenções do ano, MTBF, MTTR e o ano da última modernização. Campos nulos são mantidos como `null` no JSON e exibidos como `NA` na tabela.

O campo `summary` também é dinâmico. Ele contém `periodCurrent`, `periodPrevious` e os indicadores consolidados de disponibilidade, paradas forçadas, horas de indisponibilidade, MTBF, MTTR e manutenções executadas, comparados com o período equivalente do ano anterior.

### `GET /api/uhes`

Consulta o SQL Server e retorna apenas registros de `dbo.ENG_UHES` com `ATIVO = 1`:

```json
{
  "items": [
    {
      "id": 1,
      "name": "Usina Hidrelétrica Exemplo",
      "shortName": "Exemplo",
      "acronym": "UHE-EX",
      "installedPower": 1000,
      "generatingUnits": 4,
      "river": "Rio Exemplo",
      "latitude": -22.1,
      "longitude": -51.2,
      "complexName": "Complexo Exemplo"
    }
  ],
  "complexes": ["Complexo Exemplo"],
  "total": 1
}
```

`complexes` corresponde aos valores distintos, não vazios, de `POLO_NOME`.

### `GET /api/availability`

Retorna apenas as séries temporais:

```json
{
  "months": ["mai/25", "jun/25"],
  "plant": [98.15, 97.82],
  "target": [98, 98],
  "company": [94.1, 94.5]
}
```

### `GET /api/generators`

Retorna a lista das unidades geradoras.

### `GET /api/modernizations`

Retorna a linha do tempo de modernizações.

### `GET /api/health`

Verificação simples de disponibilidade do servidor:

```json
{ "status": "ok", "timestamp": "2026-05-26T11:30:00.000Z" }
```

## Erros

- `403`: tentativa de acessar um arquivo fora da pasta pública.
- `404`: rota ou arquivo inexistente.
- `405`: método HTTP não permitido.

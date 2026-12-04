# PI UG Realtime — protótipo

Windows, Python compatível com pythonnet, .NET Framework e PI AF SDK instalado. Usar conta Windows autorizada a ler ILSVPPI01. Nenhuma escrita no PI.

```powershell
python -m pip install pythonnet
python -m unittest -v
python monitor.py
```

## Painel de acompanhamento

Se a coleta já estiver rodando, abra outro terminal com a mesma `.venv` e execute:

```powershell
python dashboard.py
```

O navegador abre em **http://127.0.0.1:8765**. O painel lê o banco existente e atualiza a tela a cada 2 s. Não inicia outro coletor nem exige pacotes adicionais. Para iniciar coleta e painel no mesmo terminal, encerre o coletor atual com Ctrl+C e execute:

```powershell
python -u monitor.py --dashboard
```

Ctrl+C encerra ambos nesse modo. Para outra porta, use `--port 8766`. Para abrir apenas o servidor do painel, sem iniciar o navegador automaticamente, use `python dashboard.py --no-browser`.

O painel mostra:

- Gráfico geral da situação atual: operação em verde, parada em cinza, indefinida em amarelo e dados inválidos em vermelho.
- Cartão de cada UG com situação atual, estado PI original e contador de horas em operação no formato horas:minutos:segundos. As horas podem ultrapassar 24.
- Percentual de tempo em operação em cada cartão, calculado sobre o tempo monitorado. Períodos sem monitoramento ficam fora do percentual.
- Filtros por usina e situação, busca por UG/tag, detalhes dos tempos por estado e exportação CSV das unidades exibidas. O resumo geral acompanha os filtros.
- Aviso quando a coleta fica desatualizada: os valores anteriores continuam visíveis e os contadores não avançam além da última cobertura confirmada. A idade da coleta é avaliada pela cobertura, não pelo timestamp de uma tag que pode permanecer no mesmo estado por horas.

Os totais do topo somam as horas das UGs exibidas; não representam horas corridas. O acumulado vem das sessões locais e não da vida útil da UG. Os horários da tela são de Brasília; a base e a cobertura exportada usam UTC. O CSV `hours.csv` continua agrupando horas indefinidas e inválidas em `horas_inconclusivas`, enquanto o painel e sua exportação mostram essas parcelas separadas.

## Coleta

O AF SDK instalado exige o limite de eventos na chamada `GetUpdateEvents(1000)`. A coleta lê lotes de até 1.000 eventos por servidor e continua imediatamente quando o lote vem cheio, antes de aguardar o próximo intervalo. A mensagem `Coleta OK` informa aproximadamente a cada 10 s quantos eventos foram recebidos desde a mensagem anterior e a cobertura em UTC; zero eventos pode ocorrer quando a fila não tem atualizações, mesmo com os snapshots iniciais já lidos.

Caso necessário, ajuste a variável PI_AFSDK_DIR para a pasta que contém OSIsoft.AFSDK.dll. O inventory.csv contém as 71 tags selecionadas. O programa consulta os snapshots uma vez por conexão e usa PIDataPipe Snapshot para drenar a fila de eventos a cada 2 s. hours.csv é atualizado localmente a cada 10 s aproximadamente. events.sqlite mantém eventos e sessões em UTC. Não execute duas instâncias do coletor sobre o mesmo banco; o painel pode acompanhá-lo em paralelo porque apenas lê os dados. Ctrl+C encerra. `python monitor.py --report-only` gera o relatório sem conexão. COMPENSADOR conta como operação exclusivamente para tags com prefixo ILS_; nas demais usinas conta como parada. O estado original permanece registrado. A regra também se aplica retrospectivamente aos eventos locais ao gerar o relatório. A opção global --compensador-operacao foi removida.

O acumulado inicia na primeira sessão; períodos entre sessões são separados como sem monitoramento. Não há backfill automático, garantia de recuperação de eventos perdidos, auditoria de mudanças históricas, confirmação de saúde da origem OPC ou tratamento de relógios divergentes. Eventos atrasados anteriores ao início da sessão não são contabilizados. A inicialização sequencial dos snapshots pode deixar uma pequena janela de transição; validar e reconciliar com o histórico antes de uso oficial. Estados não reconhecidos são inconclusivos. O CSV de entrada não contém PointType nem qualidade AF SDK. A suíte automatizada usa um SDK simulado. Em 03/12/2026, uma validação de leitura no ILSVPPI01 leu as 71 tags e completou seis ciclos de coleta, com banco em memória e CSV temporário. Esse teste curto não valida estabilidade prolongada nem recuperação de conexão. O programa é um piloto e não um horímetro oficial de manutenção.

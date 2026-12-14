# Situação UGs

A página `/ug-status.html` acompanha o estado e os horímetros das unidades geradoras da CTG Brasil, agrupando UHEs por polo. O menu **Situação UGs** aparece aos usuários com **PLANEJAMENTO / GERAL / VISUALIZAR**, respeitando as UHEs autorizadas; administradores têm acesso integral.

Os filtros de polo, usina, situação e busca operam sobre a fotografia recebida, sem novas consultas ao banco ou ao PI. Os cards mostram UGs em operação, paradas, horas monitoradas e fator de utilização. A comparação permite selecionar várias usinas e considera todas as suas UGs, independentemente dos filtros da visão por polo.

## Fatores e horas

1. Em **Configurações → Parâmetros MPP**, informe e salve o fator manual de cada UG. Esse percentual deve representar a utilização desde a última **MPP2 ou Modernização**, escolhendo a mais recente. MPP0 e MPP1 não reiniciam essa referência.
2. Salve o modo **Automático (PI System)** nas UGs desejadas. A primeira leitura válida, após a ativação, estabelece uma base durável no SQL Server.
3. O servidor atualiza `FATOR_PI` e `PI_ATUALIZADO_EM` a cada ciclo de leitura. Os cálculos de MPP passam a usar o fator PI pelo mecanismo já existente na aplicação. MANUAL e AUTO/Horímetro conservam suas regras.

Na primeira sincronização:

```text
Horas iniciais em operação = fator manual × horas entre a referência e a cobertura inicial do PI

Horas em operação = horas iniciais + novas horas confirmadas em operação pelo PI
Horas totais = horas entre a referência MPP2/Modernização e a cobertura confirmada
Fator PI = horas em operação / horas totais
```

Exemplo: 100 horas desde a referência e fator manual de 60% representam 60 horas iniciais. Após mais 10 horas confirmadas em operação: `(60 + 10) / (100 + 10) = 63,6364%`. Os contadores acumulados antes da ativação não são somados novamente.

As datas cadastrais de MPP2/Modernização têm precisão de dia; o cálculo utiliza meia-noite UTC para manter a convenção do motor MPP. A interface exibe horários de coleta em America/Sao_Paulo.

A base fica em `PLAN_MPP_CONFIG_UG.PI_BASELINE_JSON`, sobrevivendo a reinícios da aplicação. Uma nova MPP2/Modernização, substituição da base SQLite, regressão de contadores ou lacuna posterior à base interrompe a atualização do fator. O último valor permanece disponível e a página identifica a pendência. Depois de reconciliar o histórico, salve o fator corrigido em Manual e volte para PI para estabelecer uma nova base. Alterar o fator manual ou a tag também limpa a base e o fator PI anteriores.

Não há reconstrução retroativa de períodos sem coleta. Períodos inválidos, indefinidos e sem monitoramento não são classificados como parada. O coletor considera COMPENSADOR como operação somente em Ilha Solteira, preservando a regra do projeto original.

As **horas monitoradas** são a soma das horas das UGs desde o início das sessões locais. As **horas desde MPP2/Modernização** combinam a estimativa manual histórica e os novos períodos medidos. O **horímetro cadastrado** é apresentado separadamente nos detalhes da UG. Esses três números têm origens diferentes.

O fator agregado é ponderado pelas horas totais desde a referência de cada UG. UGs sem referência válida ficam fora desse índice. A potência nominal não é apresentada como geração elétrica medida.

## Execução

A integração usa o coletor distribuído em `services/pi-ug-realtime`. O servidor Node lê uma fotografia do SQLite em processo Python separado, sem abrir o painel original nem conectar outro leitor ao PI. A coleta AF SDK continua independente da aplicação HTTP e deve rodar como um serviço Windows sob uma conta autorizada a consultar o PI.

Pré-requisitos da coleta: Python compatível com pythonnet, .NET Framework, PI AF SDK instalado e acesso de leitura ao servidor PI. A leitura da fotografia SQLite requer apenas a biblioteca padrão do Python.

```powershell
npm run db:migrate:mpp-pi
npm run pi:collect
```

O comando de migração prepara as colunas PI e a base durável sem alterar fatores manuais ou modos. O fluxo de migração de produção também inclui as migrações 014 e 015.

Execute `npm start` separadamente. O coletor não abre janelas de navegador. A mesma pasta de dados admite apenas um coletor; uma trava do sistema operacional impede duas instâncias de escreverem no mesmo SQLite. O dashboard original pode continuar lendo esse banco em paralelo.

O lançador tenta usar o Python configurado ou `python` do PATH. Caso pythonnet não esteja instalado globalmente, pode aproveitar os pacotes compatíveis existentes em `.venv/Lib/site-packages`. Isso permite abrir o projeto copiado mesmo quando o executável do ambiente virtual aponta para um caminho inexistente em outra máquina. Em produção, configure um interpretador e dependências próprios do servidor.

Configure, se necessário, no `.env`:

```dotenv
PI_REALTIME_REFRESH_MS=30000
PI_REALTIME_DIR=E:\dados\pi_ug_realtime
PI_REALTIME_PYTHON=C:\Python\python.exe
```

O diretório padrão de instalações novas é `services/pi-ug-realtime`. Ele precisa conter `monitor.py`, `dashboard.py`, `inventory.csv` e, após iniciar a coleta, `events.sqlite`. O serviço HTTP precisa conseguir ler esse diretório. O coletor precisa conseguir escrever nele. A configuração explícita `PI_REALTIME_DIR` tem precedência. Sem configuração explícita, instalações com `Ajustes/pi_ug_realtime/events.sqlite` continuam usando o histórico antigo até a transferência.

Transfira a instalação existente em uma janela de manutenção. Pare o coletor e os processos que o reiniciam automaticamente, preserve uma cópia consistente do SQLite com o WAL caso ele ainda exista e copie o inventário em uso e o histórico para o novo diretório. Recrie o ambiente Python no destino e aponte `PI_REALTIME_DIR` e `PI_REALTIME_PYTHON` para os novos caminhos. Após confirmar a leitura de dados antigos e a chegada de novos eventos, a pasta antiga pode ser arquivada ou removida.

Mantenha os dados fora de pastas de releases para preservar as sessões entre implantações. O pacote `dist` inclui somente código e inventário do coletor; não copia ambientes virtuais, horas exportadas ou bancos locais. Não substitua um inventário customizado do ambiente de produção.

## Atualização silenciosa

- Uma única leitura e um único lote de persistência por processo Node, a cada 30 segundos por padrão. O intervalo aceita 15 a 300 segundos.
- Todas as telas abertas compartilham a mesma fotografia no servidor. A filtragem por permissão acontece antes da resposta.
- A leitura SQLite roda fora do processo Node, com limite de 10 segundos e saída limitada a 2 MiB.
- O navegador não sobrepõe consultas, cancela leituras pendentes ao ocultar a aba, pausa consultas em segundo plano e aumenta o intervalo após falhas.
- A atualização preserva filtros, UGs expandidas, foco e valores anteriores; não exibe carregamento bloqueante ou mensagens flutuantes recorrentes.
- A saúde da origem usa a cobertura de coleta, não a data da última mudança de estado da tag. Uma fotografia marcada como obsoleta na origem nunca é tratada como atual.
- A persistência compara a versão de configuração e a base existente para não sobrescrever uma alteração administrativa ou uma coleta mais recente.
- Não há escrita no PI, recálculo de cronogramas ou invalidação dos caches das outras ferramentas nesse ciclo.

Para manter os fatores atualizados mesmo sem ninguém com a página aberta, o agendador inicia junto com o servidor HTTP. A coleta AF SDK permanece independente e deve continuar ativa.

## API

`GET /api/ug-realtime` exige sessão e PLANEJAMENTO/GERAL/VISUALIZAR. Retorna somente UGs autorizadas, cobertura, situação da conexão, intervalo de atualização, horas, referência e origem/pendências dos fatores. Não aceita gravações.

## Verificação

`npm run test:ug-realtime` verifica cálculo histórico, ausência de dupla contagem, parada, lacunas, reinícios, associação de tags, ponderação por horas, compartilhamento de consultas e restrição de acesso.

Execute os testes do coletor com `python -B -m unittest discover -s services/pi-ug-realtime -v`. A base local consultada em 03/12/2026 possui 71 tags associadas a 71 das 73 UGs do cadastro. UGA-01 e UGA-02 de Jupiá não têm tags no inventário recebido.

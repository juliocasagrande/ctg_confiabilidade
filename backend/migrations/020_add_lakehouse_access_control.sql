SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 020: cadastro da aplicação LAKEHOUSE na estrutura RBAC de ctg_confiabilidade.
 * Preserva integralmente a hierarquia de 3 níveis do Lakehouse (Visualizador -> Administrador -> Superadmin)
 * de forma configurável por UHE, usuário ou grupo em Configurações > Perfis e Grupos.
 *
 * Módulos criados sob a aplicação LAKEHOUSE:
 *   1. GERAL           — Supervisão em Tempo Real, Saúde PI & MDM, Análise Estática e Gestão do Catálogo ISA-95
 *   2. LAKEHOUSE_DADOS — Painel Lakehouse & Dados (Medallion, FinOps, MLOps, Dagster, SQL Studio, Endpoints, XLSX, Simulador)
 *
 * Idempotente: pode ser executada múltiplas vezes sem duplicar registros.
 */
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @AplicacaoId int;
    DECLARE @ModuloGeralId int;
    DECLARE @ModuloDadosId int;

    /* 1. Aplicação LAKEHOUSE */
    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'LAKEHOUSE')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            'LAKEHOUSE',
            N'Lakehouse & Supervisório Industrial',
            N'Supervisório em tempo real (ISA-95), saúde de pontos PI/MDM, análise estática e plataforma Data Lakehouse.',
            1
        );

    SELECT @AplicacaoId = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'LAKEHOUSE';

    /* 2. Módulo GERAL (Supervisão, Saúde PI/MDM, Análise Estática e Catálogo ISA-95) */
    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            @AplicacaoId,
            'GERAL',
            N'Supervisão & Análise',
            N'Supervisão em tempo real, saúde de pontos PI/MDM, análise estática, relatórios e gestão da árvore ISA-95.',
            1
        );

    SELECT @ModuloGeralId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL';

    /* 3. Módulo LAKEHOUSE_DADOS (Medallion, FinOps, MLOps, Dagster, SQL Studio, Endpoints e Simulador) */
    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'LAKEHOUSE_DADOS'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            @AplicacaoId,
            'LAKEHOUSE_DADOS',
            N'Lakehouse & Engenharia de Dados',
            N'Camadas Medallion (Bronze/Silver/Gold), FinOps, MLOps, pipelines Dagster, SQL Studio, endpoints e simulador.',
            1
        );

    SELECT @ModuloDadosId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'LAKEHOUSE_DADOS';

    /* 4. Permissões atômicas do módulo GERAL */
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @AplicacaoId, @ModuloGeralId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',          N'Visualizar supervisório e análises', N'Acesso à Supervisão em Tempo Real, Saúde PI & MDM, Análise Estática e exportações (nível Visualizador).'),
        ('GERENCIAR_CATALOGO',  N'Gerenciar árvore ISA-95 e tags',     N'Permite criar, editar, calibrar, mover e excluir ativos da árvore ISA-95 e pontos industriais (nível Administrador).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModuloGeralId AND destino.CODIGO = origem.CODIGO
    );

    /* 5. Permissões atômicas do módulo LAKEHOUSE_DADOS */
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @AplicacaoId, @ModuloDadosId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',             N'Visualizar painel Lakehouse & Dados',    N'Consulta camadas Medallion, FinOps, MLOps, pipelines Dagster, endpoints e catálogo de endereços.'),
        ('ADMINISTRAR_LAKEHOUSE',  N'Administrar Lakehouse, SQL e Simulador', N'Materializa camadas/modelos, executa SQL Studio, gerencia endpoints/regras/FinOps/MLOps, importa XLSX e controla o simulador (nível Superadmin).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModuloDadosId AND destino.CODIGO = origem.CODIGO
    );

    /* 6. Perfis pré-configurados preservando a hierarquia de 3 níveis do Lakehouse */
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @AplicacaoId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZADOR',           N'Visualizador (Operador)',             N'Acesso somente leitura à Supervisão, Saúde PI & MDM e Análise Estática.'),
        ('ADMINISTRADOR_CATALOGO', N'Administrador (Engenharia)',          N'Visualiza supervisório e gerencia ativos da árvore ISA-95 e calibração de tags.'),
        ('SUPERADMIN_LAKEHOUSE',   N'Arquiteto Lakehouse (Superadmin)',    N'Acesso integral à Supervisão, Catálogo ISA-95 e Engenharia de Dados/MLOps/FinOps/Simulador.')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @AplicacaoId AND destino.CODIGO = origem.CODIGO
    );

    /* 7. Matriz Perfil -> Permissão */
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @AplicacaoId
    FROM (VALUES
        ('VISUALIZADOR',           'GERAL',           'VISUALIZAR'),
        ('ADMINISTRADOR_CATALOGO', 'GERAL',           'VISUALIZAR'),
        ('ADMINISTRADOR_CATALOGO', 'GERAL',           'GERENCIAR_CATALOGO'),
        ('SUPERADMIN_LAKEHOUSE',   'GERAL',           'VISUALIZAR'),
        ('SUPERADMIN_LAKEHOUSE',   'GERAL',           'GERENCIAR_CATALOGO'),
        ('SUPERADMIN_LAKEHOUSE',   'LAKEHOUSE_DADOS', 'VISUALIZAR'),
        ('SUPERADMIN_LAKEHOUSE',   'LAKEHOUSE_DADOS', 'ADMINISTRAR_LAKEHOUSE')
    ) mapa (PERFIL_CODIGO, MODULO_CODIGO, PERMISSAO_CODIGO)
    INNER JOIN dbo.ENG_ACESSO_PERFIS perfil
        ON perfil.APLICACAO_ID = @AplicacaoId
       AND perfil.CODIGO = mapa.PERFIL_CODIGO
    INNER JOIN dbo.ENG_ACESSO_MODULOS modulo
        ON modulo.APLICACAO_ID = @AplicacaoId
       AND modulo.CODIGO = mapa.MODULO_CODIGO
    INNER JOIN dbo.ENG_ACESSO_PERMISSOES permissao
        ON permissao.APLICACAO_ID = @AplicacaoId
       AND permissao.MODULO_ID = modulo.MODULO_ID
       AND permissao.CODIGO = mapa.PERMISSAO_CODIGO
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES existente
        WHERE existente.PERFIL_ID = perfil.PERFIL_ID
          AND existente.PERMISSAO_ID = permissao.PERMISSAO_ID
    );

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

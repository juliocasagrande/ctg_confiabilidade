SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 022: adiciona o módulo/página "Fator Utilização UGs" (FATOR_UTILIZACAO_UGS)
 * dentro da aplicação raiz "Engenharia" (ENGENHARIA), na mesma estrutura do "Simulador FID":
 *   - Padrão automático (backend) para todos os usuários: Supervisão (VISUALIZAR)
 *   - Delegação manual: Configuração (VISUALIZAR, EDITAR_HORAS)
 *
 * Idempotente: pode ser executada múltiplas vezes sem duplicar registros nem perder concessões existentes.
 */
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @EngenhariaId int;
    DECLARE @ModFatorUgId int;

    /* 1. Garante a aplicação raiz ENGENHARIA */
    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ENGENHARIA')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            'ENGENHARIA',
            N'Engenharia',
            N'Ferramentas de engenharia: Simulador FID, Fator Utilização UGs e Lakehouse Industrial.',
            1
        );
    ELSE
        UPDATE dbo.ENG_ACESSO_APLICACOES
        SET NOME = N'Engenharia',
            DESCRICAO = N'Ferramentas de engenharia: Simulador FID, Fator Utilização UGs e Lakehouse Industrial.',
            ATIVO = 1
        WHERE CODIGO = 'ENGENHARIA';

    SELECT @EngenhariaId = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'ENGENHARIA';

    /* 2. Módulo FATOR_UTILIZACAO_UGS sob ENGENHARIA */
    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'FATOR_UTILIZACAO_UGS'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            @EngenhariaId,
            'FATOR_UTILIZACAO_UGS',
            N'Fator Utilização UGs',
            N'Supervisão (somente visualização, padrão para todos os usuários) e Configuração (ajuste manual de horas das UGs, delegação manual).',
            1
        );
    ELSE
        UPDATE dbo.ENG_ACESSO_MODULOS
        SET NOME = N'Fator Utilização UGs',
            DESCRICAO = N'Supervisão (somente visualização, padrão para todos os usuários) e Configuração (ajuste manual de horas das UGs, delegação manual).',
            ATIVO = 1
        WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'FATOR_UTILIZACAO_UGS';

    SELECT @ModFatorUgId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'FATOR_UTILIZACAO_UGS';

    /* 3. Permissões atômicas do módulo FATOR_UTILIZACAO_UGS */
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @EngenhariaId, @ModFatorUgId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',   N'Supervisão',             N'Visualiza os indicadores e valores de horas em Fator Utilização UGs (padrão para todos os usuários).'),
        ('EDITAR_HORAS', N'Ajuste manual de horas', N'Permite ajustar manualmente os valores de horas das UGs em Fator Utilização UGs (delegação manual).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModFatorUgId AND destino.CODIGO = origem.CODIGO
    );

    /* 4. Perfis do módulo FATOR_UTILIZACAO_UGS na aplicação ENGENHARIA */
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @EngenhariaId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('FATOR_UG_SUPERVISAO',   N'Supervisão',   N'Apenas visualiza os valores e indicadores de Fator Utilização UGs. Padrão ativo para todos os usuários.'),
        ('FATOR_UG_CONFIGURACAO', N'Configuração', N'Permite visualizar e editar manualmente os valores de horas das UGs. Delegação manual.')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @EngenhariaId AND destino.CODIGO = origem.CODIGO
    );

    /* 5. Matriz Perfil -> Permissão */
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @EngenhariaId
    FROM (VALUES
        ('FATOR_UG_SUPERVISAO',   'FATOR_UTILIZACAO_UGS', 'VISUALIZAR'),
        ('FATOR_UG_CONFIGURACAO', 'FATOR_UTILIZACAO_UGS', 'VISUALIZAR'),
        ('FATOR_UG_CONFIGURACAO', 'FATOR_UTILIZACAO_UGS', 'EDITAR_HORAS')
    ) mapa (PERFIL_CODIGO, MODULO_CODIGO, PERMISSAO_CODIGO)
    INNER JOIN dbo.ENG_ACESSO_PERFIS perfil
        ON perfil.APLICACAO_ID = @EngenhariaId
       AND perfil.CODIGO = mapa.PERFIL_CODIGO
    INNER JOIN dbo.ENG_ACESSO_MODULOS modulo
        ON modulo.APLICACAO_ID = @EngenhariaId
       AND modulo.CODIGO = mapa.MODULO_CODIGO
    INNER JOIN dbo.ENG_ACESSO_PERMISSOES permissao
        ON permissao.APLICACAO_ID = @EngenhariaId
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

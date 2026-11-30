SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 009 (revisada): módulo dedicado "Simulador FID" em PLANEJAMENTO.
 * Aparece na árvore Aplicação > Módulo > UHE de "Usuário e acessos", permitindo
 * explicitar quem pode salvar cenários e efetivar simulações no planejamento real.
 * Idempotente: também move para o novo módulo permissões criadas na versão anterior (módulo GERAL).
 */
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @AplicacaoId int;
    DECLARE @ModuloGeralId int;
    DECLARE @ModuloFidId int;

    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'PLANEJAMENTO')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO)
        VALUES ('PLANEJAMENTO', N'Controle de Paradas Programadas', N'Planejamento de manutenção, disponibilidade e simulador FID.');

    SELECT @AplicacaoId = APLICACAO_ID FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'PLANEJAMENTO';

    SELECT @ModuloGeralId = MODULO_ID FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL';

    IF @ModuloGeralId IS NULL
    BEGIN
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO)
        VALUES (@AplicacaoId, 'GERAL', N'Programação de Paradas', N'Permissões operacionais do planejamento.');
        SELECT @ModuloGeralId = MODULO_ID FROM dbo.ENG_ACESSO_MODULOS WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL';
    END;

    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_MODULOS WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'SIMULADOR_FID')
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO)
        VALUES (@AplicacaoId, 'SIMULADOR_FID', N'Simulador FID',
                N'Quem pode salvar cenários simulados e efetivar simulações no planejamento real.');

    SELECT @ModuloFidId = MODULO_ID FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'SIMULADOR_FID';

    /* Move permissões da versão anterior (módulo GERAL) para o módulo Simulador FID. */
    UPDATE dbo.ENG_ACESSO_PERMISSOES
    SET MODULO_ID = @ModuloFidId
    WHERE APLICACAO_ID = @AplicacaoId AND MODULO_ID = @ModuloGeralId
      AND CODIGO IN ('SALVAR_CENARIO', 'GRAVAR_PRODUCAO');

    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @AplicacaoId, @ModuloFidId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',      N'Permite visualização',        N'Acesso ao Simulador FID (pré-requisito das demais permissões do módulo).'),
        ('SALVAR_CENARIO',  N'Salvar cenários simulados',   N'Salva, atualiza e exclui cenários simulados no Simulador FID.'),
        ('GRAVAR_PRODUCAO', N'Efetivar no planejamento real', N'Efetiva eventos simulados do FID no planejamento oficial (produção).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModuloFidId AND destino.CODIGO = origem.CODIGO
    );

    UPDATE dbo.ENG_ACESSO_PERMISSOES
    SET NOME = N'Efetivar no planejamento real'
    WHERE MODULO_ID = @ModuloFidId AND CODIGO = 'GRAVAR_PRODUCAO';

    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @AplicacaoId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('SIMULADOR',      N'Simulador de Cenários',            N'Salva cenários simulados sem alterar o planejamento oficial.'),
        ('PUBLICADOR_FID', N'Efetivação de Cenários no Planejamento', N'Salva cenários e efetiva simulações do FID no planejamento real.')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @AplicacaoId AND destino.CODIGO = origem.CODIGO
    );

    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @AplicacaoId
    FROM (VALUES
        ('SIMULADOR',      'VISUALIZAR'),
        ('SIMULADOR',      'SALVAR_CENARIO'),
        ('PUBLICADOR_FID', 'VISUALIZAR'),
        ('PUBLICADOR_FID', 'SALVAR_CENARIO'),
        ('PUBLICADOR_FID', 'GRAVAR_PRODUCAO')
    ) mapa (PERFIL_CODIGO, PERMISSAO_CODIGO)
    INNER JOIN dbo.ENG_ACESSO_PERFIS perfil
        ON perfil.APLICACAO_ID = @AplicacaoId AND perfil.CODIGO = mapa.PERFIL_CODIGO
    INNER JOIN dbo.ENG_ACESSO_PERMISSOES permissao
        ON permissao.APLICACAO_ID = @AplicacaoId
       AND permissao.MODULO_ID = @ModuloFidId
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

SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 027: adiciona o módulo/página "Análise de Falhas" (ANALISE_FALHAS)
 * dentro da aplicação raiz "Engenharia" (ENGENHARIA), sob controle RBAC por delegação manual:
 *   - Visualização (VISUALIZAR)
 *   - Editor (VISUALIZAR, EDITAR)
 *   - Administrador (VISUALIZAR, EDITAR, SINCRONIZAR_MERCADO)
 *
 * Também cria concessões iniciais (Administrador em todas as UHEs ativas) para os usuários
 * 1808 (Roberto Cabral Lara) e 1199 (Everthon Elias Alcântara dos Santos), preservando
 * concessões já existentes.
 *
 * Idempotente: pode ser executada múltiplas vezes sem duplicar registros.
 */

DECLARE @EngenhariaId int;
DECLARE @ModAnaliseFalhasId int;
DECLARE @PerfilAdminId int;

/* 1. Garante a aplicação raiz ENGENHARIA */
IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ENGENHARIA')
    INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        'ENGENHARIA',
        N'Engenharia',
        N'Ferramentas de engenharia: Simulador FID, Fator Utilização UGs, Análise de Falhas e Lakehouse Industrial.',
        1
    );
ELSE
    UPDATE dbo.ENG_ACESSO_APLICACOES
    SET NOME = N'Engenharia',
        DESCRICAO = N'Ferramentas de engenharia: Simulador FID, Fator Utilização UGs, Análise de Falhas e Lakehouse Industrial.',
        ATIVO = 1
    WHERE CODIGO = 'ENGENHARIA';

SELECT @EngenhariaId = APLICACAO_ID
FROM dbo.ENG_ACESSO_APLICACOES
WHERE CODIGO = 'ENGENHARIA';

/* 2. Módulo ANALISE_FALHAS sob ENGENHARIA */
IF NOT EXISTS (
    SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'ANALISE_FALHAS'
)
    INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    VALUES (
        @EngenhariaId,
        'ANALISE_FALHAS',
        N'Análise de Falhas',
        N'Análise de falhas das unidades geradoras: visualização de indicadores/eventos, edição de classificações e sincronização ONS/CCEE (delegação manual).',
        1
    );
ELSE
    UPDATE dbo.ENG_ACESSO_MODULOS
    SET NOME = N'Análise de Falhas',
        DESCRICAO = N'Análise de falhas das unidades geradoras: visualização de indicadores/eventos, edição de classificações e sincronização ONS/CCEE (delegação manual).',
        ATIVO = 1
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'ANALISE_FALHAS';

SELECT @ModAnaliseFalhasId = MODULO_ID
FROM dbo.ENG_ACESSO_MODULOS
WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'ANALISE_FALHAS';

/* 3. Permissões atômicas do módulo ANALISE_FALHAS */
INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
SELECT @EngenhariaId, @ModAnaliseFalhasId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
FROM (VALUES
    ('VISUALIZAR',          N'Visualizar Análise de Falhas',    N'Visualiza indicadores, gráficos, eventos e detalhes em Análise de Falhas.'),
    ('EDITAR',              N'Editar classificação de falhas',  N'Permite classificar e editar eventos de parada forçada em Análise de Falhas.'),
    ('SINCRONIZAR_MERCADO', N'Sincronizar dados ONS/CCEE',      N'Permite acionar a sincronização manual de dados de mercado (ONS/CCEE) em Análise de Falhas.')
) origem (CODIGO, NOME, DESCRICAO)
WHERE NOT EXISTS (
    SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
    WHERE destino.MODULO_ID = @ModAnaliseFalhasId AND destino.CODIGO = origem.CODIGO
);

/* 4. Perfis do módulo ANALISE_FALHAS na aplicação ENGENHARIA */
INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
SELECT @EngenhariaId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
FROM (VALUES
    ('ANALISE_FALHAS_VISUALIZACAO',  N'Visualização',  N'Apenas visualiza indicadores, gráficos e eventos em Análise de Falhas.'),
    ('ANALISE_FALHAS_EDITOR',        N'Editor',        N'Visualiza e edita classificações de eventos em Análise de Falhas.'),
    ('ANALISE_FALHAS_ADMINISTRADOR', N'Administrador', N'Acesso completo em Análise de Falhas, incluindo edição e sincronização ONS/CCEE.')
) origem (CODIGO, NOME, DESCRICAO)
WHERE NOT EXISTS (
    SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
    WHERE destino.APLICACAO_ID = @EngenhariaId AND destino.CODIGO = origem.CODIGO
);

/* 5. Matriz Perfil -> Permissão */
INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @EngenhariaId
FROM (VALUES
    ('ANALISE_FALHAS_VISUALIZACAO',  'ANALISE_FALHAS', 'VISUALIZAR'),
    ('ANALISE_FALHAS_EDITOR',        'ANALISE_FALHAS', 'VISUALIZAR'),
    ('ANALISE_FALHAS_EDITOR',        'ANALISE_FALHAS', 'EDITAR'),
    ('ANALISE_FALHAS_ADMINISTRADOR', 'ANALISE_FALHAS', 'VISUALIZAR'),
    ('ANALISE_FALHAS_ADMINISTRADOR', 'ANALISE_FALHAS', 'EDITAR'),
    ('ANALISE_FALHAS_ADMINISTRADOR', 'ANALISE_FALHAS', 'SINCRONIZAR_MERCADO')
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

/* 6. Concessões iniciais (Administrador em todas as UHEs ativas) para 1808 e 1199 */
SELECT @PerfilAdminId = PERFIL_ID
FROM dbo.ENG_ACESSO_PERFIS
WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'ANALISE_FALHAS_ADMINISTRADOR';

IF @PerfilAdminId IS NOT NULL
BEGIN
    INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (FUNCIONARIO_COD, APLICACAO_ID, MODULO_ID, UP_COD, BLOQUEADO, ATIVO)
    SELECT u.FUNCIONARIO_COD, @EngenhariaId, @ModAnaliseFalhasId, h.UP_COD, 0, 1
    FROM dbo.ENG_USUARIOS u
    CROSS JOIN dbo.ENG_UHES h
    WHERE u.FUNCIONARIO_COD IN (1808, 1199)
      AND h.ATIVO = 1
      AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
          WHERE g.FUNCIONARIO_COD = u.FUNCIONARIO_COD
            AND g.APLICACAO_ID = @EngenhariaId
            AND g.MODULO_ID = @ModAnaliseFalhasId
            AND g.UP_COD = h.UP_COD
      );

    INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID, PERFIL_ID, APLICACAO_ID)
    SELECT g.USUARIO_APLICACAO_UHE_ID, @PerfilAdminId, @EngenhariaId
    FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
    WHERE g.FUNCIONARIO_COD IN (1808, 1199)
      AND g.APLICACAO_ID = @EngenhariaId
      AND g.MODULO_ID = @ModAnaliseFalhasId
      AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
          WHERE up.USUARIO_APLICACAO_UHE_ID = g.USUARIO_APLICACAO_UHE_ID
            AND up.PERFIL_ID = @PerfilAdminId
      );
END;

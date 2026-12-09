SET NOCOUNT ON;
SET XACT_ABORT ON;

/*
 * Migration 021: cria a aplicação raiz "Engenharia" (ENGENHARIA) em Configurações > Usuário e Acessos,
 * agrupando os módulos/páginas:
 *   1. SIMULADOR_FID — Simulador FID (migrado de PLANEJAMENTO)
 *      - Padrão automático (backend) para todos os usuários: Simulador de Cenários (VISUALIZAR, SALVAR_CENARIO)
 *      - Delegação manual: Efetivação de Cenários no Planejamento (GRAVAR_PRODUCAO)
 *   2. LAKEHOUSE — Lakehouse
 *      - Padrão automático (backend) para todos os usuários: Supervisão e Análise Estática (VISUALIZAR)
 *      - Delegação manual: Saúde PI & MDM (SAUDE_PI_MDM), Administrador Catálogo ISA-95 (GERENCIAR_CATALOGO),
 *        Lakehouse & Dados (LAKEHOUSE_DADOS, ADMINISTRAR_LAKEHOUSE)
 *
 * Idempotente: pode ser executada múltiplas vezes sem duplicar registros nem perder concessões existentes.
 */
BEGIN TRY
    BEGIN TRANSACTION;

    DECLARE @EngenhariaId int;
    DECLARE @ModFidId int;
    DECLARE @ModLakehouseId int;
    DECLARE @OldPlanId int;
    DECLARE @OldPlanFidModId int;

    /* 1. Aplicação raiz ENGENHARIA */
    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ENGENHARIA')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            'ENGENHARIA',
            N'Engenharia',
            N'Ferramentas de engenharia: Simulador FID e Lakehouse Industrial.',
            1
        );
    ELSE
        UPDATE dbo.ENG_ACESSO_APLICACOES
        SET NOME = N'Engenharia',
            DESCRICAO = N'Ferramentas de engenharia: Simulador FID e Lakehouse Industrial.',
            ATIVO = 1
        WHERE CODIGO = 'ENGENHARIA';

    SELECT @EngenhariaId = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'ENGENHARIA';

    /* 2. Módulo SIMULADOR_FID sob ENGENHARIA */
    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'SIMULADOR_FID'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            @EngenhariaId,
            'SIMULADOR_FID',
            N'Simulador FID',
            N'Simulador de Cenários (padrão para todos os usuários) e Efetivação de Cenários no Planejamento (delegação manual).',
            1
        );

    SELECT @ModFidId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'SIMULADOR_FID';

    /* 3. Módulo LAKEHOUSE sob ENGENHARIA */
    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'LAKEHOUSE'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
        VALUES (
            @EngenhariaId,
            'LAKEHOUSE',
            N'Lakehouse',
            N'Supervisão em Tempo Real e Análise Estática (padrão para todos os usuários); Saúde PI & MDM, Catálogo ISA-95 e Lakehouse & Dados (delegação manual).',
            1
        );

    SELECT @ModLakehouseId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @EngenhariaId AND CODIGO = 'LAKEHOUSE';

    /* 4. Permissões atômicas do módulo SIMULADOR_FID */
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @EngenhariaId, @ModFidId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',      N'Permite visualização',           N'Acesso ao Simulador FID (padrão para todos os usuários).'),
        ('SALVAR_CENARIO',  N'Salvar cenários simulados',      N'Salva, atualiza e exclui cenários simulados no Simulador FID (padrão para todos os usuários).'),
        ('GRAVAR_PRODUCAO', N'Efetivar no planejamento real',  N'Efetiva eventos simulados do FID no planejamento oficial (delegação manual).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModFidId AND destino.CODIGO = origem.CODIGO
    );

    /* 5. Permissões atômicas do módulo LAKEHOUSE */
    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @EngenhariaId, @ModLakehouseId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('VISUALIZAR',            N'Supervisão e Análise Estática',         N'Acesso padrão à Supervisão em Tempo Real e Análise Estática.'),
        ('SAUDE_PI_MDM',          N'Saúde PI & MDM',                        N'Acesso ao diagnóstico de qualidade OPC/PI, pontos congelados e indisponibilidade (delegação manual).'),
        ('GERENCIAR_CATALOGO',    N'Gerenciar árvore ISA-95 e tags',        N'Cria, edita, calibra, move e exclui ativos ISA-95 e pontos industriais (delegação manual).'),
        ('LAKEHOUSE_DADOS',       N'Visualizar Lakehouse & Dados',          N'Consulta camadas Medallion, FinOps, MLOps, Dagster, endpoints e catálogo (delegação manual).'),
        ('ADMINISTRAR_LAKEHOUSE', N'Administrar Lakehouse, SQL e Simulador',N'Materializa camadas/modelos, executa SQL Studio, importa XLSX e controla o simulador (delegação manual).')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModLakehouseId AND destino.CODIGO = origem.CODIGO
    );

    /* 6. Perfis da aplicação ENGENHARIA (Simulador FID + Lakehouse) */
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT @EngenhariaId, origem.CODIGO, origem.NOME, origem.DESCRICAO, 1
    FROM (VALUES
        ('SIMULADOR',                N'Simulador de Cenários',                  N'Salva cenários simulados sem alterar o planejamento oficial. Padrão ativo para todos os usuários.'),
        ('PUBLICADOR_FID',           N'Efetivação de Cenários no Planejamento', N'Salva cenários e efetiva simulações do FID no planejamento real. Delegação manual.'),
        ('LAKEHOUSE_VISUALIZADOR',   N'Supervisão e Análise Estática',          N'Acesso somente leitura à Supervisão em Tempo Real e Análise Estática. Padrão ativo para todos os usuários.'),
        ('LAKEHOUSE_SAUDE_PI',       N'Saúde PI & MDM',                         N'Libera o painel Saúde PI & MDM além do acesso padrão. Delegação manual.'),
        ('LAKEHOUSE_ADMIN_CATALOGO', N'Administrador (Catálogo ISA-95)',        N'Gerencia ativos da árvore ISA-95, calibração de tags e Saúde PI & MDM. Delegação manual.'),
        ('LAKEHOUSE_SUPERADMIN',     N'Lakehouse & Dados (Superadmin)',         N'Acesso integral a Lakehouse & Dados, SQL Studio, FinOps, MLOps, Catálogo e Simulador. Delegação manual.')
    ) origem (CODIGO, NOME, DESCRICAO)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @EngenhariaId AND destino.CODIGO = origem.CODIGO
    );

    /* 7. Matriz Perfil -> Permissão */
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @EngenhariaId
    FROM (VALUES
        ('SIMULADOR',                'SIMULADOR_FID', 'VISUALIZAR'),
        ('SIMULADOR',                'SIMULADOR_FID', 'SALVAR_CENARIO'),
        ('PUBLICADOR_FID',           'SIMULADOR_FID', 'VISUALIZAR'),
        ('PUBLICADOR_FID',           'SIMULADOR_FID', 'SALVAR_CENARIO'),
        ('PUBLICADOR_FID',           'SIMULADOR_FID', 'GRAVAR_PRODUCAO'),
        ('LAKEHOUSE_VISUALIZADOR',   'LAKEHOUSE',     'VISUALIZAR'),
        ('LAKEHOUSE_SAUDE_PI',       'LAKEHOUSE',     'VISUALIZAR'),
        ('LAKEHOUSE_SAUDE_PI',       'LAKEHOUSE',     'SAUDE_PI_MDM'),
        ('LAKEHOUSE_ADMIN_CATALOGO', 'LAKEHOUSE',     'VISUALIZAR'),
        ('LAKEHOUSE_ADMIN_CATALOGO', 'LAKEHOUSE',     'SAUDE_PI_MDM'),
        ('LAKEHOUSE_ADMIN_CATALOGO', 'LAKEHOUSE',     'GERENCIAR_CATALOGO'),
        ('LAKEHOUSE_SUPERADMIN',     'LAKEHOUSE',     'VISUALIZAR'),
        ('LAKEHOUSE_SUPERADMIN',     'LAKEHOUSE',     'SAUDE_PI_MDM'),
        ('LAKEHOUSE_SUPERADMIN',     'LAKEHOUSE',     'GERENCIAR_CATALOGO'),
        ('LAKEHOUSE_SUPERADMIN',     'LAKEHOUSE',     'LAKEHOUSE_DADOS'),
        ('LAKEHOUSE_SUPERADMIN',     'LAKEHOUSE',     'ADMINISTRAR_LAKEHOUSE')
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

    /* 8. Migra concessões existentes de PLANEJAMENTO/SIMULADOR_FID para ENGENHARIA/SIMULADOR_FID */
    SELECT @OldPlanId = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'PLANEJAMENTO';

    IF @OldPlanId IS NOT NULL
    BEGIN
        SELECT @OldPlanFidModId = MODULO_ID
        FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @OldPlanId AND CODIGO = 'SIMULADOR_FID';

        IF @OldPlanFidModId IS NOT NULL
        BEGIN
            /* 8a. Cria grants equivalentes em ENGENHARIA/SIMULADOR_FID */
            INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (
                FUNCIONARIO_COD, APLICACAO_ID, MODULO_ID, UP_COD,
                ATIVO, BLOQUEADO, VALIDO_DE, VALIDO_ATE
            )
            SELECT DISTINCT
                g.FUNCIONARIO_COD, @EngenhariaId, @ModFidId, g.UP_COD,
                g.ATIVO, g.BLOQUEADO, g.VALIDO_DE, g.VALIDO_ATE
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
            LEFT JOIN dbo.ENG_ACESSO_USUARIO_PERFIS up
                ON up.USUARIO_APLICACAO_UHE_ID = g.USUARIO_APLICACAO_UHE_ID
               AND up.APLICACAO_ID = g.APLICACAO_ID
            LEFT JOIN dbo.ENG_ACESSO_PERFIS oldR
                ON oldR.PERFIL_ID = up.PERFIL_ID
               AND oldR.APLICACAO_ID = @OldPlanId
            WHERE g.APLICACAO_ID = @OldPlanId
              AND (
                  g.MODULO_ID = @OldPlanFidModId
                  OR oldR.CODIGO IN ('SIMULADOR', 'PUBLICADOR_FID')
              )
              AND NOT EXISTS (
                  SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE dest
                  WHERE dest.FUNCIONARIO_COD = g.FUNCIONARIO_COD
                    AND dest.APLICACAO_ID = @EngenhariaId
                    AND dest.MODULO_ID = @ModFidId
                    AND dest.UP_COD = g.UP_COD
              );

            /* 8b. Migra vínculos de perfis SIMULADOR e PUBLICADOR_FID */
            INSERT dbo.ENG_ACESSO_USUARIO_PERFIS (USUARIO_APLICACAO_UHE_ID, PERFIL_ID, APLICACAO_ID)
            SELECT DISTINCT
                destG.USUARIO_APLICACAO_UHE_ID,
                newR.PERFIL_ID,
                @EngenhariaId
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE oldG
            INNER JOIN dbo.ENG_ACESSO_USUARIO_PERFIS oldUP
                ON oldUP.USUARIO_APLICACAO_UHE_ID = oldG.USUARIO_APLICACAO_UHE_ID
               AND oldUP.APLICACAO_ID = oldG.APLICACAO_ID
            INNER JOIN dbo.ENG_ACESSO_PERFIS oldR
                ON oldR.PERFIL_ID = oldUP.PERFIL_ID
               AND oldR.APLICACAO_ID = @OldPlanId
               AND oldR.CODIGO IN ('SIMULADOR', 'PUBLICADOR_FID')
            INNER JOIN dbo.ENG_ACESSO_PERFIS newR
                ON newR.APLICACAO_ID = @EngenhariaId
               AND newR.CODIGO = oldR.CODIGO
            INNER JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE destG
                ON destG.FUNCIONARIO_COD = oldG.FUNCIONARIO_COD
               AND destG.APLICACAO_ID = @EngenhariaId
               AND destG.MODULO_ID = @ModFidId
               AND destG.UP_COD = oldG.UP_COD
            WHERE oldG.APLICACAO_ID = @OldPlanId
              AND NOT EXISTS (
                  SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS destUP
                  WHERE destUP.USUARIO_APLICACAO_UHE_ID = destG.USUARIO_APLICACAO_UHE_ID
                    AND destUP.PERFIL_ID = newR.PERFIL_ID
              );

            /* 8c. Migra perfis de grupos (se a tabela existir) */
            IF OBJECT_ID(N'dbo.ENG_ACESSO_GRUPO_PERFIS', N'U') IS NOT NULL
            BEGIN
                EXEC sys.sp_executesql N'
                    INSERT dbo.ENG_ACESSO_GRUPO_PERFIS (GRUPO_ID, APLICACAO_ID, MODULO_ID, UP_COD, PERFIL_ID)
                    SELECT DISTINCT gp.GRUPO_ID, @EngId, @NewModId, gp.UP_COD, newR.PERFIL_ID
                    FROM dbo.ENG_ACESSO_GRUPO_PERFIS gp
                    INNER JOIN dbo.ENG_ACESSO_PERFIS oldR
                        ON oldR.PERFIL_ID = gp.PERFIL_ID
                       AND oldR.APLICACAO_ID = @OldAppId
                       AND oldR.CODIGO IN (''SIMULADOR'', ''PUBLICADOR_FID'')
                    INNER JOIN dbo.ENG_ACESSO_PERFIS newR
                        ON newR.APLICACAO_ID = @EngId
                       AND newR.CODIGO = oldR.CODIGO
                    WHERE gp.APLICACAO_ID = @OldAppId
                      AND gp.MODULO_ID = @OldModId
                      AND NOT EXISTS (
                          SELECT 1 FROM dbo.ENG_ACESSO_GRUPO_PERFIS dest
                          WHERE dest.GRUPO_ID = gp.GRUPO_ID
                            AND dest.MODULO_ID = @NewModId
                            AND ((dest.UP_COD IS NULL AND gp.UP_COD IS NULL) OR dest.UP_COD = gp.UP_COD)
                            AND dest.PERFIL_ID = newR.PERFIL_ID
                      );

                    DELETE FROM dbo.ENG_ACESSO_GRUPO_PERFIS
                    WHERE APLICACAO_ID = @OldAppId AND MODULO_ID = @OldModId;
                ',
                N'@EngId int, @NewModId int, @OldAppId int, @OldModId int',
                @EngId = @EngenhariaId,
                @NewModId = @ModFidId,
                @OldAppId = @OldPlanId,
                @OldModId = @OldPlanFidModId;
            END;

            /* 8d. Remove referências antigas em PLANEJAMENTO/SIMULADOR_FID */
            DELETE up
            FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
            INNER JOIN dbo.ENG_ACESSO_PERFIS r
                ON r.PERFIL_ID = up.PERFIL_ID
               AND r.APLICACAO_ID = @OldPlanId
            WHERE up.APLICACAO_ID = @OldPlanId
              AND r.CODIGO IN ('SIMULADOR', 'PUBLICADOR_FID');

            DELETE up
            FROM dbo.ENG_ACESSO_USUARIO_PERFIS up
            INNER JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE g
                ON g.USUARIO_APLICACAO_UHE_ID = up.USUARIO_APLICACAO_UHE_ID
            WHERE g.APLICACAO_ID = @OldPlanId
              AND g.MODULO_ID = @OldPlanFidModId;

            DELETE FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE
            WHERE APLICACAO_ID = @OldPlanId
              AND MODULO_ID = @OldPlanFidModId;

            DELETE rp
            FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES rp
            INNER JOIN dbo.ENG_ACESSO_PERMISSOES p ON p.PERMISSAO_ID = rp.PERMISSAO_ID
            WHERE p.APLICACAO_ID = @OldPlanId
              AND p.MODULO_ID = @OldPlanFidModId;

            DELETE rp
            FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES rp
            INNER JOIN dbo.ENG_ACESSO_PERFIS r ON r.PERFIL_ID = rp.PERFIL_ID
            WHERE r.APLICACAO_ID = @OldPlanId
              AND r.CODIGO IN ('SIMULADOR', 'PUBLICADOR_FID');

            DELETE FROM dbo.ENG_ACESSO_PERFIS
            WHERE APLICACAO_ID = @OldPlanId
              AND CODIGO IN ('SIMULADOR', 'PUBLICADOR_FID');

            DELETE FROM dbo.ENG_ACESSO_PERMISSOES
            WHERE APLICACAO_ID = @OldPlanId
              AND MODULO_ID = @OldPlanFidModId;

            DELETE FROM dbo.ENG_ACESSO_MODULOS
            WHERE APLICACAO_ID = @OldPlanId
              AND MODULO_ID = @OldPlanFidModId;
        END;
    END;

    /* 9. Caso exista uma aplicação legada separada 'LAKEHOUSE', desativa para evitar duplicidade na árvore */
    UPDATE dbo.ENG_ACESSO_APLICACOES
    SET ATIVO = 0
    WHERE CODIGO = 'LAKEHOUSE'
      AND APLICACAO_ID <> @EngenhariaId;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

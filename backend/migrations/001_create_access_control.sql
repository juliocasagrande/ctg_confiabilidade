SET NOCOUNT ON;
SET XACT_ABORT ON;

BEGIN TRY
    BEGIN TRANSACTION;

    /* Catálogo das aplicações protegidas pelo controle de acesso. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_APLICACOES', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_APLICACOES (
            APLICACAO_ID       int IDENTITY(1,1) NOT NULL,
            CODIGO             varchar(50) NOT NULL,
            NOME               nvarchar(120) NOT NULL,
            DESCRICAO          nvarchar(500) NULL,
            ATIVO              bit NOT NULL CONSTRAINT DF_ENG_ACESSO_APLICACOES_ATIVO DEFAULT (1),
            CRIADO_EM          datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_APLICACOES_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            ALTERADO_EM        datetime2(0) NULL,
            CONSTRAINT PK_ENG_ACESSO_APLICACOES PRIMARY KEY CLUSTERED (APLICACAO_ID),
            CONSTRAINT UQ_ENG_ACESSO_APLICACOES_CODIGO UNIQUE (CODIGO)
        );
    END;

    /* Agrupamento funcional das permissões dentro de uma aplicação. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_MODULOS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_MODULOS (
            MODULO_ID          int IDENTITY(1,1) NOT NULL,
            APLICACAO_ID       int NOT NULL,
            CODIGO             varchar(50) NOT NULL,
            NOME               nvarchar(120) NOT NULL,
            DESCRICAO          nvarchar(500) NULL,
            ATIVO              bit NOT NULL CONSTRAINT DF_ENG_ACESSO_MODULOS_ATIVO DEFAULT (1),
            CRIADO_EM          datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_MODULOS_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            ALTERADO_EM        datetime2(0) NULL,
            CONSTRAINT PK_ENG_ACESSO_MODULOS PRIMARY KEY CLUSTERED (MODULO_ID),
            CONSTRAINT FK_ENG_ACESSO_MODULOS_APLICACAO FOREIGN KEY (APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_APLICACOES (APLICACAO_ID),
            CONSTRAINT UQ_ENG_ACESSO_MODULOS_APLICACAO_CODIGO UNIQUE (APLICACAO_ID, CODIGO),
            CONSTRAINT UQ_ENG_ACESSO_MODULOS_ID_APLICACAO UNIQUE (MODULO_ID, APLICACAO_ID)
        );
    END;

    /* Ações atômicas verificadas pelo backend, por exemplo ESCOVAS.MEDICOES.REGISTRAR. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERMISSOES', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_PERMISSOES (
            PERMISSAO_ID       int IDENTITY(1,1) NOT NULL,
            APLICACAO_ID       int NOT NULL,
            MODULO_ID          int NOT NULL,
            CODIGO             varchar(80) NOT NULL,
            NOME               nvarchar(120) NOT NULL,
            DESCRICAO          nvarchar(500) NULL,
            ATIVO              bit NOT NULL CONSTRAINT DF_ENG_ACESSO_PERMISSOES_ATIVO DEFAULT (1),
            CRIADO_EM          datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_PERMISSOES_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            ALTERADO_EM        datetime2(0) NULL,
            CONSTRAINT PK_ENG_ACESSO_PERMISSOES PRIMARY KEY CLUSTERED (PERMISSAO_ID),
            CONSTRAINT FK_ENG_ACESSO_PERMISSOES_MODULO FOREIGN KEY (MODULO_ID, APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_MODULOS (MODULO_ID, APLICACAO_ID),
            CONSTRAINT UQ_ENG_ACESSO_PERMISSOES_MODULO_CODIGO UNIQUE (MODULO_ID, CODIGO),
            CONSTRAINT UQ_ENG_ACESSO_PERMISSOES_ID_APLICACAO UNIQUE (PERMISSAO_ID, APLICACAO_ID)
        );
    END;

    /* Perfis são conjuntos nomeados de permissões e pertencem a uma aplicação. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERFIS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_PERFIS (
            PERFIL_ID          int IDENTITY(1,1) NOT NULL,
            APLICACAO_ID       int NOT NULL,
            CODIGO             varchar(80) NOT NULL,
            NOME               nvarchar(120) NOT NULL,
            DESCRICAO          nvarchar(500) NULL,
            ATIVO              bit NOT NULL CONSTRAINT DF_ENG_ACESSO_PERFIS_ATIVO DEFAULT (1),
            CRIADO_EM          datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_PERFIS_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            ALTERADO_EM        datetime2(0) NULL,
            CONSTRAINT PK_ENG_ACESSO_PERFIS PRIMARY KEY CLUSTERED (PERFIL_ID),
            CONSTRAINT FK_ENG_ACESSO_PERFIS_APLICACAO FOREIGN KEY (APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_APLICACOES (APLICACAO_ID),
            CONSTRAINT UQ_ENG_ACESSO_PERFIS_APLICACAO_CODIGO UNIQUE (APLICACAO_ID, CODIGO),
            CONSTRAINT UQ_ENG_ACESSO_PERFIS_ID_APLICACAO UNIQUE (PERFIL_ID, APLICACAO_ID)
        );
    END;

    /* Relaciona cada perfil às permissões da mesma aplicação. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_PERFIL_PERMISSOES', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_PERFIL_PERMISSOES (
            PERFIL_ID          int NOT NULL,
            PERMISSAO_ID       int NOT NULL,
            APLICACAO_ID       int NOT NULL,
            CRIADO_EM          datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_PERFIL_PERMISSOES_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            CONSTRAINT PK_ENG_ACESSO_PERFIL_PERMISSOES PRIMARY KEY CLUSTERED (PERFIL_ID, PERMISSAO_ID),
            CONSTRAINT FK_ENG_ACESSO_PERFIL_PERMISSOES_PERFIL FOREIGN KEY (PERFIL_ID, APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_PERFIS (PERFIL_ID, APLICACAO_ID),
            CONSTRAINT FK_ENG_ACESSO_PERFIL_PERMISSOES_PERMISSAO FOREIGN KEY (PERMISSAO_ID, APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_PERMISSOES (PERMISSAO_ID, APLICACAO_ID)
        );
    END;

    /* Concessão básica do usuário para uma aplicação em uma UHE. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (
            USUARIO_APLICACAO_UHE_ID bigint IDENTITY(1,1) NOT NULL,
            FUNCIONARIO_COD          bigint NOT NULL,
            APLICACAO_ID             int NOT NULL,
            UP_COD                   int NOT NULL,
            BLOQUEADO                bit NOT NULL CONSTRAINT DF_ENG_ACESSO_USUARIO_APP_UHE_BLOQUEADO DEFAULT (0),
            ATIVO                    bit NOT NULL CONSTRAINT DF_ENG_ACESSO_USUARIO_APP_UHE_ATIVO DEFAULT (1),
            VALIDO_DE                datetime2(0) NULL,
            VALIDO_ATE               datetime2(0) NULL,
            CRIADO_EM                datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_USUARIO_APP_UHE_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            CRIADO_POR               bigint NULL,
            ALTERADO_EM              datetime2(0) NULL,
            ALTERADO_POR             bigint NULL,
            CONSTRAINT PK_ENG_ACESSO_USUARIO_APLICACAO_UHE PRIMARY KEY CLUSTERED (USUARIO_APLICACAO_UHE_ID),
            CONSTRAINT FK_ENG_ACESSO_USUARIO_APP_UHE_USUARIO FOREIGN KEY (FUNCIONARIO_COD)
                REFERENCES dbo.ENG_USUARIOS (FUNCIONARIO_COD),
            CONSTRAINT FK_ENG_ACESSO_USUARIO_APP_UHE_APLICACAO FOREIGN KEY (APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_APLICACOES (APLICACAO_ID),
            CONSTRAINT FK_ENG_ACESSO_USUARIO_APP_UHE_UHE FOREIGN KEY (UP_COD)
                REFERENCES dbo.ENG_UHES (UP_COD),
            CONSTRAINT CK_ENG_ACESSO_USUARIO_APP_UHE_VALIDADE CHECK (VALIDO_ATE IS NULL OR VALIDO_DE IS NULL OR VALIDO_ATE >= VALIDO_DE),
            CONSTRAINT UQ_ENG_ACESSO_USUARIO_APP_UHE UNIQUE (FUNCIONARIO_COD, APLICACAO_ID, UP_COD),
            CONSTRAINT UQ_ENG_ACESSO_USUARIO_APP_UHE_ID_APP UNIQUE (USUARIO_APLICACAO_UHE_ID, APLICACAO_ID)
        );
    END;

    /* Um usuário pode acumular mais de um perfil na mesma aplicação/UHE. */
    IF OBJECT_ID(N'dbo.ENG_ACESSO_USUARIO_PERFIS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ENG_ACESSO_USUARIO_PERFIS (
            USUARIO_APLICACAO_UHE_ID bigint NOT NULL,
            PERFIL_ID                int NOT NULL,
            APLICACAO_ID             int NOT NULL,
            CRIADO_EM                datetime2(0) NOT NULL CONSTRAINT DF_ENG_ACESSO_USUARIO_PERFIS_CRIADO_EM DEFAULT (SYSUTCDATETIME()),
            CRIADO_POR               bigint NULL,
            CONSTRAINT PK_ENG_ACESSO_USUARIO_PERFIS PRIMARY KEY CLUSTERED (USUARIO_APLICACAO_UHE_ID, PERFIL_ID),
            CONSTRAINT FK_ENG_ACESSO_USUARIO_PERFIS_CONCESSAO FOREIGN KEY (USUARIO_APLICACAO_UHE_ID, APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE (USUARIO_APLICACAO_UHE_ID, APLICACAO_ID),
            CONSTRAINT FK_ENG_ACESSO_USUARIO_PERFIS_PERFIL FOREIGN KEY (PERFIL_ID, APLICACAO_ID)
                REFERENCES dbo.ENG_ACESSO_PERFIS (PERFIL_ID, APLICACAO_ID)
        );
    END;

    DECLARE @AplicacaoId int;
    DECLARE @ModuloId int;

    /* Seed da aplicação de escovas. */
    IF NOT EXISTS (SELECT 1 FROM dbo.ENG_ACESSO_APLICACOES WHERE CODIGO = 'ESCOVAS')
        INSERT dbo.ENG_ACESSO_APLICACOES (CODIGO, NOME, DESCRICAO)
        VALUES ('ESCOVAS', N'Controle de Escovas de Excitação', N'Aplicação para medições, alertas e administração das escovas de excitação.');

    SELECT @AplicacaoId = APLICACAO_ID
    FROM dbo.ENG_ACESSO_APLICACOES
    WHERE CODIGO = 'ESCOVAS';

    IF NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_MODULOS
        WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL'
    )
        INSERT dbo.ENG_ACESSO_MODULOS (APLICACAO_ID, CODIGO, NOME, DESCRICAO)
        VALUES (@AplicacaoId, 'GERAL', N'Funcionalidades gerais', N'Permissões migradas da estrutura original de perfis de escovas.');

    SELECT @ModuloId = MODULO_ID
    FROM dbo.ENG_ACESSO_MODULOS
    WHERE APLICACAO_ID = @AplicacaoId AND CODIGO = 'GERAL';

    INSERT dbo.ENG_ACESSO_PERMISSOES (APLICACAO_ID, MODULO_ID, CODIGO, NOME)
    SELECT @AplicacaoId, @ModuloId, origem.CODIGO, origem.NOME
    FROM (VALUES
        ('VISUALIZAR',            N'Visualizar'),
        ('REGISTRAR_MEDICAO',     N'Registrar medição'),
        ('IMPORTAR_PLANILHA',     N'Importar planilha'),
        ('RECONHECER_ALERTA',     N'Reconhecer alerta'),
        ('ADMINISTRAR_ACESSOS',   N'Administrar acessos')
    ) origem (CODIGO, NOME)
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.ENG_ACESSO_PERMISSOES destino
        WHERE destino.MODULO_ID = @ModuloId AND destino.CODIGO = origem.CODIGO
    );

    /* Migra os perfis mantendo nome, descrição e estado da origem. */
    INSERT dbo.ENG_ACESSO_PERFIS (APLICACAO_ID, CODIGO, NOME, DESCRICAO, ATIVO)
    SELECT
        @AplicacaoId,
        UPPER(REPLACE(LTRIM(RTRIM(origem.NOME)), ' ', '_')),
        origem.NOME,
        origem.DESCRICAO,
        origem.ATIVO
    FROM dbo.ENG_ESCOVAS_PERFIS origem
    WHERE NOT EXISTS (
        SELECT 1
        FROM dbo.ENG_ACESSO_PERFIS destino
        WHERE destino.APLICACAO_ID = @AplicacaoId
          AND destino.CODIGO = UPPER(REPLACE(LTRIM(RTRIM(origem.NOME)), ' ', '_'))
    );

    /* Converte os flags dos perfis antigos em relacionamentos perfil-permissão. */
    INSERT dbo.ENG_ACESSO_PERFIL_PERMISSOES (PERFIL_ID, PERMISSAO_ID, APLICACAO_ID)
    SELECT perfil.PERFIL_ID, permissao.PERMISSAO_ID, @AplicacaoId
    FROM dbo.ENG_ESCOVAS_PERFIS origem
    INNER JOIN dbo.ENG_ACESSO_PERFIS perfil
        ON perfil.APLICACAO_ID = @AplicacaoId
       AND perfil.CODIGO = UPPER(REPLACE(LTRIM(RTRIM(origem.NOME)), ' ', '_'))
    CROSS APPLY (VALUES
        ('VISUALIZAR',          origem.PODE_VISUALIZAR),
        ('REGISTRAR_MEDICAO',   origem.PODE_REGISTRAR_MEDICAO),
        ('IMPORTAR_PLANILHA',   origem.PODE_IMPORTAR_PLANILHA),
        ('RECONHECER_ALERTA',   origem.PODE_RECONHECER_ALERTA),
        ('ADMINISTRAR_ACESSOS', origem.PODE_ADMINISTRAR_ACESSOS)
    ) regra (CODIGO, CONCEDIDA)
    INNER JOIN dbo.ENG_ACESSO_PERMISSOES permissao
        ON permissao.APLICACAO_ID = @AplicacaoId
       AND permissao.MODULO_ID = @ModuloId
       AND permissao.CODIGO = regra.CODIGO
    WHERE regra.CONCEDIDA = 1
      AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES existente
          WHERE existente.PERFIL_ID = perfil.PERFIL_ID
            AND existente.PERMISSAO_ID = permissao.PERMISSAO_ID
      );

    /* Migra as concessões existentes por usuário/UHE que possuem perfil de escovas. */
    INSERT dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE
        (FUNCIONARIO_COD, APLICACAO_ID, UP_COD, BLOQUEADO, ATIVO)
    SELECT origem.FUNCIONARIO_COD, @AplicacaoId, origem.UP_COD, origem.BLOQUEADO, 1
    FROM dbo.ENG_ACESSO origem
    WHERE origem.ESCOVAS_PERFIL_ID IS NOT NULL
      AND origem.UP_COD IS NOT NULL
      AND NOT EXISTS (
          SELECT 1
          FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE destino
          WHERE destino.FUNCIONARIO_COD = origem.FUNCIONARIO_COD
            AND destino.APLICACAO_ID = @AplicacaoId
            AND destino.UP_COD = origem.UP_COD
      );

    /* Relaciona cada concessão ao perfil equivalente da estrutura antiga. */
    INSERT dbo.ENG_ACESSO_USUARIO_PERFIS
        (USUARIO_APLICACAO_UHE_ID, PERFIL_ID, APLICACAO_ID)
    SELECT concessao.USUARIO_APLICACAO_UHE_ID, perfil.PERFIL_ID, @AplicacaoId
    FROM dbo.ENG_ACESSO origem
    INNER JOIN dbo.ENG_ESCOVAS_PERFIS perfilOrigem
        ON perfilOrigem.PERFIL_ID = origem.ESCOVAS_PERFIL_ID
    INNER JOIN dbo.ENG_ACESSO_PERFIS perfil
        ON perfil.APLICACAO_ID = @AplicacaoId
       AND perfil.CODIGO = UPPER(REPLACE(LTRIM(RTRIM(perfilOrigem.NOME)), ' ', '_'))
    INNER JOIN dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE concessao
        ON concessao.FUNCIONARIO_COD = origem.FUNCIONARIO_COD
       AND concessao.APLICACAO_ID = @AplicacaoId
       AND concessao.UP_COD = origem.UP_COD
    WHERE origem.ESCOVAS_PERFIL_ID IS NOT NULL
      AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ACESSO_USUARIO_PERFIS destino
          WHERE destino.USUARIO_APLICACAO_UHE_ID = concessao.USUARIO_APLICACAO_UHE_ID
            AND destino.PERFIL_ID = perfil.PERFIL_ID
      );

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

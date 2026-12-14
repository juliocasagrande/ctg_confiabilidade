const { asInt, getActorId, mapScenarioTableError, asOptionalInt, normalizeSharePermission } = require('./fidParametersRepository');
const { getPool, sql } = require('../config/database');
const { catalogCache } = require('../services/readCache');

/** Consulta rápida de acesso e papel ('owner' | 'editor' | 'leitura') do ator autenticado em um cenário. */
async function getScenarioAccess(scenarioIdValue, { authUser = null, allowedPlantIds = null } = {}) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const res = await pool.request()
      .input('id', sql.BigInt, scenarioId)
      .input('actorId', sql.BigInt, actorId)
      .query(`
        SELECT C.CENARIO_ID AS id, C.UHE_ID AS plantId, C.NOME AS nome, C.CRIADO_POR AS criadoPor,
          COALESCE(C.ALTERADO_EM, C.CRIADO_EM) AS [version],
          SME.PERMISSAO AS sharePermission
        FROM dbo.PERF_SIMULACAO_CENARIO AS C
        LEFT JOIN dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS SME
          ON SME.CENARIO_ID = C.CENARIO_ID AND SME.FUNCIONARIO_COD = @actorId
        WHERE C.CENARIO_ID = @id AND C.ATIVO = 1;
      `);
    const row = res.recordset?.[0];
    if (!row) {
      throw Object.assign(new Error('Cenário não encontrado ou sem permissão de acesso.'), { statusCode: 404 });
    }
    const plantId = Number(row.plantId);
    if (allowedPlantIds !== null && !allowedPlantIds.includes(plantId)) {
      throw Object.assign(new Error('Você não possui permissão para acessar este cenário nesta UHE.'), { statusCode: 403 });
    }
    const ownerId = Number(row.criadoPor);
    const isOwner = ownerId === actorId;
    const sharePerm = row.sharePermission
      ? (String(row.sharePermission).trim().toLowerCase() === 'editor' ? 'editor' : 'leitura')
      : null;
    if (!isOwner && !sharePerm) {
      throw Object.assign(new Error('Cenário não encontrado ou sem permissão de acesso.'), { statusCode: 404 });
    }
    const permission = isOwner ? 'owner' : sharePerm;
    return {
      id: scenarioId,
      plantId,
      version: row.version,
      nome: row.nome || '',
      ownerId,
      isOwner,
      role: permission,
      permission,
      canEdit: isOwner || permission === 'editor'
    };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Lista usuários ativos elegíveis para receber compartilhamento de cenário na UHE. */
async function listShareableUsers({ authUser = null, plantId = null, allowedPlantIds = null } = {}) {
  const actorId = getActorId(authUser);
  const filterPlant = asOptionalInt(plantId, 'UHE');
  if (!actorId) return { items: [], total: 0 };
  if (filterPlant !== null && allowedPlantIds !== null && !allowedPlantIds.includes(filterPlant)) {
    throw Object.assign(new Error('Você não possui permissão para compartilhar cenários nesta UHE.'), { statusCode: 403 });
  }
  const allItems = await catalogCache.get(`fid-share-users:${filterPlant ?? 'ALL'}`, async () => {
    const pool = await getPool();
    const result = await pool.request()
      .input('actorId', sql.BigInt, -1)
      .input('plantId', sql.Int, filterPlant)
      .query(`
      SELECT
        U.FUNCIONARIO_COD AS id,
        LTRIM(RTRIM(F.NOME)) AS name,
        LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
        LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
        LTRIM(RTRIM(COALESCE(F.FUNCAO, ''))) AS jobTitle,
        CAST(CASE
          WHEN U.ADMIN = 1 THEN 1
          WHEN NOT EXISTS (
            SELECT 1
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE AS BLK
            INNER JOIN dbo.ENG_ACESSO_APLICACOES AS APP ON APP.APLICACAO_ID = BLK.APLICACAO_ID AND APP.CODIGO = 'ENGENHARIA'
            INNER JOIN dbo.ENG_ACESSO_MODULOS AS M ON M.APLICACAO_ID = APP.APLICACAO_ID AND M.CODIGO = 'SIMULADOR_FID'
            WHERE BLK.FUNCIONARIO_COD = U.FUNCIONARIO_COD
              AND (@plantId IS NULL OR BLK.UP_COD = @plantId)
              AND (BLK.MODULO_ID = M.MODULO_ID OR BLK.MODULO_ID IS NULL)
              AND (BLK.ATIVO = 0 OR BLK.BLOQUEADO = 1)
          ) THEN 1
          ELSE 0
        END AS bit) AS canSaveScenario
      FROM dbo.ENG_USUARIOS AS U
      INNER JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = U.FUNCIONARIO_COD
      LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
      WHERE U.BLOQUEADO = 0
        AND U.SSO_HABILITADO = 1
        AND F.ATIVO = 1
        AND U.FUNCIONARIO_COD <> @actorId
        AND (
          U.ADMIN = 1
          OR NOT EXISTS (
            SELECT 1
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE AS BLK
            INNER JOIN dbo.ENG_ACESSO_APLICACOES AS APP ON APP.APLICACAO_ID = BLK.APLICACAO_ID AND APP.CODIGO = 'ENGENHARIA'
            INNER JOIN dbo.ENG_ACESSO_MODULOS AS M ON M.APLICACAO_ID = APP.APLICACAO_ID AND M.CODIGO = 'SIMULADOR_FID'
            WHERE BLK.FUNCIONARIO_COD = U.FUNCIONARIO_COD
              AND (@plantId IS NULL OR BLK.UP_COD = @plantId)
              AND (BLK.MODULO_ID = M.MODULO_ID OR BLK.MODULO_ID IS NULL)
              AND (BLK.ATIVO = 0 OR BLK.BLOQUEADO = 1)
          )
        )
      ORDER BY F.NOME, U.FUNCIONARIO_COD;
    `);
    return result.recordset.map((row) => ({
      id: Number(row.id),
      name: row.name || '',
      email: row.email || '',
      area: row.area || '',
      jobTitle: row.jobTitle || '',
      canSaveScenario: Boolean(row.canSaveScenario)
    }));
  });
  const items = allItems.filter((u) => u.id !== actorId);
  return { items, total: items.length };
}

/** Consulta os destinatários atuais de compartilhamento de um cenário (somente autor). */
async function getScenarioShares(scenarioIdValue, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const res = await pool.request()
      .input('id', sql.BigInt, scenarioId)
      .query(`
        SELECT CENARIO_ID AS id, UHE_ID AS plantId, NOME AS nome, CRIADO_POR AS criadoPor
        FROM dbo.PERF_SIMULACAO_CENARIO
        WHERE CENARIO_ID = @id AND ATIVO = 1;

        SELECT S.FUNCIONARIO_COD AS id,
          LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
          LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
          LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
          S.PERMISSAO AS permission,
          S.COMPARTILHADO_EM AS sharedAt
        FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
        WHERE S.CENARIO_ID = @id
        ORDER BY F.NOME, S.FUNCIONARIO_COD;
      `);
    const sc = res.recordsets[0][0];
    if (!sc) {
      throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
    }
    if (Number(sc.criadoPor) !== actorId) {
      throw Object.assign(new Error('Somente o autor do cenário pode gerenciar o compartilhamento.'), { statusCode: 403 });
    }
    if (allowedPlantIds !== null && !allowedPlantIds.includes(Number(sc.plantId))) {
      throw Object.assign(new Error('Você não possui permissão para compartilhar este cenário.'), { statusCode: 403 });
    }
    const sharedWith = (res.recordsets[1] || []).map((row) => ({
      id: Number(row.id),
      name: row.name || '',
      email: row.email || '',
      area: row.area || '',
      permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
      sharedAt: row.sharedAt
    }));
    return {
      id: scenarioId,
      plantId: Number(sc.plantId),
      nome: sc.nome,
      sharedWith
    };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Substitui a lista de destinatários e permissões ('leitura' | 'editor') de compartilhamento de um cenário (somente autor). */
async function updateScenarioShares(scenarioIdValue, payload = {}, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }

  let normalizedEntries = null;
  if (Array.isArray(payload.shares)) {
    if (payload.shares.length > 200) {
      throw Object.assign(new Error('É possível compartilhar com no máximo 200 pessoas por cenário.'), { statusCode: 400 });
    }
    normalizedEntries = payload.shares.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw Object.assign(new Error('Item inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      const uid = Number(entry.userId ?? entry.id);
      if (!Number.isSafeInteger(uid) || uid <= 0) {
        throw Object.assign(new Error('Identificador de usuário inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      const permission = normalizeSharePermission(entry.permission, { defaultValue: 'leitura' });
      return { userId: uid, permission };
    });
  } else if (Array.isArray(payload.userIds)) {
    if (payload.userIds.length > 200) {
      throw Object.assign(new Error('É possível compartilhar com no máximo 200 pessoas por cenário.'), { statusCode: 400 });
    }
    normalizedEntries = payload.userIds.map((raw) => {
      const uid = Number(raw);
      if (!Number.isSafeInteger(uid) || uid <= 0) {
        throw Object.assign(new Error('Identificador de usuário inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      return { userId: uid, permission: 'leitura' };
    });
  } else {
    throw Object.assign(new Error('Informe a lista de compartilhamento (shares ou userIds).'), { statusCode: 400 });
  }

  const shareMap = new Map();
  for (const item of normalizedEntries) {
    if (item.userId === actorId) continue;
    shareMap.set(item.userId, item.permission);
  }
  const uniqueShares = [...shareMap.entries()].map(([userId, permission]) => ({ userId, permission }));
  const uniqueIds = uniqueShares.map((item) => item.userId);

  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(new Error('Somente o autor do cenário pode gerenciar o compartilhamento.'), { statusCode: 403 });
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para compartilhar este cenário.'), { statusCode: 403 });
      }

      if (uniqueIds.length) {
        const validCheck = await new sql.Request(transaction)
          .input('userIds', sql.NVarChar(sql.MAX), JSON.stringify(uniqueIds))
          .query(`
            SELECT COUNT(DISTINCT U.FUNCIONARIO_COD) AS validCount
            FROM dbo.ENG_USUARIOS AS U
            INNER JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = U.FUNCIONARIO_COD
            WHERE U.BLOQUEADO = 0
              AND U.SSO_HABILITADO = 1
              AND F.ATIVO = 1
              AND U.FUNCIONARIO_COD IN (SELECT CONVERT(bigint, value) FROM OPENJSON(@userIds));
          `);
        if (Number(validCheck.recordset[0]?.validCount || 0) !== uniqueIds.length) {
          throw Object.assign(new Error('Um ou mais usuários selecionados não estão ativos para compartilhamento.'), { statusCode: 400 });
        }
      }

      const prevRes = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .query(`
          SELECT FUNCIONARIO_COD AS userId, PERMISSAO AS permission
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO WITH (HOLDLOCK)
          WHERE CENARIO_ID = @scenarioId;
        `);
      const prevMap = new Map(
        (prevRes.recordset || []).map((row) => [
          Number(row.userId),
          String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura'
        ])
      );
      const revokedUserIds = [];
      const changedPermissions = [];
      for (const [prevUserId, prevPerm] of prevMap.entries()) {
        if (!shareMap.has(prevUserId)) {
          revokedUserIds.push(prevUserId);
        } else {
          const nextPerm = shareMap.get(prevUserId);
          if (nextPerm !== prevPerm) {
            changedPermissions.push({ userId: prevUserId, from: prevPerm, to: nextPerm });
          }
        }
      }

      const syncRes = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .input('actorId', sql.BigInt, actorId)
        .input('sharesJson', sql.NVarChar(sql.MAX), JSON.stringify(uniqueShares))
        .query(`
          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
          WHERE CENARIO_ID = @scenarioId
            AND FUNCIONARIO_COD NOT IN (SELECT userId FROM Target);

          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          UPDATE S
          SET S.PERMISSAO = T.permission,
              S.COMPARTILHADO_POR = @actorId
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          INNER JOIN Target AS T ON T.userId = S.FUNCIONARIO_COD
          WHERE S.CENARIO_ID = @scenarioId
            AND ISNULL(S.PERMISSAO, 'leitura') <> T.permission;

          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          INSERT INTO dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
            (CENARIO_ID, FUNCIONARIO_COD, PERMISSAO, COMPARTILHADO_POR, COMPARTILHADO_EM)
          SELECT @scenarioId, T.userId, T.permission, @actorId, SYSUTCDATETIME()
          FROM Target AS T
          WHERE NOT EXISTS (
            SELECT 1
            FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
            WHERE S.CENARIO_ID = @scenarioId
              AND S.FUNCIONARIO_COD = T.userId
          );

          SELECT S.FUNCIONARIO_COD AS id,
            LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
            LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
            LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
            S.PERMISSAO AS permission,
            S.COMPARTILHADO_EM AS sharedAt
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
          WHERE S.CENARIO_ID = @scenarioId
          ORDER BY F.NOME, S.FUNCIONARIO_COD;
        `);

      await transaction.commit();
      const sharedWith = (syncRes.recordset || []).map((row) => ({
        id: Number(row.id),
        name: row.name || '',
        email: row.email || '',
        area: row.area || '',
        permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
        sharedAt: row.sharedAt
      }));
      return { id: scenarioId, sharedWith, revokedUserIds, changedPermissions };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Revoga o compartilhamento de um único usuário em um cenário (somente autor). */
async function revokeScenarioShare(scenarioIdValue, targetUserIdValue, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const targetUserId = Number(targetUserIdValue);
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
    throw Object.assign(new Error('Identificador de usuário inválido para revogação.'), { statusCode: 400 });
  }
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }

  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(new Error('Somente o autor do cenário pode revogar acessos.'), { statusCode: 403 });
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para gerenciar o compartilhamento deste cenário.'), { statusCode: 403 });
      }

      const res = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .input('targetUserId', sql.BigInt, targetUserId)
        .query(`
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
          WHERE CENARIO_ID = @scenarioId AND FUNCIONARIO_COD = @targetUserId;
          SELECT @@ROWCOUNT AS deletedCount;

          SELECT S.FUNCIONARIO_COD AS id,
            LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
            LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
            LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
            S.PERMISSAO AS permission,
            S.COMPARTILHADO_EM AS sharedAt
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
          WHERE S.CENARIO_ID = @scenarioId
          ORDER BY F.NOME, S.FUNCIONARIO_COD;
        `);

      const deletedCount = Number(res.recordsets[0]?.[0]?.deletedCount ?? 0);
      const sharedWith = (res.recordsets[1] || []).map((row) => ({
        id: Number(row.id),
        name: row.name || '',
        email: row.email || '',
        area: row.area || '',
        permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
        sharedAt: row.sharedAt
      }));
      await transaction.commit();
      return {
        id: scenarioId,
        revokedUserId: targetUserId,
        revoked: deletedCount > 0,
        revokedUserIds: deletedCount > 0 ? [targetUserId] : [],
        changedPermissions: [],
        sharedWith
      };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

module.exports = {
  getScenarioAccess,
  listShareableUsers,
  getScenarioShares,
  updateScenarioShares,
  revokeScenarioShare
};

const { getPool, sql } = require('../config/database');
const { optionalInteger } = require('./riskRepository');
const catalogs = {
  STATUS_ID:'STATUS', LOCALIZACAO_ID:'LOCALIZACAO', SUBSISTEMA_ID:'SUBSISTEMAS',
  ESPECIALIDADE_ID:'ESPECIALIDADE', PROBABILIDADE_ID:'PROBABILIDADE', CONSEQUENCIA_ID:'CONSEQUENCIA',
  RISCO_ID:'RISCOS', ACAO_ID:'ACAO', RESPONSAVEL_ID:'RESPONSAVEIS'
};
const texts = { OBS_STATUS:300, CRITICIDADE_SUBSISTEMA:10, EQUIPAMENTO:200,
  DESVIO:sql.MAX, RECOMENDACAO:sql.MAX, RASTREAMENTO_ACAO:300, PRAZO_EXECUCAO:50,
  COMENTARIOS:sql.MAX, EVIDENCIA_LINK:sql.MAX };
function fail(message, statusCode = 400) { const error = new Error(message); error.statusCode = statusCode; throw error; }

/** Ano civil da abertura, sempre obtido no servidor no fuso de São Paulo. */
function currentRiskYear() {
  return Number(new Intl.DateTimeFormat('en-US',{ year:'numeric', timeZone:'America/Sao_Paulo' }).format(new Date()));
}

function catalogId(value, field) {
  return value === 0 || value === '0' ? 0 : optionalInteger(value, field);
}

/** Carrega o registro completo e os catálogos usados no formulário. */
async function getRiskForm(value) {
  const id = optionalInteger(value, 'Risco');
  const pool = await getPool();
  const result = await pool.request().input('id', sql.Int, id).query(`
    SELECT R.*,C.NOME AS CRIADO_POR_NOME,A.NOME AS ALTERADO_POR_NOME
    FROM dbo.PERF_CONTROLE_RISCO R
    LEFT JOIN dbo.ENG_FUNCIONARIOS C ON C.FUNCIONARIO_COD=R.CRIADO_POR
    LEFT JOIN dbo.ENG_FUNCIONARIOS A ON A.FUNCIONARIO_COD=R.ALTERADO_POR
    WHERE R.ID=@id;
    SELECT UP_COD AS ID,NOME_CURTO AS NOME FROM dbo.ENG_UHES WHERE ATIVO=1 ORDER BY ORDEM,NOME_CURTO;
    ${Object.values(catalogs).map(table => `SELECT * FROM dbo.PERF_CONTROLE_RISCO_${table} ORDER BY NOME;`).join('\n')}
    SELECT * FROM dbo.PERF_CONTROLE_RISCO_SISTEMAS ORDER BY ORDEM,NOME;
    SELECT CRITICIDADE,PESO FROM dbo.PERF_CONTROLE_RISCO_CRITICIDADE ORDER BY CRITICIDADE;
  `);
  if (id && !result.recordsets[0].length) fail('Risco não encontrado.', 404);
  const lists = { UHE_ID:result.recordsets[1] };
  Object.keys(catalogs).forEach((key,index) => { lists[key] = result.recordsets[index+2]; });
  lists.SISTEMA_ID = result.recordsets[Object.keys(catalogs).length+2];
  lists.CRITICIDADE_SUBSISTEMA = result.recordsets[Object.keys(catalogs).length+3];
  return { item:result.recordsets[0][0] || null, catalogs:lists, currentYear:currentRiskYear() };
}

/** Valida e vincula somente campos conhecidos; preserva campos fora do formulário. */
function bindRisk(request, payload, creating = false, classification = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('Formulário inválido.');
  const fields = [];
  if (creating) {
    request.input('ANO_ABERTURA',sql.Int,currentRiskYear()); fields.push('ANO_ABERTURA');
    if (catalogId(payload.ESPECIALIDADE_ID,'Especialidade') === null) fail('Informe a especialidade para gerar o código.');
  }
  for (const key of ['UHE_ID','EXPECTATIVA',...Object.keys(catalogs)]) {
    const value = key === 'RISCO_ID' ? classification.riskId ?? null : Object.hasOwn(catalogs,key) ? catalogId(payload[key], key) : optionalInteger(payload[key], key);
    if (key === 'UHE_ID' && value === null) fail('Informe a UHE.');
    request.input(key, sql.Int, value); fields.push(key);
  }
  for (const [key,max] of Object.entries(texts)) {
    const value = String((key === 'CRITICIDADE_SUBSISTEMA' ? classification.criticality : payload[key]) ?? '').trim();
    if (max !== sql.MAX && value.length > max) fail(`${key}: máximo de ${max} caracteres.`);
    if (key === 'EVIDENCIA_LINK' && value) {
      if (value.length > 2000) fail('EVIDENCIA_LINK: máximo de 2000 caracteres.');
      let parsedUrl;
      try { parsedUrl = new URL(value); } catch { fail('EVIDENCIA_LINK deve ser uma URL HTTP ou HTTPS válida.'); }
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) fail('EVIDENCIA_LINK deve usar protocolo HTTP ou HTTPS.');
    }
    request.input(key, sql.NVarChar(max), value || null); fields.push(key);
  }
  for (const key of ['SOBRESSALENTE','CRITICIDADE']) {
    if (typeof payload[key] !== 'boolean') fail(`${key} inválido.`);
    request.input(key, sql.Bit, payload[key]); fields.push(key);
  }
  return fields;
}

/** Insere ou atualiza com validação das referências e alocação serializada do ID não identity. */
async function saveRisk(value, payload, user, allowedPlantIds = null) {
  let actor;
  try { actor = optionalInteger(user?.id,'Usuário'); } catch { fail('Usuário autenticado inválido.',401); }
  if (actor === null) fail('Usuário autenticado é obrigatório para salvar riscos.',401);
  const id = optionalInteger(value, 'Risco');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('Formulário inválido.');
  const pool = await getPool();
  // Recalcula usando os catálogos do banco, sem confiar nos campos derivados do cliente.
  const { classifyRisk } = await import('../../public/js/risk-classification.mjs');
  const classificationData = await pool.request().query(`
    SELECT ID,CRITICIDADE FROM dbo.PERF_CONTROLE_RISCO_SUBSISTEMAS;
    SELECT ID,PONTUACAO FROM dbo.PERF_CONTROLE_RISCO_PROBABILIDADE;
    SELECT ID,PONTUACAO FROM dbo.PERF_CONTROLE_RISCO_CONSEQUENCIA;
    SELECT CRITICIDADE,PESO FROM dbo.PERF_CONTROLE_RISCO_CRITICIDADE;
    SELECT ID,NOME,[MIN],[MAX] FROM dbo.PERF_CONTROLE_RISCO_RISCOS;
  `);
  const classificationCatalogs = {};
  ['SUBSISTEMA_ID','PROBABILIDADE_ID','CONSEQUENCIA_ID','CRITICIDADE_SUBSISTEMA','RISCO_ID'].forEach((key,index) => {
    classificationCatalogs[key] = classificationData.recordsets[index];
  });
  const classification = classifyRisk(classificationCatalogs, payload);
  if (classification.error) fail(classification.error);
  const request = pool.request().input('id', sql.Int, id).input('actor',sql.Int,actor);
  request.input('allowedPlants',sql.NVarChar(sql.MAX),allowedPlantIds==null ? null : JSON.stringify(allowedPlantIds));
  const fields = bindRisk(request, payload, id === null, classification);
  try {
    const result = await request.query(`
      SET XACT_ABORT ON;
      BEGIN TRY
        BEGIN TRANSACTION;
        IF @allowedPlants IS NOT NULL AND (
          @UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)) OR EXISTS (
            SELECT 1 FROM dbo.PERF_CONTROLE_RISCO WITH (UPDLOCK,HOLDLOCK) WHERE ID=@id AND UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))
          )) THROW 50003,'Sem permissão de edição nesta UHE.',1;
        IF NOT EXISTS (SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD=@UHE_ID AND ATIVO=1)
          THROW 50001,'UHE inválida.',1;
        ${Object.entries(catalogs).map(([field,table]) => `IF @${field} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.PERF_CONTROLE_RISCO_${table} WHERE ID=@${field}) THROW 50001,'Referência inválida: ${field}.',1;`).join('\n')}
        IF @LOCALIZACAO_ID IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.PERF_CONTROLE_RISCO_LOCALIZACAO WHERE ID=@LOCALIZACAO_ID AND UHE_ID=@UHE_ID)
          THROW 50001,'A localização não pertence à UHE.',1;
        IF @LOCALIZACAO_ID IS NOT NULL AND @SUBSISTEMA_ID IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM dbo.PERF_CONTROLE_RISCO_LOCALIZACAO L JOIN dbo.PERF_CONTROLE_RISCO_SUBSISTEMAS S ON S.SISTEMA_ID=L.SISTEMA_ID WHERE L.ID=@LOCALIZACAO_ID AND S.ID=@SUBSISTEMA_ID)
          THROW 50001,'Subsistema incompatível com a localização.',1;
        IF @id IS NULL BEGIN
          SELECT @id=ISNULL(MAX(ID),0)+1 FROM dbo.PERF_CONTROLE_RISCO WITH (TABLOCKX,HOLDLOCK);
          ${id === null ? `
          DECLARE @sigla nvarchar(100),@abreviacao nvarchar(100),@numero int,@codigo nvarchar(400);
          SELECT @sigla=LTRIM(RTRIM(SIGLA)) FROM dbo.ENG_UHES WHERE UP_COD=@UHE_ID;
          SELECT @abreviacao=LTRIM(RTRIM(ABREV)) FROM dbo.PERF_CONTROLE_RISCO_ESPECIALIDADE WHERE ID=@ESPECIALIDADE_ID;
          IF NULLIF(@sigla,'') IS NULL OR NULLIF(@abreviacao,'') IS NULL
            THROW 50001,'Preencha a sigla da UHE e a abreviação da especialidade antes de cadastrar o risco.',1;
          SELECT @numero=ULTIMO_NUMERO FROM dbo.PERF_CONTROLE_RISCO_NUMERACAO WITH (UPDLOCK,HOLDLOCK) WHERE ANO=@ANO_ABERTURA;
          IF @numero IS NULL BEGIN
            SET @numero=0;
            INSERT dbo.PERF_CONTROLE_RISCO_NUMERACAO (ANO,ULTIMO_NUMERO) VALUES (@ANO_ABERTURA,0);
          END;
          SET @numero=@numero+1;
          UPDATE dbo.PERF_CONTROLE_RISCO_NUMERACAO SET ULTIMO_NUMERO=@numero WHERE ANO=@ANO_ABERTURA;
          SET @codigo=CONCAT('RC-',@sigla,'-',@ANO_ABERTURA,'-',@abreviacao,'-',
            CASE WHEN @numero<1000 THEN RIGHT('000'+CONVERT(varchar(10),@numero),3) ELSE CONVERT(varchar(10),@numero) END);
          IF LEN(@codigo)>100 THROW 50001,'Código gerado ultrapassa 100 caracteres.',1;
          INSERT dbo.PERF_CONTROLE_RISCO (ID,ID_RISCO,CRIADO_POR,CRIADO_EM,${fields.join(',')})
          VALUES (@id,@codigo,@actor,SYSUTCDATETIME(),${fields.map(key => '@'+key).join(',')});
          ` : ''}
        END ELSE BEGIN
          UPDATE dbo.PERF_CONTROLE_RISCO SET ${fields.map(key => `${key}=@${key}`).join(',')},
            ALTERADO_POR=@actor,ALTERADO_EM=SYSUTCDATETIME() WHERE ID=@id;
          IF @@ROWCOUNT=0 THROW 50004,'Risco não encontrado.',1;
        END;
        COMMIT;
        SELECT ID AS id,ID_RISCO AS code,ANO_ABERTURA AS year FROM dbo.PERF_CONTROLE_RISCO WHERE ID=@id;
      END TRY BEGIN CATCH
        IF @@TRANCOUNT>0 ROLLBACK;
        THROW;
      END CATCH;
    `);
    return result.recordset[0];
  } catch (error) {
    if (error.number===50003) fail(error.message,403);
    if (error.number === 50001 || error.number === 547) fail(error.number === 547 ? 'Referência inválida.' : error.message);
    if (error.number === 50004) fail('Risco não encontrado.',404);
    if ([2601,2627].includes(error.number)) fail('Já existe um risco com esse identificador.',409);
    throw error;
  }
}
module.exports = { getRiskForm, saveRisk, bindRisk, currentRiskYear };

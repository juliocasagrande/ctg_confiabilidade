const { sql, getPool } = require('../config/database');

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Cria um erro de validação que pode ser convertido diretamente em resposta HTTP. */
function validationError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function requiredText(value, label, maxLength) {
  const text = String(value ?? '').trim();
  if (!text) throw validationError(`${label} é obrigatório.`);
  if (text.length > maxLength) throw validationError(`${label} deve ter no máximo ${maxLength} caracteres.`);
  return text;
}

function optionalText(value, label, maxLength) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (text.length > maxLength) throw validationError(`${label} deve ter no máximo ${maxLength} caracteres.`);
  return text;
}

function numericValue(value, label, options = {}) {
  if (value === null || value === undefined || value === '') {
    if (options.nullable) return null;
    throw validationError(`${label} é obrigatório.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number)) throw validationError(`${label} deve ser numérico.`);
  if (options.integer && (!Number.isInteger(number) || number < -2147483648 || number > 2147483647)) {
    throw validationError(`${label} deve ser inteiro.`);
  }
  if (options.min !== undefined && number < options.min) throw validationError(`${label} deve ser maior ou igual a ${options.min}.`);
  if (options.max !== undefined && number > options.max) throw validationError(`${label} deve ser menor ou igual a ${options.max}.`);
  return number;
}

/** Converte a foto recebida como Base64 em Buffer, limitando o tamanho da gravação. */
function parsePhoto(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw validationError('A foto enviada é inválida.');
  const base64 = value.replace(/^data:[^;]+;base64,/, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw validationError('A foto enviada não está em Base64 válido.');
  const photo = Buffer.from(base64, 'base64');
  if (photo.length > MAX_PHOTO_BYTES) throw validationError('A foto deve ter no máximo 5 MB.');
  if (photo.length && detectImageMimeType(photo) === 'application/octet-stream') {
    throw validationError('A foto deve estar nos formatos PNG, JPG, GIF ou WebP.');
  }
  return photo;
}

/** Normaliza e valida todos os campos persistidos em ENG_UHES. */
function normalizeUhe(payload, codeOverride = null) {
  const hasPhotoChange = Object.prototype.hasOwnProperty.call(payload, 'photoBase64');
  return {
    code: codeOverride ?? numericValue(payload.code, 'Código', { integer: true, min: 1 }),
    order: numericValue(payload.order, 'Ordem', { integer: true, min: 0 }),
    name: requiredText(payload.name, 'Nome', 50),
    acronym: requiredText(payload.acronym, 'Sigla', 3).toUpperCase(),
    prefix: optionalText(payload.prefix, 'Prefixo', 3)?.toUpperCase() ?? null,
    shortName: requiredText(payload.shortName, 'Nome curto', 50),
    alias: requiredText(payload.alias, 'Alias', 50),
    onsName: optionalText(payload.onsName, 'Nome ONS', 50),
    installedPower: numericValue(payload.installedPower, 'Potência instalada', { min: 0 }),
    onsPower: numericValue(payload.onsPower, 'Potência ONS', { min: 0 }),
    generatingUnits: numericValue(payload.generatingUnits, 'Número de UGs', { integer: true, min: 0 }),
    onsGeneratingUnits: numericValue(payload.onsGeneratingUnits, 'Número de UGs ONS', { integer: true, min: 0 }),
    trashRackCleaners: numericValue(payload.trashRackCleaners, 'Número de limpa-grades', { integer: true, min: 0 }),
    active: Boolean(payload.active),
    river: optionalText(payload.river, 'Rio', 50),
    latitude: numericValue(payload.latitude, 'Latitude', { nullable: true, min: -90, max: 90 }),
    longitude: numericValue(payload.longitude, 'Longitude', { nullable: true, min: -180, max: 180 }),
    postalCode: optionalText(payload.postalCode, 'CEP', 50),
    address: optionalText(payload.address, 'Endereço', 300),
    companyId: numericValue(payload.companyId, 'Empresa', { nullable: true, integer: true, min: 1 }),
    eamonId: numericValue(payload.eamonId, 'ID EAMON', { nullable: true, integer: true, min: 0 }),
    complexCode: optionalText(payload.complexCode, 'Sigla do complexo', 50),
    complexName: optionalText(payload.complexName, 'Nome do complexo', 50),
    turbineModel: optionalText(payload.turbineModel, 'Modelo de Turbinas',50),
    operationStart: numericValue(payload.operationStart, 'Início da operação', { nullable: true, integer: true, min: 0 }),
    nominalHead: numericValue(payload.nominalHead, 'Queda nominal', { nullable: true, min: 0 }),
    averageLongTermFlow: numericValue(payload.averageLongTermFlow, 'Vazão MLT', { nullable: true, min: 0 }),
    physicalGuarantee: numericValue(payload.physicalGuarantee, 'Garantia física', { nullable: true, min: 0 }),
    hasPhotoChange,
    photo: hasPhotoChange ? parsePhoto(payload.photoBase64) : null
  };
}

/** Adiciona ao request todos os parâmetros tipados usados por INSERT e UPDATE. */
function bindUheParameters(request, uhe) {
  return request
    .input('code', sql.Int, uhe.code)
    .input('sortOrder', sql.Int, uhe.order)
    .input('name', sql.NVarChar(50), uhe.name)
    .input('acronym', sql.NVarChar(3), uhe.acronym)
    .input('prefix', sql.NVarChar(3), uhe.prefix)
    .input('shortName', sql.NVarChar(50), uhe.shortName)
    .input('alias', sql.NVarChar(50), uhe.alias)
    .input('onsName', sql.NVarChar(50), uhe.onsName)
    .input('installedPower', sql.Float, uhe.installedPower)
    .input('onsPower', sql.Float, uhe.onsPower)
    .input('generatingUnits', sql.Int, uhe.generatingUnits)
    .input('onsGeneratingUnits', sql.Int, uhe.onsGeneratingUnits)
    .input('trashRackCleaners', sql.Int, uhe.trashRackCleaners)
    .input('active', sql.Bit, uhe.active)
    .input('river', sql.NVarChar(50), uhe.river)
    .input('latitude', sql.Float, uhe.latitude)
    .input('longitude', sql.Float, uhe.longitude)
    .input('postalCode', sql.NVarChar(50), uhe.postalCode)
    .input('address', sql.NVarChar(300), uhe.address)
    .input('companyId', sql.Int, uhe.companyId)
    .input('eamonId', sql.Int, uhe.eamonId)
    .input('complexCode', sql.NVarChar(50), uhe.complexCode)
    .input('complexName', sql.NVarChar(50), uhe.complexName)
    .input('turbineModel', sql.NVarChar(50), uhe.turbineModel)
    .input('operationStart', sql.Int, uhe.operationStart)
    .input('nominalHead', sql.Float, uhe.nominalHead)
    .input('averageLongTermFlow', sql.Float, uhe.averageLongTermFlow)
    .input('physicalGuarantee', sql.Float, uhe.physicalGuarantee)
    .input('updatePhoto', sql.Bit, uhe.hasPhotoChange)
    .input('photo', sql.VarBinary(sql.MAX), uhe.photo);
}

const SELECT_UHE_FIELDS = `
  UP_COD AS code,
  ORDEM AS sortOrder,
  NOME AS name,
  SIGLA AS acronym,
  PREFIXO AS prefix,
  NOME_CURTO AS shortName,
  [ALIAS] AS alias,
  ONS_NAME AS onsName,
  POTENCIA AS installedPower,
  POTENCIA_ONS AS onsPower,
  NR_UGS AS generatingUnits,
  NR_UGS_ONS AS onsGeneratingUnits,
  NR_LIMPA_GRADES AS trashRackCleaners,
  ATIVO AS active,
  RIO AS river,
  LATITUDE AS latitude,
  LONGITUDE AS longitude,
  CEP AS postalCode,
  ENDERECO AS address,
  EMPRESA_ID AS companyId,
  EAMON_ID AS eamonId,
  POLO AS complexCode,
  POLO_NOME AS complexName,
  MODELO_TURBINA AS turbineModel,
  INICIO_OPERACAO AS operationStart,
  QUEDA_NOMINAL AS nominalHead,
  VAZAO_MLT AS averageLongTermFlow,
  GARANTIA_FISICA AS physicalGuarantee,
  DATALENGTH(FOTO) AS photoBytes`;

function mapConfiguredUhe(row) {
  return {
    ...row,
    active: Boolean(row.active),
    hasPhoto: Number(row.photoBytes) > 0
  };
}

/** Identifica formatos usuais pela assinatura binária, pois ENG_UHES não armazena MIME type. */
function detectImageMimeType(photo) {
  if (photo.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (photo.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (photo.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  if (photo.subarray(0, 4).toString('ascii') === 'RIFF' && photo.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'application/octet-stream';
}

/** Lista todas as UHEs, inclusive inativas, para manutenção cadastral. */
async function listConfiguredUhes() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT ${SELECT_UHE_FIELDS}
    FROM dbo.ENG_UHES
    ORDER BY ORDEM, NOME;
  `);
  return result.recordset.map(mapConfiguredUhe);
}

/** Lista empresas ativas e empresas já vinculadas a alguma UHE. */
async function listUheCompanies() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      E.EMPRESA_COD AS id,
      E.NOME AS name,
      E.SIGLA AS acronym,
      E.ATIVO AS active
    FROM dbo.ENG_EMPRESAS AS E
    WHERE E.ATIVO = 1
       OR E.EMPRESA_COD IN (
         SELECT DISTINCT U.EMPRESA_ID
         FROM dbo.ENG_UHES AS U
         WHERE U.EMPRESA_ID IS NOT NULL
       )
    ORDER BY E.NOME;
  `);
  return result.recordset.map((row) => ({ ...row, active: Boolean(row.active) }));
}

/** Carrega a foto de uma única UHE sob demanda para o popup de edição. */
async function getConfiguredUhePhoto(code) {
  const parsedCode = numericValue(code, 'Código', { integer: true, min: 1 });
  const pool = await getPool();
  const result = await pool.request()
    .input('code', sql.Int, parsedCode)
    .query(`SELECT FOTO AS photo FROM dbo.ENG_UHES WHERE UP_COD = @code;`);
  if (!result.recordset[0]) throw validationError('UHE não encontrada.', 404);
  const photo = result.recordset[0].photo;
  if (!photo?.length) throw validationError('A UHE não possui foto cadastrada.', 404);
  const mimeType = detectImageMimeType(photo);
  if (mimeType === 'application/octet-stream') throw validationError('O formato da foto cadastrada não é reconhecido.', 415);
  return {
    dataUrl: `data:${mimeType};base64,${photo.toString('base64')}`,
    bytes: photo.length
  };
}

/** Insere uma UHE após validar os limites reais de ENG_UHES. */
async function createConfiguredUhe(payload) {
  const uhe = normalizeUhe(payload);
  const pool = await getPool();
  const request = bindUheParameters(pool.request(), { ...uhe, hasPhotoChange: true });
  const result = await request.query(`
    INSERT INTO dbo.ENG_UHES
    (
      UP_COD, ORDEM, NOME, SIGLA, PREFIXO, NOME_CURTO, [ALIAS], ONS_NAME,
      POTENCIA, POTENCIA_ONS, NR_UGS, NR_UGS_ONS, NR_LIMPA_GRADES, ATIVO,
      RIO, LATITUDE, LONGITUDE, CEP, ENDERECO, EMPRESA_ID, EAMON_ID,
      POLO, POLO_NOME, MODELO_TURBINA, INICIO_OPERACAO, QUEDA_NOMINAL,
      VAZAO_MLT, GARANTIA_FISICA, FOTO
    )
    VALUES
    (
      @code, @sortOrder, @name, @acronym, @prefix, @shortName, @alias, @onsName,
      @installedPower, @onsPower, @generatingUnits, @onsGeneratingUnits,
      @trashRackCleaners, @active, @river, @latitude, @longitude, @postalCode,
      @address, @companyId, @eamonId, @complexCode, @complexName, @turbineModel,
      @operationStart, @nominalHead, @averageLongTermFlow, @physicalGuarantee, @photo
    );

    SELECT ${SELECT_UHE_FIELDS}
    FROM dbo.ENG_UHES
    WHERE UP_COD = @code;
  `);
  return mapConfiguredUhe(result.recordset[0]);
}

/** Atualiza uma UHE mantendo a chave primária imutável. */
async function updateConfiguredUhe(code, payload) {
  const parsedCode = numericValue(code, 'Código', { integer: true, min: 1 });
  const uhe = normalizeUhe(payload, parsedCode);
  const pool = await getPool();
  const request = bindUheParameters(pool.request(), uhe);
  const result = await request.query(`
    UPDATE dbo.ENG_UHES
    SET
      ORDEM = @sortOrder,
      NOME = @name,
      SIGLA = @acronym,
      PREFIXO = @prefix,
      NOME_CURTO = @shortName,
      [ALIAS] = @alias,
      ONS_NAME = @onsName,
      POTENCIA = @installedPower,
      POTENCIA_ONS = @onsPower,
      NR_UGS = @generatingUnits,
      NR_UGS_ONS = @onsGeneratingUnits,
      NR_LIMPA_GRADES = @trashRackCleaners,
      ATIVO = @active,
      RIO = @river,
      LATITUDE = @latitude,
      LONGITUDE = @longitude,
      CEP = @postalCode,
      ENDERECO = @address,
      EMPRESA_ID = @companyId,
      EAMON_ID = @eamonId,
      POLO = @complexCode,
      POLO_NOME = @complexName,
      MODELO_TURBINA = @turbineModel,
      INICIO_OPERACAO = @operationStart,
      QUEDA_NOMINAL = @nominalHead,
      VAZAO_MLT = @averageLongTermFlow,
      GARANTIA_FISICA = @physicalGuarantee,
      FOTO = CASE WHEN @updatePhoto = 1 THEN @photo ELSE FOTO END
    WHERE UP_COD = @code;

    SELECT ${SELECT_UHE_FIELDS}
    FROM dbo.ENG_UHES
    WHERE UP_COD = @code;
  `);
  if (!result.recordset[0]) throw validationError('UHE não encontrada.', 404);
  return mapConfiguredUhe(result.recordset[0]);
}

/**
 * Valida os dados da área e normaliza uheIds como inteiros positivos sem duplicatas.
 * A ausência de uheIds preserva vínculos existentes; uma lista vazia os remove.
 * @param {object} payload Dados recebidos no cadastro ou na edição.
 * @param {number|null} codeOverride Código da rota, com precedência sobre o JSON.
 * @returns {object} Área normalizada para persistência.
 */
function normalizeArea(payload, codeOverride = null) {
  if (payload.uheIds !== undefined && !Array.isArray(payload.uheIds)) {
    throw validationError('As UHEs vinculadas devem ser uma lista.');
  }
  return {
    code: codeOverride ?? numericValue(payload.code, 'Código', { integer: true, min: 1 }),
    acronym: requiredText(payload.acronym, 'Sigla', 15).toUpperCase(),
    name: requiredText(payload.name, 'Nome', 150),
    active: Boolean(payload.active),
    uheIds: payload.uheIds === undefined ? undefined : [...new Set(payload.uheIds.map((id) =>
      numericValue(id, 'UHE', { integer: true, min: 1, max: 2147483647 })
    ))]
  };
}

function normalizeCompany(payload, codeOverride = null) {
  return {
    code: codeOverride ?? numericValue(payload.code, 'Código', { integer: true, min: 1 }),
    name: requiredText(payload.name, 'Nome', 80),
    acronym: requiredText(payload.acronym, 'Sigla', 50).toUpperCase(),
    active: Boolean(payload.active),
    address: optionalText(payload.address, 'Endereço', 150),
    phone: optionalText(payload.phone, 'Telefone', 50),
    email: optionalText(payload.email, 'E-mail', 150),
    type: numericValue(payload.type, 'Tipo', { integer: true, min: 0 })
  };
}

function mapActive(row) {
  return { ...row, active: Boolean(row.active) };
}

/**
 * Lista áreas ativas e inativas com uheIds distintos de dbo.ENG_AREA_UHE.
 * Áreas sem vínculos retornam uheIds: [].
 * @returns {Promise<object[]>} Cadastros ordenados por nome e código.
 */
async function listConfiguredAreas() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT AREA_COD AS code, SIGLA AS acronym, NOME AS name, ATIVO AS active
    FROM dbo.ENG_AREAS
    ORDER BY NOME, AREA_COD;

    SELECT AREA_COD AS areaCode, UP_COD AS uheId FROM dbo.ENG_AREA_UHE;
  `);
  const links = new Map();
  for (const row of result.recordsets[1]) {
    if (!links.has(row.areaCode)) links.set(row.areaCode, new Set());
    links.get(row.areaCode).add(row.uheId);
  }
  return result.recordsets[0].map((row) => ({ ...mapActive(row), uheIds: [...(links.get(row.code) || [])] }));
}

/**
 * Lista UHEs ativas e inativas para seleção no cadastro de áreas.
 * @returns {Promise<object[]>} Campos id, name, acronym e active, em ordem cadastral.
 */
async function listAreaUhes() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT UP_COD AS id, NOME AS name, SIGLA AS acronym, ATIVO AS active
    FROM dbo.ENG_UHES ORDER BY ORDEM, NOME, UP_COD;
  `);
  return result.recordset.map(mapActive);
}

/**
 * Grava a área e sincroniza seus vínculos em uma transação SERIALIZABLE.
 * Valida a existência das UHEs, mantém vínculos selecionados e insere/remove diferenças.
 * uheIds ausente preserva vínculos; [] remove todos. Qualquer falha reverte a transação.
 * @param {object} area Dados previamente validados por normalizeArea.
 * @param {boolean} editing true para atualização; false para inclusão.
 * @returns {Promise<object>} Área salva com os uheIds persistidos.
 * @throws {Error} HTTP 400 para UHE inexistente ou 404 para área não encontrada na edição.
 */
async function saveConfiguredArea(area, editing) {
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await new sql.Request(transaction)
      .input('code', sql.Int, area.code)
      .input('acronym', sql.NVarChar(15), area.acronym)
      .input('name', sql.NVarChar(150), area.name)
      .input('active', sql.Bit, area.active)
      .input('uheIds', sql.NVarChar(sql.MAX), JSON.stringify(area.uheIds ?? []))
      .input('syncUhes', sql.Bit, area.uheIds !== undefined)
      .query(`
        IF @syncUhes = 1 AND EXISTS (
          SELECT 1 FROM OPENJSON(@uheIds) j
          LEFT JOIN dbo.ENG_UHES u ON u.UP_COD = CONVERT(int, j.value)
          WHERE u.UP_COD IS NULL
        ) THROW 50001, 'Selecione UHEs válidas.', 1;

        ${editing ? `
          UPDATE dbo.ENG_AREAS SET SIGLA = @acronym, NOME = @name, ATIVO = @active
          WHERE AREA_COD = @code;
          IF @@ROWCOUNT = 0 THROW 50002, 'Área não encontrada.', 1;
        ` : `
          INSERT INTO dbo.ENG_AREAS (AREA_COD, SIGLA, NOME, ATIVO)
          VALUES (@code, @acronym, @name, @active);
        `}

        IF @syncUhes = 1 BEGIN
          DELETE FROM dbo.ENG_AREA_UHE
          WHERE AREA_COD = @code AND UP_COD NOT IN (SELECT CONVERT(int, value) FROM OPENJSON(@uheIds));
          INSERT INTO dbo.ENG_AREA_UHE (AREA_COD, UP_COD)
          SELECT @code, CONVERT(int, j.value) FROM OPENJSON(@uheIds) j
          WHERE NOT EXISTS (
            SELECT 1 FROM dbo.ENG_AREA_UHE au
            WHERE au.AREA_COD = @code AND au.UP_COD = CONVERT(int, j.value)
          );
        END;

        SELECT AREA_COD AS code, SIGLA AS acronym, NOME AS name, ATIVO AS active
        FROM dbo.ENG_AREAS WHERE AREA_COD = @code;
        SELECT DISTINCT UP_COD AS uheId FROM dbo.ENG_AREA_UHE WHERE AREA_COD = @code;
      `);
    await transaction.commit();
    return { ...mapActive(result.recordsets[0][0]), uheIds: result.recordsets[1].map((row) => row.uheId) };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    if (error.number === 50001) throw validationError(error.message);
    if (error.number === 50002) throw validationError(error.message, 404);
    throw error;
  }
}

/** Valida e cria uma área, incluindo os vínculos opcionais informados em uheIds. */
async function createConfiguredArea(payload) {
  return saveConfiguredArea(normalizeArea(payload), false);
}

/** Atualiza a área identificada pela rota, preservando seu código e sincronizando uheIds quando enviado. */
async function updateConfiguredArea(code, payload) {
  return saveConfiguredArea(normalizeArea(payload, numericValue(code, 'Código', { integer: true, min: 1 })), true);
}

/** Lista todas as empresas, inclusive inativas, para manutenção cadastral. */
async function listConfiguredCompanies() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT EMPRESA_COD AS code, NOME AS name, SIGLA AS acronym, ATIVO AS active,
      ENDERECO AS address, TELEFONE AS phone, EMAIL AS email, TIPO AS type
    FROM dbo.ENG_EMPRESAS
    ORDER BY NOME, EMPRESA_COD;
  `);
  return result.recordset.map(mapActive);
}

function bindCompanyParameters(request, company) {
  return request
    .input('code', sql.Int, company.code)
    .input('name', sql.NVarChar(80), company.name)
    .input('acronym', sql.NVarChar(50), company.acronym)
    .input('active', sql.Bit, company.active)
    .input('address', sql.NVarChar(150), company.address)
    .input('phone', sql.NVarChar(50), company.phone)
    .input('email', sql.NVarChar(150), company.email)
    .input('type', sql.Int, company.type);
}

async function createConfiguredCompany(payload) {
  const company = normalizeCompany(payload);
  const pool = await getPool();
  const result = await bindCompanyParameters(pool.request(), company).query(`
    INSERT INTO dbo.ENG_EMPRESAS
      (EMPRESA_COD, NOME, SIGLA, ATIVO, ENDERECO, TELEFONE, EMAIL, TIPO)
    VALUES
      (@code, @name, @acronym, @active, @address, @phone, @email, @type);

    SELECT EMPRESA_COD AS code, NOME AS name, SIGLA AS acronym, ATIVO AS active,
      ENDERECO AS address, TELEFONE AS phone, EMAIL AS email, TIPO AS type
    FROM dbo.ENG_EMPRESAS WHERE EMPRESA_COD = @code;
  `);
  return mapActive(result.recordset[0]);
}

async function updateConfiguredCompany(code, payload) {
  const company = normalizeCompany(payload, numericValue(code, 'Código', { integer: true, min: 1 }));
  const pool = await getPool();
  const result = await bindCompanyParameters(pool.request(), company).query(`
    UPDATE dbo.ENG_EMPRESAS
    SET NOME = @name, SIGLA = @acronym, ATIVO = @active, ENDERECO = @address,
      TELEFONE = @phone, EMAIL = @email, TIPO = @type
    WHERE EMPRESA_COD = @code;

    SELECT EMPRESA_COD AS code, NOME AS name, SIGLA AS acronym, ATIVO AS active,
      ENDERECO AS address, TELEFONE AS phone, EMAIL AS email, TIPO AS type
    FROM dbo.ENG_EMPRESAS WHERE EMPRESA_COD = @code;
  `);
  if (!result.recordset[0]) throw validationError('Empresa não encontrada.', 404);
  return mapActive(result.recordset[0]);
}

module.exports = {
  listConfiguredUhes,
  listUheCompanies,
  getConfiguredUhePhoto,
  createConfiguredUhe,
  updateConfiguredUhe,
  listConfiguredAreas,
  listAreaUhes,
  createConfiguredArea,
  updateConfiguredArea,
  listConfiguredCompanies,
  createConfiguredCompany,
  updateConfiguredCompany
};

const { sql, getPool } = require('../config/database');

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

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
  if (!Number.isSafeInteger(number) || number < -2147483648 || number > 2147483647) {
    throw validationError(`${label} deve ser um número inteiro válido.`);
  }
  if (options.min !== undefined && number < options.min) throw validationError(`${label} deve ser maior ou igual a ${options.min}.`);
  return number;
}

function bitValue(value, label) {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  throw validationError(`${label} é obrigatório.`);
}

function optionalDate(value, label) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw validationError(`${label} deve ser uma data válida.`);
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw validationError(`${label} deve ser uma data válida.`);
  }
  return date;
}

function detectImageMimeType(photo) {
  if (photo.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (photo.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (photo.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  if (photo.subarray(0, 4).toString('ascii') === 'RIFF' && photo.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'application/octet-stream';
}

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

function normalizeEmployee(payload, codeOverride = null) {
  const hasPhotoChange = Object.prototype.hasOwnProperty.call(payload, 'photoBase64');
  return {
    code: codeOverride ?? numericValue(payload.code, 'Código', { min: 1 }),
    uheId: numericValue(payload.uheId, 'UHE', { min: 1 }),
    companyId: numericValue(payload.companyId, 'Empresa', { min: 1 }),
    cityId: numericValue(payload.cityId, 'Cidade', { nullable: true, min: 1 }),
    areaId: numericValue(payload.areaId, 'Área', { min: 1 }),
    name: requiredText(payload.name, 'Nome', 100),
    gender: bitValue(payload.gender, 'Sexo'),
    nickname: optionalText(payload.nickname, 'Apelido', 50),
    registration: optionalText(payload.registration, 'Prontuário', 20) ?? '',
    jobTitle: optionalText(payload.jobTitle, 'Função', 50),
    extension: optionalText(payload.extension, 'Ramal', 50),
    phone: optionalText(payload.phone, 'Telefone', 20),
    address: optionalText(payload.address, 'Endereço', 150),
    district: optionalText(payload.district, 'Bairro', 50),
    postalCode: optionalText(payload.postalCode, 'CEP', 15),
    birthDate: optionalDate(payload.birthDate, 'Data de nascimento'),
    email: optionalText(payload.email, 'E-mail', 100),
    active: bitValue(payload.active, 'Situação'),
    cpf: optionalText(payload.cpf, 'CPF', 11),
    rg: optionalText(payload.rg, 'RG', 20),
    hasPhotoChange,
    photo: hasPhotoChange ? parsePhoto(payload.photoBase64) : null
  };
}

function bindEmployeeParameters(request, employee) {
  return request
    .input('code', sql.BigInt, employee.code)
    .input('uheId', sql.Int, employee.uheId)
    .input('companyId', sql.Int, employee.companyId)
    .input('cityId', sql.Int, employee.cityId)
    .input('areaId', sql.Int, employee.areaId)
    .input('name', sql.NVarChar(100), employee.name)
    .input('gender', sql.Bit, employee.gender)
    .input('nickname', sql.NVarChar(50), employee.nickname)
    .input('registration', sql.NVarChar(20), employee.registration)
    .input('jobTitle', sql.NVarChar(50), employee.jobTitle)
    .input('extension', sql.NVarChar(50), employee.extension)
    .input('phone', sql.NVarChar(20), employee.phone)
    .input('address', sql.NVarChar(150), employee.address)
    .input('district', sql.NVarChar(50), employee.district)
    .input('postalCode', sql.NVarChar(15), employee.postalCode)
    .input('birthDate', sql.DateTime, employee.birthDate)
    .input('email', sql.NVarChar(100), employee.email)
    .input('active', sql.Bit, employee.active)
    .input('cpf', sql.NVarChar(11), employee.cpf)
    .input('rg', sql.NVarChar(20), employee.rg)
    .input('updatePhoto', sql.Bit, employee.hasPhotoChange)
    .input('photo', sql.VarBinary(sql.MAX), employee.photo);
}

const SELECT_EMPLOYEE_FIELDS = `
  F.FUNCIONARIO_COD AS code,
  F.UP_COD AS uheId,
  F.EMPRESA_COD AS companyId,
  F.CIDADE_COD AS cityId,
  F.AREA_COD AS areaId,
  F.NOME AS name,
  F.SEXO AS gender,
  F.APELIDO AS nickname,
  F.PRONTUARIO AS registration,
  F.FUNCAO AS jobTitle,
  F.RAMAL AS extension,
  F.FONE AS phone,
  F.ENDERECO AS address,
  F.BAIRRO AS district,
  F.CEP AS postalCode,
  CONVERT(char(10), F.DATA_NASCIMENTO, 23) AS birthDate,
  F.EMAIL AS email,
  F.ATIVO AS active,
  F.CPF AS cpf,
  F.RG AS rg,
  DATALENGTH(F.FOTO) AS photoBytes,
  U.NOME_CURTO AS uheShortName,
  E.SIGLA AS companyAcronym,
  A.SIGLA AS areaAcronym,
  C.ESTADO_COD AS stateId,
  C.CIDADE AS cityName,
  S.UF AS stateAcronym`;

const EMPLOYEE_JOINS = `
  FROM dbo.ENG_FUNCIONARIOS AS F
  INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = F.UP_COD
  INNER JOIN dbo.ENG_EMPRESAS AS E ON E.EMPRESA_COD = F.EMPRESA_COD
  INNER JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
  LEFT JOIN dbo.ENG_CIDADES AS C ON C.CIDADE_COD = F.CIDADE_COD
  LEFT JOIN dbo.ENG_ESTADOS AS S ON S.ESTADO_COD = C.ESTADO_COD`;

function mapEmployee(row) {
  return {
    ...row,
    code: String(row.code),
    gender: Boolean(row.gender),
    active: Boolean(row.active),
    hasPhoto: Number(row.photoBytes) > 0
  };
}

async function validateActiveRelationships(pool, employee) {
  const result = await pool.request()
    .input('uheId', sql.Int, employee.uheId)
    .input('companyId', sql.Int, employee.companyId)
    .input('areaId', sql.Int, employee.areaId)
    .input('cityId', sql.Int, employee.cityId)
    .query(`
      SELECT
        CASE WHEN EXISTS (
          SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD = @uheId AND ATIVO = 1
        ) THEN 1 ELSE 0 END AS validUhe,
        CASE WHEN EXISTS (
          SELECT 1 FROM dbo.ENG_EMPRESAS WHERE EMPRESA_COD = @companyId AND ATIVO = 1
        ) THEN 1 ELSE 0 END AS validCompany,
        CASE WHEN EXISTS (
          SELECT 1
          FROM dbo.ENG_AREAS AS A
          INNER JOIN dbo.ENG_AREA_UHE AS AU
            ON AU.AREA_COD = A.AREA_COD
          WHERE A.AREA_COD = @areaId
            AND AU.UP_COD = @uheId
            AND A.ATIVO = 1
        ) THEN 1 ELSE 0 END AS validArea,
        CASE WHEN @cityId IS NULL OR EXISTS (
          SELECT 1 FROM dbo.ENG_CIDADES WHERE CIDADE_COD = @cityId
        ) THEN 1 ELSE 0 END AS validCity;
    `);
  const validation = result.recordset[0];
  if (!validation.validUhe) throw validationError('Selecione uma UHE ativa.');
  if (!validation.validCompany) throw validationError('Selecione uma empresa ativa.');
  if (!validation.validArea) throw validationError('Selecione uma área ativa vinculada à UHE escolhida.');
  if (!validation.validCity) throw validationError('Selecione uma cidade válida.');
}

/** Lista funcionários ativos por padrão, incluindo inativos somente quando solicitado. */
async function listConfiguredEmployees(includeInactive = false) {
  const pool = await getPool();
  const result = await pool.request()
    .input('includeInactive', sql.Bit, Boolean(includeInactive))
    .query(`
      SELECT ${SELECT_EMPLOYEE_FIELDS}
      ${EMPLOYEE_JOINS}
      WHERE @includeInactive = 1 OR F.ATIVO = 1
      ORDER BY F.NOME, F.FUNCIONARIO_COD;
    `);
  return result.recordset.map(mapEmployee);
}

/** Retorna somente opções ativas nas tabelas que possuem indicador de atividade. */
async function listEmployeeCatalogs() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT UP_COD AS id, NOME_CURTO AS shortName, NOME AS name, SIGLA AS acronym
    FROM dbo.ENG_UHES
    WHERE ATIVO = 1
    ORDER BY ORDEM, NOME;

    SELECT EMPRESA_COD AS id, NOME AS name, SIGLA AS acronym
    FROM dbo.ENG_EMPRESAS
    WHERE ATIVO = 1
    ORDER BY NOME;

    SELECT A.AREA_COD AS id, AU.UP_COD AS uheId, A.NOME AS name, A.SIGLA AS acronym
    FROM dbo.ENG_AREAS AS A
    INNER JOIN dbo.ENG_AREA_UHE AS AU ON AU.AREA_COD = A.AREA_COD
    INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = AU.UP_COD AND U.ATIVO = 1
    WHERE A.ATIVO = 1
    ORDER BY A.NOME, AU.UP_COD;

    SELECT C.CIDADE_COD AS id, C.ESTADO_COD AS stateId, C.CIDADE AS name
    FROM dbo.ENG_CIDADES AS C
    INNER JOIN dbo.ENG_ESTADOS AS S ON S.ESTADO_COD = C.ESTADO_COD
    ORDER BY C.CIDADE;

    SELECT ESTADO_COD AS id, UF AS acronym, ESTADO AS name
    FROM dbo.ENG_ESTADOS
    ORDER BY ESTADO;

    SELECT ISNULL(MAX(FUNCIONARIO_COD), 0) + 1 AS nextCode
    FROM dbo.ENG_FUNCIONARIOS;
  `);
  return {
    uhes: result.recordsets[0],
    companies: result.recordsets[1],
    areas: result.recordsets[2],
    cities: result.recordsets[3],
    states: result.recordsets[4],
    nextCode: String(result.recordsets[5][0].nextCode)
  };
}

async function getConfiguredEmployeePhoto(code) {
  const parsedCode = numericValue(code, 'Código', { min: 1 });
  const pool = await getPool();
  const result = await pool.request()
    .input('code', sql.BigInt, parsedCode)
    .query('SELECT FOTO AS photo FROM dbo.ENG_FUNCIONARIOS WHERE FUNCIONARIO_COD = @code;');
  if (!result.recordset[0]) throw validationError('Funcionário não encontrado.', 404);
  const photo = result.recordset[0].photo;
  if (!photo?.length) throw validationError('O funcionário não possui foto cadastrada.', 404);
  const mimeType = detectImageMimeType(photo);
  if (mimeType === 'application/octet-stream') throw validationError('O formato da foto cadastrada não é reconhecido.', 415);
  return { dataUrl: `data:${mimeType};base64,${photo.toString('base64')}`, bytes: photo.length };
}

async function createConfiguredEmployee(payload) {
  const employee = normalizeEmployee(payload);
  const pool = await getPool();
  await validateActiveRelationships(pool, employee);
  const request = bindEmployeeParameters(pool.request(), { ...employee, hasPhotoChange: true });
  const result = await request.query(`
    INSERT INTO dbo.ENG_FUNCIONARIOS
    (
      FUNCIONARIO_COD, UP_COD, EMPRESA_COD, CIDADE_COD, AREA_COD, NOME,
      SEXO, APELIDO, PRONTUARIO, FUNCAO, RAMAL, FONE, ENDERECO, BAIRRO,
      CEP, DATA_NASCIMENTO, EMAIL, ATIVO, CPF, RG, FOTO
    )
    VALUES
    (
      @code, @uheId, @companyId, @cityId, @areaId, @name, @gender,
      @nickname, @registration, @jobTitle, @extension, @phone, @address,
      @district, @postalCode, @birthDate, @email, @active, @cpf, @rg, @photo
    );

    SELECT ${SELECT_EMPLOYEE_FIELDS}
    ${EMPLOYEE_JOINS}
    WHERE F.FUNCIONARIO_COD = @code;
  `);
  return mapEmployee(result.recordset[0]);
}

async function updateConfiguredEmployee(code, payload) {
  const parsedCode = numericValue(code, 'Código', { min: 1 });
  const employee = normalizeEmployee(payload, parsedCode);
  const pool = await getPool();
  await validateActiveRelationships(pool, employee);
  const request = bindEmployeeParameters(pool.request(), employee);
  const result = await request.query(`
    UPDATE dbo.ENG_FUNCIONARIOS
    SET
      UP_COD = @uheId,
      EMPRESA_COD = @companyId,
      CIDADE_COD = @cityId,
      AREA_COD = @areaId,
      NOME = @name,
      SEXO = @gender,
      APELIDO = @nickname,
      PRONTUARIO = @registration,
      FUNCAO = @jobTitle,
      RAMAL = @extension,
      FONE = @phone,
      ENDERECO = @address,
      BAIRRO = @district,
      CEP = @postalCode,
      DATA_NASCIMENTO = @birthDate,
      EMAIL = @email,
      ATIVO = @active,
      CPF = @cpf,
      RG = @rg,
      FOTO = CASE WHEN @updatePhoto = 1 THEN @photo ELSE FOTO END
    WHERE FUNCIONARIO_COD = @code;

    SELECT ${SELECT_EMPLOYEE_FIELDS}
    ${EMPLOYEE_JOINS}
    WHERE F.FUNCIONARIO_COD = @code;
  `);
  if (!result.recordset[0]) throw validationError('Funcionário não encontrado.', 404);
  return mapEmployee(result.recordset[0]);
}

module.exports = {
  listConfiguredEmployees,
  listEmployeeCatalogs,
  getConfiguredEmployeePhoto,
  createConfiguredEmployee,
  updateConfiguredEmployee
};

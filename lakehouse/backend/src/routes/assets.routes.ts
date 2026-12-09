import { Router, Request, Response } from 'express';
import { requireAuth, requireLakehousePermission } from '../middleware/auth.middleware';
import {
  createEnterprise,
  CreateEnterpriseSchema,
  createEquipment,
  CreateEquipmentSchema,
  createPlant,
  CreatePlantSchema,
  createUnit,
  CreateUnitSchema,
  deleteMacroNode,
  getAssetTree,
  moveMacroNode,
  MoveNodeSchema,
  NodeLevelSchema,
  updateMacroNode,
  UpdateNodeSchema,
} from '../services/catalog.service';
import { isSafeIdentifier, sendInternalError } from '../utils/security';

export const assetsRouter = Router();

const requireCatalogManage = requireLakehousePermission('GERAL:GERENCIAR_CATALOGO', [
  'ADMIN',
  'SUPERADMIN',
]);

assetsRouter.get('/tree', requireAuth, async (_req: Request, res: Response) => {
  try {
    const rows = await getAssetTree();
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/assets/tree', err);
  }
});

assetsRouter.post('/enterprises', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = CreateEnterpriseSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const ent = await createEnterprise(parsed.data);
    return res.status(201).json(ent);
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return res.status(409).json({ error: 'Empresa já cadastrada com este ID.' });
    }
    return sendInternalError(res, 'POST /api/assets/enterprises', err);
  }
});

assetsRouter.post('/plants', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = CreatePlantSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const plant = await createPlant(parsed.data);
    return res.status(201).json(plant);
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return res.status(409).json({ error: 'Usina já cadastrada com este ID.' });
    }
    return sendInternalError(res, 'POST /api/assets/plants', err);
  }
});

assetsRouter.post('/equipments', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = CreateEquipmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const eq = await createEquipment(parsed.data);
    return res.status(201).json(eq);
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return res.status(409).json({ error: 'Equipamento já cadastrado com este ID.' });
    }
    return sendInternalError(res, 'POST /api/assets/equipments', err);
  }
});

assetsRouter.post('/units', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = CreateUnitSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const unit = await createUnit(parsed.data);
    return res.status(201).json(unit);
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return res.status(409).json({ error: 'Unidade geradora já cadastrada com este ID.' });
    }
    return sendInternalError(res, 'POST /api/assets/units', err);
  }
});

assetsRouter.put('/node', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = UpdateNodeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const updated = await updateMacroNode(parsed.data);
    if (!updated) {
      return res.status(404).json({ error: 'Nó não encontrado' });
    }
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PUT /api/assets/node', err);
  }
});

assetsRouter.patch('/node/move', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const parsed = MoveNodeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const result = await moveMacroNode(parsed.data);
    return res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erro ao mover nó';
    return res.status(400).json({ error: message });
  }
});

assetsRouter.delete('/node/:level/:id', requireAuth, requireCatalogManage, async (req: Request, res: Response) => {
  const levelParsed = NodeLevelSchema.safeParse(req.params.level);
  if (!levelParsed.success) {
    return res.status(400).json({ error: 'Nível inválido' });
  }
  const nodeId = (req.params.id || '').trim();
  if (!nodeId || nodeId.length > 50 || !isSafeIdentifier(nodeId)) {
    return res.status(400).json({ error: 'ID de nó inválido' });
  }

  try {
    await deleteMacroNode(levelParsed.data, nodeId);
    return res.json({ ok: true });
  } catch (err: unknown) {
    return sendInternalError(res, 'DELETE /api/assets/node/:level/:id', err);
  }
});

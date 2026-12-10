import { Router, Request, Response } from 'express';
import { isDuplicateLakehouseKey } from '../db/engineeringSql';
import {
  AuthenticatedRequest,
  requireAuth,
  requireLakehousePermission,
} from '../middleware/auth.middleware';
import {
  createTag,
  CreateTagSchema,
  deleteTag,
  listTags,
  moveTag,
  MoveTagSchema,
  TagUpdateSchema,
  updateTagConfig,
} from '../services/catalog.service';
import { listFinOpsTiers } from '../services/lakehouse.service';
import { isSafeTagId, sendInternalError } from '../utils/security';

export const tagsRouter = Router();

const requireCatalogManage = requireLakehousePermission('GERAL:GERENCIAR_CATALOGO', [
  'ADMIN',
  'SUPERADMIN',
]);

tagsRouter.get('/finops-tiers', requireAuth, async (_req: Request, res: Response) => {
  try {
    const tiers = await listFinOpsTiers();
    return res.json(tiers);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/tags/finops-tiers', err);
  }
});

tagsRouter.get('/', requireAuth, async (req: Request, res: Response) => {
  const equipmentId = typeof req.query.equipment_id === 'string' ? req.query.equipment_id : undefined;
  try {
    const rows = await listTags(equipmentId);
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/tags', err);
  }
});

tagsRouter.post('/', requireAuth, requireCatalogManage, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = CreateTagSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const created = await createTag(parsed.data, req.user?.username || 'WEB_USER');
    return res.status(201).json(created);
  } catch (err: unknown) {
    if (isDuplicateLakehouseKey(err)) {
      return res.status(409).json({ error: 'Tag já cadastrada com este ID.' });
    }
    return sendInternalError(res, 'POST /api/tags', err);
  }
});

async function handleUpdateTag(req: AuthenticatedRequest, res: Response) {
  const { tag_id } = req.params;
  if (!isSafeTagId(tag_id)) {
    return res.status(400).json({ error: 'tag_id inválido' });
  }
  const parsed = TagUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const updated = await updateTagConfig(tag_id, parsed.data, req.user?.username || 'WEB_USER');
    if (!updated) {
      return res.status(404).json({ error: 'Tag não encontrada' });
    }
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PUT /api/tags/:tag_id', err);
  }
}

tagsRouter.put('/:tag_id', requireAuth, requireCatalogManage, handleUpdateTag);
tagsRouter.put('/:tag_id/config', requireAuth, requireCatalogManage, handleUpdateTag);

tagsRouter.patch('/:tag_id/move', requireAuth, requireCatalogManage, async (req: AuthenticatedRequest, res: Response) => {
  if (!isSafeTagId(req.params.tag_id)) {
    return res.status(400).json({ error: 'tag_id inválido' });
  }
  const parsed = MoveTagSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const moved = await moveTag(
      req.params.tag_id,
      parsed.data.target_level,
      parsed.data.target_id,
      req.user?.username || 'WEB_USER'
    );
    if (!moved) {
      return res.status(404).json({ error: 'Tag não encontrada' });
    }
    return res.json(moved);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erro ao mover tag';
    return res.status(400).json({ error: message });
  }
});

tagsRouter.delete('/:tag_id', requireAuth, requireCatalogManage, async (req: AuthenticatedRequest, res: Response) => {
  if (!isSafeTagId(req.params.tag_id)) {
    return res.status(400).json({ error: 'tag_id inválido' });
  }
  try {
    const ok = await deleteTag(req.params.tag_id, req.user?.username || 'WEB_USER');
    if (!ok) {
      return res.status(404).json({ error: 'Tag não encontrada' });
    }
    return res.json({ ok: true });
  } catch (err: unknown) {
    return sendInternalError(res, 'DELETE /api/tags/:tag_id', err);
  }
});

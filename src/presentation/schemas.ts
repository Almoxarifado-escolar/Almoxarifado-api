import { z } from 'zod';
import {
  assetStatuses,
  conditions,
  materialStatuses,
  movementStatuses,
  movementTypes,
  roles,
  units,
} from '../domain/models.js';
export const id = z.uuid().meta({ example: '019b00c0-0000-7000-8000-000000000001' });
export const name = z.string().trim().min(1).max(200).meta({ example: 'Escola Municipal' });
export const email = z.string().trim().email().max(254).meta({ example: 'diretor@example.com' });
export const password = z
  .string()
  .min(10)
  .max(72)
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Senha deve ter no máximo 72 bytes UTF-8.')
  .meta({ example: 'UmaSenhaSegura123!' });
export const date = z.iso.datetime({ offset: true }).meta({ example: '2027-12-31T12:00:00Z' });
export const int = z.number().int().min(0).max(2147483647);
export const empty = z.strictObject({});
export const pageQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const materialQuery = pageQuery.extend({
  name: name.optional(),
  stock_status: z.enum(materialStatuses).optional(),
});
export const assetQuery = pageQuery.extend({
  name: name.optional(),
  asset_tag: z.string().min(1).max(100).optional(),
  condition: z.enum(conditions).optional(),
  status: z.enum(assetStatuses).optional(),
});
export const movementQuery = pageQuery
  .extend({
    type: z.enum(movementTypes).optional(),
    status: z.enum(movementStatuses).optional(),
    material_id: id.optional(),
    asset_id: id.optional(),
    responsible_user_id: id.optional(),
    from: date.optional(),
    to: date.optional(),
  })
  .refine((v) => !v.from || !v.to || new Date(v.from) <= new Date(v.to), 'Período inválido.');
export const user = z.strictObject({ id, name, email, active: z.boolean(), created_at: date });
export const org = z.strictObject({
  id,
  name,
  owner_id: id,
  active: z.boolean(),
  created_at: date,
});
export const member = z.strictObject({
  organization_id: id,
  user_id: id,
  role: z.enum(roles),
  name,
  email,
});
export const stock = z.strictObject({ id, organization_id: id, name });
export const material = z.strictObject({
  id,
  stock_id: id,
  name,
  quantity: int,
  minimum_stock: int,
  unit: z.enum(units),
  stock_status: z.enum(materialStatuses),
});
export const asset = z.strictObject({
  id,
  stock_id: id,
  name,
  asset_tag: z.string().min(1).max(100),
  condition: z.enum(conditions),
  status: z.enum(assetStatuses),
});
export const movement = z.strictObject({
  id,
  stock_id: id,
  responsible_user_id: id,
  material_id: id.nullable(),
  asset_id: id.nullable(),
  type: z.enum(movementTypes),
  quantity: int.min(1),
  occurred_at: date,
  due_at: date.nullable(),
  returned_at: date.nullable(),
  loan_id: id.nullable(),
  status: z.enum(movementStatuses),
});
export const tokens = z.strictObject({
  access_token: z.string(),
  refresh_token: z.string(),
  token_type: z.literal('Bearer'),
  user,
});
export const message = z.strictObject({ message: z.string() });
export const error = z.strictObject({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    request_id: z.string().optional(),
  }),
});
export const page = (item: z.ZodType) =>
  z.strictObject({
    data: z.array(item),
    page: z.number().int(),
    limit: z.number().int(),
    total: z.number().int(),
  });
export const createMaterial = z.strictObject({
  name,
  unit: z.enum(units),
  minimum_stock: int.default(0),
  initial_quantity: int.default(0),
});
export const patchMaterial = z
  .strictObject({
    name: name.optional(),
    unit: z.enum(units).optional(),
    minimum_stock: int.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo.');
export const createAsset = z.strictObject({
  name,
  asset_tag: z.string().trim().min(1).max(100).meta({ example: 'IFCE-2026-0001' }),
  condition: z.enum(conditions),
});
export const patchAsset = createAsset
  .partial()
  .extend({ status: z.enum(['DISPONIVEL', 'EM_USO']).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo.');
const materialOperation = z.strictObject({ material_id: id, quantity: int.min(1) });
const assetOperation = z.strictObject({ asset_id: id, quantity: z.literal(1) });
export const operation = z
  .union([materialOperation, assetOperation])
  .meta({ example: { material_id: '019b00c0-0000-7000-8000-000000000001', quantity: 10 } });
export const loan = z
  .union([materialOperation.extend({ due_at: date }), assetOperation.extend({ due_at: date })])
  .meta({
    example: {
      material_id: '019b00c0-0000-7000-8000-000000000001',
      quantity: 10,
      due_at: '2027-12-31T12:00:00Z',
    },
  });
export const existingPassword = z
  .string()
  .min(1)
  .max(72)
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Senha deve ter no máximo 72 bytes UTF-8.');

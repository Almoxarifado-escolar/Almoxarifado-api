export const roles = ['DIRETOR', 'COORDENADOR', 'GERENCIADOR', 'PROFESSOR'] as const;
export type Role = (typeof roles)[number];
export const units = ['UNIDADE', 'CAIXA', 'PACOTE'] as const;
export type Unit = (typeof units)[number];
export const materialStatuses = ['DISPONIVEL', 'ESGOTADO', 'CRITICO'] as const;
export type MaterialStatus = (typeof materialStatuses)[number];
export const conditions = ['NOVO', 'BOM', 'DANIFICADO', 'MANUTENCAO'] as const;
export type Condition = (typeof conditions)[number];
export const assetStatuses = ['DISPONIVEL', 'EMPRESTADO', 'EM_USO', 'BAIXADO'] as const;
export type AssetStatus = (typeof assetStatuses)[number];
export const movementTypes = ['ENTRADA', 'SAIDA', 'EMPRESTIMO', 'DEVOLUCAO'] as const;
export type MovementType = (typeof movementTypes)[number];
export const movementStatuses = ['PENDENTE', 'CONCLUIDO', 'ATRASADO'] as const;
export type MovementStatus = (typeof movementStatuses)[number];
export interface User {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  active: boolean;
  created_at: Date;
}
export type PublicUser = Omit<User, 'password_hash'>;
export function publicUser({ password_hash: _, ...user }: User): PublicUser {
  return user;
}
export interface Organization {
  id: string;
  name: string;
  owner_id: string;
  active: boolean;
  created_at: Date;
}
export interface Member {
  organization_id: string;
  user_id: string;
  role: Role;
  name: string;
  email: string;
}
export interface Stock {
  id: string;
  organization_id: string;
  name: string;
}
export interface Material {
  id: string;
  stock_id: string;
  name: string;
  quantity: number;
  unit: Unit;
  minimum_stock: number;
  stock_status: MaterialStatus;
}
export interface Asset {
  id: string;
  stock_id: string;
  name: string;
  asset_tag: string;
  condition: Condition;
  status: AssetStatus;
}
export interface Movement {
  id: string;
  stock_id: string;
  responsible_user_id: string;
  material_id: string | null;
  asset_id: string | null;
  type: MovementType;
  quantity: number;
  occurred_at: Date;
  due_at: Date | null;
  returned_at: Date | null;
  loan_id: string | null;
  status: MovementStatus;
}
export interface Session {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}
export interface RefreshToken {
  id: string;
  session_id: string;
  token_hash: string;
  expires_at: Date;
  consumed_at: Date | null;
}
export interface ResetToken {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  consumed_at: Date | null;
}
export interface Actor {
  userId: string;
  sessionId: string;
}
export interface Scope {
  organizationId: string;
  stockId: string;
}
export interface PageQuery {
  page: number;
  limit: number;
}
export interface Page<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
}
export interface MaterialFilter extends PageQuery {
  name?: string;
  stock_status?: MaterialStatus;
}
export interface AssetFilter extends PageQuery {
  name?: string;
  asset_tag?: string;
  condition?: Condition;
  status?: AssetStatus;
}
export interface MovementFilter extends PageQuery {
  type?: MovementType;
  status?: MovementStatus;
  material_id?: string;
  asset_id?: string;
  responsible_user_id?: string;
  from?: string;
  to?: string;
}

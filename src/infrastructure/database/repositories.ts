import type { PoolClient, QueryResultRow } from 'pg';
import type {
  AuthRepository,
  InventoryRepository,
  MovementsRepository,
  OrganizationsRepository,
  UsersRepository,
} from '../../application/ports.js';
import type {
  Asset,
  AssetFilter,
  Material,
  MaterialFilter,
  Member,
  Movement,
  MovementFilter,
  Organization,
  Page,
  PageQuery,
  RefreshToken,
  ResetToken,
  Role,
  Session,
  Stock,
  User,
} from '../../domain/models.js';
class Sql {
  constructor(protected readonly db: PoolClient) {}
  protected async one<T extends QueryResultRow>(
    sql: string,
    values: unknown[] = [],
  ): Promise<T | null> {
    return (await this.db.query<T>(sql, values)).rows[0] ?? null;
  }
  protected async required<T extends QueryResultRow>(sql: string, values: unknown[]): Promise<T> {
    const row = await this.one<T>(sql, values);
    if (!row) throw new Error('Expected database row');
    return row;
  }
  protected async page<T extends QueryResultRow>(
    select: string,
    where: string,
    values: unknown[],
    query: PageQuery,
    order = 'id ASC',
  ): Promise<Page<T>> {
    const count = await this.required<{ total: string }>(
      `SELECT count(*) AS total ${where}`,
      values,
    );
    const result = await this.db.query<T>(
      `${select} ${where} ORDER BY ${order} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, query.limit, (query.page - 1) * query.limit],
    );
    return { data: result.rows, total: Number(count.total), page: query.page, limit: query.limit };
  }
}
export class PgUsers extends Sql implements UsersRepository {
  byId(id: string, lock = false) {
    return this.one<User>(`SELECT * FROM users WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }
  byEmail(email: string) {
    return this.one<User>('SELECT * FROM users WHERE lower(email)=lower($1)', [email]);
  }
  create(u: User) {
    return this.required<User>(
      'INSERT INTO users(id,email,password_hash,name,active,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
      [u.id, u.email, u.password_hash, u.name, u.active, u.created_at],
    );
  }
  update(u: User) {
    return this.required<User>(
      'UPDATE users SET email=$2,password_hash=$3,name=$4,active=$5 WHERE id=$1 RETURNING *',
      [u.id, u.email, u.password_hash, u.name, u.active],
    );
  }
}
export class PgAuth extends Sql implements AuthRepository {
  session(id: string, lock = false) {
    return this.one<Session>(
      `SELECT id,user_id,expires_at,revoked_at FROM sessions WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
  }
  async createSession(s: Session) {
    await this.db.query(
      'INSERT INTO sessions(id,user_id,expires_at,revoked_at) VALUES($1,$2,$3,$4)',
      [s.id, s.user_id, s.expires_at, s.revoked_at],
    );
  }
  async revokeSession(id: string, now: Date) {
    await this.db.query('UPDATE sessions SET revoked_at=coalesce(revoked_at,$2) WHERE id=$1', [
      id,
      now,
    ]);
  }
  async revokeUserSessions(id: string, now: Date) {
    await this.db.query('UPDATE sessions SET revoked_at=coalesce(revoked_at,$2) WHERE user_id=$1', [
      id,
      now,
    ]);
  }
  refreshByHash(hash: string, lock = false) {
    return this.one<RefreshToken>(
      `SELECT * FROM refresh_tokens WHERE token_hash=$1${lock ? ' FOR UPDATE' : ''}`,
      [hash],
    );
  }
  async createRefresh(t: RefreshToken) {
    await this.db.query(
      'INSERT INTO refresh_tokens(id,session_id,token_hash,expires_at) VALUES($1,$2,$3,$4)',
      [t.id, t.session_id, t.token_hash, t.expires_at],
    );
  }
  async consumeRefresh(id: string, now: Date) {
    await this.db.query(
      'UPDATE refresh_tokens SET consumed_at=$2 WHERE id=$1 AND consumed_at IS NULL',
      [id, now],
    );
  }
  resetByHash(hash: string) {
    return this.one<ResetToken>('SELECT * FROM password_reset_tokens WHERE token_hash=$1', [hash]);
  }
  async createReset(t: ResetToken) {
    await this.db.query(
      'INSERT INTO password_reset_tokens(id,user_id,token_hash,expires_at) VALUES($1,$2,$3,$4)',
      [t.id, t.user_id, t.token_hash, t.expires_at],
    );
  }
  async consumeUserResets(id: string, now: Date) {
    await this.db.query(
      'UPDATE password_reset_tokens SET consumed_at=$2 WHERE user_id=$1 AND consumed_at IS NULL',
      [id, now],
    );
  }
}
export class PgOrganizations extends Sql implements OrganizationsRepository {
  byId(id: string, lock = false) {
    return this.one<Organization>(
      `SELECT * FROM organizations WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
  }
  list(userId: string, q: PageQuery) {
    return this.page<Organization & { role: Role }>(
      'SELECT o.*,m.role',
      'FROM organizations o JOIN organization_members m ON m.organization_id=o.id WHERE m.user_id=$1',
      [userId],
      q,
      'o.id ASC',
    );
  }
  create(o: Organization) {
    return this.required<Organization>(
      'INSERT INTO organizations(id,name,owner_id,active,created_at) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [o.id, o.name, o.owner_id, o.active, o.created_at],
    );
  }
  update(o: Organization) {
    return this.required<Organization>(
      'UPDATE organizations SET name=$2,active=$3 WHERE id=$1 RETURNING *',
      [o.id, o.name, o.active],
    );
  }
  member(orgId: string, userId: string) {
    return this.one<Member>(
      'SELECT m.*,u.name,u.email FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.user_id=$2',
      [orgId, userId],
    );
  }
  members(orgId: string, q: PageQuery) {
    return this.page<Member>(
      'SELECT m.*,u.name,u.email',
      'FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1',
      [orgId],
      q,
      'm.user_id ASC',
    );
  }
  async addMember(orgId: string, userId: string, role: Role) {
    await this.db.query(
      'INSERT INTO organization_members(organization_id,user_id,role) VALUES($1,$2,$3)',
      [orgId, userId, role],
    );
  }
  async updateMember(orgId: string, userId: string, role: Role) {
    await this.db.query(
      'UPDATE organization_members SET role=$3 WHERE organization_id=$1 AND user_id=$2',
      [orgId, userId, role],
    );
  }
  async removeMember(orgId: string, userId: string) {
    await this.db.query(
      'DELETE FROM organization_members WHERE organization_id=$1 AND user_id=$2',
      [orgId, userId],
    );
  }
}
export class PgInventory extends Sql implements InventoryRepository {
  stock(org: string, id: string) {
    return this.one<Stock>('SELECT * FROM stocks WHERE organization_id=$1 AND id=$2', [org, id]);
  }
  stocks(org: string, q: PageQuery) {
    return this.page<Stock>('SELECT *', 'FROM stocks WHERE organization_id=$1', [org], q);
  }
  createStock(s: Stock) {
    return this.required<Stock>(
      'INSERT INTO stocks(id,organization_id,name) VALUES($1,$2,$3) RETURNING *',
      [s.id, s.organization_id, s.name],
    );
  }
  updateStock(s: Stock) {
    return this.required<Stock>('UPDATE stocks SET name=$2 WHERE id=$1 RETURNING *', [
      s.id,
      s.name,
    ]);
  }
  async deleteStock(id: string) {
    await this.db.query('DELETE FROM stocks WHERE id=$1', [id]);
  }
  material(stock: string, id: string, lock = false) {
    return this.one<Material>(
      `SELECT * FROM materials WHERE stock_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`,
      [stock, id],
    );
  }
  materials(stock: string, q: MaterialFilter) {
    const values: unknown[] = [stock];
    let where = 'FROM materials WHERE stock_id=$1';
    if (q.name) {
      values.push(q.name);
      where += ` AND strpos(lower(name),lower($${values.length}))>0`;
    }
    if (q.stock_status) {
      values.push(q.stock_status);
      where += ` AND stock_status=$${values.length}`;
    }
    return this.page<Material>('SELECT *', where, values, q);
  }
  createMaterial(m: Material) {
    return this.required<Material>(
      'INSERT INTO materials(id,stock_id,name,quantity,unit,minimum_stock) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
      [m.id, m.stock_id, m.name, m.quantity, m.unit, m.minimum_stock],
    );
  }
  updateMaterial(m: Material) {
    return this.required<Material>(
      'UPDATE materials SET name=$2,quantity=$3,unit=$4,minimum_stock=$5 WHERE id=$1 RETURNING *',
      [m.id, m.name, m.quantity, m.unit, m.minimum_stock],
    );
  }
  async deleteMaterial(id: string) {
    await this.db.query('DELETE FROM materials WHERE id=$1', [id]);
  }
  asset(stock: string, id: string, lock = false) {
    return this.one<Asset>(
      `SELECT * FROM assets WHERE stock_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`,
      [stock, id],
    );
  }
  assets(stock: string, q: AssetFilter) {
    const values: unknown[] = [stock];
    let where = 'FROM assets WHERE stock_id=$1';
    if (q.name) {
      values.push(q.name);
      where += ` AND strpos(lower(name),lower($${values.length}))>0`;
    }
    if (q.asset_tag) {
      values.push(q.asset_tag);
      where += ` AND asset_tag=$${values.length}`;
    }
    if (q.condition) {
      values.push(q.condition);
      where += ` AND condition=$${values.length}`;
    }
    if (q.status) {
      values.push(q.status);
      where += ` AND status=$${values.length}`;
    }
    return this.page<Asset>('SELECT *', where, values, q);
  }
  createAsset(a: Asset) {
    return this.required<Asset>(
      'INSERT INTO assets(id,stock_id,name,asset_tag,condition,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
      [a.id, a.stock_id, a.name, a.asset_tag, a.condition, a.status],
    );
  }
  updateAsset(a: Asset) {
    return this.required<Asset>(
      'UPDATE assets SET name=$2,asset_tag=$3,condition=$4,status=$5 WHERE id=$1 RETURNING *',
      [a.id, a.name, a.asset_tag, a.condition, a.status],
    );
  }
  async deleteAsset(id: string) {
    await this.db.query('DELETE FROM assets WHERE id=$1', [id]);
  }
}
const movementColumns = `id,stock_id,responsible_user_id,material_id,asset_id,type,quantity,occurred_at,due_at,returned_at,loan_id,CASE WHEN type='EMPRESTIMO' AND status='PENDENTE' AND due_at < statement_timestamp() THEN 'ATRASADO' ELSE status END AS status`;
const effectiveStatus = `CASE WHEN type='EMPRESTIMO' AND status='PENDENTE' AND due_at < statement_timestamp() THEN 'ATRASADO' ELSE status END`;
export class PgMovements extends Sql implements MovementsRepository {
  byId(stock: string, id: string, lock = false) {
    return this.one<Movement>(
      `SELECT ${movementColumns} FROM movements WHERE stock_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`,
      [stock, id],
    );
  }
  async list(stock: string, q: MovementFilter) {
    // Both count and rows use one statement/time snapshot, including overdue status.
    const values: unknown[] = [stock];
    let where = 'WHERE stock_id=$1';
    for (const key of ['type', 'material_id', 'asset_id', 'responsible_user_id'] as const)
      if (q[key]) {
        values.push(q[key]);
        where += ` AND ${key}=$${values.length}`;
      }
    if (q.status) {
      values.push(q.status);
      where += ` AND (${effectiveStatus})=$${values.length}`;
    }
    if (q.from) {
      values.push(q.from);
      where += ` AND occurred_at >= $${values.length}`;
    }
    if (q.to) {
      values.push(q.to);
      where += ` AND occurred_at <= $${values.length}`;
    }
    const result = await this.required<{ data: Movement[]; total: string }>(
      `WITH filtered AS (SELECT ${movementColumns} FROM movements ${where}), paged AS (SELECT * FROM filtered ORDER BY occurred_at DESC,id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}) SELECT (SELECT count(*) FROM filtered)::text AS total, coalesce((SELECT json_agg(paged) FROM paged),'[]'::json) AS data`,
      [...values, q.limit, (q.page - 1) * q.limit],
    );
    return { data: result.data, total: Number(result.total), page: q.page, limit: q.limit };
  }
  create(m: Movement) {
    return this.required<Movement>(
      'INSERT INTO movements(id,stock_id,responsible_user_id,material_id,asset_id,type,quantity,occurred_at,due_at,returned_at,loan_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
      [
        m.id,
        m.stock_id,
        m.responsible_user_id,
        m.material_id,
        m.asset_id,
        m.type,
        m.quantity,
        m.occurred_at,
        m.due_at,
        m.returned_at,
        m.loan_id,
        m.status,
      ],
    );
  }
  async completeLoan(id: string, date: Date) {
    await this.db.query(
      "UPDATE movements SET status='CONCLUIDO',returned_at=$2 WHERE id=$1 AND type='EMPRESTIMO' AND status='PENDENTE'",
      [id, date],
    );
  }
}

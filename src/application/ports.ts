import type {
  Actor,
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
} from '../domain/models.js';
export interface UsersRepository {
  byId(id: string, lock?: boolean): Promise<User | null>;
  byEmail(email: string): Promise<User | null>;
  create(user: User): Promise<User>;
  update(user: User): Promise<User>;
}
export interface AuthRepository {
  session(id: string, lock?: boolean): Promise<Session | null>;
  createSession(session: Session): Promise<void>;
  revokeSession(id: string, now: Date): Promise<void>;
  revokeUserSessions(userId: string, now: Date): Promise<void>;
  refreshByHash(hash: string, lock?: boolean): Promise<RefreshToken | null>;
  createRefresh(token: RefreshToken): Promise<void>;
  consumeRefresh(id: string, now: Date): Promise<void>;
  resetByHash(hash: string): Promise<ResetToken | null>;
  createReset(token: ResetToken): Promise<void>;
  consumeUserResets(userId: string, now: Date): Promise<void>;
}
export interface OrganizationsRepository {
  byId(id: string, lock?: boolean): Promise<Organization | null>;
  list(userId: string, query: PageQuery): Promise<Page<Organization & { role: Role }>>;
  create(org: Organization): Promise<Organization>;
  update(org: Organization): Promise<Organization>;
  member(orgId: string, userId: string): Promise<Member | null>;
  members(orgId: string, query: PageQuery): Promise<Page<Member>>;
  addMember(orgId: string, userId: string, role: Role): Promise<void>;
  updateMember(orgId: string, userId: string, role: Role): Promise<void>;
  removeMember(orgId: string, userId: string): Promise<void>;
}
export interface InventoryRepository {
  stock(orgId: string, stockId: string): Promise<Stock | null>;
  stocks(orgId: string, query: PageQuery): Promise<Page<Stock>>;
  createStock(stock: Stock): Promise<Stock>;
  updateStock(stock: Stock): Promise<Stock>;
  deleteStock(id: string): Promise<void>;
  material(stockId: string, id: string, lock?: boolean): Promise<Material | null>;
  materials(stockId: string, filter: MaterialFilter): Promise<Page<Material>>;
  createMaterial(material: Material): Promise<Material>;
  updateMaterial(material: Material): Promise<Material>;
  deleteMaterial(id: string): Promise<void>;
  asset(stockId: string, id: string, lock?: boolean): Promise<Asset | null>;
  assets(stockId: string, filter: AssetFilter): Promise<Page<Asset>>;
  createAsset(asset: Asset): Promise<Asset>;
  updateAsset(asset: Asset): Promise<Asset>;
  deleteAsset(id: string): Promise<void>;
}
export interface MovementsRepository {
  byId(stockId: string, id: string, lock?: boolean): Promise<Movement | null>;
  list(stockId: string, filter: MovementFilter): Promise<Page<Movement>>;
  create(movement: Movement): Promise<Movement>;
  completeLoan(id: string, returnedAt: Date): Promise<void>;
}
export interface Repositories {
  users: UsersRepository;
  auth: AuthRepository;
  organizations: OrganizationsRepository;
  inventory: InventoryRepository;
  movements: MovementsRepository;
}
export interface UnitOfWork {
  run<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
}
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  compare(password: string, hash: string): Promise<boolean>;
}
export interface TokenService {
  random(): string;
  digest(token: string): string;
  access(actor: Actor): string;
  verify(token: string): Actor;
}
export interface Mailer {
  sendPasswordReset(email: string, token: string): Promise<void>;
}
export interface Runtime {
  id(): string;
  now(): Date;
}

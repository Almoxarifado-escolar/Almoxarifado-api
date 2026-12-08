import { ensure, missing } from '../domain/errors.js';
import type { Actor, PageQuery, Role } from '../domain/models.js';
import { requireRole } from '../domain/rules.js';
import { organizationAccess, requireActor } from './access.js';
import type { Runtime, UnitOfWork } from './ports.js';
export class OrganizationUseCases {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly runtime: Runtime,
  ) {}
  create(actor: Actor, name: string) {
    return this.uow.run(async (r) => {
      await requireActor(r, actor, this.runtime);
      const org = await r.organizations.create({
        id: this.runtime.id(),
        name,
        owner_id: actor.userId,
        active: true,
        created_at: this.runtime.now(),
      });
      await r.organizations.addMember(org.id, actor.userId, 'DIRETOR');
      return org;
    });
  }
  list(actor: Actor, query: PageQuery) {
    return this.uow.run(async (r) => {
      await requireActor(r, actor, this.runtime);
      return r.organizations.list(actor.userId, query);
    });
  }
  get(actor: Actor, orgId: string) {
    return this.uow.run(
      async (r) => (await organizationAccess(r, actor, orgId, this.runtime, true)).org,
    );
  }
  update(actor: Actor, orgId: string, input: { name?: string; active?: boolean }) {
    return this.uow.run(async (r) => {
      const { org, member } = await organizationAccess(r, actor, orgId, this.runtime, true);
      requireRole(member.role, ['DIRETOR']);
      ensure(
        org.active || (input.active === true && input.name === undefined),
        'REACTIVATION_REQUIRED',
        'O proprietário deve primeiro reativar a organização.',
      );
      return r.organizations.update({ ...org, ...input });
    });
  }
  members(actor: Actor, orgId: string, query: PageQuery) {
    return this.uow.run(async (r) => {
      const { member } = await organizationAccess(r, actor, orgId, this.runtime);
      requireRole(member.role, ['DIRETOR']);
      return r.organizations.members(orgId, query);
    });
  }
  addMember(actor: Actor, orgId: string, email: string, role: Role) {
    return this.uow.run(async (r) => {
      const { member } = await organizationAccess(r, actor, orgId, this.runtime);
      requireRole(member.role, ['DIRETOR']);
      const user = await r.users.byEmail(email.trim().toLowerCase());
      if (!user?.active) throw missing();
      await r.organizations.addMember(orgId, user.id, role);
      return r.organizations.member(orgId, user.id);
    });
  }
  changeMember(actor: Actor, orgId: string, userId: string, role?: Role) {
    return this.uow.run(async (r) => {
      const { org, member } = await organizationAccess(r, actor, orgId, this.runtime);
      requireRole(member.role, ['DIRETOR']);
      ensure(
        userId !== org.owner_id || role === 'DIRETOR',
        'OWNER_PROTECTED',
        'O proprietário deve permanecer membro DIRETOR.',
        409,
      );
      if (!(await r.organizations.member(orgId, userId))) throw missing();
      if (role) {
        await r.organizations.updateMember(orgId, userId, role);
        return r.organizations.member(orgId, userId);
      }
      await r.organizations.removeMember(orgId, userId);
      return null;
    });
  }
}

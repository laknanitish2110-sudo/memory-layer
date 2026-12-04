import type { MemoryStore } from "./store.js";
import type {
  AccessRequest,
  PermissionGrant,
  PermissionScope,
  PermissionStatus,
} from "./types.js";

const PREFIX = "_ml:perm:";

function permKey(appId: string, scope: PermissionScope): string {
  return `${PREFIX}${appId}:${scope}`;
}

export class PermissionManager {
  constructor(
    private store: MemoryStore,
    private userId: string,
  ) {}

  async requestAccess(request: AccessRequest): Promise<PermissionGrant[]> {
    const grants: PermissionGrant[] = [];
    const now = new Date().toISOString();

    for (const scope of request.scopes) {
      const existing = await this.getGrant(request.appId, scope);
      if (existing && existing.status === "approved") {
        grants.push(existing);
        continue;
      }

      const grant: PermissionGrant = {
        appId: request.appId,
        scope,
        status: "pending",
        requestedAt: now,
      };

      await this.store.set(this.userId, permKey(request.appId, scope), grant, {
        metadata: {
          _type: "permission",
          appId: request.appId,
          scope,
          appName: request.appName,
          reason: request.reason,
        },
      });

      grants.push(grant);
    }

    return grants;
  }

  async approve(
    appId: string,
    scopes: PermissionScope[],
    expiresAt?: string,
  ): Promise<PermissionGrant[]> {
    return this.resolve(appId, scopes, "approved", expiresAt);
  }

  async deny(appId: string, scopes: PermissionScope[]): Promise<PermissionGrant[]> {
    return this.resolve(appId, scopes, "denied");
  }

  async revoke(appId: string, scopes?: PermissionScope[]): Promise<PermissionGrant[]> {
    const targetScopes = scopes ?? (await this.grantedScopesForApp(appId));
    return this.resolve(appId, targetScopes, "revoked");
  }

  async getGrant(
    appId: string,
    scope: PermissionScope,
  ): Promise<PermissionGrant | null> {
    const mem = await this.store.get(this.userId, permKey(appId, scope));
    return mem ? (mem.value as PermissionGrant) : null;
  }

  async getGrants(appId: string): Promise<PermissionGrant[]> {
    const all = await this.store.list(this.userId, { limit: 10000 });
    const prefix = `${PREFIX}${appId}:`;
    return all
      .filter((m) => m.key.startsWith(prefix))
      .map((m) => m.value as PermissionGrant);
  }

  async hasAccess(appId: string, scope: PermissionScope): Promise<boolean> {
    const grant = await this.getGrant(appId, scope);
    if (!grant || grant.status !== "approved") return false;
    if (grant.expiresAt && new Date(grant.expiresAt) < new Date()) return false;
    return true;
  }

  async getApprovedScopes(appId: string): Promise<PermissionScope[]> {
    const grants = await this.getGrants(appId);
    const now = new Date();
    return grants
      .filter((g) => {
        if (g.status !== "approved") return false;
        if (g.expiresAt && new Date(g.expiresAt) < now) return false;
        return true;
      })
      .map((g) => g.scope);
  }

  async listApps(): Promise<{ appId: string; grants: PermissionGrant[] }[]> {
    const all = await this.store.list(this.userId, { limit: 10000 });
    const appGrants = new Map<string, PermissionGrant[]>();

    for (const mem of all) {
      if (!mem.key.startsWith(PREFIX)) continue;
      const grant = mem.value as PermissionGrant;
      const existing = appGrants.get(grant.appId) ?? [];
      existing.push(grant);
      appGrants.set(grant.appId, existing);
    }

    return [...appGrants.entries()].map(([appId, grants]) => ({
      appId,
      grants,
    }));
  }

  private async resolve(
    appId: string,
    scopes: PermissionScope[],
    status: PermissionStatus,
    expiresAt?: string,
  ): Promise<PermissionGrant[]> {
    const now = new Date().toISOString();
    const grants: PermissionGrant[] = [];

    for (const scope of scopes) {
      const existing = await this.getGrant(appId, scope);
      const grant: PermissionGrant = {
        appId,
        scope,
        status,
        requestedAt: existing?.requestedAt ?? now,
        resolvedAt: now,
        expiresAt: expiresAt ?? existing?.expiresAt,
      };

      await this.store.set(this.userId, permKey(appId, scope), grant, {
        metadata: { _type: "permission", appId, scope },
      });

      grants.push(grant);
    }

    return grants;
  }

  private async grantedScopesForApp(appId: string): Promise<PermissionScope[]> {
    const grants = await this.getGrants(appId);
    return grants.map((g) => g.scope);
  }
}

import { describe, it, expect, beforeEach } from "vitest";
import { MemoryStore } from "../src/store.js";
import { PermissionManager } from "../src/permissions.js";
import { UserProfile } from "../src/profile.js";
import { InMemoryAdapter } from "../src/adapters/in-memory.js";
import type { PermissionScope } from "../src/types.js";
import { ALL_SCOPES } from "../src/types.js";

describe("PermissionManager", () => {
  let adapter: InMemoryAdapter;
  let store: MemoryStore;
  let perms: PermissionManager;

  beforeEach(() => {
    adapter = new InMemoryAdapter();
    store = new MemoryStore({ adapter });
    perms = new PermissionManager(store, "user-1");
  });

  describe("requestAccess", () => {
    it("creates pending grants for requested scopes", async () => {
      const grants = await perms.requestAccess({
        appId: "tutor-app",
        scopes: ["skills", "preferences", "goals"],
      });

      expect(grants).toHaveLength(3);
      for (const grant of grants) {
        expect(grant.appId).toBe("tutor-app");
        expect(grant.status).toBe("pending");
        expect(grant.requestedAt).toBeTruthy();
      }
      expect(grants.map((g) => g.scope)).toEqual(["skills", "preferences", "goals"]);
    });

    it("skips already-approved scopes", async () => {
      await perms.requestAccess({ appId: "app-1", scopes: ["skills"] });
      await perms.approve("app-1", ["skills"]);

      const grants = await perms.requestAccess({
        appId: "app-1",
        scopes: ["skills", "goals"],
      });

      const skillsGrant = grants.find((g) => g.scope === "skills")!;
      const goalsGrant = grants.find((g) => g.scope === "goals")!;
      expect(skillsGrant.status).toBe("approved");
      expect(goalsGrant.status).toBe("pending");
    });

    it("stores appName and reason as metadata", async () => {
      await perms.requestAccess({
        appId: "tutor-app",
        appName: "TutorAI",
        scopes: ["skills"],
        reason: "To personalize lessons",
      });

      const mem = await store.get("user-1", "_ml:perm:tutor-app:skills");
      expect(mem).not.toBeNull();
      expect(mem!.metadata.appName).toBe("TutorAI");
      expect(mem!.metadata.reason).toBe("To personalize lessons");
    });
  });

  describe("approve", () => {
    it("approves pending grants", async () => {
      await perms.requestAccess({
        appId: "app-1",
        scopes: ["skills", "preferences"],
      });
      const grants = await perms.approve("app-1", ["skills", "preferences"]);

      expect(grants).toHaveLength(2);
      for (const grant of grants) {
        expect(grant.status).toBe("approved");
        expect(grant.resolvedAt).toBeTruthy();
      }
    });

    it("can approve without prior request", async () => {
      const grants = await perms.approve("app-1", ["skills"]);
      expect(grants[0].status).toBe("approved");
    });

    it("supports expiration", async () => {
      const expires = new Date(Date.now() + 86400000).toISOString();
      const grants = await perms.approve("app-1", ["skills"], expires);
      expect(grants[0].expiresAt).toBe(expires);
    });
  });

  describe("deny", () => {
    it("denies requested scopes", async () => {
      await perms.requestAccess({
        appId: "app-1",
        scopes: ["emotional_patterns"],
      });
      const grants = await perms.deny("app-1", ["emotional_patterns"]);

      expect(grants[0].status).toBe("denied");
      expect(grants[0].resolvedAt).toBeTruthy();
    });
  });

  describe("revoke", () => {
    it("revokes specific approved scopes", async () => {
      await perms.approve("app-1", ["skills", "preferences", "goals"]);
      const grants = await perms.revoke("app-1", ["skills"]);

      expect(grants).toHaveLength(1);
      expect(grants[0].status).toBe("revoked");
      expect(grants[0].scope).toBe("skills");

      expect(await perms.hasAccess("app-1", "skills")).toBe(false);
      expect(await perms.hasAccess("app-1", "preferences")).toBe(true);
    });

    it("revokes all scopes when none specified", async () => {
      await perms.approve("app-1", ["skills", "preferences", "goals"]);
      await perms.revoke("app-1");

      const approved = await perms.getApprovedScopes("app-1");
      expect(approved).toHaveLength(0);
    });
  });

  describe("hasAccess", () => {
    it("returns false for unknown app", async () => {
      expect(await perms.hasAccess("unknown", "skills")).toBe(false);
    });

    it("returns false for pending grants", async () => {
      await perms.requestAccess({ appId: "app-1", scopes: ["skills"] });
      expect(await perms.hasAccess("app-1", "skills")).toBe(false);
    });

    it("returns true for approved grants", async () => {
      await perms.approve("app-1", ["skills"]);
      expect(await perms.hasAccess("app-1", "skills")).toBe(true);
    });

    it("returns false for denied grants", async () => {
      await perms.deny("app-1", ["skills"]);
      expect(await perms.hasAccess("app-1", "skills")).toBe(false);
    });

    it("returns false for revoked grants", async () => {
      await perms.approve("app-1", ["skills"]);
      await perms.revoke("app-1", ["skills"]);
      expect(await perms.hasAccess("app-1", "skills")).toBe(false);
    });

    it("returns false for expired grants", async () => {
      const pastDate = new Date(Date.now() - 1000).toISOString();
      await perms.approve("app-1", ["skills"], pastDate);
      expect(await perms.hasAccess("app-1", "skills")).toBe(false);
    });

    it("returns true for non-expired grants", async () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      await perms.approve("app-1", ["skills"], futureDate);
      expect(await perms.hasAccess("app-1", "skills")).toBe(true);
    });
  });

  describe("getApprovedScopes", () => {
    it("returns only approved scopes", async () => {
      await perms.approve("app-1", ["skills", "goals"]);
      await perms.deny("app-1", ["emotional_patterns"]);
      await perms.requestAccess({ appId: "app-1", scopes: ["history"] });

      const approved = await perms.getApprovedScopes("app-1");
      expect(approved).toEqual(expect.arrayContaining(["skills", "goals"]));
      expect(approved).toHaveLength(2);
    });

    it("excludes expired grants", async () => {
      const pastDate = new Date(Date.now() - 1000).toISOString();
      await perms.approve("app-1", ["skills"], pastDate);
      await perms.approve("app-1", ["goals"]);

      const approved = await perms.getApprovedScopes("app-1");
      expect(approved).toEqual(["goals"]);
    });
  });

  describe("getGrants", () => {
    it("returns all grants for an app", async () => {
      await perms.approve("app-1", ["skills"]);
      await perms.deny("app-1", ["emotional_patterns"]);
      await perms.requestAccess({ appId: "app-1", scopes: ["history"] });

      const grants = await perms.getGrants("app-1");
      expect(grants).toHaveLength(3);
    });

    it("does not return grants for other apps", async () => {
      await perms.approve("app-1", ["skills"]);
      await perms.approve("app-2", ["goals"]);

      const grants = await perms.getGrants("app-1");
      expect(grants).toHaveLength(1);
      expect(grants[0].appId).toBe("app-1");
    });
  });

  describe("listApps", () => {
    it("lists all apps with their grants", async () => {
      await perms.approve("tutor-app", ["skills", "preferences"]);
      await perms.approve("code-assistant", ["skills", "history"]);
      await perms.requestAccess({ appId: "third-app", scopes: ["goals"] });

      const apps = await perms.listApps();
      expect(apps).toHaveLength(3);

      const appIds = apps.map((a) => a.appId);
      expect(appIds).toContain("tutor-app");
      expect(appIds).toContain("code-assistant");
      expect(appIds).toContain("third-app");

      const tutor = apps.find((a) => a.appId === "tutor-app")!;
      expect(tutor.grants).toHaveLength(2);
    });

    it("returns empty array when no apps connected", async () => {
      const apps = await perms.listApps();
      expect(apps).toEqual([]);
    });
  });

  describe("multi-user isolation", () => {
    it("permissions for user-1 do not leak to user-2", async () => {
      const perms2 = new PermissionManager(store, "user-2");

      await perms.approve("app-1", ["skills", "goals"]);

      expect(await perms.hasAccess("app-1", "skills")).toBe(true);
      expect(await perms2.hasAccess("app-1", "skills")).toBe(false);
    });
  });

  describe("ALL_SCOPES constant", () => {
    it("contains all five scopes", () => {
      expect(ALL_SCOPES).toEqual([
        "skills",
        "preferences",
        "goals",
        "emotional_patterns",
        "history",
      ]);
    });
  });
});

describe("UserProfile with scoped permissions", () => {
  let adapter: InMemoryAdapter;
  let store: MemoryStore;
  let profile: UserProfile;
  let perms: PermissionManager;

  beforeEach(async () => {
    adapter = new InMemoryAdapter();
    store = new MemoryStore({ adapter });
    profile = new UserProfile(store, "user-1");
    perms = new PermissionManager(store, "user-1");

    await profile.setTrait("learning_style", {
      category: "preference",
      value: "hands-on examples",
    });
    await profile.setTrait("python", {
      category: "skill",
      value: "Python",
      confidence: 0.8,
    });
    await profile.setTrait("deploy_goal", {
      category: "goal",
      value: "deploy first app to production",
    });
    await profile.trackInteraction({
      topic: "recursion",
      sentiment: "frustrated",
      engagement: 0.3,
      frustrationTrigger: "abstract explanations",
    });
    await profile.trackInteraction({
      topic: "Docker",
      sentiment: "excited",
      engagement: 0.9,
      learningMoment: "wrote first Dockerfile",
    });
  });

  it("contextForAI with all scopes returns everything", async () => {
    const scopes: PermissionScope[] = [
      "skills",
      "preferences",
      "goals",
      "emotional_patterns",
      "history",
    ];
    const ctx = await profile.contextForAI({ scopes });

    expect(ctx).toContain("hands-on examples");
    expect(ctx).toContain("python");
    expect(ctx).toContain("deploy first app to production");
    expect(ctx).toContain("abstract explanations");
    expect(ctx).toContain("Docker");
  });

  it("contextForAI with only skills scope excludes preferences", async () => {
    const ctx = await profile.contextForAI({ scopes: ["skills"] });

    expect(ctx).toContain("python");
    expect(ctx).not.toContain("hands-on examples");
    expect(ctx).not.toContain("deploy first app");
    expect(ctx).not.toContain("abstract explanations");
    expect(ctx).not.toContain("Docker");
  });

  it("contextForAI with only preferences scope excludes skills", async () => {
    const ctx = await profile.contextForAI({ scopes: ["preferences"] });

    expect(ctx).toContain("hands-on examples");
    expect(ctx).not.toContain("python");
  });

  it("contextForAI with only goals scope", async () => {
    const ctx = await profile.contextForAI({ scopes: ["goals"] });

    expect(ctx).toContain("deploy first app to production");
    expect(ctx).not.toContain("python");
    expect(ctx).not.toContain("hands-on examples");
    expect(ctx).not.toContain("abstract explanations");
  });

  it("contextForAI with only emotional_patterns scope", async () => {
    const ctx = await profile.contextForAI({ scopes: ["emotional_patterns"] });

    expect(ctx).toContain("abstract explanations");
    expect(ctx).toContain("frustrated");
    expect(ctx).not.toContain("python");
    expect(ctx).not.toContain("deploy first app");
  });

  it("contextForAI with only history scope", async () => {
    const ctx = await profile.contextForAI({ scopes: ["history"] });

    expect(ctx).toContain("Docker");
    expect(ctx).toContain("wrote first Dockerfile");
    expect(ctx).not.toContain("python");
    expect(ctx).not.toContain("deploy first app");
  });

  it("contextForAI with empty scopes returns nothing", async () => {
    const ctx = await profile.contextForAI({ scopes: [] });
    expect(ctx).toBe("");
  });

  it("contextForAI with partial scopes combines correctly", async () => {
    const ctx = await profile.contextForAI({
      scopes: ["skills", "history"],
    });

    expect(ctx).toContain("python");
    expect(ctx).toContain("Docker");
    expect(ctx).not.toContain("hands-on examples");
    expect(ctx).not.toContain("deploy first app");
    expect(ctx).not.toContain("abstract explanations");
  });

  it("end-to-end: request → approve → scoped contextForAI", async () => {
    await perms.requestAccess({
      appId: "code-assistant",
      scopes: ["skills", "emotional_patterns", "history"],
    });
    await perms.approve("code-assistant", [
      "skills",
      "emotional_patterns",
      "history",
    ]);

    const approved = await perms.getApprovedScopes("code-assistant");
    const ctx = await profile.contextForAI({ scopes: approved });

    expect(ctx).toContain("python");
    expect(ctx).toContain("abstract explanations");
    expect(ctx).toContain("Docker");
    expect(ctx).not.toContain("hands-on examples");
    expect(ctx).not.toContain("deploy first app");
  });

  it("end-to-end: revoked scope is excluded", async () => {
    await perms.approve("app-1", [
      "skills",
      "preferences",
      "emotional_patterns",
    ]);
    await perms.revoke("app-1", ["emotional_patterns"]);

    const approved = await perms.getApprovedScopes("app-1");
    const ctx = await profile.contextForAI({ scopes: approved });

    expect(ctx).toContain("python");
    expect(ctx).toContain("hands-on examples");
    expect(ctx).not.toContain("abstract explanations");
  });

  it("without scopes option, contextForAI behaves as before", async () => {
    const ctx = await profile.contextForAI();

    expect(ctx).toContain("hands-on examples");
    expect(ctx).toContain("python");
    expect(ctx).toContain("deploy first app to production");
    expect(ctx).toContain("abstract explanations");
    expect(ctx).toContain("Docker");
  });
});

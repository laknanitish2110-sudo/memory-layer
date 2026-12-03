import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { MemoryStore } from "../src/store.js";
import { UserProfile } from "../src/profile.js";
import { PermissionManager } from "../src/permissions.js";
import { InMemoryAdapter } from "../src/adapters/in-memory.js";
import type { PermissionScope } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adapter = new InMemoryAdapter();
const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function getStore(appId?: string): MemoryStore {
  return new MemoryStore({ adapter, appId });
}

function getProfile(userId: string, appId?: string): UserProfile {
  return new UserProfile(getStore(appId), userId);
}

function getPerms(userId: string): PermissionManager {
  return new PermissionManager(getStore(), userId);
}

app.post("/api/profile/:userId/interact", async (req, res) => {
  const profile = getProfile(req.params.userId as string, req.body.appId);
  const mem = await profile.trackInteraction(req.body);
  res.status(201).json(mem.toJSON());
});

app.post("/api/profile/:userId/trait", async (req, res) => {
  const { name, trait, appId } = req.body;
  const profile = getProfile(req.params.userId as string, appId);
  const mem = await profile.setTrait(name, trait, appId);
  res.status(201).json(mem.toJSON());
});

app.get("/api/profile/:userId/context", async (req, res) => {
  const userId = req.params.userId as string;
  const appId = req.query.appId as string | undefined;
  const profile = getProfile(userId, appId);

  if (appId) {
    const perms = getPerms(userId);
    const approved = await perms.getApprovedScopes(appId);
    const ctx = await profile.contextForAI({ scopes: approved, appId });
    res.json({ context: ctx, scopes: approved });
  } else {
    const ctx = await profile.contextForAI({ appId });
    res.json({ context: ctx });
  }
});

app.get("/api/profile/:userId/summary", async (req, res) => {
  const profile = getProfile(req.params.userId as string);
  const summary = await profile.getEmotionalSummary();
  res.json(summary);
});

app.post("/api/profile/:userId/reset", async (req, res) => {
  const store = new MemoryStore({ adapter });
  await store.clear(req.params.userId as string);
  res.json({ cleared: true });
});

app.get("/api/memories/:userId", async (req, res) => {
  const store = new MemoryStore({ adapter });
  const memories = await store.list(req.params.userId as string);
  res.json(memories.map((m) => m.toJSON()));
});

// --- Permission endpoints ---

app.post("/api/permissions/:userId/request", async (req, res) => {
  const perms = getPerms(req.params.userId as string);
  const grants = await perms.requestAccess(req.body);
  res.status(201).json({ grants });
});

app.post("/api/permissions/:userId/approve", async (req, res) => {
  const { appId, scopes } = req.body;
  const perms = getPerms(req.params.userId as string);
  const grants = await perms.approve(appId, scopes as PermissionScope[]);
  res.json({ grants });
});

app.post("/api/permissions/:userId/deny", async (req, res) => {
  const { appId, scopes } = req.body;
  const perms = getPerms(req.params.userId as string);
  const grants = await perms.deny(appId, scopes as PermissionScope[]);
  res.json({ grants });
});

app.post("/api/permissions/:userId/revoke", async (req, res) => {
  const { appId, scopes } = req.body;
  const perms = getPerms(req.params.userId as string);
  const grants = await perms.revoke(appId, scopes as PermissionScope[]);
  res.json({ grants });
});

app.get("/api/permissions/:userId", async (req, res) => {
  const perms = getPerms(req.params.userId as string);
  const apps = await perms.listApps();
  res.json({ apps });
});

app.get("/api/permissions/:userId/:appId", async (req, res) => {
  const perms = getPerms(req.params.userId as string);
  const grants = await perms.getGrants(req.params.appId as string);
  res.json({ grants });
});

app.listen(3210, () => {
  console.log("");
  console.log("  Memory Layer Demo");
  console.log("  ────────────────────────────────────");
  console.log("  Landing page:    http://localhost:3210");
  console.log("  Tutor app:       http://localhost:3210/tutor.html");
  console.log("  Code assistant:  http://localhost:3210/assistant.html");
  console.log("  ────────────────────────────────────");
  console.log("");
});

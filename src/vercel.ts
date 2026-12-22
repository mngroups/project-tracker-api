// Vercel Function handler, re-exported by `api/index.js`. scripts/vercel-build.sh
// bundles this file into vercel-bundle/: a cold start then reads a few files
// instead of resolving hundreds across node_modules (about 2s down to 0.5s).
// The app is built once per instance and reused across invocations.
import type { IncomingMessage, ServerResponse } from "node:http";
import { buildApp } from "./app.js";
import { createDb } from "./db/client.js";
import { loadEnv } from "./env.js";

const ready = (async () => {
  const env = loadEnv();
  const { db, close } = createDb(env.DATABASE_URL, env.DB_POOL_MAX);
  const app = await buildApp({ env, db, closeDb: close });
  await app.ready();
  return app;
})();

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await ready;
  app.server.emit("request", req, res);
}

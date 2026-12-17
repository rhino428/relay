import { resolve } from "node:path";
import { createServer } from "vite";

const rootDir = resolve(import.meta.dir, "..");

const api = Bun.spawn([process.execPath, "run", resolve(rootDir, "server/index.ts")], {
  cwd: rootDir,
  stdout: "inherit",
  stderr: "inherit",
  env: process.env,
});

let closing = false;

async function shutdown(code = 0): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    api.kill();
  } catch {
    // The API process already exited.
  }
  process.exit(code);
}

try {
  const vite = await createServer({
    configFile: resolve(rootDir, "vite.config.ts"),
  });
  await vite.listen();
  vite.printUrls();

  const stop = () => {
    void vite.close().finally(() => shutdown(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  await api.exited;
  await vite.close();
  process.exit(api.exitCode ?? 1);
} catch (error) {
  console.error("Could not start Relay in development mode:", error);
  await shutdown(1);
}

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Ports live in backend/.env so each machine can differ. Only these keys are read.
const backendEnvFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../backend/.env");
const fromFile = readBackendEnv(backendEnvFile, ["PORT", "UI_PORT", "AGENT_API_URL"]);
const apiPort = value("PORT", fromFile) || "8787";
const uiPort = Number(value("UI_PORT", fromFile) || "5173");
const apiTarget = value("AGENT_API_URL", fromFile) || `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: uiPort,
    strictPort: true,
    proxy: {
      "/api": apiTarget,
      // Sign in with Microsoft: the login, the reply, and the sign-in options live on the agent server.
      "/auth": apiTarget,
      // The design system's pages, shown in frames on the Design system screen, are served by the agent server too.
      "/design-files": apiTarget,
    },
  },
  preview: {
    port: uiPort,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});

function value(name: string, file: Map<string, string>) {
  return process.env[name]?.trim() || file.get(name) || "";
}

/** Reads named keys from backend/.env. Other lines, including secrets, are skipped. */
function readBackendEnv(file: string, names: string[]) {
  const wanted = new Set(names);
  const found = new Map<string, string>();
  if (!fs.existsSync(file)) return found;
  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!wanted.has(key)) continue;
    let entry = line.slice(eq + 1).trim();
    if ((entry.startsWith('"') && entry.endsWith('"')) || (entry.startsWith("'") && entry.endsWith("'"))) {
      entry = entry.slice(1, -1);
    }
    found.set(key, entry);
  }
  return found;
}

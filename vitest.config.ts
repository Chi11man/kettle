import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

/** Loads the /go app's files the way wrangler's module rules do: page/script as text, icons as bytes. */
const workerAssets = {
  name: "worker-assets",
  enforce: "pre" as const,
  load(id: string) {
    const file = id.split("?")[0];
    if (file.endsWith(".html") || file.endsWith(".client.js")) {
      return `export default ${JSON.stringify(readFileSync(file, "utf8"))};`;
    }
    if (file.endsWith(".png")) {
      const b64 = readFileSync(file).toString("base64");
      return `export default Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0)).buffer;`;
    }
  },
};

export default defineConfig({
  plugins: [workerAssets],
  test: { include: ["test/**/*.test.ts"] },
});

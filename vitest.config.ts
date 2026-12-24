import { defineConfig } from "vitest/config";

// Workspace packages export TS sources under the "source" condition (see tsconfig customConditions).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: { include: ["{apps,packages,guest}/**/src/**/*.test.ts"], environment: "node" },
});

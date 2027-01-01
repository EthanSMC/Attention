import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/.next/**",
      "**/.media/**",
      "**/coverage/**",
      "**/deliverables/**",
      "**/dist/**",
      "**/node_modules/**",
      "**/output/**",
      "apps/web/public/cli/*.mjs"
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/hl/*.mjs", "deploy/production/check-hl.mjs", "deploy/hl/smoke.mjs"],
    languageOptions: {
      globals: { AbortSignal: "readonly", console: "readonly", fetch: "readonly", process: "readonly" }
    }
  },
  {
    files: ["tools/reader-lab/**/*.mjs", "tools/reader-lab/test/*.cjs", "deploy/owner-reader/*.mjs"],
    languageOptions: {
      globals: {
        AbortController: "readonly", AbortSignal: "readonly", Buffer: "readonly", console: "readonly", fetch: "readonly",
        global: "readonly", process: "readonly", Response: "readonly", URL: "readonly"
      }
    }
  },
  {
    files: ["tools/reader-lab/cloud/smoke.cjs"],
    languageOptions: { globals: {console: "readonly", process: "readonly", require: "readonly"} },
    rules: { "@typescript-eslint/no-require-imports": "off" }
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_" }
      ]
    }
  }
);

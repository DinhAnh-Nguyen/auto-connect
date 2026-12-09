import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: { "@typescript-eslint/no-explicit-any": "error" },
  },
  {
    // ADR-0018: the policy engine is a pure function. No I/O, no stores, no runner: the caller gathers the facts.
    files: ["src/policy/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*", "fs", "http", "child_process"], message: "The policy engine does no I/O (ADR-0018)." },
            { group: ["**/store/*", "**/runner/*", "**/channel/*", "**/worker/*"], message: "Pass facts in instead (ADR-0018).", allowTypeImports: true },
          ],
        },
      ],
    },
  },
  {
    // ADR-0018: the agent side never holds anything that can act on LinkedIn. Only the worker drives the
    // gateway; the agent, its tools and the proposal service can only create proposals.
    files: ["src/agent/**/*.ts", "src/tools/**/*.ts", "src/proposals/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/executor/*"], message: "Only the worker uses the LinkedIn gateway (ADR-0018).", allowTypeImports: true },
            { group: ["**/runner/claude*"], importNames: ["createClaudeRunner", "createClaudeReader", "ACT_TOOLS", "PROBE_TOOLS"], message: "The agent side never gets a browser runner (ADR-0018)." },
          ],
        },
      ],
    },
  },
  { files: ["**/*.js"], extends: [tseslint.configs.disableTypeChecked] },
);

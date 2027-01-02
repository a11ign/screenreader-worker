/**
 * This package's lint: every recommended rule of @hey-proxie/clean-code-lint, those that need types included. No comment can turn a rule off.
 *
 * `eslint-suppressions.json` counts, for each file and rule, the reports that were there when the rules came in. One report more than its count
 * fails, and so does a count that is too high: after mending some, `pnpm run lint:prune` lowers the counts. Never raise one.
 */
import cleanCode from "@hey-proxie/clean-code-lint";
import type { Linter } from "eslint";
import tseslint from "typescript-eslint";

const config: Linter.Config[] = [
  { ignores: ["node_modules/**", "**/dist/**"] },
  { linterOptions: { noInlineConfig: true } },
  ...cleanCode.configs["recommended-type-checked"],
  ...cleanCode.configs.ai,
  ...cleanCode.configs.jsdoc,
  ...cleanCode.configs["package-json"],
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  {
    files: ["src/**/*.test.ts"],
    ignores: ["src/capture-window-windows.test.ts", "src/edge-crash-dump-windows.test.ts", "src/edge-thread-look-windows.test.ts", "src/powershell.test.ts"],
    rules: {
      "no-restricted-imports": ["error", { name: "node:test", message: "Import from @rstest/core, and skip with test.skipIf(Boolean(SKIP)): rstest does not read a `skip` option." }],
    },
  },
];

export default config;

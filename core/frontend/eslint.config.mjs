import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Personal notes and scripts, ignored by git (see .gitignore).
    ".work/**",
  ]),
  {
    rules: {
      // A leading underscore marks a binding that is deliberately unused —
      // route handler params the framework passes, or a signature kept stable
      // while its body is still a placeholder.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // Screens call Server Actions through the wrappers that turn nginx's 429
    // into a refusal; a direct import would throw in the browser instead.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/auth/client-actions.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/auth/actions",
              message: "Import Server Actions from @/lib/auth/client-actions.",
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;

import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

/**
 * Flat ESLint config (ESLint 9). `next lint` is deprecated/removed, so
 * `pnpm lint` runs `eslint .` directly.
 *
 * Policy: Next.js core-web-vitals + TypeScript rules are errors where they
 * catch real bugs. Stylistic / gradual-typing signals (`any`, unused vars)
 * are warnings so lint stays green (exit 0) while still surfacing them —
 * tighten them to errors once the warning count reaches zero.
 */
const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "coverage/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      "public/**",
      "drizzle/**",
      "src/server/db/migrations/**",
      "*.tsbuildinfo",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "no-unused-vars": "off",
      // Stylistic; warn so it doesn't block, same policy as above.
      "prefer-const": "warn",
      // Avatar/brand artwork is local SVG/PNG served as-is; next/image
      // optimisation is not always applicable. Warn, don't block.
      "@next/next/no-img-element": "warn",
      "react/no-unescaped-entities": "warn",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
];

export default eslintConfig;

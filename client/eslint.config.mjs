import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals"),
  {
    rules: {
      // Every <img> in the app shows a user's own image: an authenticated API
      // URL (token in the query, since <img> can't send a header), a blob URL
      // of a file being uploaded or tested, or a base64 preview. next/image
      // can't optimise blob or data URLs, and passing token URLs through its
      // server-side cache would store private images keyed by access token.
      "@next/next/no-img-element": "off",
    },
  },
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
    ],
  },
];

export default eslintConfig;

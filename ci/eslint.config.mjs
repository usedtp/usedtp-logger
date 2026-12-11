// Shared lint rules for usedtp modules. Catches real bugs only; Foundry globals are not declared, so no-undef is off.
import js from "@eslint/js";
export default [{
  files: ["**/*.mjs", "**/*.js"],
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
  rules: { ...js.configs.recommended.rules, "no-undef": "off", "no-unused-vars": "off", "no-empty": ["error", { allowEmptyCatch: true }] }
}];

// `styles/app.css` est un assemblage : les tests qui inspectent les règles
// lisent les parties dans l'ordre de cascade, comme le bundle Vite.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const STYLES = join(import.meta.dir, "..", "..", "web", "src", "styles", "app");

export const APP_CSS_PARTS = [
  "base",
  "layout",
  "components",
  "navigation",
  "controls",
  "screens",
  "revisions",
  "misc",
].map((name) => join(STYLES, `${name}.css`));

export function appCssSource(): string {
  return APP_CSS_PARTS.map((file) => readFileSync(file, "utf8")).join("\n");
}

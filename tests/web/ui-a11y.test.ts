import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nextRadioIndex } from "../../web/src/features/settings/SchemePicker";
import { Avatar } from "../../web/src/ui/components";

const ROOT = join(import.meta.dir, "..", "..");

describe("UI — contrastes et clavier (#1226)", () => {
  // Les initiales sont posées sur `--brand-pale` : `--brand-solid` y tombe à
  // 4,25:1 en Liquid Glass sombre, alors que `--brand-deep` est garanti ≥ 4,5.
  test("les initiales de l'avatar utilisent la variante profonde de la marque", () => {
    const html = renderToStaticMarkup(createElement(Avatar, { name: "Camille Dupont" }));
    expect(html).toContain("var(--brand-pale)");
    expect(html).toContain("var(--brand-deep)");
    expect(html).not.toContain("var(--brand-solid)");
  });

  test("un groupe radio répond aux flèches, à Home et à End", () => {
    expect(nextRadioIndex(0, "ArrowRight", 5)).toBe(1);
    expect(nextRadioIndex(4, "ArrowRight", 5)).toBe(0);
    expect(nextRadioIndex(0, "ArrowLeft", 5)).toBe(4);
    expect(nextRadioIndex(2, "ArrowDown", 5)).toBe(3);
    expect(nextRadioIndex(2, "ArrowUp", 5)).toBe(1);
    expect(nextRadioIndex(3, "Home", 5)).toBe(0);
    expect(nextRadioIndex(1, "End", 5)).toBe(4);
    expect(nextRadioIndex(1, "Enter", 5)).toBeNull();
  });

  test("le sélecteur de palette est un seul arrêt de tabulation", () => {
    const picker = readFileSync(join(ROOT, "web/src/features/settings/SchemePicker.tsx"), "utf8");
    expect(picker).toContain("tabIndex={active ? 0 : -1}");
    expect(picker).toContain("onKeyDown={onKeyDown}");
  });
});
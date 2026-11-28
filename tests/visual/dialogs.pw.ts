import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";
import { mockCall } from "../../web/src/bridge/mock";

/** Horloge des fixtures : les devoirs de démonstration vivent dans la semaine
 *  du 19 octobre 2026. */
const FIXED_TIME = new Date("2026-10-21T09:30:00.000+02:00");

/** Même pont factice que la suite a11y : les écrans appellent le natif. */
const BRIDGE_FACTICE = `
  window.VSN = {
    call(requestId, method, paramsJson) {
      let params = {};
      try { params = paramsJson ? JSON.parse(paramsJson) : {}; } catch (e) { params = {}; }
      window.__vsnMock(method, params).then(
        (value) => window.__vsnResolve?.(requestId, JSON.stringify(value ?? null)),
        (error) => window.__vsnReject?.(requestId, JSON.stringify({ code: "unknown", message: String(error) })),
      );
    },
  };
`;

const pontsInstalles = new WeakSet<Page>();

async function installerPont(page: Page): Promise<void> {
  if (pontsInstalles.has(page)) return;
  await page.exposeFunction("__vsnMock", (method: string, params: unknown) =>
    mockCall(method, params),
  );
  await page.addInitScript(BRIDGE_FACTICE);
  pontsInstalles.add(page);
}

async function ouvrir(page: Page, route: string): Promise<void> {
  await installerPont(page);
  // 2026-10-21 : la semaine des fixtures de devoirs.
  await page.clock.setFixedTime(FIXED_TIME);
  await page.goto(`/#${route}`, { waitUntil: "networkidle" });
  await expect(page.locator("main")).toHaveCount(1);
  await page.waitForFunction(() => !document.querySelector(".spinner")).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
}

interface Violation {
  id: string;
  nodes: Array<{ target: string[] }>;
}

async function scannerAxe(page: Page): Promise<Violation[]> {
  await page.evaluate(axe.source);
  const result = await page.evaluate(
    async (): Promise<{ violations: Violation[] }> =>
      (
        window as unknown as {
          axe: {
            run: (
              context: Document,
              options: { runOnly: { type: "tag"; values: string[] } },
            ) => Promise<{ violations: Violation[] }>;
          };
        }
      ).axe.run(document, {
        runOnly: {
          type: "tag",
          values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"],
        },
      }),
  );
  return result.violations;
}

/** Active l'assistant : sans consentement ni clé, le chat reste fermé. */
async function activerAssistant(): Promise<void> {
  await mockCall("llm.setConsent", { decision: "granted", ageAttested: true });
  await mockCall("llm.saveKey", { key: "sk-or-v1-test" });
}

/** Titre du dialogue du dessus : le dernier empilé. */
async function titreDialogue(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const panels = document.querySelectorAll('[role="dialog"],[role="alertdialog"]');
    const panel = panels[panels.length - 1];
    const id = panel?.getAttribute("aria-labelledby");
    return id ? (document.getElementById(id)?.textContent ?? null) : null;
  });
}

test("réglages : le dialogue destructif piège le focus et le rend à l'ouvreur", async ({ page }) => {
  await ouvrir(page, "/settings");
  const ouvrirSuppression = page.getByRole("button", { name: /Supprimer toutes mes données/ });
  await ouvrirSuppression.click();

  const dialogue = page.getByRole("alertdialog", { name: "Supprimer toutes mes données ?" });
  await expect(dialogue).toBeVisible();
  // L'action d'annulation reçoit le focus, jamais le bouton Fermer.
  await expect(page.getByRole("button", { name: "Annuler" })).toBeFocused();

  // Tab et Shift+Tab bouclent à l'intérieur du dialogue.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Tout supprimer" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Fermer" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Tout supprimer" })).toBeFocused();

  expect(await scannerAxe(page)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(dialogue).toHaveCount(0);
  await expect(ouvrirSuppression).toBeFocused();
});

test("aide devoirs : le focus boucle entre le premier et le dernier élément", async ({
  page,
}) => {
  await activerAssistant();
  await ouvrir(page, "/tasks");
  await page.getByRole("button", { name: /Ouvrir l'aide devoirs/ }).first().click();

  const dialogue = page.getByRole("dialog", { name: "Aide devoirs" });
  await expect(dialogue).toBeVisible();
  const composer = dialogue.locator("textarea");
  await expect(composer).toBeEnabled();
  const fermer = dialogue.getByRole("button", { name: "Fermer" });

  // Le panneau lui-même (tabIndex -1) est une borne : Shift+Tab doit entrer
  // dans le dialogue, pas filer vers l'application inerte derrière.
  await dialogue.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(composer).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(fermer).toBeFocused();

  // Tab depuis le panneau vise la première action, jamais l'extérieur.
  await dialogue.focus();
  await page.keyboard.press("Tab");
  await expect(fermer).toBeFocused();
});

test("aide devoirs : un brouillon non envoyé résiste à Échap et au clic sur le fond", async ({
  page,
}) => {
  await activerAssistant();
  await ouvrir(page, "/tasks");
  const aide = page.getByRole("button", { name: /Ouvrir l'aide devoirs/ }).first();
  await aide.click();
  const dialogue = page.getByRole("dialog", { name: "Aide devoirs" });
  const composer = dialogue.locator("textarea");
  await expect(composer).toBeEnabled();

  await composer.fill("brouillon non envoyé");
  await page.keyboard.press("Escape");
  await expect(dialogue).toBeVisible();
  await expect(composer).toHaveValue("brouillon non envoyé");
  await page.mouse.click(4, 4);
  await expect(dialogue).toBeVisible();
  await expect(composer).toHaveValue("brouillon non envoyé");

  // Fermer explicitement reste possible et rend le focus à l'ouvreur.
  await page.getByRole("button", { name: "Fermer" }).click();
  await expect(dialogue).toHaveCount(0);
  await expect(aide).toBeFocused();
});

test("Échap ne ferme que le dialogue du dessus", async ({ page }) => {
  await ouvrir(page, "/course-notes");
  await page.getByRole("button", { name: /Ajouter un cours/ }).first().click();
  const editeur = page.getByRole("dialog", { name: "Ajouter un cours" });
  await expect(editeur).toBeVisible();
  await expect(page.locator('.dialog input[data-autofocus]')).toBeFocused();

  // Le choix de photo peut s'ouvrir au-dessus de l'éditeur : deux dialogues
  // empilés, le dernier est le seul que Échap doit fermer.
  await page.evaluate(() => {
    const bouton = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Ajouter une photo de cours"]',
    );
    bouton?.click();
  });
  await expect(page.getByRole("dialog", { name: "Photo de cours" })).toBeVisible();
  expect(await titreDialogue(page)).toBe("Photo de cours");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Photo de cours" })).toHaveCount(0);
  await expect(editeur).toBeVisible();
});

test("réglages : l'erreur d'adresse est reliée au champ", async ({ page }) => {
  await ouvrir(page, "/settings");
  await page.getByRole("button", { name: /Avancé.*Serveur de manuels/ }).click();
  const champ = page.locator("#server-host");
  await champ.fill("pas une adresse");
  await page.getByRole("button", { name: /Enregistrer l'adresse/ }).click();

  const erreur = page.locator("#server-error");
  await expect(erreur).toHaveText("Espace ou caractère interdit dans l'adresse.");
  await expect(champ).toHaveAttribute("aria-invalid", "true");
  await expect(champ).toHaveAttribute("aria-describedby", /server-help.*server-error/);
  expect(await scannerAxe(page)).toEqual([]);
});

test("cahier : une confirmation sans marqueur reçoit le focus sur Annuler", async ({ page }) => {
  await ouvrir(page, "/course-notes");
  await page.getByRole("button", { name: /Chapitre 1 — suites/ }).click();
  await expect(page.getByRole("dialog", { name: "Modifier le cours" })).toBeVisible();
  await page.getByRole("button", { name: "Supprimer" }).click();

  const confirmation = page.getByRole("alertdialog", { name: "Supprimer ce cours ?" });
  await expect(confirmation).toBeVisible();
  // Aucun data-autofocus : le premier élément du contenu est Annuler, pas le
  // panneau ni le bouton Fermer de l'en-tête.
  await expect(page.getByRole("button", { name: "Annuler" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
});

test("cahier : les champs obligatoires et l'erreur sont annoncés", async ({ page }) => {
  await ouvrir(page, "/course-notes");
  // Le bouton global ouvre un cours sans matière présélectionnée.
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  const dialogue = page.getByRole("dialog", { name: "Ajouter un cours" });
  await expect(dialogue).toBeVisible();

  for (const champ of await dialogue.locator("input.field, textarea.field").all()) {
    await expect(champ).toHaveAttribute("required", "");
  }

  await page.getByRole("button", { name: "Enregistrer" }).click();
  const matiere = dialogue.locator("input.field").first();
  await expect(matiere).toHaveAttribute("aria-invalid", "true");
  await expect(matiere).toHaveAttribute("aria-describedby", /-error$/);
  await expect(dialogue.locator('[role="alert"]')).toHaveText("Choisis une matière.");
  expect(await scannerAxe(page)).toEqual([]);
});

test("tâches : la liste des devoirs terminés est commandée par un bouton clavier", async ({
  page,
}) => {
  await ouvrir(page, "/tasks");
  const bascule = page.getByRole("button", { name: /devoirs terminés/ });
  await expect(bascule).toBeVisible();
  const listeId = await bascule.getAttribute("aria-controls");
  expect(listeId).toBeTruthy();
  const liste = page.locator(`#${listeId}`);
  await expect(liste).toHaveCount(1);
  await expect(bascule).toHaveAttribute("aria-expanded", "false");
  await expect(liste).toBeHidden();

  await bascule.focus();
  await page.keyboard.press("Enter");
  await expect(bascule).toHaveAttribute("aria-expanded", "true");
  await expect(liste).toBeVisible();
  await page.keyboard.press("Space");
  await expect(bascule).toHaveAttribute("aria-expanded", "false");
  await expect(liste).toBeHidden();
});

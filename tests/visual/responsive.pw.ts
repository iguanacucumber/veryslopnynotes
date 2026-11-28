import { expect, test, type Page } from "@playwright/test";
import { mockCall } from "../../web/src/bridge/mock";
import { SMOKE_ROUTES } from "../../web/src/smoke-routes";

/** Mêmes conditions que `a11y.pw.ts` : horloge figée pour que les libellés de
 *  date ne changent pas la largeur du contenu d'une exécution à l'autre. */
const FIXED_TIME = new Date("2026-01-14T09:30:00.000+01:00");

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

const ponts = new WeakSet<Page>();

/** Silence des mutations : le chunk de route peut arriver APRÈS le premier
 *  enfant de `main` (qui appartient encore à la route précédente). */
async function quiescence(page: Page, timeoutMs = 2_000, quietMs = 120): Promise<void> {
  await page.evaluate(
    ({ timeoutMs, quietMs }) =>
      new Promise<void>((resolve) => {
        let veille = 0;
        let plafond = 0;
        const fini = () => {
          window.clearTimeout(veille);
          window.clearTimeout(plafond);
          observateur.disconnect();
          resolve();
        };
        const observateur = new MutationObserver(() => {
          window.clearTimeout(veille);
          veille = window.setTimeout(fini, quietMs);
        });
        observateur.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        veille = window.setTimeout(fini, quietMs);
        plafond = window.setTimeout(fini, timeoutMs);
      }),
    { timeoutMs, quietMs },
  );
}

async function preparer(page: Page, route: string): Promise<void> {
  if (!ponts.has(page)) {
    await page.exposeFunction("__vsnMock", (method: string, params: unknown) =>
      mockCall(method, params),
    );
    await page.addInitScript(BRIDGE_FACTICE);
    await page.clock.setFixedTime(FIXED_TIME);
    ponts.add(page);
  }
  await page.goto(`/#${route}`, { waitUntil: "networkidle" });
  // Le chunk de route arrive après le premier rendu : attendre un vrai enfant
  // de `main` puis le silence du DOM, pas une durée fixe.
  await page
    .waitForFunction(
      () => {
        const main = document.querySelector("main");
        return !!main && [...main.children].some((child) => !child.classList.contains("partial-notice"));
      },
      null,
      { timeout: 8_000 },
    )
    .catch(() => undefined);
  await page
    .waitForFunction(
      () => {
        const main = document.querySelector("main");
        if (!main || !(main.innerText ?? "").trim()) return false;
        // Une route paresseuse affiche « Chargement… » puis son contenu : le
        // spinner peut ne pas encore exister au premier passage.
        if ((main.innerText ?? "").includes("Chargement")) return false;
        return !document.querySelector(".spinner");
      },
      null,
      { timeout: 8_000 },
    )
    .catch(() => undefined);
  await quiescence(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.evaluate(() => document.fonts.ready);
}

interface Mesure {
  route: string;
  scrollWidth: number;
  clientWidth: number;
  offenders: string[];
}

async function mesurer(page: Page, route: string): Promise<Mesure> {
  return page.evaluate((nomRoute: string) => {
    const doc = document.documentElement;
    const largeur = doc.clientWidth;
    const nom = (el: Element): string => {
      const classe =
        typeof el.className === "string"
          ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".")
          : "";
      return `${el.tagName.toLowerCase()}${classe ? "." + classe : ""}`;
    };
    // Les rails horizontalement défilables et les blocs de licence ont leur
    // propre scroll : leur contenu peut dépasser sans élargir la page.
    const offenders = [...document.querySelectorAll<HTMLElement>("main *")]
      .filter((el) => {
        if (el.closest(".h-scroll, .revision-markdown__table-wrap, .math-display, .legal-license__text")) {
          return false;
        }
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && (rect.right > largeur + 1 || rect.left < -1);
      })
      .slice(0, 8)
      .map(nom);
    return {
      route: nomRoute,
      scrollWidth: doc.scrollWidth,
      clientWidth: largeur,
      offenders,
    };
  }, route);
}

function verifier(mesures: Mesure[]): void {
  const debordements = mesures.filter((m) => m.scrollWidth > m.clientWidth + 1);
  expect(
    debordements,
    debordements
      .map(
        (m) =>
          `${m.route} : scrollWidth ${m.scrollWidth} > clientWidth ${m.clientWidth}` +
          (m.offenders.length ? ` (hors écran : ${m.offenders.join(", ")})` : ""),
      )
      .join("\n"),
  ).toEqual([]);
}

/** La barre d'onglets est fixe : au bas de la page, le dernier contenu visible
 *  doit rester au-dessus d'elle, sinon elle le masque définitivement. */
async function verifierDock(page: Page, route: string): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const mesure = await page.evaluate(() => {
    const dock = document.querySelector<HTMLElement>(".tabbar");
    if (!dock) return null;
    const hautDock = dock.getBoundingClientRect().top;
    const visible = (el: Element): boolean => {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      if (style.position === "fixed" || style.position === "absolute") return false;
      // Le contenu d'un <details> fermé a une boîte mais n'est pas peint.
      const details = el.closest("details");
      if (details && !details.open && !el.closest("summary")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const elements = [...document.querySelectorAll<HTMLElement>("main *")].filter(visible);
    const bas = Math.max(0, ...elements.map((el) => el.getBoundingClientRect().bottom));
    return { bas, hautDock, scrollY: window.scrollY };
  });
  if (mesure === null) return;
  expect(
    mesure.bas,
    `${route} : contenu à ${Math.round(mesure.bas)} px sous un dock à ${Math.round(mesure.hautDock)} px`,
  ).toBeLessThanOrEqual(mesure.hautDock + 1);
}

const PETITS_ECRANS: ReadonlyArray<readonly [string, number, number]> = [
  ["320x568", 320, 568],
  ["360x640", 360, 640],
  ["paysage 844x390", 844, 390],
];

for (const [nom, width, height] of PETITS_ECRANS) {
  test(`${nom} — aucune route ne déborde horizontalement`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const mesures: Mesure[] = [];
    for (const [, route] of SMOKE_ROUTES) {
      await preparer(page, route);
      mesures.push(await mesurer(page, route));
    }
    verifier(mesures);
  });
}

test("paysage 844x390 — le dock ne masque pas la fin des pages", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  for (const [, route] of SMOKE_ROUTES) {
    await preparer(page, route);
    await verifierDock(page, route);
  }
});

test.describe("zoom texte 200 %", () => {
  // `text-size-adjust` ne s'applique qu'au contexte mobile : c'est le même
  // chemin que le `textZoom` de la WebView Android.
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  const ROUTES = ["/", "/calendar", "/grades", "/alerts", "/about", "/licenses", "/prof"] as const;

  test("aucune route ne déborde et l'heure du calendrier reste visible", async ({ page }) => {
    const mesures: Mesure[] = [];
    for (const route of ROUTES) {
      await preparer(page, route);
      await page.evaluate(() => {
        document.documentElement.dataset["textZoom"] = "large";
        let style = document.getElementById("vsn-test-zoom") as HTMLStyleElement | null;
        if (!style) {
          style = document.createElement("style");
          style.id = "vsn-test-zoom";
          document.head.append(style);
        }
        style.textContent = "html { -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
      });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      mesures.push(await mesurer(page, route));

      if (route === "/calendar") {
        const heures = await page.locator(".tt-time strong").evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().left),
        );
        expect(heures.length, "aucune heure de cours mesurée").toBeGreaterThan(0);
        expect(Math.min(...heures), "heure de cours hors écran à gauche").toBeGreaterThanOrEqual(0);
      }
    }
    verifier(mesures);
  });
});

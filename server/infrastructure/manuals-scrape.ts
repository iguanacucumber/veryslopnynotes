// Scrape manuels via Playwright : page -> ManualDoc.
// Aucun credential : startUrl vient de l'appelant, jamais d'env ni du dépôt.
// Playwright en import dynamique : e2e skippé sans navigateur.
// Contenu brut = Untrusted avant l'IA.
//
// Garde SSRF (I8) : hôte normalisé WHATWG, résolu avant la navigation, chaîne
// de redirections suivie à la main (autant que Chromium), URL finale
// re-vérifiée, TOUTES les pages du contexte routées (popups comprises et
// fermées), schéma non http(s) coupé, sous-ressources privées coupées,
// WebSocket gardés et service workers bloqués. Les hôtes du document et de la
// chaîne de redirections sont ÉPINGLÉS dans Chromium (adresse validée) ; les
// sous-ressources gardent la fenêtre TOCTOU, fermée au niveau réseau par la
// politique d'égression.
// Jar de session : celui du SERVEUR uniquement (I24) ; un corps qui demande
// `authFile` est refusé. Répertoire 0700, jar 0600, une seule sauvegarde.
// Le scraper ne s'authentifie pas : `username`/`password` sont refusés, et une
// page de connexion (HTTP 200) n'est jamais ingérée.
// HTML sérialisé de façon BORNÉE dans le navigateur, borné en caractères avant
// extraction et refusé sur un `content-length` trop grand, avec délai : jamais
// `outerHTML` ni `page.content()` en entier.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { saveJar } from "./jar-store";
import { ScrapeManualsError, isTimeoutError } from "./manuals-error";
import {
  CONTENT_TIMEOUT_MS,
  MAX_HTML_BYTES,
  MAX_HTML_CHARS,
  contentLengthOf,
  contentTypeOf,
  extractHtml,
  isTextContentType,
  readBoundedTitle,
  readHtml,
} from "./manuals-html";
import { truncateManualText } from "./manuals";
import type { ManualDoc } from "./manuals";
import { checkPublicHost, fetchPinned, resolvePublicHost, systemResolver } from "./ssrf";
import type { HostResolver } from "./ssrf";

export { ScrapeManualsError } from "./manuals-error";
export type { ScrapeRefusal } from "./manuals-error";
export {
  BOUNDED_HTML,
  CONTENT_TIMEOUT_MS,
  MAX_HTML_BYTES,
  MAX_HTML_CHARS,
  extractHtml,
  isLoginPage,
} from "./manuals-html";
export type { ExtractedHtml } from "./manuals-html";

/**
 * Playwright désactive le sandbox de Chromium par défaut. Le scraper visite
 * des pages publiques non fiables : le renderer doit rester sandboxé. Sans
 * user namespaces (hôte ou profil seccomp), le lancement échoue — aucun repli
 * silencieux vers un navigateur non sandboxé.
 */
export const CHROMIUM_LAUNCH_OPTIONS = {
  headless: true,
  chromiumSandbox: true,
} as const;

interface ManualsConfig {
  readonly platform: string;
}

export interface ScrapeOptions {
  /** URL de départ fournie par l'humain (jamais committée). */
  readonly startUrl: string;
  /**
   * Jar de session du SERVEUR (chemin choisi par l'exploitant). Jamais celui
   * d'un appelant, qui pourrait sinon naviguer avec la session d'un autre
   * tenant. Absent = jar serveur par défaut.
   */
  readonly defaultAuthFile?: string;
  readonly timeoutMs?: number;
  readonly logger?: (message: string) => void;
  /**
   * Résolution DNS de l'hôte (injectable : les tests ne touchent pas le
   * réseau). Défaut = résolveur du système.
   */
  readonly resolveHost?: HostResolver;
  /**
   * Annulation (délai HTTP dépassé, client parti) : le navigateur doit
   * RÉELLEMENT mourir, sinon le Chromium continue en arrière-plan (~300 Mo)
   * alors que la requête a déjà rendu son verdict.
   */
  readonly signal?: AbortSignal;
  /**
   * Délai de LECTURE du HTML (défaut 10 s) : `page.content()` n'a pas de
   * délai à lui — une page qui ne finit pas de streamer bloquerait le scrape
   * et garderait le Chromium vivant au-delà du délai HTTP.
   */
  readonly contentTimeoutMs?: number;
  /**
   * Page imprimée demandée (ouvrage = sommaire). Le serveur résout la page
   * dans le sommaire avant la navigation ; absente = page de départ.
   */
  readonly page?: number;
  /**
   * Monter le jar de session du serveur ? Défaut = oui (manuel). La page web
   * passe `false` : aucune authentification, aucun cookie.
   */
  readonly useSession?: boolean;
  /**
   * Refuser un contenu non textuel (page web) ? Défaut = non (manuel). Le
   * `content-type` est lu sur la réponse de navigation ; absent = inconnu,
   * donc on laisse la lecture bornée trancher.
   */
  readonly textOnly?: boolean;
}

/** Page lue par le moteur commun : titre + texte déjà borné. */
interface ScrapedPage {
  readonly title: string;
  readonly text: string;
}

/** Répertoire des jars, côté serveur (gitignoré). */
const AUTH_DIR = "playwright/.auth";
export const DEFAULT_AUTH_FILE = join(AUTH_DIR, "manuals.json");
const DEFAULT_TIMEOUT_MS = 30_000;
/** Extrait rendu à l'app : inutile de normaliser au-delà (contrat et prompt). */
const MAX_EXCERPT_CHARS = 4_000;

/**
 * Motif d'une annulation DÉJÀ survenue : un délai typé garde son motif
 * (`timeout` => 504), un client parti reste un refus générique (502). Sans
 * cette distinction, un délai était requalifié en « scrape impossible ».
 */
function callerAbortError(caller: AbortSignal | undefined): ScrapeManualsError | null {
  if (!caller?.aborted) return null;
  const reason: unknown = caller.reason;
  return reason instanceof ScrapeManualsError ? reason : new ScrapeManualsError("scrape annule");
}

/**
 * Hôte d'une URL http(s) (null si l'URL est illisible). Utilisé par le route
 * handler, qui voit des URL de requêtes (sous-ressources comprises).
 */
function hostOf(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname;
  } catch {
    return null;
  }
}

/** Seul http(s) sort : `file:`, `ftp:`, `data:` et `blob:` sont coupés. */
function isHttpUrl(raw: string): boolean {
  try {
    const protocol = new URL(raw).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * URL http(s) PUBLIQUE + adresses DÉJÀ résolues : la requête suivante se
 * connecte à l'une d'elles sans re-résoudre le nom (rebinding fermé). Un nom
 * qui résout vers une IP privée/interne est refusé (`private_host`), un nom
 * introuvable aussi (`unresolved_host`). Le message ne contient ni l'URL ni
 * l'adresse obtenue : les logs ne doivent rien laisser filtrer (cf. I8).
 */
interface PublicUrlTarget {
  readonly url: URL;
  readonly addresses: readonly string[];
}

async function publicUrlTarget(
  raw: string,
  label: string,
  resolve: HostResolver,
  rejectCredentials: boolean,
  signal?: AbortSignal,
): Promise<PublicUrlTarget> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ScrapeManualsError(`${label} http(s) requise (jamais journalisee)`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new ScrapeManualsError(`${label} http(s) requise (jamais journalisee)`);
  }
  // Une page web n'a aucune raison de porter des identifiants : le scraper ne
  // s'authentifie pas. Le userinfo ne doit pas servir de leurre (même refus
  // que `ManualUrl.kt`).
  if (rejectCredentials && (u.username !== "" || u.password !== "")) {
    throw new ScrapeManualsError(`${label} avec identifiants refusee (jamais journalisee)`);
  }
  const resolution = await resolvePublicHost(u.hostname, resolve, signal);
  if (resolution.verdict === "private") {
    throw new ScrapeManualsError(`${label} : hote prive refuse`, "private_host");
  }
  if (resolution.verdict === "unresolved") {
    throw new ScrapeManualsError(`${label} : hote introuvable (resolution DNS)`, "unresolved_host");
  }
  return { url: u, addresses: resolution.addresses };
}

async function assertPublicUrl(
  raw: string,
  label: string,
  resolve: HostResolver,
  rejectCredentials = false,
  signal?: AbortSignal,
): Promise<void> {
  await publicUrlTarget(raw, label, resolve, rejectCredentials, signal);
}

/** Budget de la vérification de redirection, et nombre de sauts suivis. */
const REDIRECT_CHECK_TIMEOUT_MS = 5_000;
/**
 * Nombre de sauts que la garde suit À LA MAIN.
 *
 * DOIT couvrir le plafond de Chromium (20 redirections) : le navigateur suit
 * les redirections SANS repasser par le route handler, donc un saut de plus
 * que la garde = une cible PRIVÉE atteinte à l'aveugle.
 */
const MAX_REDIRECT_HOPS = 20;

/**
 * Arguments Chromium du proxy d'égression imposé par l'exploitant.
 *
 * `SCRAPER_EGRESS_PROXY` n'est PAS un paramètre d'appelant : il vient de
 * l'environnement du service. Un proxy absent laisse la garde réseau faire foi ;
 * un proxy illisible REFUSE le scrape plutôt que de partir en direct. `<-loopback>` retire le contournement implicite de la
 * boucle locale : même `127.0.0.1` passe par le proxy contrôlé.
 */
function chromiumEgressArgs(proxy: string | undefined): readonly string[] {
  const value = proxy?.trim();
  if (!value) return [];
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new ScrapeManualsError("proxy d'egression illisible", "generic");
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new ScrapeManualsError("proxy d'egression http(s) requis", "generic");
  }
  return [`--proxy-server=${value}`, "--proxy-bypass-list=<-loopback>"];
}

/**
 * Règles `--host-resolver-rules` épinglant chaque hôte vérifié à une adresse
 * DÉJÀ validée.
 *
 * Chromium résout de son côté au moment de la connexion : sans épinglage, un
 * enregistrement DNS qui change entre la garde et la navigation ferait partir
 * la requête vers une IP interne (rebinding). Une seule adresse est retenue
 * (la première publique) ; une résolution qui échoue ou devient privée REFUSE
 * le scrape (fail-closed). Les littéraux publics n'ont rien à épingler.
 *
 * Les sous-ressources restent hors de ces règles (hôte inconnu au lancement) :
 * la politique d'égression assure la fermeture réseau.
 */
async function chromiumResolverRules(
  hosts: readonly string[],
  resolve: HostResolver = systemResolver,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const rules: string[] = [];
  for (const host of new Set(hosts)) {
    const resolution = await resolvePublicHost(host, resolve, signal);
    if (resolution.verdict === "private") {
      throw new ScrapeManualsError("epinglage : hote prive refuse", "private_host");
    }
    if (resolution.verdict === "unresolved") {
      throw new ScrapeManualsError("epinglage : hote introuvable (resolution DNS)", "unresolved_host");
    }
    const address = resolution.addresses[0];
    if (!address) continue; // littéral public : connexion directe
    rules.push(`MAP ${host} ${address.includes(":") ? `[${address}]` : address}`);
  }
  return rules;
}

/**
 * Vérifie la chaîne de redirections AVANT de lancer le navigateur.
 *
 * Chromium suit les redirections SANS repasser par le route handler de
 * Playwright (mesuré sur Playwright 1.64) : sans cette vérification, une URL
 * publique en 302 vers http://169.254.169.254/… atteint le service interne.
 * On suit donc la chaîne à la main et on refuse dès qu'un maillon est privé ;
 * chaque maillon est aussi RÉSOLU (nom -> adresses) avant le `fetch`.
 *
 * Rend les hôtes rencontrés (dédoublonnés) : ils sont épinglés dans Chromium
 * avant le lancement, sinon le navigateur re-résoudrait ces noms.
 *
 * Au-delà de MAX_REDIRECT_HOPS, REFUS (fail-closed) : un délai de vérification
 * est un refus, jamais une navigation à l'aveugle.
 *
 * ponytail: lecture seule, sans cookie ni JS : le navigateur peut voir une
 * chaîne différente — d'où la re-vérification de l'URL finale après
 * navigation (le filet qui protège le contenu).
 */
export async function assertPublicRedirectChain(
  startUrl: string,
  timeoutMs = REDIRECT_CHECK_TIMEOUT_MS,
  resolve: HostResolver = systemResolver,
  rejectCredentials = false,
  caller?: AbortSignal,
): Promise<readonly string[]> {
  // Le signal de l'appelant est combiné au délai : un client parti ne laisse
  // pas la sonde de redirection continuer à faire des requêtes.
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const hosts = new Set<string>();
  const remember = (raw: string): void => {
    try {
      hosts.add(new URL(raw).hostname);
    } catch {
      /* URL illisible : assertPublicUrl refusera */
    }
  };
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    remember(current);
    let validated: PublicUrlTarget;
    try {
      validated = await publicUrlTarget(current, "redirection", resolve, rejectCredentials, signal);
    } catch (err) {
      if (signal.aborted) {
        // Un délai typé garde 504 ; un client parti reste 502.
        const aborted = callerAbortError(caller);
        if (aborted) throw aborted;
        throw new ScrapeManualsError("verification des redirections interrompue", "timeout");
      }
      throw err;
    }
    let res: Response;
    try {
      // Connexion à l'adresse DÉJÀ validée : pas de seconde résolution DNS
      // entre la garde et la requête (rebinding).
      res = await fetchPinned(validated.url, validated.addresses, { signal });
    } catch {
      // Délai de la garde : la chaîne est INCONNUE, donc on ne navigue pas à
      // l'aveugle (fail-closed).
      if (signal.aborted) {
        const aborted = callerAbortError(caller);
        if (aborted) throw aborted;
        throw new ScrapeManualsError("verification des redirections interrompue", "timeout");
      }
      // Réseau/DNS indisponible : la chaîne n'est pas vérifiable. Laisser le
      // navigateur partir serait atteindre une cible non contrôlée (fail-closed).
      throw new ScrapeManualsError("redirections non verifiables (reseau indisponible)", "network");
    }
    if (res.status < 300 || res.status >= 400) {
      // Aucun corps n'est lu pour la garde : la connexion est libérée.
      if (res.body) await res.body.cancel().catch(() => {});
      return [...hosts]; // pas de redirection
    }
    const location = res.headers.get("location");
    if (res.body) await res.body.cancel().catch(() => {});
    if (!location) return [...hosts];
    let target: string;
    try {
      target = new URL(location, current).toString();
    } catch {
      return [...hosts];
    }
    if (hop === MAX_REDIRECT_HOPS) {
      // Le navigateur dépasserait son propre plafond : la cible suivante n'est
      // pas vérifiée. On REFUSE (fail-closed) au lieu de laisser partir une
      // cible non contrôlée. Motif PROPRE : une chaîne trop longue n'est pas
      // un hôte privé (403 trompeur pour l'appelant).
      throw new ScrapeManualsError("trop de redirections (chaine non verifiee)", "too_many_redirects");
    }
    current = target;
  }
  return [...hosts];
}

/** Réglages du moteur commun : libellé + session + refus de contenu non textuel. */
interface ScrapePageConfig {
  /** Nom symbolique (jamais une URL) : plateforme ou « web ». */
  readonly label: string;
  /** Monter le jar du SERVEUR ? Manuel = oui ; page web = non. */
  readonly useSession: boolean;
  /** Refuser un `content-type` non textuel ? Page web = oui. */
  readonly textOnly: boolean;
  /**
   * Refuser les identifiants userinfo dans l'URL ? Page web = oui. Accepté via
   * `credentials: "none"` (appel web) ou le drapeau explicite (appel manuel).
   */
  readonly rejectCredentials?: boolean;
  /** `"none"` = aucune authentification : identifiants userinfo REFUSÉS. */
  readonly credentials?: "none";
}

/** Un jar ABSENT (premier run) n'est pas un jar illisible (session à garder). */
function isMissingFileError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ENOENT") return true;
  return err instanceof Error && /ENOENT/.test(err.message);
}

/**
 * Moteur commun page -> titre + texte borné.
 *
 * Le manuel et la page web partagent TOUT le chemin risqué : garde SSRF
 * littérale + résolution DNS + chaîne de redirections, statut HTTP, taille
 * mesurée avant lecture, HTML borné dans le navigateur, page de login. Seuls
 * changent le libellé, le jar de session et le refus du contenu non textuel.
 * Lève `ScrapeManualsError` (motif typé) ; ne logue jamais l'URL.
 */
export async function scrapePage(
  config: ScrapePageConfig,
  opts: ScrapeOptions,
): Promise<ScrapedPage | null> {
  // Annulation AVANT toute résolution DNS : un client parti ne doit pas
  // déclencher de requête réseau.
  if (opts.signal?.aborted) {
    throw callerAbortError(opts.signal) ?? new ScrapeManualsError("scrape annulé");
  }
  const resolve = opts.resolveHost ?? systemResolver;
  const rejectCredentials = config.rejectCredentials ?? config.credentials === "none";
  // Le nom de l'hôte est RÉSOLU : un nom public qui pointe vers une IP
  // interne est refusé ici, AVANT la navigation.
  await assertPublicUrl(opts.startUrl, "startUrl", resolve, rejectCredentials, opts.signal);
  // La chaîne de redirections est vérifiée AVANT le navigateur : Chromium
  // suit un 302 sans repasser par le route handler, la cible interne serait
  // donc atteinte (requête à l'aveugle) si on attendait la navigation.
  const chainHosts = await assertPublicRedirectChain(
    opts.startUrl,
    Math.min(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, REDIRECT_CHECK_TIMEOUT_MS),
    resolve,
    rejectCredentials,
    opts.signal,
  );
  // Chaque hôte validé est ÉPINGLÉ à son adresse dans Chromium : le navigateur
  // ne peut plus rebinder le document ni un saut de redirection.
  const resolverRules = await chromiumResolverRules(chainHosts, resolve, opts.signal);
  const chromiumArgs = [
    ...(resolverRules.length > 0
      ? [`--host-resolver-rules=${resolverRules.join(",")}`]
      : []),
    ...chromiumEgressArgs(process.env.SCRAPER_EGRESS_PROXY),
  ];
  // Le jar est celui du SERVEUR, et lui seul : le navigateur ne monte jamais
  // la session d'un autre tenant. La page web n'en monte AUCUN.
  const jar = config.useSession ? opts.defaultAuthFile ?? DEFAULT_AUTH_FILE : null;
  const log = opts.logger ?? (() => {});
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = opts.signal;
  if (signal?.aborted) throw callerAbortError(signal) ?? new ScrapeManualsError("scrape annulé");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pw: any;
  try {
    pw = (await import("play" + "wright")) as any;
  } catch {
    throw new ScrapeManualsError("Playwright non installé — e2e manuals skippé (aucune dép ajoutée v1)");
  }
  const browser = await pw.chromium.launch({
    ...CHROMIUM_LAUNCH_OPTIONS,
    // Les règles viennent de la garde et de l'exploitant : jamais d'un appelant.
    ...(chromiumArgs.length > 0 ? { args: chromiumArgs } : {}),
    timeout: timeoutMs,
  });
  // Annulation RÉELLE : le navigateur est un processus externe, pas une
  // promesse — sans cette fermeture, un délai dépassé laisse tourner un
  // Chromium orphelin (épuisement mémoire).
  const abortBrowser = () => {
    try {
      void browser.close().catch(() => {});
    } catch {
      /* noop */
    }
  };
  if (signal?.aborted) {
    await browser.close().catch(() => {});
    throw new ScrapeManualsError("scrape annulé");
  }
  signal?.addEventListener("abort", abortBrowser, { once: true });
  let context: any = null;
  try {
    // `serviceWorkers: "block"` : `page.route` ne voit PAS les requêtes émises
    // par un service worker. Sans ce refus d'enregistrement, une page pouvait
    // fetcher un hôte interne et recopier la réponse dans son DOM.
    // `acceptDownloads: false` : une page ne dépose jamais de fichier sur le
    // disque du serveur (le téléchargement est annulé par le navigateur).
    const contextOptions = { serviceWorkers: "block" as const, acceptDownloads: false };
    if (jar) {
      try {
        context = await browser.newContext({ ...contextOptions, storageState: jar });
      } catch (err) {
        // Premier run SEULEMENT quand le jar n'existe pas. Un jar présent mais
        // illisible/corrompu ne doit pas être remplacé par une session vide :
        // le prochain scrape public écraserait la session du serveur.
        if (!existsSync(jar) || isMissingFileError(err)) {
          log("jar de session absent -> premier run (contexte sans session)");
          context = await browser.newContext(contextOptions);
        } else {
          log("jar de session illisible -> scrape refuse (session preservee)");
          throw new ScrapeManualsError("jar de session illisible (session preservee)");
        }
      }
    } else {
      context = await browser.newContext(contextOptions);
    }
    context = context ?? null;
    // Playwright route les WebSocket via `routeWebSocket`, jamais via
    // `page.route` : sans cette garde, une page ouvrait `ws://192.168.x.x` et
    // recopiait la réponse dans son DOM. Aucune socket n'est ouverte avant le
    // verdict ; `close()` coupe les deux côtés.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await context.routeWebSocket("**/*", async (socket: any) => {
      const raw = typeof socket?.url === "function" ? socket.url() : "";
      let host: string | null = null;
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "ws:" || parsed.protocol === "wss:") host = parsed.hostname;
      } catch {
        host = null;
      }
      const verdict = host === null ? "private" : await checkPublicHost(host, resolve, signal);
      if (verdict === "public") {
        // `connectToServer()` n'est appelé qu'APRÈS la garde : le DNS est
        // résolu avant que la socket réelle parte.
        socket.connectToServer();
        return;
      }
      await socket.close().catch(() => {});
    });
    let blockedTarget = false;
    // `context.route` couvre TOUTES les pages du contexte, y compris celles
    // qu'un `window.open` crée : `page.route` seul laissait une popup naviguer
    // hors garde. Enregistré avant la première page, donc aucun trou.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await context.route("**/*", async (route: any) => {
      // API Playwright : `route.request()` est une MÉTHODE.
      const request = typeof route?.request === "function" ? route.request() : null;
      const target = typeof request?.url === "function" ? request.url() : "";
      const kind = typeof request?.resourceType === "function" ? request.resourceType() : "document";
      if (!isHttpUrl(target)) {
        // `file:`, `ftp:`, `data:` et `blob:` ne sortent pas : seul http(s) a
        // une raison d'être servi à une page non fiable (`ws` a son routeur).
        await route.abort().catch(() => {});
        return;
      }
      const host = hostOf(target);
      // Nom illisible ou privé (littéral OU nom qui résout vers une IP
      // privée) : la requête est coupée.
      const verdict = host === null ? "private" : await checkPublicHost(host, resolve, signal);
      if (verdict !== "public") {
        // Navigation (document) bloquée = scrape refusé ; sous-ressource
        // bloquée = simple accusé de réception (une image d'un réseau privé
        // ne doit pas faire échouer le scrape). Un nom INTROUVABLE n'est pas
        // un hôte privé : la navigation échoue, sans motif SSRF.
        if (kind === "document" && verdict === "private") blockedTarget = true;
        await route.abort().catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    const page = await context.newPage();
    // Une popup est FERMÉE dès sa création : même routée, une page ouverte par
    // le contenu hostile n'a aucun rôle dans un scrape d'une seule page.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    context.on("page", (other: any) => {
      if (other === page) return;
      try {
        void other.close().catch(() => {});
      } catch {
        /* noop */
      }
    });
    log(`scrape ${config.label} -> 1 page`);
    // Statut HTTP vérifié AVANT toute extraction : une page d'erreur (404/500)
    // ou un mur de connexion ne doit jamais devenir une source (le corpus
    // citerait sinon « Page introuvable » comme source de corrigé).
    interface NavigationResponse {
      readonly status?: () => number;
      readonly ok?: () => boolean;
    }
    let response: NavigationResponse | null = null;
    try {
      response = (await page.goto(opts.startUrl, { timeout: timeoutMs })) as NavigationResponse | null;
    } catch (err) {
      // Le route handler a bloqué le document : refus SSRF, jamais un motif
      // réseau (même si Playwright remonte ERR_BLOCKED_BY_CLIENT).
      if (blockedTarget) {
        throw new ScrapeManualsError("cible privee/interne refusee (redirection)", "private_host");
      }
      // Motif PROPRE au transport : le portail n'a pas répondu (connexion
      // refusée, TLS), ce n'est ni une page absente ni un 5xx du site.
      const aborted = callerAbortError(opts.signal);
      if (aborted) throw aborted;
      // Délai Playwright (budget déjà consommé par le corps/DNS) = 504.
      if (isTimeoutError(err)) {
        throw new ScrapeManualsError("navigation trop longue (delai depasse)", "timeout");
      }
      throw new ScrapeManualsError(`navigation impossible sur ${config.label}`, "network");
    }
    if (blockedTarget) {
      throw new ScrapeManualsError("cible privee/interne refusee (redirection)", "private_host");
    }
    const status = typeof response?.status === "function" ? response.status() : 0;
    if (status === 404 || status === 410) {
      throw new ScrapeManualsError(`page introuvable (HTTP ${status}) sur ${config.label}`, "page_not_found");
    }
    const ok = typeof response?.ok === "function" ? response.ok() : status < 400;
    if (!response || !ok || status >= 400) {
      throw new ScrapeManualsError(
        `réponse HTTP ${status || "inconnue"} sur ${config.label} — page non ingérée`,
        "upstream_error",
      );
    }
    // URL FINALE (redirections suivies) : re-vérifiée AVANT toute extraction.
    // Sans cette re-vérification, une redirection vers une cible interne
    // ferait entrer le corps du service interne dans l'extrait.
    await assertPublicUrl(
      typeof page.url === "function" ? page.url() : opts.startUrl,
      "cible finale",
      resolve,
      rejectCredentials,
      opts.signal,
    );
    // Une page web NON TEXTUELLE (PDF, image, binaire) est refusée avant
    // extraction. Le `content-type` absent reste inconnu : la lecture bornée
    // tranche (une réponse en morceaux n'a pas toujours l'en-tête).
    const contentType = contentTypeOf(response);
    if (config.textOnly && !isTextContentType(contentType)) {
      throw new ScrapeManualsError("contenu non textuel refuse", "not_text");
    }
    // Un titre vide ou blanc retombe sur le libellé : le contrat exige un titre
    // non vide, et un `<title>` blanc ferait rejeter un scrape réussi.
    const title = truncateManualText(
      (await readBoundedTitle(page, config.label)).trim() || config.label,
      200,
    );
    // La TAILLE annoncée (`content-length`) est un pré-contrôle : au-delà du
    // plafond, la page est refusée sans être lue. L'en-tête peut manquer
    // (chunked) ou décrire le corps COMPRESSÉ : la vraie borne est la
    // sérialisation bornée dans le navigateur, ci-dessous.
    const contentLength = contentLengthOf(response);
    if (contentLength > MAX_HTML_BYTES) {
      // Même motif pour le manuel et la page web : une page trop grande est
      // un refus 413 `too_large`, pas un 502 « scrape impossible ».
      throw new ScrapeManualsError(
        `page trop volumineuse (${contentLength} octets, maximum ${MAX_HTML_BYTES}) — scrape refuse`,
        "too_large",
      );
    }
    // HTML borné PENDANT la sérialisation (plafond de caractères) et lecture à
    // DÉLAI : le navigateur n'écrit jamais la page entière, seule la chaîne
    // bornée (+1 témoin) traverse le pont.
    const html = await readHtml(page, opts.contentTimeoutMs ?? CONTENT_TIMEOUT_MS, log);
    const extracted = await extractHtml(html, { maxTextChars: MAX_EXCERPT_CHARS });
    // Une PAGE DE CONNEXION (HTTP 200) n'est JAMAIS une source : le refus
    // arrive AVANT l'extraction ET avant l'écriture du jar, pour ne pas
    // écraser la session du serveur avec un mur de connexion.
    if (extracted.login) {
      throw new ScrapeManualsError(
        "page de connexion detectee (session du scraper a renouveler)",
        "login_required",
      );
    }
    const text = truncateManualText(extracted.text, MAX_EXCERPT_CHARS);
    if (jar) {
      await saveJar(context, jar, log).catch(() => {
        log(`scrape ${config.label} -> jar non persiste`);
      });
    }
    await context.close().catch(() => {
      log(`scrape ${config.label} -> contexte non ferme`);
    });
    context = null;
    if (!text) return null;
    return { title, text };
  } finally {
    signal?.removeEventListener("abort", abortBrowser);
    if (context !== null) {
      await context.close().catch(() => {});
    }
    await browser.close().catch(() => {});
  }
}

/**
 * Page du sommaire qui contient `requested`, à partir de l'état initial déjà
 * extrait. Le slug vient d'un contenu EXTERNE : seuls `page/<chiffres>` sont
 * acceptés, et l'URL est reconstruite sur l'origine déjà validée. Un slug
 * absolu ou privé ne peut donc pas détourner la navigation (I8).
 */
interface SummaryLookup {
  /** URL de la page demandée, ou `null` si le sommaire ne la couvre pas. */
  readonly url: string | null;
  /**
   * Le sommaire porte au moins une entrée `Page` : une absence est alors un
   * VRAI « page non trouvée », pas un format inconnu (repli autorisé).
   */
  readonly hasPages: boolean;
}

function pageUrlFromState(
  initialState: string,
  requested: number,
  baseUrl: string,
): SummaryLookup {
  if (!Number.isInteger(requested) || requested < 1) {
    return { url: null, hasPages: false };
  }
  const script = initialState.trim();
  const marker = script.indexOf("window.__PRELOADED_STATE__");
  if (marker < 0) return { url: null, hasPages: false };
  const eq = script.indexOf("=", marker);
  if (eq < 0) return { url: null, hasPages: false };
  let state: unknown;
  try {
    state = JSON.parse(script.slice(eq + 1).trim().replace(/;\s*$/, ""));
  } catch {
    return { url: null, hasPages: false };
  }
  let found: string | null = null;
  let hasPages = false;
  const visit = (node: unknown): void => {
    if (found !== null || node === null || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const element = obj["element"];
    if (obj["type"] === "Page" && element !== null && typeof element === "object") {
      const el = element as Record<string, unknown>;
      const start = el["page"];
      const count = el["nbPages"];
      const slug = el["slug"];
      const span = typeof count === "number" && count > 0 ? count : 1;
      if (typeof start === "number") hasPages = true;
      if (
        typeof start === "number" &&
        typeof slug === "string" &&
        requested >= start &&
        requested < start + span &&
        /^page\/\d+$/.test(slug)
      ) {
        found = new URL(`/${slug}`, baseUrl).toString();
        return;
      }
    }
    for (const value of Object.values(obj)) visit(value);
  };
  visit(state);
  return { url: found, hasPages };
}

/** Page demandée dans le sommaire (même extraction que la matière). */
export async function manualPageFromHtml(
  html: string,
  requested: number,
  baseUrl: string,
): Promise<string | null> {
  const { initialState } = await extractHtml(html, { maxTextChars: 0 });
  return pageUrlFromState(initialState, requested, baseUrl).url;
}

/** Refus de la lecture du sommaire : le motif dépend de QUI a annulé. */
function summaryAbortError(signal: AbortSignal | undefined, caller: AbortSignal | undefined): ScrapeManualsError {
  // Un délai typé garde 504 ; un client parti reste 502.
  const aborted = callerAbortError(caller);
  if (aborted) return aborted;
  if (signal?.aborted) return new ScrapeManualsError("sommaire interrompu", "timeout");
  // Réseau indisponible : motif PROPRE, pas un « scrape impossible » muet.
  return new ScrapeManualsError("sommaire non verifiable (reseau indisponible)", "network");
}

/**
 * Lit un corps de réponse EN FLUX, borné en OCTETS : `res.text()` bufferisait
 * la réponse entière avant de mesurer, donc un sommaire chunked (sans
 * `content-length`) pouvait remplir la mémoire. Au-delà du plafond, la lecture
 * s'arrête et le flux est annulé.
 */
async function readCappedBody(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
  caller: AbortSignal | undefined,
): Promise<string> {
  const announced = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(announced) && announced > maxBytes) {
    if (res.body) await res.body.cancel().catch(() => {});
    throw new ScrapeManualsError("sommaire trop volumineux", "too_large");
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ScrapeManualsError("sommaire trop volumineux", "too_large");
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (err instanceof ScrapeManualsError) throw err;
    throw summaryAbortError(signal, caller);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

interface ManualPageResolution {
  readonly url: string;
  readonly subject: string | null;
}

/**
 * Résout une page d'ouvrage avant le scrape (sommaire lisible sans JS).
 *
 * `null` = aucun sommaire exploitable (format inconnu) : l'appelant REFUSE
 * la page demandée au lieu de renvoyer la couverture à sa place. Un sommaire
 * LISIBLE qui ne couvre pas la page lève `page_not_found`.
 *
 * Redirections suivies À LA MAIN (`redirect: "manual"`) : `redirect: "follow"`
 * laissait le client HTTP suivre une chaîne NON validée entre le pré-contrôle
 * et la lecture (le sommaire pouvait donc atterrir sur une cible interne).
 * Chaque saut est validé AVANT son `fetch`, et le plafond est celui de
 * Chromium (fail-closed au-delà).
 *
 * Annulation : le délai ET le signal de l'appelant sont combinés
 * (`AbortSignal.any`) — un client parti ne laisse pas le sommaire continuer.
 */
async function resolveManualPageUrl(
  startUrl: string,
  requested: number,
  opts: ScrapeOptions,
): Promise<ManualPageResolution | null> {
  const caller = opts.signal;
  if (caller?.aborted) throw callerAbortError(caller) ?? new ScrapeManualsError("scrape annulé");
  const resolve = opts.resolveHost ?? systemResolver;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    let validated: PublicUrlTarget;
    try {
      validated = await publicUrlTarget(current, "sommaire", resolve, true, signal);
    } catch (err) {
      if (signal.aborted) throw summaryAbortError(signal, caller);
      throw err;
    }
    let res: Response;
    try {
      res = await fetchPinned(validated.url, validated.addresses, { signal });
    } catch {
      throw summaryAbortError(signal, caller);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (res.body) await res.body.cancel().catch(() => {});
      if (!location) {
        throw new ScrapeManualsError("sommaire : redirection sans destination", "generic");
      }
      let target: string;
      try {
        target = new URL(location, current).toString();
      } catch {
        throw new ScrapeManualsError("sommaire : redirection illisible", "generic");
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new ScrapeManualsError("trop de redirections (chaine non verifiee)", "too_many_redirects");
      }
      current = target;
      continue;
    }
    if (!res.ok) {
      if (res.body) await res.body.cancel().catch(() => {});
      if (res.status === 404 || res.status === 410) {
        throw new ScrapeManualsError(`manuel introuvable (HTTP ${res.status})`, "manual_not_found");
      }
      throw new ScrapeManualsError(`réponse HTTP ${res.status} sur le sommaire`, "upstream_error");
    }
    // `redirect: "manual"` : la réponse est celle de `current`, déjà validée.
    const finalUrl = current;
    const html = (await readCappedBody(res, MAX_HTML_BYTES, signal, caller)).slice(0, MAX_HTML_CHARS);
    // Une seule extraction : la page ET la matière venaient de deux parses.
    const extracted = await extractHtml(html, { maxTextChars: 0 });
    const lookup = pageUrlFromState(extracted.initialState, requested, finalUrl);
    if (lookup.url === null && lookup.hasPages) {
      // Le sommaire est LISIBLE et ne contient pas la page : la couverture ne
      // doit pas être renvoyée à sa place comme si c'était la page demandée.
      throw new ScrapeManualsError("page demandee absente du sommaire", "page_not_found");
    }
    if (lookup.url === null) return null;
    return { url: lookup.url, subject: extracted.ogTitle || extracted.title || null };
  }
  throw new ScrapeManualsError("trop de redirections (chaine non verifiee)", "too_many_redirects");
}

// Scrape manuel v1 : une page -> un ManualDoc (titre + texte).
// Ne logue jamais l'URL ni aucun credential : seulement plateforme + compteurs.
export async function scrapeManuals(config: ManualsConfig | null, opts: ScrapeOptions): Promise<ManualDoc[]> {
  if (!config) throw new ScrapeManualsError("manuels non configurés (plateforme absente)");
  let resolved: ManualPageResolution | null = null;
  if (opts.page !== undefined) {
    resolved = await resolveManualPageUrl(opts.startUrl, opts.page, opts);
    if (resolved === null) {
      // Une page DEMANDÉE ne peut pas être remplacée par la couverture : le
      // document serait présenté comme la page lue alors qu'il ne l'est pas.
      throw new ScrapeManualsError("page demandee introuvable dans le sommaire", "page_not_found");
    }
  }
  const startUrl = resolved?.url ?? opts.startUrl;
  const page = await scrapePage(
    {
      label: config.platform,
      useSession: opts.useSession ?? true,
      textOnly: opts.textOnly ?? false,
      rejectCredentials: true,
    },
    { ...opts, startUrl },
  );
  // Un manuel sans texte n'est pas une source : 200 « docs: [] » laisserait
  // croire que le scrape a réussi. La page web garde son [] explicite.
  if (!page) throw new ScrapeManualsError("aucun texte lisible sur la page", "empty_content");
  return [
    {
      id: `scrape-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`,
      platform: config.platform,
      title: page.title,
      // Le contrat borne `subject` à 100 : un titre plus long (100–200) ne doit
      // pas faire rejeter un scrape réussi (500 « invalid payload »).
      subject: truncateManualText(resolved?.subject ?? page.title, 100),
      page: opts.page ?? 1,
      excerpt: page.text,
    },
  ];
}

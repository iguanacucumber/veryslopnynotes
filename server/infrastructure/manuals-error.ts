/** Motif de refus typé : le serveur l'expose à l'appelant (jamais l'URL). */
export type ScrapeRefusal =
  | "private_host"
  | "unresolved_host"
  | "timeout"
  | "login_required"
  | "too_large"
  | "not_text"
  | "page_not_found"
  | "manual_not_found"
  | "upstream_error"
  | "network"
  | "too_many_redirects"
  | "empty_content"
  | "generic";

export class ScrapeManualsError extends Error {
  /**
   * Motif du refus : `private_host` = garde SSRF (403), `timeout` = 504,
   * `too_large` = 413, `not_text` = 415, les autres motifs = 502 avec un
   * code distinct (le détail HTTP est dans `http-handlers.ts`).
   */
  readonly reason: ScrapeRefusal;
  constructor(message: string, reason: ScrapeRefusal = "generic") {
    super(message);
    this.name = "ScrapeManualsError";
    this.reason = reason;
  }
}

/**
 * Erreur de DÉLAI d'un outil (Playwright nomme ses timeouts `TimeoutError`) :
 * un scrape qui dépasse son budget est un 504, même si le signal HTTP n'a pas
 * encore basculé. Ne lit que le nom et le message, jamais l'URL.
 */
export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "TimeoutError" || /\btime(d)? ?out\b/i.test(err.message);
}

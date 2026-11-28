// États d'erreur, hors-ligne et de reprise : mêmes causes, mêmes messages et
// mêmes actions. Les tests lisent le rendu ; les deux scans vérifient le
// câblage qu'un rendu statique ne peut pas prouver (focus, 401, date du badge).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FIXTURES } from "../../web/src/bridge/mock-data";
import { BridgeCallError } from "../../web/src/bridge/types";
import { AttendanceScreen, SanctionsScreen } from "../../web/src/features/attendance/SchoolLifeScreens";
import { parseAttendance, parsePunishments } from "../../web/src/features/attendance/model";
import { GradesScreen } from "../../web/src/features/grades/components";
import { ConversationListScreen, ThreadScreen } from "../../web/src/features/messages/MessagesScreen";
import { createRetryGate } from "../../web/src/lib/refresh";
import { readableError } from "../../web/src/lib/resource";
import { mustPair, reportAuthLost } from "../../web/src/lib/session";
import { CacheNotice, ErrorBox, focusAfterRetry } from "../../web/src/ui/components";

const ROOT = join(import.meta.dir, "..", "..");
const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const FALLBACK = "Donnée illisible : la donnée n’a pas pu être lue.";

function html(element: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(element);
}

describe("la cause native prime sur « illisible »", () => {
  test("un hors-ligne garde sa phrase, même sans payload lisible", () => {
    expect(readableError("Hors-ligne : données indisponibles.", false, FALLBACK)).toBe(
      "Hors-ligne : données indisponibles.",
    );
    expect(readableError("Lecture impossible (démo).", false, FALLBACK)).toBe(
      "Lecture impossible (démo).",
    );
  });

  test("le repli « illisible » ne sert que sans cause native", () => {
    expect(readableError(null, false, FALLBACK)).toBe(FALLBACK);
    expect(readableError(undefined, false, FALLBACK)).toBe(FALLBACK);
    expect(readableError(null, true, FALLBACK)).toBeNull();
  });

  test("la liste de discussions ne montre ni âge ni Actualiser sans donnée", () => {
    const html = renderToStaticMarkup(
      createElement(ConversationListScreen, {
        discussions: [],
        query: "",
        loading: false,
        error: "Hors-ligne : données de démonstration indisponibles.",
        stale: true,
        fetchedAt: NOW - 3_600_000,
        cause: "offline" as const,
        previews: {},
        onQueryChange: () => {},
        onOpen: () => {},
        onMarkRead: () => {},
        onNew: () => {},
        onRefresh: () => {},
      }),
    );
    // L'erreur native reste visible…
    expect(html).toContain("Hors-ligne : données de démonstration indisponibles.");
    // …mais pas de faux cache : rien n'est affiché, donc aucune fraîcheur.
    expect(html).not.toContain('class="stale"');
    expect(html).not.toContain("fraîcheur inconnue");
    expect(html).toContain("Réessayer");
  });
});

describe("une donnée affichée ne se cache pas derrière « impossible d’afficher »", () => {
  test("la vie scolaire garde ses lignes et une ligne d'état", () => {
    const payload = JSON.stringify(FIXTURES.attendance);
    const rows = parseAttendance(payload).absences;
    const out = html(
      createElement(AttendanceScreen, {
        rows,
        payload,
        loading: false,
        error: "Lecture impossible (démo).",
        stale: true,
        fetchedAt: NOW - 2 * 3_600_000,
        cause: "other" as const,
        onlyPending: false,
        canSeeSanctions: false,
        onOnlyPendingChange: () => {},
        onRefresh: () => {},
      }),
    );
    expect(out).toContain("Affichage du cache · Lecture impossible (démo).");
    expect(out).toContain("mis à jour");
    expect(out).toContain("Actualiser");
    expect(out).not.toContain("Impossible d’afficher cette donnée");
  });

  test("les sanctions gardent leurs lignes et une ligne d'état", () => {
    const payload = JSON.stringify({
      punishments: [{ id: "p1", date: "2026-10-12", type: "Retenue", motif: "Bavardage", durationMinutes: 60 }],
    });
    const rows = parsePunishments(payload);
    const out = html(
      createElement(SanctionsScreen, {
        rows,
        payload,
        loading: false,
        error: "Lecture impossible (démo).",
        stale: true,
        fetchedAt: NOW - 2 * 3_600_000,
        cause: "other" as const,
        onRefresh: () => {},
      }),
    );
    expect(out).toContain("Affichage du cache · Lecture impossible (démo).");
    expect(out).not.toContain("Impossible d’afficher cette donnée");
  });

  test("le fil de messages garde ses bulles et propose une reprise", () => {
    const discussion = {
      id: "d1",
      subject: "Sortie",
      participants: ["Mme LEROY D."],
      unreadCount: 0,
      lastMessageAt: null,
      updatedAt: null,
    };
    const messages = [
      {
        id: "m1",
        discussionId: "d1",
        authorName: "Mme LEROY D.",
        body: "Message déjà chargé.",
        sentAt: "2026-10-19T08:00:00.000Z",
        attachments: [],
      },
    ];
    const out = html(
      createElement(ThreadScreen, {
        discussion,
        messages,
        loading: false,
        error: "Réseau indisponible : le fil n’a pas été actualisé.",
        draft: "",
        sending: false,
        onDraftChange: () => {},
        onReply: () => {},
        onToggleRead: () => {},
        onDelete: () => {},
        onRefresh: () => {},
      }),
    );
    expect(out).toContain("Affichage du cache · Réseau indisponible");
    expect(out).toContain("Message déjà chargé.");
    expect(out).not.toContain("Impossible d’afficher cette donnée");
  });
});

describe("les notes ne doublent pas l'alerte", () => {
  const base = {
    loading: false,
    stale: false,
    fetchedAt: 0,
    cause: null,
    algorithm: "subject" as const,
    periodId: null,
    periods: [],
    dark: false,
    onAlgorithm: () => {},
    onPeriod: () => {},
    onRefresh: () => {},
    onRefreshPeriods: () => {},
  };

  test("notes et périodes en échec : une seule alerte, un seul Réessayer", () => {
    const out = html(
      createElement(GradesScreen, {
        ...base,
        payload: null,
        error: "Lecture impossible (démo).",
        periodsError: "Périodes indisponibles : aucune donnée n’a été lue.",
      }),
    );
    expect((out.match(/role="alert"/g) ?? []).length).toBe(1);
    expect((out.match(/>Réessayer</g) ?? []).length).toBe(1);
    expect(out).toContain("Lecture impossible (démo).");
  });

  test("notes lisibles, périodes en échec : l'erreur latérale reste réessayable", () => {
    const out = html(
      createElement(GradesScreen, {
        ...base,
        payload: JSON.stringify(FIXTURES.grades),
        error: null,
        periodsError: "Périodes indisponibles : aucune donnée n’a été lue.",
      }),
    );
    // Le reste de l'écran est affiché : une ligne d'état, pas une alerte
    // « impossible d'afficher cette donnée ».
    expect((out.match(/role="alert"/g) ?? []).length).toBe(0);
    expect(out).toContain("Périodes indisponibles");
    expect(out).toContain("Réessayer");
  });
});

describe("reprise : un geste, un réessai, un focus stable", () => {
  test("deux activations rapprochées ne valent qu'un réessai", () => {
    let time = 1_000;
    const gate = createRetryGate(400, () => time);
    expect(gate()).toBe(true);
    time += 40;
    expect(gate()).toBe(false);
    time += 500;
    expect(gate()).toBe(true);
  });

  test("le focus va à #main, jamais au body", () => {
    const focused: unknown[] = [];
    const main = { focus: (options: unknown) => focused.push(options) };
    const doc = { getElementById: (id: string) => (id === "main" ? main : null) };
    focusAfterRetry(doc as unknown as Document);
    expect(focused).toEqual([{ preventScroll: true }]);
  });

  test("le bouton occupé est annoncé et désactivé", () => {
    const out = html(createElement(ErrorBox, { message: "Échec.", onRetry: () => {}, busy: true }));
    expect(out).toContain("Réessayer");
    expect(out).toContain("disabled");
    expect(out).toContain('aria-busy="true"');
  });

  test("le bouton de reprise est bien branché sur la porte et le focus", () => {
    const source = readFileSync(join(ROOT, "web/src/ui/components.tsx"), "utf8");
    const retry = source.slice(source.indexOf("export function RetryButton"), source.indexOf("export function StaleBadge"));
    expect(retry).toContain("createRetryGate()");
    expect(retry).toContain("focusAfterRetry()");
  });

  test("l'état de cache est une ligne d'état, pas une alerte", () => {
    const out = html(createElement(CacheNotice, { message: "Réseau indisponible." }));
    expect(out).toContain('role="status"');
    expect(out).toContain("Affichage du cache · Réseau indisponible.");
    expect(out).not.toContain('role="alert"');
  });
});

describe("401 : une seule porte, la session", () => {
  test("auth_required publie vsn:auth et les autres erreurs non", () => {
    const events: Event[] = [];
    const dispatch = (event: Event) => events.push(event);
    expect(reportAuthLost(new BridgeCallError("auth_required", "Session expirée."), dispatch)).toBe(true);
    expect(events.map((event) => event.type)).toEqual(["vsn:auth"]);
    expect(reportAuthLost(new BridgeCallError("unavailable", "Réseau."), dispatch)).toBe(false);
    expect(events).toHaveLength(1);
  });

  test("la porte de session renvoie à l'appairage après expiration", () => {
    expect(
      mustPair({
        status: { state: "restored" },
        open: false,
        expired: true,
        closed: false,
      }),
    ).toBe(true);
  });

  test("les routes de messages passent par le helper de session", () => {
    const source = readFileSync(join(ROOT, "web/src/routes/messages.tsx"), "utf8");
    expect(source).toContain("reportAuthLost");
    expect(source).not.toContain('window.dispatchEvent(new Event("vsn:auth"))');
  });
});

describe("alerte périmée : cause et âge ensemble", () => {
  test("l'écran Alertes passe la date de lecture au badge", () => {
    const source = readFileSync(join(ROOT, "web/src/routes/alerts.tsx"), "utf8");
    expect(source).toMatch(/<StaleBadge[\s\S]{0,220}fetchedAt=/);
    expect(source).toMatch(/<StaleBadge[\s\S]{0,300}cause=/);
  });
});

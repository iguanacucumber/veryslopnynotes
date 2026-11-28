import { BridgeCallError, type LessonSubject } from "../../bridge/types";

export function messageOf(error: unknown, fallback: string): string {
  if (error instanceof BridgeCallError) {
    if (error.code === "auth_required") return "Session expirée : rescane le QR de l'établissement.";
    if (error.code === "unavailable") return "Téléphone injoignable : réessaie dans un instant.";
    if (error.message.trim() !== "") return error.message;
  }
  return fallback;
}

export function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

/** Une puce de statut, jamais un paragraphe par matière. */
export function manualStatus(subject: LessonSubject): {
  label: string;
  tone: "on" | "off" | "none";
} {
  if (!subject.manualEnabled) return { label: "Cahier seul", tone: "off" };
  if (!subject.manualAvailable) return { label: "Sans manuel", tone: "none" };
  return { label: "Manuel", tone: "on" };
}

export type Editor = {
  id: string;
  subject: string;
  title: string;
  text: string;
  /** Brouillon issu d'une photo : il exige une relecture explicite. */
  fromPhoto?: boolean;
};

export type PhotoSource = "camera" | "gallery";

export type PhotoIssue = {
  subject: string;
  message: string;
};

import { useRef, useState } from "react";
import { bridge, type BridgeProgress } from "../../bridge/client";
import { useApp } from "../../ui/AppContext";
import { useViewNavigate } from "../../ui/viewTransition";
import {
  homeworkFollowUpQuestion,
  homeworkRefusalText,
  parseAiContext,
  parseHomeworkActions,
  parseHomeworkAnswer,
  type Assignment,
} from "./assignments";
import type { HomeworkChatState, HomeworkTurn } from "./HomeworkChat";
import { aiFailureNotice } from "../assistant/notices";
import { emptyTurn, storedThread } from "./homeworkThread";

// Le fil ne grandit pas sans fin : les réponses précédentes restent locales,
// mais seuls les derniers échanges sont gardés à l'écran.
const MAX_CHAT_TURNS = 8;

/** L'assistant devoirs d'une semaine : un seul vol payant à la fois, panneau
 *  refermable sans annuler la réponse, fils gardés en mémoire. */
export function useHomeworkAssistant({ week, items }: { week: string; items: Assignment[] }) {
  const { notify } = useApp();
  const navigate = useViewNavigate();
  const [help, setHelp] = useState<HomeworkChatState | null>(null);
  const [photoChooser, setPhotoChooser] = useState<Assignment | null>(null);
  const [revisionPending, setRevisionPending] = useState<Record<string, boolean>>({});
  // Vols d'assistant en cours, indépendants du panneau : fermer l'aide
  // n'arrête PAS l'appel payé. Tant que la promesse n'est pas réglée
  // (réponse, erreur, annulation), les autres cartes restent fermées.
  const [helpFlights, setHelpFlights] = useState(0);
  const helpSeq = useRef(0);
  // Fils fermés, gardés en mémoire seulement : rouvrir relit l'explication
  // sans repayer un appel. Aucune écriture disque, donc rien à purger.
  const threadsRef = useRef(new Map<string, HomeworkChatState>());
  // L'assistant est UNE ressource payante pour tout l'écran : un second
  // appel simultané jetterait la première réponse tout en la payant.
  const revisionBusy = Object.keys(revisionPending).length > 0;
  const assistantBusy = helpFlights > 0 || revisionBusy;

  async function askHelp(
    assignment: Assignment,
    proceedAnyway = false,
    followUp?: string,
    replaceCurrent = false,
  ) {
    // Un seul assistant en vol pour TOUT l'écran : le bouton d'une autre
    // carte ne voit pas la demande en cours.
    if (assistantBusy) return;
    const seq = ++helpSeq.current;
    const previous = help?.id === assignment.id ? help : null;
    const isFollowUp = followUp !== undefined;
    // Une réponse photo réussie tient lieu de source pour le fil : le suivi
    // reste possible sans repasser par un refus « documents manquants ».
    const photoFollowUp = isFollowUp && previous?.photo === true && previous.current.answer !== null;
    const allowUnsourced =
      proceedAnyway || (isFollowUp ? (previous?.allowUnsourced ?? false) || photoFollowUp : false);
    // Une réponse en cours n'est pas archivée : une erreur ou un refus reste
    // remplaçable sans empiler un faux échange dans le fil.
    const archive =
      isFollowUp &&
      !replaceCurrent &&
      previous?.current &&
      (previous.current.answer !== null || previous.current.refusal !== null);
    const turns =
      isFollowUp && previous
        ? (archive ? [...previous.turns, previous.current] : previous.turns).slice(-MAX_CHAT_TURNS)
        : [];
    const question = isFollowUp ? homeworkFollowUpQuestion(followUp, turns) : undefined;
    const turn = emptyTurn(followUp?.trim() ?? "");

    setHelpFlights((count) => count + 1);
    setHelp({
      id: assignment.id,
      // Un suivi est un appel texte : la photo n'est ni renvoyée ni relue.
      photo: false,
      photoSource: undefined,
      loading: true,
      allowUnsourced,
      phases: [{ phase: "prepare", at: Date.now() }],
      turns,
      current: turn,
    });

    const onProgress = (progress: BridgeProgress) => {
      if (seq !== helpSeq.current) return;
      setHelp((state) =>
        state?.id === assignment.id
          ? { ...state, phases: [...state.phases, { ...progress, at: Date.now() }].slice(-10) }
          : state,
      );
    };

    try {
      const result = await bridge.askHomework(assignment.id, week, allowUnsourced, question, onProgress);
      if (seq !== helpSeq.current) return;
      const context = parseAiContext(result.context);
      const finish = (patch: Partial<HomeworkTurn>) => {
        setHelp((state) =>
          state?.id === assignment.id
            ? {
                ...state,
                loading: false,
                phases: [...state.phases, { phase: "done", at: Date.now() }].slice(-10),
                current: { ...state.current, ...patch, context },
              }
            : state,
        );
      };
      if (result.refused) {
        // La phrase du pont fait foi (le motif libre du modèle ne franchit jamais
        // la frontière) ; le repli est générique, jamais « pas assez de matière ».
        finish({
          refusal: homeworkRefusalText(result.message),
          actions: parseHomeworkActions(result.actions),
        });
      } else if (!result.ok) {
        finish({ error: aiFailureNotice(undefined, result.message).message });
      } else {
        const answer = parseHomeworkAnswer(result);
        finish({
          answer: answer?.answer ?? null,
          steps: answer?.steps ?? [],
          sources: answer?.sources ?? [],
          error: answer ? null : "Réponse vide.",
        });
      }
    } catch (e) {
      if (seq !== helpSeq.current) return;
      setHelp((state) =>
        state?.id === assignment.id
          ? {
              ...state,
              loading: false,
              current: {
                ...state.current,
                error: e instanceof Error ? e.message : "Aide devoirs indisponible.",
              },
            }
          : state,
      );
    } finally {
      // Le vol se règle toujours, même si la fenêtre a été fermée entre-temps
      // ou si le pont a rejeté : jamais de blocage définitif.
      setHelpFlights((count) => Math.max(0, count - 1));
    }
  }

  async function askPhoto(assignment: Assignment, source: "camera" | "gallery") {
    if (assistantBusy) return;
    const seq = ++helpSeq.current;
    const turn = emptyTurn("");
    setHelpFlights((count) => count + 1);
    setHelp({
      id: assignment.id,
      photo: true,
      photoSource: source,
      loading: true,
      allowUnsourced: false,
      phases: [{ phase: "prepare", at: Date.now() }],
      turns: [],
      current: turn,
    });

    const onProgress = (progress: BridgeProgress) => {
      if (seq !== helpSeq.current) return;
      setHelp((state) =>
        state?.id === assignment.id
          ? { ...state, phases: [...state.phases, { ...progress, at: Date.now() }].slice(-10) }
          : state,
      );
    };

    try {
      const result = await bridge.solveHomeworkPhoto(assignment.id, week, source, onProgress);
      if (seq !== helpSeq.current) return;
      if (result.cancelled) {
        setHelp(null);
        return;
      }
      const context = parseAiContext(result.context);
      const finish = (patch: Partial<HomeworkTurn>) => {
        setHelp((state) =>
          state?.id === assignment.id
            ? {
                ...state,
                loading: false,
                photoCount: result.photos ?? state.photoCount,
                phases: [...state.phases, { phase: "done", at: Date.now() }].slice(-10),
                current: { ...state.current, ...patch, context },
              }
            : state,
        );
      };
      if (result.refused) {
        finish({
          refusal: homeworkRefusalText(result.message),
          actions: parseHomeworkActions(result.actions),
        });
      } else if (!result.ok) {
        finish({ error: aiFailureNotice(undefined, result.message).message });
      } else {
        const answer = parseHomeworkAnswer(result);
        finish({
          answer: answer?.answer ?? null,
          steps: answer?.steps ?? [],
          sources: answer?.sources ?? [],
          error: answer ? null : "Réponse vide.",
        });
      }
    } catch (e) {
      if (seq !== helpSeq.current) return;
      setHelp((state) =>
        state?.id === assignment.id
          ? {
              ...state,
              loading: false,
              current: {
                ...state.current,
                error: e instanceof Error ? e.message : "Aide photo indisponible.",
              },
            }
          : state,
      );
    } finally {
      setHelpFlights((count) => Math.max(0, count - 1));
    }
  }

  function sendFollowUp(question: string) {
    if (!help) return;
    const assignment = items.find((item) => item.id === help.id);
    if (!assignment) return;
    void askHelp(assignment, help.allowUnsourced, question);
  }

  function proceedAnyway() {
    if (!help) return;
    const assignment = items.find((item) => item.id === help.id);
    if (!assignment) return;
    void askHelp(assignment, true, help.current.question || undefined, true);
  }

  function retryHelp() {
    if (!help) return;
    const assignment = items.find((item) => item.id === help.id);
    if (!assignment) return;
    if (help.photo && !help.current.question && help.photoSource) {
      void askPhoto(assignment, help.photoSource);
      return;
    }
    void askHelp(assignment, help.allowUnsourced, help.current.question || undefined, true);
  }

  /** Rouvrir relit le fil gardé ; sinon seulement on paie une première réponse. */
  function openHelp(assignment: Assignment) {
    const kept = threadsRef.current.get(assignment.id);
    if (kept) {
      setHelp({ ...kept, loading: false });
      return;
    }
    void askHelp(assignment);
  }

  /** Fermer ignore la demande en vol : une réponse tardive ne rouvre pas le
   *  panneau. Le pont n'a pas d'annulation LLM : on ignore la réponse. */
  function closeHelp() {
    helpSeq.current += 1;
    const kept = storedThread(help);
    if (kept) threadsRef.current.set(kept.id, kept);
    setHelp(null);
  }

  /** Le choix de la source vit HORS des cartes : un seul dialogue pour la
   *  semaine ; annuler ne touche ni au panneau ni à la demande en vol. */
  function closePhotoChooser() {
    setPhotoChooser(null);
  }

  function choosePhoto(source: "camera" | "gallery") {
    const assignment = photoChooser;
    if (!assignment) return;
    setPhotoChooser(null);
    void askPhoto(assignment, source);
  }

  async function generateSheet(assignment: Assignment) {
    if (assistantBusy) return;
    setRevisionPending((state) => ({ ...state, [assignment.id]: true }));
    try {
      // La semaine AFFICHÉE, comme l'aide devoirs : le devoir peut venir d'une
      // autre semaine et le cache ne garde pas toutes les fenêtres.
      const result = await bridge.generateRevision(assignment.id, week);
      if (!result.ok) throw new Error(result.message || "La fiche n'a pas pu être créée.");
      notify("Fiche de révision créée.");
      navigate("/revision-sheets");
    } catch (e) {
      const message = e instanceof Error ? e.message : "La fiche n'a pas pu être créée.";
      notify(aiFailureNotice(undefined, message).message, "error");
    } finally {
      setRevisionPending((state) => {
        const nextState = { ...state };
        delete nextState[assignment.id];
        return nextState;
      });
    }
  }

  return {
    help,
    photoChooser,
    revisionPending,
    assistantBusy,
    openHelp,
    closeHelp,
    sendFollowUp,
    proceedAnyway,
    retryHelp,
    openPhotoChooser: (assignment: Assignment) => setPhotoChooser(assignment),
    closePhotoChooser,
    choosePhoto,
    generateSheet,
  };
}

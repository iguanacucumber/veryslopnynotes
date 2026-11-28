import { useEffect, useMemo, useRef, useState } from "react";
import { bridge } from "../../bridge/client";
import { useApp, useResource } from "../../ui/AppContext";
import { useViewNavigate } from "../../ui/viewTransition";
import {
  EmptyState,
  ErrorBox,
  Loading,
  Page,
  SearchField,
  Section,
  StaleBadge,
  WeekNavigator,
} from "../../ui/components";
import { IconCheck, IconChevronDown, IconChevronRight } from "../../ui/icons";
import {
  ASSIGNMENTS_UNAVAILABLE,
  ASSIGNMENTS_UNREADABLE,
  assignmentSections,
  assignmentsInWeek,
  assignmentsMatching,
  isAssignmentsPayloadReadable,
  overdueCount,
  parseAssignmentsPayload,
  shiftWeek,
  taskProgress,
  taskWeekSuffixFr,
  weekEndOf,
  weekGap,
  weekLabelFr,
  weekRangeFr,
  weekStartOf,
  type Assignment,
  type AssignmentAttachment,
} from "./assignments";
import { useNow } from "../../lib/useNow";
import { HomeworkChat } from "./HomeworkChat";
import { TasksSummary } from "./TasksSummary";
import { AssignmentCard } from "./components/AssignmentCard";
import { TasksAssistantStatus } from "./components/TasksAssistantStatus";
import { TasksPhotoDialog } from "./components/TasksPhotoDialog";
import { useHomeworkAssistant } from "./useHomeworkAssistant";
import "./tasks.css";

type LlmState = { configured: boolean | null; error: string | null };

/** La semaine est TOUJOURS bornée localement : sans elle, un payload sans
 *  `weekStart` piégerait l'utilisateur sur une semaine qu'il ne peut quitter. */
export function TasksScreen() {
  // Même horloge pour le navigateur de semaine et les sections : après minuit,
  // « Aujourd'hui » et la semaine courante ne peuvent pas diverger.
  const now = useNow();
  const [week, setWeek] = useState(() => weekStartOf(new Date(now)));
  const currentWeek = weekStartOf(new Date(now));
  const end = weekEndOf(week);
  const range = weekRangeFr(week, end);

  return (
    <Page>
      <WeekNavigator
        label={weekLabelFr(week)}
        detail={range ?? undefined}
        weeks={weekGap(week, currentWeek)}
        onPrevious={() => setWeek((value) => shiftWeek(value, -1))}
        onNext={() => setWeek((value) => shiftWeek(value, 1))}
        onToday={() => setWeek(currentWeek)}
      />

      <TasksWeek key={week} week={week} now={now} />
    </Page>
  );
}

function TasksWeek({ week, now }: { week: string; now: number }) {
  const { notify, refreshTick } = useApp();
  const navigate = useViewNavigate();
  const currentWeek = weekStartOf(new Date(now));
  const query = `weekStart=${week}`;
  const resource = useResource("assignments", query);
  const parsed = useMemo(() => parseAssignmentsPayload(resource.payload), [resource.payload]);
  // `null` = pas encore de donnée ; illisible = erreur (I14). L'état vide ne
  // doit affirmer « aucun devoir » que sur une liste lue.
  const error =
    resource.error ??
    (resource.payload === null
      ? resource.loading
        ? null
        : ASSIGNMENTS_UNAVAILABLE
      : isAssignmentsPayloadReadable(resource.payload)
        ? null
        : ASSIGNMENTS_UNREADABLE);
  // Un payload en cache peut appartenir à une autre semaine : on ne garde que
  // la semaine affichée. Semaine sans devoir = état vide, pas chargement sans fin.
  const visible = useMemo(() => assignmentsInWeek(parsed.items, week), [parsed.items, week]);
  const [items, setItems] = useState<Assignment[]>(visible);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [doneOpen, setDoneOpen] = useState(false);

  const {
    help,
    photoChooser,
    revisionPending,
    assistantBusy,
    openHelp,
    closeHelp,
    sendFollowUp,
    proceedAnyway,
    retryHelp,
    openPhotoChooser,
    closePhotoChooser,
    choosePhoto,
    generateSheet,
  } = useHomeworkAssistant({ week, items });

  const [llm, setLlm] = useState<LlmState>({ configured: null, error: null });
  const [manualSubjects, setManualSubjects] = useState<string[]>([]);
  const [lessonSubjects, setLessonSubjects] = useState<string[]>([]);
  const toggleSeq = useRef(new Map<string, number>());

  // Le payload fait foi : un rafraîchissement remplace l'état optimiste.
  useEffect(() => {
    setItems(visible);
  }, [visible]);

  useEffect(() => {
    let alive = true;
    setLlm((state) => ({ ...state, error: null }));
    void Promise.allSettled([bridge.llmStatus(), bridge.settings()]).then(([llmResult, settingsResult]) => {
      if (!alive) return;
      if (llmResult.status === "fulfilled") {
        setLlm({ configured: Boolean(llmResult.value.configured), error: null });
      } else {
        setLlm({
          configured: false,
          error:
            llmResult.reason instanceof Error
              ? llmResult.reason.message
              : "état de l'assistant indisponible",
        });
      }
      if (settingsResult.status === "fulfilled") {
        setManualSubjects(
          Array.isArray(settingsResult.value.manualSubjects)
            ? settingsResult.value.manualSubjects.filter((s): s is string => typeof s === "string")
            : [],
        );
        setLessonSubjects(
          Array.isArray(settingsResult.value.lessonSubjects)
            ? settingsResult.value.lessonSubjects.filter((s): s is string => typeof s === "string")
            : [],
        );
      }
    });
    return () => {
      alive = false;
    };
  }, [refreshTick]);

  // Les sections suivent la semaine AFFICHÉE, pas la semaine en cours ; la
  // recherche filtre les cartes, jamais la fenêtre de semaine.
  const matching = useMemo(() => assignmentsMatching(items, search), [items, search]);
  const sections = useMemo(
    () => assignmentSections(matching, week, new Date(now)),
    [matching, week, now],
  );
  const progress = useMemo(() => taskProgress(items), [items]);
  // Même source que la liste : si la recherche vide la section « En retard »,
  // le badge disparaît avec elle.
  const overdue = overdueCount(sections);
  const searching = search.trim() !== "";
  const weekSuffix = taskWeekSuffixFr(week, currentWeek);

  async function toggle(assignment: Assignment, next: boolean) {
    if (pending[assignment.id]) return;
    const seq = (toggleSeq.current.get(assignment.id) ?? 0) + 1;
    toggleSeq.current.set(assignment.id, seq);
    setPending((state) => ({ ...state, [assignment.id]: true }));
    setItems((list) => list.map((item) => (item.id === assignment.id ? { ...item, done: next } : item)));
    try {
      const result = await bridge.toggleAssignment(assignment.id, next, week);
      if (!result.ok) throw new Error(result.error || "Le devoir n'a pas pu être mis à jour.");
    } catch (e) {
      if (toggleSeq.current.get(assignment.id) !== seq) return;
      setItems((list) =>
        list.map((item) => (item.id === assignment.id ? { ...item, done: assignment.done } : item)),
      );
      notify(e instanceof Error ? e.message : "Bascule impossible, retour arrière.", "error");
    } finally {
      if (toggleSeq.current.get(assignment.id) === seq) {
        setPending((state) => {
          const nextState = { ...state };
          delete nextState[assignment.id];
          return nextState;
        });
      }
    }
  }

  async function openAttachment(assignment: Assignment, attachment: AssignmentAttachment) {
    try {
      const result = await bridge.openAttachment(assignment.id, attachment.id, week);
      if (!result.ok) throw new Error(result.error || "Pièce jointe introuvable.");
    } catch (e) {
      notify(e instanceof Error ? e.message : "Impossible d'ouvrir la pièce jointe.", "error");
    }
  }

  const assistantChecking = llm.configured === null;
  const assistantDisabled = llm.configured !== true;
  const assistantReason = assistantChecking
    ? "Vérification de la clé…"
    : llm.error ??
      "Clé LLM absente : renseigne-la dans Réglages pour activer l'assistant.";

  const helpAssignment = help ? items.find((item) => item.id === help.id) : undefined;

  if (resource.loading && items.length === 0) {
    return (
      <Page>
        <Loading label="Chargement des devoirs…" />
      </Page>
    );
  }

  if (error && items.length === 0) {
    return (
      <Page>
        <ErrorBox message={error}>
          <button type="button" className="btn btn--small" onClick={resource.refresh}>
            Réessayer
          </button>
        </ErrorBox>
      </Page>
    );
  }

  return (
    <Page>
      {resource.stale ? (
        <div className="tasks-status" role="status">
          <StaleBadge
            fetchedAt={resource.fetchedAt}
            cause={resource.cause}
            now={now}
            onRetry={resource.refresh}
          />
          <span className="tiny muted">
            {week === currentWeek ? "Semaine en cours" : "Semaine sélectionnée"}
          </span>
        </div>
      ) : null}

      {error ? <ErrorBox message={error} /> : null}

      <SearchField
        value={search}
        onChange={setSearch}
        placeholder="Rechercher un devoir, une matière"
        label="Rechercher un devoir ou une matière"
      />

      {progress.total > 0 ? (
        <TasksSummary
          percent={progress.percent}
          remaining={progress.remaining}
          overdue={overdue}
          weekSuffix={weekSuffix}
        />
      ) : null}

      <TasksAssistantStatus
        checking={assistantChecking}
        disabled={assistantDisabled}
        reason={assistantReason}
        title={llm.error ? "Assistant indisponible" : "Assistant désactivé"}
        onOpenSettings={() => navigate("/settings")}
      />

      {sections.length === 0 ? (
        searching ? (
          <EmptyState
            icon={<IconCheck size={30} />}
            title="Aucun devoir trouvé"
            body={`Aucun résultat pour « ${search.trim()} » dans la semaine affichée.`}
            action={
              <button type="button" className="btn btn--small" onClick={() => setSearch("")}>
                Effacer la recherche
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={<IconCheck size={30} />}
            title="Aucun devoir"
            body="Rien à rendre pour le moment."
            action={
              <button type="button" className="btn btn--small" onClick={resource.refresh}>
                Actualiser
              </button>
            }
          />
        )
      ) : (
        sections.map((section) => {
          const collapsed = section.id === "done" && !doneOpen;
          const listId = `tasks-section-${section.id}`;
          return (
            <Section
              key={section.id}
              title={section.title}
              action={
                <div className="row" style={{ gap: 4 }}>
                  <span className="chip" aria-label={`${section.items.length} devoir(s)`}>
                    {section.items.length}
                  </span>
                  {section.id === "done" ? (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-expanded={!collapsed}
                      aria-controls={listId}
                      aria-label={collapsed ? "Déplier les devoirs terminés" : "Replier les devoirs terminés"}
                      onClick={() => setDoneOpen((open) => !open)}
                    >
                      {collapsed ? <IconChevronRight /> : <IconChevronDown size={18} />}
                    </button>
                  ) : null}
                </div>
              }
            >
              <div
                id={listId}
                className="list"
                hidden={collapsed}
                style={collapsed ? { display: "none" } : undefined}
              >
                {section.items.map((assignment) => (
                  <AssignmentCard
                    key={assignment.id}
                    assignment={assignment}
                    now={now}
                    busy={Boolean(pending[assignment.id])}
                    assistantDisabled={assistantDisabled}
                    assistantReasonId={assistantDisabled ? "tasks-assistant-reason" : undefined}
                    manualReady={manualSubjects.includes(assignment.subject)}
                    lessonReady={lessonSubjects.includes(assignment.subject)}
                    help={help?.id === assignment.id ? help : null}
                    revisionBusy={Boolean(revisionPending[assignment.id])}
                    assistantBusy={assistantBusy}
                    onToggle={(next) => void toggle(assignment, next)}
                    onOpenAttachment={(attachment) => void openAttachment(assignment, attachment)}
                    onHelp={() => openHelp(assignment)}
                    onOpenPhotoChooser={() => openPhotoChooser(assignment)}
                    onCloseHelp={closeHelp}
                    onGenerateSheet={() => void generateSheet(assignment)}
                  />
                ))}
              </div>
            </Section>
          );
        })
      )}

      <TasksPhotoDialog
        open={photoChooser !== null}
        onClose={closePhotoChooser}
        onChoose={choosePhoto}
      />

      {help && helpAssignment ? (
        <HomeworkChat
          assignment={helpAssignment}
          now={now}
          state={help}
          manualReady={manualSubjects.includes(helpAssignment.subject)}
          lessonReady={lessonSubjects.includes(helpAssignment.subject)}
          onClose={closeHelp}
          onSend={sendFollowUp}
          onProceed={proceedAnyway}
          onRetry={retryHelp}
          onAddCourse={() => navigate("/course-notes")}
          onEnableManual={() => navigate("/settings")}
          onOpenSettings={() => navigate("/settings")}
          onOpenAttachment={(attachment) => void openAttachment(helpAssignment, attachment)}
        />
      ) : null}
    </Page>
  );
}

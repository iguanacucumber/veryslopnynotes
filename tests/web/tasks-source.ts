// L'écran Tâches est découpé en modules : les assertions de source portent
// sur l'ensemble, dans l'ordre du rendu.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FEATURE = join(import.meta.dir, "..", "..", "web", "src", "features", "tasks");

export function tasksSource(): string {
  return [
    "TasksScreen.tsx",
    "useHomeworkAssistant.ts",
    "components/AssignmentCard.tsx",
    "components/TasksAssistantStatus.tsx",
    "components/TasksPhotoDialog.tsx",
  ]
    .map((file) => readFileSync(join(FEATURE, file), "utf8"))
    .join("\n");
}

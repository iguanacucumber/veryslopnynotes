// Le cahier de cours est découpé en modules : les assertions de source lisent
// l'écran, son modèle et ses composants comme un seul ensemble.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FEATURE = join(import.meta.dir, "..", "..", "web", "src", "features", "course-notes");

export function courseNotesSource(): string {
  return [
    "CourseNotesScreen.tsx",
    "model.ts",
    "components/CourseNotesSubjectCard.tsx",
    "components/CourseNotesEmptySection.tsx",
    "components/CourseNotesPhotoDialogs.tsx",
    "components/CourseNotesEditorDialog.tsx",
  ]
    .map((file) => readFileSync(join(FEATURE, file), "utf8"))
    .join("\n");
}

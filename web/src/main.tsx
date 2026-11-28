import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { App } from "./App";
import { BackNavigation } from "./ui/BackNavigation";
import { watchViewport } from "./lib/viewport";
// Ordre de cascade du bundle unique : les feuilles d’écran restent en tête,
// avant les règles de base. Les écrans sont chargés à la demande, pas leur CSS :
// arrivé avec le chunk, il passerait après `app.css` et changerait les marges
// et hauteurs que les captures verrouillent.
import "./features/home/home.css";
import "./features/timetable/timetable.css";
import "./features/grades/grades.css";
import "./features/tasks/tasks.css";
import "./features/settings/settings.css";
import "./features/help/help.css";
import "./features/legal/legal.css";
import "./features/messages/messages.css";
import "./features/course-notes/course-notes.css";
import "./features/teacher/teacher.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/ai.css";
import "./styles/liquid-glass.css";
import "./styles/frutiger-aero.css";
import "./styles/cyberpunk.css";

const root = document.getElementById("root");
if (!root) throw new Error("root absent");

// La hauteur utile suit le viewport réel (le clavier réduit la zone visible).
// Branché AVANT le premier rendu : la mise en page part de la bonne hauteur.
watchViewport(window, document);

createRoot(root).render(
  <StrictMode>
    <HashRouter>
      <App />
      <BackNavigation />
    </HashRouter>
  </StrictMode>,
);

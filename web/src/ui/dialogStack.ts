/** Pile des dialogues ouverts, dans l'ordre d'ouverture (le dernier est dessus). */
type CloseDialog = () => void;

const stack: CloseDialog[] = [];
const listeners = new Set<() => void>();
let escapeListening = false;

function emit(): void {
  for (const listener of listeners) listener();
}

/** Échap ne ferme QUE le dialogue du dessus : un dialogue empilé sous lui
 *  garde son état. Le retrait est confié au callback enregistré, qui applique
 *  ses propres gardes (occupé, formulaire sale). */
function onEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || stack.length === 0) return;
  event.preventDefault();
  closeTopDialog();
}

function listenEscape(): void {
  if (escapeListening || typeof document === "undefined") return;
  document.addEventListener("keydown", onEscape);
  escapeListening = true;
}

function stopEscape(): void {
  if (!escapeListening || typeof document === "undefined") return;
  document.removeEventListener("keydown", onEscape);
  escapeListening = false;
}

/** Enregistre un dialogue ouvert ; la fermeture rend la fonction de retrait. */
export function registerDialog(close: CloseDialog): () => void {
  stack.push(close);
  listenEscape();
  emit();
  return () => {
    const index = stack.indexOf(close);
    if (index === -1) return;
    stack.splice(index, 1);
    if (stack.length === 0) stopEscape();
    emit();
  };
}

/** Ferme le dialogue du dessus. `true` si un dialogue était ouvert. */
export function closeTopDialog(): boolean {
  const close = stack[stack.length - 1];
  if (!close) return false;
  close();
  return true;
}

export function dialogCount(): number {
  return stack.length;
}

export function subscribeDialogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * États de l'export proposé avant une purge. Un nouvel essai repart de zéro :
 * un échec ne doit jamais laisser affiché « Export prêt » d'un essai précédent.
 */
export interface ExportFlow {
  exporting: boolean;
  done: boolean;
  error: string;
}

export const EXPORT_IDLE: ExportFlow = { exporting: false, done: false, error: "" };

export function exportStarted(): ExportFlow {
  return { exporting: true, done: false, error: "" };
}

export function exportSucceeded(): ExportFlow {
  return { exporting: false, done: true, error: "" };
}

export function exportFailed(message: string): ExportFlow {
  return { exporting: false, done: false, error: message };
}

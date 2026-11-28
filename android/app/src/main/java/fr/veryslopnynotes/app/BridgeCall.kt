package fr.veryslopnynotes.app

// Fichier PUR (aucun import Android) : le harnais de parité l'exécute.

interface BridgeEarlySink {
    /** Rejet borné : code de `web/src/bridge/types.ts`, message français. */
    fun reject(requestId: String, code: String, message: String)

    fun resolveOk(requestId: String)

    fun cancel(requestId: String, paramsJson: String)
}

/** Identifiant d'appel accepté par le pont (miroir de `web/src/bridge/client.ts`). */
fun validBridgeId(id: String): Boolean =
    id.length in 1..64 && id.all { it.isLetterOrDigit() || it == '_' || it == '-' }

const val MAX_METHOD_CHARS = 64
const val MAX_PARAMS_CHARS = 256 * 1024

const val CANCEL_METHOD = "bridge.cancel"

/** Miroir exact de `web/src/bridge/types.ts`. Aucun autre nom n'entre. */
val BRIDGE_METHODS = setOf(
    "app.ready", "app.version", "app.theme", "app.setTheme", "app.textSize", "app.setTextSize", "app.backState",
    "session.status", "session.restore", "session.logout", "session.accounts",
    "privacy.deleteAll",
    "pairing.scanQr", "pairing.pair", "pairing.pairDemo", "pairing.cancel",
    "resources.cached", "resources.load", "resources.invalidate", "resources.sync",
    "capabilities.load", "capabilities.refresh",
    "news.item",
    "assignments.toggle", "assignments.attachment",
    "messages.list", "messages.thread", "messages.enrich", "messages.reply", "messages.create",
    "messages.setRead", "messages.delete", "messages.recipients",
    "settings.get", "settings.saveServer", "settings.localNetwork", "settings.subjectPrefs", "settings.saveSubject",
    "settings.saveManualUrl", "settings.dismissManualPrompt",
    "diagnostics.preview", "diagnostics.share",
    "lessons.list", "lessons.load", "lessons.save", "lessons.delete", "lessons.setManual",
    "lessons.addPhoto",
    "data.export",
    "llm.status", "llm.setConsent", "llm.saveKey", "llm.forgetKey", "llm.askHomework",
    "llm.solvePhoto", "llm.generateRevision", "llm.teacherTurn",
    "exercises.propose", "exercises.help",
    "teacher.load", "teacher.save", "teacher.delete",
    "revision.list", "revision.load", "revision.exportPdf",
    "profile.me", "profile.photo",
    "bridge.cancel",
)

/**
 * true = le sink a déjà répondu ; false = un fil répondra.
 * Aucune branche ne sort sans réponse : une promesse JS non répondue pend à
 * jamais (`pairing.scanQr` a un délai JS de 0).
 */
fun handleBridgeEarly(
    requestId: String,
    method: String,
    paramsJson: String,
    bridgeClosed: Boolean,
    sink: BridgeEarlySink,
): Boolean = when {
    !validBridgeId(requestId) -> {
        sink.reject(requestId, "bad_request", "Identifiant d'appel invalide.")
        true
    }
    method.length > MAX_METHOD_CHARS || method !in BRIDGE_METHODS -> {
        sink.reject(requestId, "bad_request", "Méthode inconnue.")
        true
    }
    paramsJson.length > MAX_PARAMS_CHARS -> {
        sink.reject(requestId, "bad_request", "Requête trop volumineuse.")
        true
    }
    method == CANCEL_METHOD -> {
        sink.cancel(requestId, paramsJson)
        sink.resolveOk(requestId)
        true
    }
    bridgeClosed -> {
        sink.reject(requestId, "unavailable", "Pont fermé.")
        true
    }
    else -> false
}

/**
 * État des appels d'un pont, PUR (le harnais de parité l'exécute).
 *
 * Un appel DIFFÉRÉ (scan QR, autorisation réseau local) reste ACTIF jusqu'à sa
 * réponse réelle : sinon un abandon, une déconnexion ou `close()` ne
 * pourraient plus l'atteindre, et sa réponse tardive écrirait après coup. Un
 * identifiant déjà actif est refusé : deux appels ne partagent jamais les
 * mêmes entrées d'annulation.
 */
class BridgeCallLifecycle {
    private val lock = Any()
    private val active = LinkedHashSet<String>()
    private val cancelled = HashSet<String>()

    /** true = l'appel entre ; false = cet identifiant est déjà en vol. */
    fun begin(id: String): Boolean = synchronized(lock) {
        cancelled.remove(id)
        active.add(id)
    }

    /**
     * L'appel répondra plus tard (hors de son fil). true = il reste actif
     * pour sa réponse ; false = il a déjà été terminé, rien à attendre.
     */
    fun defer(id: String): Boolean = synchronized(lock) { id in active }

    /** true = l'appel était actif et vient d'être abandonné. */
    fun cancel(id: String): Boolean = synchronized(lock) {
        if (id !in active) return false
        cancelled.add(id)
        true
    }

    /** true = l'appel avait été abandonné : sa réponse ne doit pas partir. */
    fun finish(id: String): Boolean = synchronized(lock) {
        active.remove(id)
        cancelled.remove(id)
    }

    fun isCancelled(id: String): Boolean = synchronized(lock) { id in cancelled }

    fun isActive(id: String): Boolean = synchronized(lock) { id in active }

    /** Abandonne tout sauf [except] ; rend les identifiants visés. */
    fun cancelAll(except: String? = null): Set<String> = synchronized(lock) {
        val targets = active.filter { it != except }
        cancelled.addAll(targets)
        targets.toSet()
    }

    val activeCount: Int get() = synchronized(lock) { active.size }
}

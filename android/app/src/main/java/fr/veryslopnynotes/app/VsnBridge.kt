package fr.veryslopnynotes.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import fr.veryslopnynotes.core.CleartextPolicy
import fr.veryslopnynotes.core.RevisionKv
import fr.veryslopnynotes.core.ServerConfig
import fr.veryslopnynotes.core.TextScale
import fr.veryslopnynotes.core.UserProfile
import fr.veryslopnynotes.data.AccountPurgeFactory
import fr.veryslopnynotes.data.AccountPurgeRunner
import fr.veryslopnynotes.data.AccountPurgeTargets
import fr.veryslopnynotes.data.AccountStore
import fr.veryslopnynotes.data.AiConsentStore
import fr.veryslopnynotes.data.AssignmentsRepository
import fr.veryslopnynotes.data.CachePolicy
import fr.veryslopnynotes.data.ClientQueue
import fr.veryslopnynotes.data.DeviceAuth
import fr.veryslopnynotes.data.DiscussionsRepository
import fr.veryslopnynotes.data.EpochRead
import fr.veryslopnynotes.data.FileCacheStore
import fr.veryslopnynotes.data.FileCooldownStore
import fr.veryslopnynotes.data.FileRevisionStore
import fr.veryslopnynotes.data.FileSubjectPrefsStore
import fr.veryslopnynotes.data.FileTeacherChatStore
import fr.veryslopnynotes.data.InFlight
import fr.veryslopnynotes.data.InMemoryCacheStore
import fr.veryslopnynotes.data.InMemoryTeacherChatStore
import fr.veryslopnynotes.data.InMemorySubjectPrefsStore
import fr.veryslopnynotes.data.FileLessonNotesStore
import fr.veryslopnynotes.data.InMemoryLessonNotesStore
import fr.veryslopnynotes.data.LessonNotesRepository
import fr.veryslopnynotes.data.LlmKeys
import fr.veryslopnynotes.data.LocalDataStore
import fr.veryslopnynotes.data.ManualStore
import fr.veryslopnynotes.data.OpenRouterLlm
import fr.veryslopnynotes.data.PairingInput
import fr.veryslopnynotes.data.PairingRepository
import fr.veryslopnynotes.data.PairingResult
import fr.veryslopnynotes.data.ProfileRepository
import fr.veryslopnynotes.data.RequestCancellation
import fr.veryslopnynotes.data.RequestScope
import fr.veryslopnynotes.data.RestoreResult
import fr.veryslopnynotes.data.RotatedTokenWrite
import fr.veryslopnynotes.data.SchoolQr
import fr.veryslopnynotes.data.SecureStorage
import fr.veryslopnynotes.data.ServerStore
import fr.veryslopnynotes.data.SessionEpoch
import fr.veryslopnynotes.data.SessionStores
import fr.veryslopnynotes.data.StaleSessionRead
import fr.veryslopnynotes.data.StoreHealth
import fr.veryslopnynotes.data.SubjectPrefsRepository
import fr.veryslopnynotes.data.SyncedRepository
import fr.veryslopnynotes.data.TeacherChatLocalStore
import fr.veryslopnynotes.data.WebViewAccountData
import fr.veryslopnynotes.data.parseSchoolQr
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

/**
 * Lectures dont le résultat appartient à la session : l'époque de l'ARRIVÉE
 * est revérifiée avant la lecture et au moment de livrer. Une bascule de
 * compte rend un rejet typé, jamais les données du précédent.
 *
 * Les travaux IA/photo/profil sont ici pour la MÊME raison : un modèle peut
 * répondre APRÈS une déconnexion, et son résultat ne doit jamais s'afficher.
 */
private val EPOCH_GUARDED_READS = setOf(
    "resources.cached",
    "resources.load",
    "capabilities.load",
    "capabilities.refresh",
    "profile.me",
    "profile.photo",
    "messages.list",
    "messages.thread",
    "messages.enrich",
    "messages.recipients",
    "lessons.list",
    "lessons.load",
    "lessons.addPhoto",
    "data.export",
    "diagnostics.preview",
    "diagnostics.share",
    "teacher.load",
    "llm.askHomework",
    "llm.solvePhoto",
    "llm.generateRevision",
    "revision.exportPdf",
    "llm.teacherTurn",
    "exercises.help",
)

/**
 * Pont natif de la WebView (#333). Une SEULE interface exposée : [call].
 * Le JS n'a ni fetch ni proxy : chaque méthode est allowlistée (miroir exact
 * de `web/src/bridge/types.ts`) et lue sur les dépôts existants.
 *
 * L'abandon d'un appel passe par la méthode allowlistée `bridge.cancel` :
 * pas de seconde interface exposée au JS (I10), et l'annulation reste
 * best-effort (le JS a déjà lâché la promesse).
 *
 * Fils : un fil par appel et une file LLM à part (`BridgeExecutors`, #393) —
 * le pont ne fait JAMAIS la queue, donc l'état du retour répond même quand
 * l'accueil charge cinq ressources.
 *
 * Secrets : la session Pronote (SessionStore) et la clé LLM (LlmKeys) ne
 * sortent JAMAIS d'ici. Aucun paramètre n'est journalisé (QR, PIN, corps).
 * Tout échec — jusqu'à l'`Error` — devient `{code,message}` borné, jamais un
 * message brut : le pont ne laisse JAMAIS une promesse sans réponse (#394).
 */
class VsnBridge(
    private val activity: ComponentActivity,
    private val webView: WebView,
    private val onBackAvailable: (Boolean) -> Unit = {},
    private val onTextZoom: (Int) -> Unit = {},
) {
    internal val ctx: Context = activity.applicationContext
    private val main = Handler(Looper.getMainLooper())
    // #393 : un fil par appel (le pont ne fait JAMAIS la queue : `app.backState`
    // répond même avec cinq lectures et deux appels LLM en vol) et une file
    // LLM à part (les opérations longues ne gèlent plus le pont).
    private val executors = BridgeExecutors()
    /**
     * Appels actifs : un abandon ne vise que ceux-là. Les appels différés
     * (scan, permission réseau) y restent jusqu'à leur réponse réelle.
     */
    private val calls = BridgeCallLifecycle()
    /** Jeton réseau par appel : un abandon ou un timeout coupe la connexion en vol. */
    private val cancels: MutableMap<String, RequestCancellation> = ConcurrentHashMap()
    /** Future par appel : un logout ou une bascule coupe le fil, pas seulement son socket. */
    private val futures: MutableMap<String, Future<*>> = ConcurrentHashMap()

    // Mêmes objets que `AppNav` : une seule session chiffrée, un seul cache.
    // Release : graine vide (aucun hôte par défaut) ; debug seul porte l'émulateur.
    private val baseUrlSeed: String = if (BuildConfig.SERVER_HOST.isEmpty()) {
        ""
    } else {
        fr.veryslopnynotes.core.ServerConfig.baseUrl(
            BuildConfig.SERVER_SCHEME,
            BuildConfig.SERVER_HOST,
        )
    }
    internal val cleartextPolicy: CleartextPolicy =
        if (BuildConfig.DEBUG) CleartextPolicy.LOOPBACK_ONLY else CleartextPolicy.FORBID
    internal val serverStore = ServerStore(ctx, cleartextPolicy)
    internal val manuals = ManualStore(ctx)
    // #586 : cahier de cours local, dans `offline/` (donc purgé avec le cache
    // du compte). Le fichier est relu avant chaque fusion par le dépôt.
    internal val lessons = LessonNotesRepository(
        try {
            FileLessonNotesStore(
                File(ctx.filesDir, "offline/course-notes.json"),
                legacyFile = File(ctx.filesDir, "offline/cahier.json"),
            )
        } catch (_: Exception) {
            InMemoryLessonNotesStore()
        },
    )
    /** #587 : capture native, fichier temporaire privé, jamais exposé au JS. */
    internal val photos = PhotoCapture(activity)
    // #633 : fil local du professeur IA. Dans `offline/`, donc purgé avec le
    // compte à la déconnexion (I16 bis) ; l'écriture passe par la garde d'époque.
    internal val teacherChat: TeacherChatLocalStore = try {
        FileTeacherChatStore(File(ctx.filesDir, "offline/teacher_chat.json"))
    } catch (_: Exception) {
        InMemoryTeacherChatStore()
    }
    // #540 : le store englobe le CACHE (`cacheDir/attachments/`,
    // `cacheDir/exports/`) : une purge de compte efface les pièces jointes
    // téléchargées comme le cache, sans chemin de purge qui en oublie.
    private val cacheStore = try {
        LocalDataStore(FileCacheStore(File(ctx.filesDir, "offline")), ctx.cacheDir)
    } catch (_: Exception) {
        InMemoryCacheStore()
    }
    // Le constructeur du pont tourne sur le fil principal AVANT le premier
    // chargement de la WebView. Les deux stores chiffrés ouvrent le Keystore
    // (MasterKey + déchiffrement des préférences) : construits au PREMIER appel
    // du pont (fil d'exécution dédié), jamais dans ce constructeur.
    internal val sessions by lazy { SessionStores.get(ctx).also { logStorageHealth() } }
    internal val repo = SyncedRepository(cacheStore)
    internal val assignments = AssignmentsRepository(cacheStore)
    internal val discussions = DiscussionsRepository(cacheStore)
    internal val profileRepo = ProfileRepository()
    internal val accounts by lazy { AccountStore(ctx, sessions) }
    internal val llmKeys by lazy { LlmKeys.get(ctx).also { logStorageHealth() } }
    /** PRV-04 : consentement IA persistant, porte d'entrée de TOUT appel. */
    internal val aiConsent = AiConsentStore(ctx)
    /** #855 : dernier échec borné et aperçu figé du diagnostic de support. */
    internal val diagnosticState = DiagnosticState()
    internal val diagnosticPreview = DiagnosticPreviewStore()
    private val storageHealthLogged = AtomicBoolean(false)

    // #401 : l'échec du Keystore est DIT, ici (le pont), pas dans les stores :
    // le store tient le secret, la règle du dépôt est « jamais de log à côté
    // d'un secret ». Le journal ne porte QUE l'état — ni clé, ni jeton, ni
    // chemin, ni hôte. L'interface, elle, affiche le message à l'utilisateur.
    init {
        // Cooldown PERSISTANT : après un 429/G=25, un redémarrage ne doit pas
        // relancer une requête avant la fin de la fenêtre.
        ClientQueue.attachCooldown(FileCooldownStore(File(ctx.filesDir, "school-cooldown")))
        logStorageHealth()
        // #397 : le signal « session morte » a enfin un ABONNÉ — l'app. Il
        // répare par le chemin EXISTANT (`PairingRepository.logoutBlocking()` :
        // session invalidée ET cache purgé, sous le verrou de session) puis
        // l'interface renvoie à l'appairage. Avant, `reject()` ne purgeait rien :
        // le natif gardait le jeton mort et servait un cache périmé comme frais.
        // UN SEUL abonné : le job de fond NE s'abonne pas (il partage le
        // process : il remplacerait celui de l'app).
        DeviceAuth.setOnRejected { onSessionRejected() }
    }

    // Préférences matière : fichier dans `offline/`, donc la purge de compte
    // les atteint. Construit AVANT l'orchestrateur, qui les nomme.
    internal val prefsRepo = SubjectPrefsRepository(
        try {
            FileSubjectPrefsStore(File(ctx.filesDir, "offline/subject_prefs.json"))
        } catch (_: Exception) {
            InMemorySubjectPrefsStore()
        },
    )

    /**
     * UN chemin de purge, partagé par déconnexion, session morte et bascule.
     * Les étapes sont câblées dans `AccountPurgeFactory` : un store sans étape
     * rend le plan incomplet, donc rien ne se publie.
     */
    private val accountPurge: AccountPurgeRunner by lazy {
        AccountPurgeFactory.runner(
            AccountPurgeTargets(
                sessions = sessions,
                accounts = accounts,
                cacheStore = cacheStore,
                cacheRoot = ctx.cacheDir,
                manuals = manuals,
                lessons = lessons,
                teacherChat = teacherChat,
                prefs = prefsRepo,
                llmKeys = llmKeys,
                serverStore = serverStore,
                clearAiConsent = { aiConsent.clear() },
                webView = WebViewAccountData(
                    readState = { clearWebViewReadState() },
                    cache = { clearWebViewCache() },
                ),
                // Adresse de manuel déjà tentée : donnée du compte, pas un store.
                onManualPurged = { manualFailures.clear() },
            ),
        )
    }

    private val pairing by lazy {
        PairingRepository(sessions, cacheStore, accountRecorder = accounts, purge = accountPurge)
    }

    internal val revisions: RevisionKv? = try {
        FileRevisionStore(File(File(ctx.filesDir, "offline"), "revisions"))
    } catch (_: Exception) {
        null
    }

    private val appPrefs = try {
        ctx.getSharedPreferences(APP_PREFS, Context.MODE_PRIVATE)
    } catch (_: Exception) {
        null
    }

    private val restoreLock = Any()
    private val scanLock = Any()

    // Session reconstruite DANS CE PROCESS (restore ou appairage). Le dépôt
    // garde le client en mémoire ; `hasSession()` seul ne prouve pas qu'il
    // vit encore.
    @Volatile
    private var sessionReady = false

    /** Dernier profil publié (jamais persisté) : sert à éviter un aller-retour
     *  Pronote quand on a déjà la classe sous la main. */
    @Volatile
    internal var cachedProfile: UserProfile? = null

    /** Échecs de scrape récents (adresse -> millis) : ne pas repayer 35 s à
     *  chaque question quand le scraper est injoignable. */
    internal val manualFailures = ConcurrentHashMap<String, Long>()

    @Volatile
    private var pendingScanId: String? = null

    // I10 : le QR scanné (login/jeton chiffrés) reste ici. Le JS ne reçoit qu'un
    // handle et un login masqué ; `pairing.pair` le rend contre le PIN.
    private val qrHandles = QrHandle<SchoolQr>()

    private val scanLauncher = activity.registerForActivityResult(ScanContract()) { result ->
        val id = synchronized(scanLock) {
            val pending = pendingScanId
            pendingScanId = null
            pending
        } ?: return@registerForActivityResult
        // WebView fermée, déconnexion ou abandon : ne garde pas le QR (secret)
        // et libère l'appel sans répondre à une page qui n'attend plus.
        if (calls.isCancelled(id)) {
            resolve(id, JSONObject())
            return@registerForActivityResult
        }
        // #394 : le scan n'a PAS de délai JS (0 s) : une exception ici
        // laisserait la promesse PENDANTE pour toujours. Toute cause — un
        // `Error` compris — devient donc un rejet.
        try {
            val raw = result.contents
            if (raw.isNullOrBlank()) {
                resolve(id, JSONObject().put("qr", JSONObject.NULL).put("cancelled", true))
                return@registerForActivityResult
            }
            val qr = parseSchoolQr(raw)
            if (qr == null) {
                reject(id, "bad_request", "QR illisible : rescanez le code de l'établissement.")
            } else {
                resolve(
                    id,
                    JSONObject()
                        .put("cancelled", false)
                        .put(
                            "qr",
                            JSONObject()
                                .put("handle", qrHandles.remember(qr))
                                .put("login", maskLogin(qr.login))
                                .put("url", qr.url),
                        ),
                )
            }
        } catch (_: Throwable) {
            reject(id, "unknown", "Erreur native.")
        }
    }

    private val localNetworkLock = Any()

    /** Enregistrement en attente de l'autorisation Android 17. */
    private data class PendingServerSave(val requestId: String, val baseUrl: String)

    private var pendingServerSave: PendingServerSave? = null

    private val localNetworkPermission = activity.registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted -> completeLocalNetworkSave(granted) }

    /** Appel unique depuis le JS. Retour immédiat : le travail part en fond. */
    @JavascriptInterface
    fun call(requestId: String, method: String, paramsJson: String) {
        try {
            runCall(requestId, method, paramsJson)
        } catch (_: Throwable) {
            // #394 : une exception ici laisserait la promesse JS PENDANTE
            // (le pont n'a pas répondu du tout). Tout devient un rejet.
            diagnosticState.record(method, "unknown", null)
            reject(requestId, "unknown", "Erreur native.")
        }
    }

    /** Réponse précoce : le pont a déjà répondu, l'appel ne part pas sur un fil. */
    private val earlySink = object : BridgeEarlySink {
        override fun reject(requestId: String, code: String, message: String) {
            this@VsnBridge.reject(requestId, code, message)
        }

        override fun resolveOk(requestId: String) {
            resolve(requestId, JSONObject().put("ok", true))
        }

        override fun cancel(requestId: String, paramsJson: String) {
            cancelRequest(paramsJson)
        }
    }

    private fun runCall(requestId: String, method: String, paramsJson: String) {
        // #539 : la réponse ne manque JAMAIS (I10). L'admission est PURE et
        // EXÉCUTÉE par le harnais de parité : identifiant mal formé, méthode
        // inconnue, requête trop volumineuse, abandon et pont fermé répondent
        // exactement une fois, sans sortie muette.
        if (handleBridgeEarly(requestId, method, paramsJson, executors.isShutdown, earlySink)) {
            return
        }
        // Un identifiant déjà actif écraserait les entrées d'annulation et de
        // Future du premier appel : le second est refusé, pas fusionné.
        if (!calls.begin(requestId)) {
            diagnosticState.record(method, "bad_request", null)
            // Ne touche PAS à l'état du premier appel : cet identifiant lui
            // appartient encore.
            rejectEarly(requestId, "bad_request", "Appel déjà en cours.")
            return
        }
        // #404 : l'époque de session est capturée À L'ARRIVÉE de l'appel, pas
        // à son exécution : le travail part sur un autre fil, donc une écriture
        // demandée AVANT la purge de déconnexion peut être exécutée APRÈS.
        // Capturée ici, elle perd la course d'époque et son écriture est
        // abandonnée — le répertoire purgé ne ressuscite pas.
        val epoch = SessionEpoch.current()
        // Le jeton couvre TOUTE l'opération : les lectures passent par la file
        // (autre fil) et le travail réseau doit quand même être annulable.
        val cancellation = RequestCancellation()
        cancels[requestId] = cancellation
        // #876 : IA/photo/profil sont des travaux LONGS. Leur époque est
        // vérifiée avant l'envoi ET avant la livraison, et leur Future est
        // annulé avec le reste à la déconnexion.
        val work = if (method in EPOCH_GUARDED_READS) InFlight.start(requestId, epoch) else null
        work?.onCancel { cancellation.cancel() }
        // #393 : le LLM part sur SA file (bornée) : deux appels LLM simultanés
        // ne prennent plus les fils des appels ordinaires.
        var deferred = false
        val future = try {
            executors.submit(method) {
                try {
                    if (calls.isCancelled(requestId)) return@submit
                    if (work != null && !work.canSend()) throw StaleSessionRead()
                    // #394 : TOUT échec natif — un `Error` compris — devient un
                    // REJET. Sans ce filet, l'`Error` tuait le fil du worker
                    // SANS `resolve` ni `reject` : la promesse JS pendait (pour
                    // `pairing.scanQr`, dont le délai JS est 0, elle pendait
                    // POUR TOUJOURS : chargement infini, sans message).
                    val failure = bridgeCallOutcome {
                        val params = try {
                            if (paramsJson.isBlank()) JSONObject() else JSONObject(paramsJson)
                        } catch (_: org.json.JSONException) {
                            throw BridgeFailure("bad_request", "Paramètres illisibles.")
                        }
                        // null = réponse différée (scan QR, permission réseau) :
                        // l'appel RESTE actif jusqu'à sa réponse réelle, sinon
                        // un abandon ou une déconnexion ne pourrait plus l'atteindre.
                        RequestScope.with(cancellation) {
                            val result = handle(requestId, method, params, epoch)
                            if (result != null) {
                                noteDiagnosticOutcome(method, params, result)
                                if (work != null && !work.canDeliver()) throw StaleSessionRead()
                                deliver(requestId, method, epoch, result)
                            } else {
                                deferred = calls.defer(requestId)
                            }
                        }
                    }
                    // Jamais le message brut : il peut nommer un hôte ou un compte.
                    if (failure != null) {
                        diagnosticState.record(method, failure.code, null)
                        reject(requestId, failure.code, failure.message)
                    }
                } finally {
                    // Le fil est terminé dans TOUS les cas : Future et jeton
                    // réseau ne servent plus. Un appel différé, lui, reste
                    // ACTIF jusqu'à sa réponse réelle (annulation, abandon).
                    InFlight.finish(requestId)
                    cancels.remove(requestId)
                    futures.remove(requestId)
                    if (!deferred) calls.finish(requestId)
                }
            }
        } catch (t: Throwable) {
            InFlight.finish(requestId)
            calls.finish(requestId)
            cancels.remove(requestId)
            throw t
        }
        publishFuture(requestId, future)
        work?.onCancel { future.cancel(true) }
    }

    /** Publie un Future sans laisser d'entrée fantôme s'il est déjà terminé. */
    private fun publishFuture(requestId: String, future: Future<*>) {
        futures[requestId] = future
        if (future.isDone) futures.remove(requestId, future)
    }

    /**
     * Coupe les travaux de la session qui part : aucun résultat ne sera livré
     * (l'époque a changé) et aucun fil ne continue jusqu'à son plafond.
     * [except] = l'appel de logout lui-même, qui doit pouvoir répondre.
     */
    private fun cancelInFlightWork(except: String?) {
        InFlight.cancelAll(except)
        // Marque aussi les appels DIFFÉRÉS : leur réponse tardive ne doit ni
        // écrire (permission) ni être livrée à une page qui a quitté l'écran.
        calls.cancelAll(except)
        for ((id, future) in futures) {
            if (id != except) future.cancel(true)
        }
        for ((id, cancellation) in cancels) {
            if (id != except) cancellation.cancel()
        }
    }

    /**
     * Abandon JS (le JS a déjà lâché la promesse) : l'appel cible est marqué,
     * sa réponse native sera ignorée. Seuls les appels EN COURS sont visés
     * (un appel déjà terminé n'a plus rien à abandonner) : le jeu des
     * abandons ne grossit donc jamais.
     */
    private fun cancelRequest(paramsJson: String) {
        val target = try {
            JSONObject(paramsJson).optString("requestId", "")
        } catch (_: Throwable) {
            // org.json RÉCURSE : des `[` imbriqués font déborder la pile
            // (`StackOverflowError`, un `Error` : `Exception` ne le prendrait
            // pas). Un abandon malformé n'est qu'un abandon raté.
            ""
        }
        if (validBridgeId(target) && calls.cancel(target)) {
            // Le travail continue dans la file : sans ce jeton, le socket
            // établissement restait ouvert jusqu'au timeout HTTP.
            cancels[target]?.cancel()
        }
    }

    /** Fin de vie de la WebView : aucun fil ne survit à la rotation. */
    fun close() {
        InFlight.cancelAll()
        // Les appels différés ne doivent pas écrire ni répondre après la
        // destruction de leur WebView.
        calls.cancelAll()
        for (cancellation in cancels.values) cancellation.cancel()
        for (future in futures.values) future.cancel(true)
        futures.clear()
        photos.cancel()
        diagnosticPreview.clear()
        executors.shutdown()
    }

    /**
     * Livraison sous la garde d'époque : le contrôle et `resolve` sont dans la
     * MÊME section critique, donc une bascule ne peut pas se glisser entre les
     * deux. Une lecture d'une session révolue rejette, elle ne s'affiche pas.
     */
    private fun deliver(requestId: String, method: String, epoch: Long, result: JSONObject) {
        if (method !in EPOCH_GUARDED_READS) {
            resolve(requestId, result)
            return
        }
        val delivered = SessionEpoch.readIfCurrent(epoch) {
            resolve(requestId, result)
            true
        }
        if (delivered !is EpochRead.Current) throw StaleSessionRead()
    }

    private fun handle(requestId: String, method: String, p: JSONObject, epoch: Long): JSONObject? {
        if (method in EPOCH_GUARDED_READS && !SessionEpoch.isCurrent(epoch)) throw StaleSessionRead()
        // `bridge.cancel` n'arrive jamais ici : il est intercepté dans `call()`
        // (signal immédiat, hors file d'exécution).
        return when (method) {
            "app.ready" -> JSONObject().put("ok", true).put("demo", BuildConfig.DEMO_MODE)
            "app.version" -> appVersion()
            "app.theme" -> JSONObject().put("theme", theme())
            "app.setTheme" -> setTheme(p)
            "app.textSize" -> textSize()
            "app.setTextSize" -> setTextSize(p)
            "app.backState" -> setBackState(p)
            "session.status" -> sessionStatus()
            "session.restore" -> restoreSession()
            "session.logout" -> logout(requestId)
            "privacy.deleteAll" -> deleteAllData()
            "session.accounts" -> JSONObject().put("count", accounts.count())
            "pairing.scanQr" -> {
                scanQr(requestId)
                null
            }
            "pairing.pair" -> pair(p, requestId)
            "pairing.pairDemo" -> pairDemo(requestId)
            "pairing.cancel" -> cancelPairing()
            "resources.cached" -> resourceCached(p, epoch)
            "resources.load" -> resourceLoad(p, epoch)
            "resources.invalidate" -> resourceInvalidate(p)
            "resources.sync" -> resourceSync()
            "capabilities.load" -> capabilitiesJson(force = false, epoch = epoch)
            "capabilities.refresh" -> capabilitiesJson(force = true, epoch = epoch)
            "news.item" -> newsItem(p)
            "assignments.toggle" -> toggleAssignment(p)
            "assignments.attachment" -> openAttachment(p)
            "messages.list" -> messagesList(epoch)
            "messages.thread" -> messagesThread(p, epoch)
            "messages.enrich" -> messagesEnrich(p, epoch)
            "messages.reply" -> messagesReply(p)
            "messages.create" -> messagesCreate(p)
            "messages.setRead" -> messagesSetRead(p)
            "messages.delete" -> messagesDelete(p)
            "messages.recipients" -> messagesRecipients(epoch)
            "settings.get" -> settings()
            "settings.saveServer" -> saveServer(p, requestId)
            "settings.localNetwork" -> localNetworkStatus(p)
            "settings.saveManualUrl" -> saveManualUrl(p)
            "settings.dismissManualPrompt" -> dismissManualPrompt()
            "settings.subjectPrefs" -> subjectPrefs()
            "settings.saveSubject" -> saveSubject(p, epoch)
            "diagnostics.preview" -> previewDiagnostic(epoch)
            "diagnostics.share" -> shareDiagnostic(epoch)
            "lessons.list" -> lessonsList(epoch)
            "lessons.load" -> lessonsLoad(p, epoch)
            "lessons.save" -> lessonsSave(p, epoch)
            "lessons.delete" -> lessonsDelete(p, epoch)
            "lessons.setManual" -> lessonsSetManual(p)
            "lessons.addPhoto" -> lessonsAddPhoto(p, epoch)
            "data.export" -> dataExport(p, epoch)
            "llm.status" -> JSONObject().put("configured", llmKeys.isConfigured())
            "llm.setConsent" -> setAiConsent(p)
            "llm.saveKey" -> saveLlmKey(p)
            "llm.forgetKey" -> {
                // « Oubliée » seulement si le chiffré a réellement disparu :
                // une mémoire vidée seule ressusciterait au prochain lancement.
                val cleared = try {
                    llmKeys.clear() && !llmKeys.isConfigured()
                } catch (_: Exception) {
                    false
                }
                if (cleared) {
                    JSONObject().put("ok", true)
                } else {
                    JSONObject().put("ok", false)
                        .put("message", "Clé non supprimée : réessaie dans un instant.")
                }
            }
            "llm.askHomework" -> askHomework(p, epoch, requestId)
            "llm.solvePhoto" -> solveHomeworkPhoto(p, epoch, requestId)
            "llm.generateRevision" -> generateRevision(p, epoch)
            "llm.teacherTurn" -> teacherTurn(p, epoch)
            "exercises.propose" -> exercisesPropose(p)
            "exercises.help" -> exercisesHelp(p, epoch)
            "teacher.load" -> teacherLoad(epoch)
            "teacher.save" -> teacherSave(p, epoch)
            "teacher.delete" -> teacherDelete(epoch)
            "revision.list" -> revisionList()
            "revision.load" -> revisionLoad(p)
            "revision.exportPdf" -> revisionExportPdf(p)
            "profile.me" -> profileMe(epoch)
            "profile.photo" -> profilePhoto(epoch)
            else -> throw BridgeFailure("bad_request", "Méthode inconnue.")
        }
    }

    // --- Application / session -------------------------------------------------

    private fun appVersion(): JSONObject {
        val fingerprint = runCatching {
            installedCertificate()?.takeIf { it.isNotEmpty() }?.let(::certificateSha256)
        }.getOrNull()
        return JSONObject()
            .put("version", BuildConfig.VERSION_NAME)
            .put("versionCode", BuildConfig.VERSION_CODE)
            .put("fingerprint", fingerprint ?: JSONObject.NULL)
            .put("debug", BuildConfig.DEBUG)
    }

    /**
     * Certificat qui a signé l'APK INSTALLÉ, lu sur l'appareil (aucun réseau,
     * aucun service Google). API 28+ : `signingInfo` ; API 26–27 :
     * `signatures`, déprécié mais seule voie disponible.
     */
    @Suppress("DEPRECATION")
    private fun installedCertificate(): ByteArray? {
        val pm = ctx.packageManager
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        } else {
            pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNATURES)
        }
        val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else {
            info.signatures
        }
        return signers?.firstOrNull()?.toByteArray()
    }

    internal fun theme(): String = when (appPrefs?.getString(THEME_KEY, null)) {
        "LIGHT" -> "LIGHT"
        "DARK" -> "DARK"
        else -> "SYSTEM"
    }

    private fun setTheme(p: JSONObject): JSONObject {
        val next = p.string("theme")
        if (next !in setOf("SYSTEM", "LIGHT", "DARK")) {
            throw BridgeFailure("bad_request", "Thème inconnu.")
        }
        appPrefs?.edit()?.putString(THEME_KEY, next)?.apply()
        return JSONObject().put("ok", true)
    }

    /** Zoom effectif calculé AVANT le chargement de la page. */
    internal fun textZoom(): Int = TextScale.zoom(textSizePreference(), fontScale())

    private fun textSize(): JSONObject = JSONObject()
        .put("size", TextScale.wire(textSizePreference()))
        .put("zoom", textZoom())

    private fun setTextSize(p: JSONObject): JSONObject {
        val size = TextScale.parse(p.string("size"))
            ?: throw BridgeFailure("bad_request", "Taille de texte inconnue.")
        appPrefs?.edit()?.putString(TEXT_SIZE_KEY, size)?.apply()
        val zoom = textZoom()
        onTextZoom(zoom)
        return JSONObject().put("ok", true).put("size", size).put("zoom", zoom)
    }

    private fun textSizePreference(): String? = appPrefs?.getString(TEXT_SIZE_KEY, null)

    private fun fontScale(): Float = activity.resources.configuration.fontScale

    /** Le JS dit si le retour a une cible ; la décision reste côté web. */
    private fun setBackState(p: JSONObject): JSONObject {
        onBackAvailable(p.optBoolean("available", false))
        return JSONObject().put("ok", true)
    }

    internal fun sessionStatus(): JSONObject {
        val state = when {
            sessionReady -> "restored"
            sessions.hasSession() -> "offline"
            else -> "no_session"
        }
        return JSONObject().put("state", state).put("storage", storageState())
            .put("tokenSaved", !RotatedTokenWrite.failed())
    }

    private fun restoreSession(): JSONObject {
        val response = synchronized(restoreLock) {
            when (val result = pairing.restoreBlocking()) {
                is RestoreResult.Restored -> {
                    sessionReady = true
                    JSONObject().put("state", "restored").put("tokenSaved", result.tokenSaved)
                }
                RestoreResult.NoSession -> {
                    sessionReady = false
                    JSONObject().put("state", "no_session")
                }
                is RestoreResult.Incomplete -> {
                    // Rien n'a été publié : session partielle ou client sans
                    // `logged_in`/`info`. Même purge que « morte » et même
                    // renvoi à l'appairage, jamais un état « restauré ».
                    sessionReady = false
                    JSONObject().put("state", "dead").put("message", DeviceAuth.REJECTED_MESSAGE)
                        .put("sessionCleared", result.sessionCleared)
                }
                is RestoreResult.Dead -> {
                    // I16 : la session morte a déjà purgé TOUS les stores par
                    // l'orchestrateur ; le pont ne double pas la purge.
                    sessionReady = false
                    JSONObject().put("state", "dead").put("message", result.message)
                        .put("sessionCleared", result.sessionCleared)
                        .put("purgeFailed", result.purgeFailed)
                }
                RestoreResult.Offline -> {
                    sessionReady = false
                    JSONObject().put("state", "offline")
                        .put("message", "Réseau indisponible : session conservée.")
                }
            }
        }
        // #401 : l'état du stockage chiffré est PUBLIE avec le statut de la
        // session : un Keystore mort est un état dégradé (repli mémoire), pas
        // un silence — l'interface doit pouvoir le dire à l'utilisateur.
        return response.put("storage", storageState())
    }

    /**
     * L'état dégradé est journalisé UNE fois, après la construction paresseuse
     * du premier store chiffré (le Keystore ne répond qu'à ce moment-là).
     */
    private fun logStorageHealth() {
        if (SecureStorage.health() == StoreHealth.UNAVAILABLE) {
            if (storageHealthLogged.compareAndSet(false, true)) {
                Log.w(
                    TAG,
                    "Stockage chiffré indisponible : les identifiants vivent en mémoire, ils ne sont pas conservés.",
                )
            }
        }
    }

    /**
     * L'état du stockage chiffré, PUBLIE à l'interface (#401).
     *
     * `available` : le Keystore répond, les secrets sont chiffrés au repos.
     * `unavailable` : le Keystore a échoué, les secrets vivent en mémoire
     * (jamais en clair) et sont PERDUS au redémarrage — l'interface le dit.
     */
    private fun storageState(): String = SecureStorage.health().name.lowercase()

    private fun logout(requestId: String): JSONObject {
        // Le compte s'en va : tout travail long encore en vol est coupé AVANT
        // la purge, sinon une réponse du modèle arriverait après la déconnexion.
        cancelInFlightWork(except = requestId)
        sessionReady = false
        cachedProfile = null
        qrHandles.clear()
        diagnosticState.clear()
        diagnosticPreview.clear()
        // Le verrou de session sérialise la purge avec un appairage ou une
        // restauration EN VOL : aucun des deux ne peut republier l'ancien client.
        val purged = pairing.logoutBlocking()
        if (!purged.ok) {
            throw BridgeFailure(
                "unavailable",
                "Déconnexion incomplète : les données locales n'ont pas pu être effacées. Réessaie.",
            )
        }
        return JSONObject().put("ok", true)
    }

    /**
     * « Supprimer toutes mes données » : purge ORCHESTRÉE sous le verrou de
     * session, puis réponse qui nomme les stores en échec. Un échec partiel
     * n'est jamais masqué derrière un `ok:true` : l'interface liste ce qui
     * reste. Aucun identifiant de store ne porte une donnée du compte.
     */
    private fun deleteAllData(): JSONObject {
        // La demande vaut abandon de tout état en mémoire, même si un store
        // résiste : l'interface ne doit pas se croire encore connectée.
        sessionReady = false
        cachedProfile = null
        qrHandles.clear()
        diagnosticState.clear()
        diagnosticPreview.clear()
        val result = pairing.deleteAllBlocking()
        val failures = result.failed + result.missing
        return JSONObject()
            .put("ok", result.ok)
            .put("failed", JSONArray(failures.map { it.id }))
            .put(
                "message",
                if (result.ok) {
                    "Données du compte et de l’assistant supprimées ; les réglages d’interface restent."
                } else {
                    "Suppression incomplète : réessaie. Éléments restants : " +
                        failures.joinToString(", ") { it.id } + "."
                },
            )
    }

    /**
     * Session MORTE (jeton tourné par l'établissement) : la session ET le cache
     * sont purgés, par le chemin EXISTANT (`PairingRepository.logoutBlocking()`
     * — la purge part sous la garde d'époque, #364/#407).
     *
     * #397 : c'est ici que le signal était MUET. Sans cette purge, le natif
     * gardait le jeton mort et le cache continuait d'être servi comme frais —
     * l'app affichait « session expirée » par-dessus des données périmées.
     *
     * Le fil qui lève le signal est un fil de fond (dépôt, job de fond) : la
     * purge y est légitime (elle n'écrit pas sur l'UI). `sessionReady` tombe :
     * la session n'existe plus, `session.status` ne doit pas dire « restaurée ».
     */
    private fun onSessionRejected() {
        cancelInFlightWork(except = null)
        sessionReady = false
        cachedProfile = null
        qrHandles.clear()
        diagnosticState.clear()
        diagnosticPreview.clear()
        // Même purge orchestrée que la déconnexion. Échec de purge : pas de
        // canal d'erreur ici (abonné de fond) ; le prochain appairage repurge
        // et, s'il échoue, le DIT.
        val purged = pairing.logoutBlocking()
        if (!purged.ok) Log.w(TAG, "Purge de session morte incomplète.")
    }

    /**
     * I16 : le DOM storage appartient au compte courant. Le script retire
     * toutes les clés SAUF l'apparence (`vsn:theme`, `vsn:scheme`), donc un
     * futur identifiant local n'échappe pas à la purge comme l'aurait fait
     * une liste noire.
     */
    private fun clearWebViewReadState(): Boolean {
        val js = WebViewAccountStorage.clearScript()
        if (Looper.myLooper() == Looper.getMainLooper()) {
            // Appel déjà sur l'UI : le callback JS arrivera après ce message ;
            // bloquer ici deadlockerait.
            try {
                webView.evaluateJavascript(js, null)
                return true
            } catch (_: Exception) {
                return false
            }
        }
        val latch = CountDownLatch(1)
        var ok = false
        try {
            activity.runOnUiThread {
                try {
                    webView.evaluateJavascript(js) { result ->
                        ok = result?.trim('"') == "ok"
                        latch.countDown()
                    }
                } catch (_: Exception) {
                    latch.countDown()
                }
            }
        } catch (_: Exception) {
            return false
        }
        return try {
            latch.await(2, TimeUnit.SECONDS) && ok
        } catch (_: InterruptedException) {
            false
        }
    }

    /** Cache, formulaires et cookies de la coquille ; aucune donnée du compte resservie. */
    private fun clearWebViewCache(): Boolean {
        val run = {
            try {
                webView.clearCache(true)
                webView.clearFormData()
                webView.clearHistory()
                // `removeAllCookies` est asynchrone : `flush` écrit l'état vide
                // sur disque avant que le process puisse mourir.
                WebViewAccountData.clearCookies()
            } catch (_: Exception) {
                false
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return run()
        val latch = CountDownLatch(1)
        var ok = false
        try {
            activity.runOnUiThread {
                try {
                    ok = run()
                } finally {
                    latch.countDown()
                }
            }
        } catch (_: Exception) {
            return false
        }
        return try {
            latch.await(2, TimeUnit.SECONDS) && ok
        } catch (_: InterruptedException) {
            false
        }
    }

    // --- Appairage -------------------------------------------------------------

    private fun scanQr(requestId: String) {
        activity.runOnUiThread {
            synchronized(scanLock) {
                if (pendingScanId != null) {
                    reject(requestId, "unavailable", "Un scan est déjà en cours.")
                    return@runOnUiThread
                }
                pendingScanId = requestId
            }
            try {
                scanLauncher.launch(
                    ScanOptions().apply {
                        setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                        setPrompt("Scannez le QR de l'établissement")
                        setBeepEnabled(false)
                        setBarcodeImageEnabled(false)
                        setOrientationLocked(true)
                    },
                )
            } catch (_: Throwable) {
                // Même un `Error` : le scan n'a PAS de délai JS, une exception
                // qui s'échapperait laisserait la promesse PENDANTE (#394).
                synchronized(scanLock) { pendingScanId = null }
                reject(requestId, "unavailable", "Scan indisponible sur cet appareil.")
            }
        }
    }

    // --- Réseau local (Android 17) ---------------------------------------------

    /**
     * Android 17 protège les sockets du réseau local par `ACCESS_LOCAL_NETWORK`.
     * La porte ne vise QUE les hôtes locaux : boucle locale, domaine public et
     * HTTPS normal gardent leur comportement, et une plateforme antérieure ne
     * demande rien.
     */
    internal fun localNetworkPermissionRequired(baseUrl: String): Boolean =
        Build.VERSION.SDK_INT >= LOCAL_NETWORK_API &&
            ServerConfig.isLocalNetworkUrl(baseUrl) &&
            ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.ACCESS_LOCAL_NETWORK,
            ) != PackageManager.PERMISSION_GRANTED

    /**
     * Demande l'autorisation D'EXÉCUTION et répond plus tard (`null` = réponse
     * différée) : l'adresse n'est écrite qu'après un accord explicite.
     */
    internal fun requestLocalNetworkPermission(requestId: String, baseUrl: String): JSONObject? {
        synchronized(localNetworkLock) {
            if (pendingServerSave != null) {
                return JSONObject().put("ok", false)
                    .put("message", LOCAL_NETWORK_BUSY)
            }
            pendingServerSave = PendingServerSave(requestId, baseUrl)
        }
        activity.runOnUiThread {
            try {
                localNetworkPermission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
            } catch (_: Throwable) {
                failLocalNetworkSave()
            }
        }
        return null
    }

    private fun completeLocalNetworkSave(granted: Boolean) {
        val pending = synchronized(localNetworkLock) {
            val value = pendingServerSave
            pendingServerSave = null
            value
        } ?: return
        // Appel abandonné ou pont fermé : aucune écriture après coup. La
        // réponse (si la page vit encore) est ignorée, les entrées libérées.
        if (calls.isCancelled(pending.requestId)) {
            resolve(pending.requestId, JSONObject())
            return
        }
        if (!granted) {
            resolve(pending.requestId, JSONObject().put("ok", false).put("message", LOCAL_NETWORK_DENIED))
            return
        }
        try {
            resolve(pending.requestId, this.completeServerSave(pending.baseUrl))
        } catch (_: Throwable) {
            reject(pending.requestId, "unknown", LOCAL_NETWORK_UNAVAILABLE)
        }
    }

    private fun failLocalNetworkSave() {
        val pending = synchronized(localNetworkLock) {
            val value = pendingServerSave
            pendingServerSave = null
            value
        } ?: return
        resolve(pending.requestId, JSONObject().put("ok", false).put("message", LOCAL_NETWORK_UNAVAILABLE))
    }

    private fun pair(p: JSONObject, requestId: String): JSONObject {
        val handle = bounded(p.string("handle"), QrHandle.HANDLE_MAX_CHARS)
        if (handle.isEmpty()) throw BridgeFailure("bad_request", "QR et PIN requis.")
        val pin = bounded(p.string("pin"), PairingRepository.PIN_MAX_CHARS)
        if (pin.isEmpty()) throw BridgeFailure("bad_request", "PIN requis.")
        val qr = qrHandles.lookup(handle)
            ?: throw BridgeFailure("bad_request", "QR expiré : rescane le code de l'établissement.")
        // Une bascule remplace la session : le travail de l'ancienne n'a plus
        // le droit de livrer, et son fil ne continue pas pendant l'authentification.
        cancelInFlightWork(except = requestId)
        // Même verrou que la restauration : un appairage et un restore
        // concurrents écriraient deux sessions dans le même store.
        val result = synchronized(restoreLock) {
            pairing.pairBlocking(PairingInput(qr = qr, pin = pin))
        }
        return when (result) {
            is PairingResult.Ok -> {
                sessionReady = true
                cachedProfile = null
                qrHandles.clear()
                diagnosticPreview.clear()
                // I16 : `PairingRepository` a purgé TOUS les stores du compte
                // précédent avant de publier le nouveau client.
                // #397 : le compte appairé est ENREGISTRÉ et devient COURANT
                // par le dépôt, DANS la section critique de session : un échec
                // de commit annule l'appairage au lieu de laisser un compte
                // inconnu. L'id est celui de la ressource client (jamais le
                // login, jamais le jeton).
                JSONObject().put("ok", true)
            }
            is PairingResult.Err -> JSONObject()
                .put("ok", false)
                .put("code", result.code)
                // Jamais le message de la couche `data` : il peut nommer l'hôte
                // de l'établissement (adresse interne, port) (#396). Le pont
                // choisit la phrase : bornée, sans hôte ni IP.
                .put("message", pairingFailureMessage(result.code))
        }
    }

    /**
     * Connexion à l'établissement de DÉMONSTRATION : un clic, sans QR ni PIN.
     *
     * Même verrou que l'appairage et la restauration : une seule session à la
     * fois dans le process. Le pont ne renvoie que le CODE d'échec et une
     * phrase choisie par lui — jamais le message brut d'une exception, qui
     * pourrait nommer l'hôte (I10, #396).
     */
    private fun pairDemo(requestId: String): JSONObject {
        // DAT-06 : la release ne peut pas ouvrir ce compte. Le bouton web est
        // déjà masqué par `app.ready`, mais le pont est l'autorité.
        if (!BuildConfig.DEMO_MODE) {
            throw BridgeFailure("unavailable", "Connexion démo disponible uniquement en build de développement.")
        }
        cancelInFlightWork(except = requestId)
        val result = synchronized(restoreLock) {
            pairing.pairDemoBlocking()
        }
        return when (result) {
            is PairingResult.Ok -> {
                sessionReady = true
                cachedProfile = null
                diagnosticPreview.clear()
                JSONObject().put("ok", true)
            }
            is PairingResult.Err -> JSONObject()
                .put("ok", false)
                .put("code", result.code)
                .put("message", pairingFailureMessage(result.code))
        }
    }

    private fun cancelPairing(): JSONObject {
        qrHandles.clear()
        val id = synchronized(scanLock) {
            val pending = pendingScanId
            pendingScanId = null
            pending
        }
        id?.let { resolve(it, JSONObject().put("qr", JSONObject.NULL).put("cancelled", true)) }
        return JSONObject().put("ok", true)
    }


    // --- Utilitaires -----------------------------------------------------------

    internal fun currentBaseUrl(): String = serverStore.baseUrl(baseUrlSeed)

    internal fun cacheKey(key: String): String? = when (key) {
        "grades" -> CachePolicy.GRADES
        "assignments" -> CachePolicy.ASSIGNMENTS
        "timetable" -> CachePolicy.TIMETABLE
        "discussions" -> CachePolicy.DISCUSSIONS
        "news" -> CachePolicy.NEWS
        "canteen" -> CachePolicy.MENUS
        "attendance" -> CachePolicy.ATTENDANCE
        "punishments" -> CachePolicy.PUNISHMENTS
        "alerts" -> CachePolicy.SECURITY_ALERTS
        "capabilities" -> CachePolicy.CAPABILITIES
        else -> null
    }

    /** `null` = lancement demandé ; sinon le refus à remonter au JS. */
    internal fun openFile(file: File, mime: String): String? {
        val authority = attachmentProviderAuthority(BuildConfig.APPLICATION_ID)
        val uri = FileProvider.getUriForFile(activity, authority, file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        // Sans `<queries>` cette résolution rendrait toujours null (API 30+).
        viewerLaunchError(intent.resolveActivity(activity.packageManager) != null)?.let { return it }
        activity.runOnUiThread {
            try {
                activity.startActivity(intent)
            } catch (_: Exception) {
                // Course avec la désinstallation du seul ouvreur : rien à afficher.
            }
        }
        return null
    }

    /** `null` = le sélecteur de partage a été lancé ; sinon le refus lisible. */
    internal fun shareFile(file: File, mime: String, title: String): String? {
        val uri = try {
            FileProvider.getUriForFile(
                activity,
                attachmentProviderAuthority(BuildConfig.APPLICATION_ID),
                file,
            )
        } catch (_: Exception) {
            return "Export préparé, mais le partage Android est indisponible."
        }
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.runOnUiThread {
            try {
                activity.startActivity(Intent.createChooser(send, title))
            } catch (_: Exception) {
                // Aucun sélecteur : l'utilisateur peut réessayer, rien n'est perdu.
            }
        }
        return null
    }

    /** Refuse un travail dont la session a changé AVANT l'appel réseau. */
    internal fun ensureCurrent(epoch: Long) {
        if (!SessionEpoch.isCurrent(epoch)) throw StaleSessionRead()
    }

    /**
     * Client LLM du travail en cours : époque vérifiée avant l'envoi et client
     * annulé avec l'appel (logout, abandon, timeout) pour couper le socket.
     */
    internal fun llmForCall(epoch: Long, timeoutMs: Long): OpenRouterLlm {
        ensureCurrent(epoch)
        // Défense en profondeur : même un futur appelant qui aurait lu la clé
        // avant ne peut pas ouvrir de socket sans consentement à jour.
        if (!aiConsent.allowsAi()) throw BridgeFailure("consent", AI_CONSENT_REQUIRED_MESSAGE)
        val llm = OpenRouterLlm(timeoutMs = timeoutMs)
        RequestScope.current()?.onCancel(llm::cancel)
        return llm
    }

    /** Attend un callback de dépôt (toujours livré sur le thread principal). */
    internal fun <T> await(
        timeoutMs: Long = BridgeTimeouts.AWAIT_DEFAULT_MS,
        start: ((T) -> Unit) -> Unit,
    ): T? {
        val latch = CountDownLatch(1)
        val holder = arrayOfNulls<Any?>(1)
        try {
            start { value ->
                holder[0] = value
                latch.countDown()
            }
        } catch (e: BridgeFailure) {
            throw e
        } catch (_: Exception) {
            return null
        }
        val cancellation = RequestScope.current()
        return when (BridgeWait.await(latch, timeoutMs, cancellation)) {
            AwaitOutcome.DONE -> {
                @Suppress("UNCHECKED_CAST")
                holder[0] as T?
            }
            // Timeout de l'APPELANT : le travail natif n'est pas laissé tourner
            // (il garderait un socket et le fil de la file).
            AwaitOutcome.TIMED_OUT -> {
                cancellation?.cancel()
                null
            }
            // Abandon déjà propagé : le socket est coupé, le fil rend la main.
            AwaitOutcome.CANCELLED -> null
        }
    }

    /**
     * Étape réelle d'un appel long, poussée au JS sur le thread principal.
     * Ce n'est PAS une interface `@JavascriptInterface` : le seul point
     * d'entrée reste `call`, et le JS ignore un identifiant qu'il n'attend pas.
     */
    internal fun emitProgress(requestId: String?, phase: String, sources: Int = -1, chars: Int = -1) {
        if (requestId.isNullOrEmpty() || !validBridgeId(requestId)) return
        val payload = JSONObject().put("phase", phase.take(24))
        if (sources >= 0) payload.put("sources", sources)
        if (chars >= 0) payload.put("chars", chars)
        postJs(
            "window.__vsnProgress && window.__vsnProgress(${JSONObject.quote(requestId)}, " +
                "${JSONObject.quote(payload.toString())})",
        )
    }

    private fun resolve(requestId: String, result: JSONObject) {
        // `finish` rend true quand l'appel a été abandonné : sa réponse ne
        // part pas, mais ses entrées sont libérées (y compris pour un différé).
        if (calls.finish(requestId)) return
        postJs(
            "window.__vsnResolve(${JSONObject.quote(requestId)}, " +
                "${JSONObject.quote(result.toString())})",
        )
    }

    /** Réponse précoce d'un identifiant qui appartient à un AUTRE appel. */
    private fun rejectEarly(requestId: String, code: String, message: String) {
        try {
            postReject(requestId, code, message)
        } catch (_: Throwable) {
            // Même filet que `reject` : l'expiration JS reste le recours.
        }
    }

    /**
     * Réponse d'échec : elle ne doit JAMAIS échouer.
     *
     * C'est le DERNIER filet du pont : si le rejet lui-même plante (mémoire
     * épuisée), on l'avale plutôt que de laisser l'exception remonter — un
     * `Error` ici tuerait le fil du worker SANS réponse et la promesse JS
     * pendrait (#394). Le délai JS reste le filet de sécurité.
     */
    private fun reject(requestId: String, code: String, message: String) {
        if (calls.finish(requestId)) return
        rejectEarly(requestId, code, message)
    }

    private fun postReject(requestId: String, code: String, message: String) {
        // Borné : aucune exception brute, aucun hôte, aucun secret.
        val error = JSONObject()
            .put("code", code)
            .put("message", message.replace('\n', ' ').take(200))
        postJs(
            "window.__vsnReject(${JSONObject.quote(requestId)}, " +
                "${JSONObject.quote(error.toString())})",
        )
    }

    private fun postJs(script: String) {
        main.post {
            try {
                webView.evaluateJavascript(script, null)
            } catch (_: Throwable) {
                // WebView détruite (ou `Error` inattendu) : la promesse JS
                // expirera d'elle-même.
            }
        }
    }

    /** Session morte = code dédié, seule façon de déclencher la porte JS. */
    internal fun sessionOrThrow(error: String?) {
        if (error == DeviceAuth.REJECTED_MESSAGE) {
            throw BridgeFailure("auth_required", error)
        }
    }

    internal fun bounded(value: String, max: Int): String {
        val trimmed = value.trim()
        if (trimmed.length > max) throw BridgeFailure("bad_request", "Champ trop long.")
        return trimmed
    }

    internal fun JSONObject.string(key: String): String =
        if (isNull(key)) "" else optString(key, "")

    companion object {
        private const val APP_PREFS = "settings"
        private const val THEME_KEY = "theme"
        private const val TEXT_SIZE_KEY = "text_size"

        /** Android 17 : première version qui protège les sockets du réseau local. */
        private const val LOCAL_NETWORK_API = 37

        private const val LOCAL_NETWORK_DENIED =
            "Accès au réseau local refusé : l’adresse n’a pas été enregistrée. " +
                "Autorise « Réseau local » dans Réglages Android > Applications > " +
                "VerySlopyNyNotes > Autorisations, puis réessaie."
        private const val LOCAL_NETWORK_BUSY =
            "Enregistrement déjà en cours : réponds à la demande d’autorisation."
        private const val LOCAL_NETWORK_UNAVAILABLE =
            "Autorisation du réseau local indisponible : l’adresse n’a pas été enregistrée."

        /** Journal du pont (jamais de secret : cf. le `init` de la classe). */
        private const val TAG = "vsn-bridge"

        /** Après un échec de scrape, on ne réessaie pas à chaque question. */
        internal const val MANUAL_RETRY_MS = 10 * 60 * 1000L
    }
}

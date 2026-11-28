// PronoteParityMain.kt — pilote JSON du harnais de parité protocole.
//
// OUTIL DE TEST uniquement : compilé par `tests/unit/kotlin-pronote-parity.test.ts` (jamais Gradle, jamais l'APK).
//
// Protocole : une opération JSON par ligne sur stdin, une réponse par ligne sur stdout.
package fr.veryslopnynotes.pronoteparity

import fr.veryslopnynotes.pronote.Attachment
import fr.veryslopnynotes.pronote.AttachmentUrl
import fr.veryslopnynotes.pronote.Communication
import fr.veryslopnynotes.pronote.CookieJar
import fr.veryslopnynotes.pronote.DecryptionChange
import fr.veryslopnynotes.pronote.Encryption
import fr.veryslopnynotes.pronote.ExpiredObject
import fr.veryslopnynotes.pronote.HttpSession
import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import fr.veryslopnynotes.pronote.KeepAlive
import fr.veryslopnynotes.pronote.MAX_RESPONSE_BYTES
import fr.veryslopnynotes.pronote.Period
import fr.veryslopnynotes.pronote.PronoteAPIError
import fr.veryslopnynotes.pronote.PronoteClientLike
import fr.veryslopnynotes.pronote.RequestCancellation
import fr.veryslopnynotes.pronote.RequestOpts
import fr.veryslopnynotes.pronote.enBytes
import fr.veryslopnynotes.pronote.gzipInput
import fr.veryslopnynotes.pronote.hexToBytes
import fr.veryslopnynotes.pronote.jsNumber
import fr.veryslopnynotes.pronote.md5
import fr.veryslopnynotes.pronote.prepareOnglets
import fr.veryslopnynotes.pronote.sha256HexUpper
import fr.veryslopnynotes.pronote.toHexLower
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun JVal.Obj.num(key: String): Double? = (fields[key] as? JVal.Num)?.value

private fun JVal.Obj.bool(key: String): Boolean? = (fields[key] as? JVal.Bool)?.value

private fun JVal.Obj.obj(key: String): JVal.Obj? = fields[key] as? JVal.Obj

private fun JVal.Obj.arr(key: String): List<JVal>? = (fields[key] as? JVal.Arr)?.items

private fun err(name: String, message: String?): JVal.Obj = JVal.Obj(
    linkedMapOf("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu")),
)

private fun ok(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

/**
 * Le nombre de l'opération, en TEXTE décimal (`"1e19"`, `"-0"`).
 *
 * Un nombre JSON ne sait pas porter `-0` (`JSON.stringify(-0)` vaut `"0"`) :
 * le texte, lui, passe tel quel — et il ne dépend d'aucun formatage.
 */
private fun numberText(op: JVal.Obj, key: String = "value"): Double =
    (op.str(key) ?: "0").toDouble()

/** Octets alloués par le fil courant, `-1` si la JVM ne mesure pas (hors HotSpot). */
private fun allocatedBytes(): Long = try {
    val bean = java.lang.management.ManagementFactory.getThreadMXBean()
    if (bean is com.sun.management.ThreadMXBean) bean.currentThreadAllocatedBytes else -1L
} catch (_: Throwable) {
    -1L
}

/** Client minimal : une pièce jointe n'a besoin que du site et de la session. */
private class AttachmentClient(override val communication: Communication) : PronoteClientLike {
    override fun post(functionName: String, onglet: Double?, data: Map<String, JVal>?): JVal =
        throw UnsupportedOperationException("pilote: post interdit")

    override val attributes: Map<String, String> = emptyMap()

    override val funcOptions: JVal = JVal.Null

    override val periods: List<Period> = emptyList()

    override val infoId: String? = null

    override fun getWeek(date: java.time.LocalDateTime): Int = 0
}

private class Driver {
    private var nextId = 1
    private val jars = mutableMapOf<Int, CookieJar>()
    private val sessions = mutableMapOf<Int, HttpSession>()
    private val comms = mutableMapOf<Int, Communication>()
    private val pending = mutableMapOf<Int, Pending>()

    private class Pending(val done: CountDownLatch, val cancellation: RequestCancellation) {
        @Volatile
        var line: String? = null
    }

    private fun alloc(): Int = nextId++

    private fun requestOpts(op: JVal.Obj, cancellation: RequestCancellation? = null): RequestOpts {
        val opts = op.obj("opts")
        return RequestOpts(
            params = opts?.obj("params")?.fields?.mapValues { (_, v) -> (v as JVal.Str).value },
            headers = opts?.obj("headers")?.fields?.mapValues { (_, v) -> (v as JVal.Str).value },
            json = opts?.fields?.get("json"),
            data = opts?.obj("data")?.fields?.mapValues { (_, v) -> (v as? JVal.Str)?.value },
            deadlineMs = opts?.num("deadlineMs")?.toLong(),
            cancellation = cancellation,
            expectedOrigin = opts?.str("expectedOrigin"),
        )
    }

    private fun httpAnswer(res: fr.veryslopnynotes.pronote.HttpResponse): JVal.Obj = ok(
        "status" to JVal.Num(res.status.toDouble()),
        "ok" to JVal.Bool(res.ok),
        "url" to JVal.Str(res.url),
        "headers" to JVal.Obj(
            LinkedHashMap(res.headers.mapValues { (_, vs) -> JVal.Arr(vs.map { JVal.Str(it) }) as JVal }),
        ),
        "text" to JVal.Str(res.text),
    )

    private fun httpRequest(op: JVal.Obj, cancellation: RequestCancellation? = null): JVal.Obj {
        val session = sessions[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
        return httpAnswer(
            session.request(
                op.str("method") ?: "GET",
                op.str("url") ?: "",
                requestOpts(op, cancellation),
            ),
        )
    }

    fun run(op: JVal.Obj): JVal {
        return when (op.str("op")) {
            "jsonEcho" -> Json.parse(op.str("text") ?: throw IllegalArgumentException("opération inconnue : ${op.str("op")}"))
            // Le rendu doit être IDENTIQUE à `JSON.stringify` : c'est lui qui
            // décide de la forme de la décimale (entier court, plat, exponentiel).
            "jsNumber" -> ok("text" to JVal.Str(jsNumber(numberText(op))))
            "md5" -> ok("hex" to JVal.Str(md5((op.str("dataHex") ?: "").hexToBytes()).toHexLower()))
            "sha256" -> ok("hex" to JVal.Str(sha256HexUpper(op.str("text") ?: "")))
            "aes" -> {
                val enc = Encryption()
                enc.aesKey = (op.str("keyHex") ?: "").hexToBytes()
                enc.aesIv = (op.str("ivHex") ?: "").hexToBytes()
                val data = (op.str("dataHex") ?: "").hexToBytes()
                if (op.str("mode") == "decrypt") {
                    ok("hex" to JVal.Str(enc.aesDecrypt(data).toHexLower()))
                } else {
                    ok("hex" to JVal.Str(enc.aesEncrypt(data).toHexLower()))
                }
            }
            "aesDefaults" -> {
                // Clé/IV par défaut (md5(vide), zéros) : déterministe des deux côtés.
                val enc = Encryption()
                val data = (op.str("dataHex") ?: "").hexToBytes()
                if (op.str("mode") == "decrypt") {
                    ok("hex" to JVal.Str(enc.aesDecrypt(data).toHexLower()))
                } else {
                    ok("hex" to JVal.Str(enc.aesEncrypt(data).toHexLower()))
                }
            }
            "aesSetIvNull" -> {
                val enc = Encryption()
                enc.aesIvTemp = (op.str("tempHex") ?: "").hexToBytes()
                enc.aesSetIv(null)
                ok("iv" to JVal.Str(enc.aesIv.toHexLower()))
            }
            "aesIvTemp" -> {
                // Le temporaire aléatoire, pour prouver qu'on peut le fixer.
                ok("hex" to JVal.Str(Encryption().aesIvTemp.toHexLower()))
            }
            "rsa" -> ok("hex" to JVal.Str(Encryption().rsaEncrypt((op.str("dataHex") ?: "").hexToBytes()).toHexLower()))
            // RSA brut (sans bourrage) : le test fournit le bloc EM complet
            // (donc déterministe) et revérifie l'exponentiation par lui-même —
            // c'est ce qui prouve la clé + le moteur JCE, le bourrage PKCS#1
            // aléatoire étant inverifiable hors serveur (voir le test).
            "rsaNoPad" -> {
                val spec = java.security.spec.RSAPublicKeySpec(Encryption.RSA_1024_MODULUS, Encryption.RSA_1024_EXPONENT)
                val publicKey = java.security.KeyFactory.getInstance("RSA").generatePublic(spec)
                val cipher = javax.crypto.Cipher.getInstance("RSA/ECB/NoPadding")
                cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, publicKey)
                ok("hex" to JVal.Str(cipher.doFinal((op.str("emHex") ?: "").hexToBytes()).toHexLower()))
            }
            // Constantes de la clé, pour prouver qu'elles arrivent intactes
            // (le bourrage aléatoire interdit toute autre comparaison exacte).
            "rsaKey" -> ok(
                "n" to JVal.Str(Encryption.RSA_1024_MODULUS.toString()),
                "e" to JVal.Str(Encryption.RSA_1024_EXPONENT.toString()),
            )
            "hexToBytes" -> ok("hex" to JVal.Str((op.str("hex") ?: "").hexToBytes().toHexLower()))
            // Hiérarchie d'erreur : le contrat documenté est
            // `catch (e: PronoteAPIError)` — il doit attraper `ExpiredObject`
            // (comme la référence, où `ExpiredObject extends PronoteAPIError`).
            "errorHierarchy" -> {
                val e = ExpiredObject("objet d'une session précédente")
                val caught = try {
                    throw e
                } catch (err: PronoteAPIError) {
                    err.javaClass.simpleName
                } catch (err: Exception) {
                    "NON-CATCHÉ-PAR-PronoteAPIError"
                }
                ok(
                    "name" to JVal.Str(e.javaClass.simpleName),
                    "caughtAs" to JVal.Str(caught),
                )
            }
            "enBytes" -> ok("hex" to JVal.Str(enBytes(op.str("text") ?: "").toHexLower()))
            "prepareOnglets" -> ok(
                "value" to JVal.Arr(prepareOnglets(op.fields["value"]).map { JVal.Num(it) }),
            )
            "parseHtml" -> {
                val comm = Communication("http://127.0.0.1/x", null, false)
                try {
                    val attrs = comm.parseHtml(op.str("html") ?: "")
                    ok(
                        "ok" to JVal.Bool(true),
                        "attrs" to JVal.Obj(LinkedHashMap(attrs.mapValues { (_, v) -> JVal.Str(v) as JVal })),
                    )
                } catch (e: Exception) {
                    ok("ok" to JVal.Bool(false), "error" to JVal.Str(e.javaClass.simpleName))
                }
            }
            "cookieNew" -> {
                val sid = alloc()
                jars[sid] = CookieJar()
                ok("sid" to JVal.Num(sid.toDouble()))
            }
            "cookieSet" -> {
                val jar = jars[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                jar.setCookie(op.str("header") ?: "", op.str("url") ?: "")
                ok("ok" to JVal.Bool(true))
            }
            "cookieGet" -> {
                val jar = jars[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                ok("value" to JVal.Str(jar.getCookieString(op.str("url") ?: "")))
            }
            "httpCookieSet" -> {
                val session = sessions[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                session.jar.setCookie(op.str("header") ?: "", op.str("url") ?: "")
                ok("ok" to JVal.Bool(true))
            }
            "httpNew" -> {
                val sid = alloc()
                val headers = op.obj("headers")?.fields?.mapValues { (_, v) -> (v as JVal.Str).value } ?: emptyMap()
                sessions[sid] = HttpSession(headers)
                ok("sid" to JVal.Num(sid.toDouble()))
            }
            "httpReq" -> httpRequest(op)
            "httpReqAsync" -> {
                val rid = alloc()
                val cancellation = RequestCancellation()
                val slot = Pending(CountDownLatch(1), cancellation)
                pending[rid] = slot
                Thread({
                    slot.line = try {
                        Json.stringify(httpRequest(op, cancellation))
                    } catch (e: Exception) {
                        Json.stringify(err(e.javaClass.simpleName, e.message))
                    }
                    slot.done.countDown()
                }, "parity-http-$rid").apply { isDaemon = true }.start()
                ok("rid" to JVal.Num(rid.toDouble()))
            }
            "httpAwait" -> {
                val rid = (op.num("rid") ?: 0.0).toInt()
                val slot = pending[rid] ?: throw IllegalArgumentException("pilote: rid inconnu")
                val timeout = (op.num("timeoutMs") ?: 30_000.0).toLong()
                if (!slot.done.await(timeout, TimeUnit.MILLISECONDS)) {
                    ok("pending" to JVal.Bool(true))
                } else {
                    pending.remove(rid)
                    ok("pending" to JVal.Bool(false), "line" to JVal.Str(slot.line ?: ""))
                }
            }
            "httpCancelReq" -> {
                val rid = (op.num("rid") ?: 0.0).toInt()
                val slot = pending[rid]
                slot?.cancellation?.cancel()
                ok(
                    "ok" to JVal.Bool(true),
                    "found" to JVal.Bool(slot != null),
                    "cancelled" to JVal.Bool(slot?.cancellation?.isCancelled == true),
                )
            }
            "httpSeq" -> {
                // N requêtes séquentielles sur la MÊME session : le
                // serveur factice doit voir UN SEUL port distant si le socket
                // retourne au cache keep-alive. Renvoie les statuts (sanity).
                val session = sessions[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                val url = op.str("url") ?: ""
                val n = (op.num("n") ?: 0.0).toInt()
                val statuses = (1..n).map { session.get(url).status }
                ok("statuses" to JVal.Arr(statuses.map { JVal.Num(it.toDouble()) }))
            }
            "httpDownload" -> {
                // Le corps part sur DISQUE : la réponse ne doit porter aucun
                // octet, et un dépassement ne laisse pas de fichier partiel.
                val session = sessions[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                val dest = java.io.File(op.str("path") ?: throw IllegalArgumentException("pilote: path absent"))
                val maxBytes = op.num("maxBytes")?.toInt() ?: MAX_RESPONSE_BYTES
                try {
                    val size = session.download(op.str("url") ?: "", dest, maxBytes = maxBytes)
                    ok(
                        "ok" to JVal.Bool(true),
                        "size" to JVal.Num(size.toDouble()),
                        "exists" to JVal.Bool(dest.exists()),
                    )
                } catch (e: Exception) {
                    ok(
                        "ok" to JVal.Bool(false),
                        "error" to JVal.Str(e.javaClass.simpleName),
                        "message" to JVal.Str(e.message ?: ""),
                        "httpStatus" to JVal.Num((e as? PronoteAPIError)?.httpStatus?.toDouble() ?: -1.0),
                        "exists" to JVal.Bool(dest.exists()),
                    )
                }
            }
            "attachmentUrl" -> {
                val url = AttachmentUrl.fetchable(
                    op.str("site") ?: throw IllegalArgumentException("pilote: site absent"),
                    op.num("type") ?: 0.0,
                    op.str("ref") ?: "",
                )
                ok("url" to JVal.Str(url))
            }
            "attachmentFetch" -> {
                // Vraie `Attachment` (garde d'origine + téléchargement réel) :
                // le pilote prouve le refus AVANT réseau, pas seulement la garde.
                val comm = Communication(op.str("site") ?: throw IllegalArgumentException("pilote: site absent"), null, false)
                val payload = Json.parse(op.str("json") ?: "{}")
                val attachment = Attachment(AttachmentClient(comm), payload)
                val dest = java.io.File(op.str("path") ?: throw IllegalArgumentException("pilote: path absent"))
                val maxBytes = op.num("maxBytes")?.toInt() ?: MAX_RESPONSE_BYTES
                try {
                    val size = attachment.download(dest, maxBytes = maxBytes)
                    ok(
                        "ok" to JVal.Bool(true),
                        "size" to JVal.Num(size.toDouble()),
                        "exists" to JVal.Bool(dest.exists()),
                    )
                } catch (e: Exception) {
                    ok(
                        "ok" to JVal.Bool(false),
                        "error" to JVal.Str(e.javaClass.simpleName),
                        "message" to JVal.Str(e.message ?: ""),
                        "httpStatus" to JVal.Num((e as? PronoteAPIError)?.httpStatus?.toDouble() ?: -1.0),
                        "exists" to JVal.Bool(dest.exists()),
                    )
                }
            }
            "jsonSize" -> {
                val value = Json.parse(op.str("text") ?: "")
                ok(
                    "size" to JVal.Num(Json.utf8Size(value).toDouble()),
                    "utf8" to JVal.Num(Json.stringify(value).toByteArray(Charsets.UTF_8).size.toDouble()),
                    "length" to JVal.Num(Json.utf8ByteLength(op.str("raw") ?: "").toDouble()),
                )
            }
            "jsonBench" -> {
                // Mesure du COÛT de traitement d'un payload déjà en mémoire :
                // allocations du fil courant et durée. Échauffement AVANT la
                // mesure (chargement de classes, JIT).
                val text = op.str("text") ?: throw IllegalArgumentException("pilote: text absent")
                val iterations = (op.num("iterations") ?: 5.0).toInt().coerceIn(1, 50)
                repeat(2) { Json.parse(text) }
                val value = Json.parse(text)
                repeat(2) { Json.utf8Size(value); Json.stringify(value) }
                val supported = allocatedBytes() >= 0L
                var a0 = allocatedBytes()
                var t0 = System.nanoTime()
                repeat(iterations) { Json.parse(text) }
                val parseNs = (System.nanoTime() - t0) / iterations
                val parseBytes = (allocatedBytes() - a0) / iterations
                a0 = allocatedBytes()
                t0 = System.nanoTime()
                repeat(iterations) { Json.utf8Size(value) }
                val sizeNs = (System.nanoTime() - t0) / iterations
                val sizeBytes = (allocatedBytes() - a0) / iterations
                a0 = allocatedBytes()
                t0 = System.nanoTime()
                repeat(iterations) { Json.stringify(value) }
                val stringifyNs = (System.nanoTime() - t0) / iterations
                val stringifyBytes = (allocatedBytes() - a0) / iterations
                ok(
                    "supported" to JVal.Bool(supported),
                    "parseBytes" to JVal.Num(parseBytes.toDouble()),
                    "parseNs" to JVal.Num(parseNs.toDouble()),
                    "sizeBytes" to JVal.Num(sizeBytes.toDouble()),
                    "sizeNs" to JVal.Num(sizeNs.toDouble()),
                    "stringifyBytes" to JVal.Num(stringifyBytes.toDouble()),
                    "stringifyNs" to JVal.Num(stringifyNs.toDouble()),
                    "size" to JVal.Num(Json.utf8Size(value).toDouble()),
                    "utf8" to JVal.Num(Json.stringify(value).toByteArray(Charsets.UTF_8).size.toDouble()),
                )
            }
            "httpBench" -> {
                // Coût d'une réponse HTTP COMPLÈTE (corps compris), sans
                // transporter le corps dans la réponse du pilote.
                val session = sessions[(op.num("sid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: sid inconnu")
                val url = op.str("url") ?: throw IllegalArgumentException("pilote: url absent")
                val iterations = (op.num("iterations") ?: 5.0).toInt().coerceIn(1, 50)
                session.get(url)
                val a0 = allocatedBytes()
                val t0 = System.nanoTime()
                var total = 0L
                repeat(iterations) { total += session.get(url).text.length }
                val ns = (System.nanoTime() - t0) / iterations
                val bytes = (allocatedBytes() - a0) / iterations
                ok(
                    "supported" to JVal.Bool(allocatedBytes() >= 0L),
                    "bytes" to JVal.Num(bytes.toDouble()),
                    "ns" to JVal.Num(ns.toDouble()),
                    "textLength" to JVal.Num((total / iterations).toDouble()),
                )
            }
            "gzipReads" -> {
                // Nombre d'appels de lecture SOUS le décompresseur : un tampon
                // d'entrée trop petit multiplie les appels d'inflation.
                val raw = java.util.Base64.getDecoder().decode(op.str("b64") ?: "")
                var reads = 0
                val counting = object : java.io.FilterInputStream(java.io.ByteArrayInputStream(raw)) {
                    override fun read(): Int {
                        reads++
                        return super.read()
                    }

                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        reads++
                        return super.read(b, off, len)
                    }
                }
                val out = gzipInput(counting).use { it.readBytes() }
                ok(
                    "bytes" to JVal.Num(out.size.toDouble()),
                    "reads" to JVal.Num(reads.toDouble()),
                    "sum" to JVal.Num(out.fold(0L) { acc, b -> acc + (b.toInt() and 0xFF) }.toDouble()),
                )
            }
            "commNew" -> {
                val cid = alloc()
                comms[cid] = Communication(op.str("site") ?: "", null, op.bool("mobile") == true)
                ok("cid" to JVal.Num(cid.toDouble()))
            }
            "commRoot" -> {
                // Découpe du site (autorité puis dernier segment) : la parité
                // compare la page visée, pas les chaînes internes.
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                ok(
                    "rootSite" to JVal.Str(comm.rootSite),
                    "htmlPage" to JVal.Str(comm.htmlPage),
                )
            }
            "commSeed" -> {
                // Fixe l'aléa de handshake (test uniquement : rend le fil
                // octet-comparable ; le réel reste aléatoire).
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                comm.encryption.aesIvTemp = (op.str("tempHex") ?: "").hexToBytes()
                ok("ok" to JVal.Bool(true))
            }
            "commInit" -> {
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                val id = op.str("identifier")
                val (attrs, response) = comm.initialise(id)
                ok(
                    "attributes" to JVal.Obj(LinkedHashMap(attrs.mapValues { (_, v) -> JVal.Str(v) as JVal })),
                    "response" to response,
                )
            }
            "commPost" -> {
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                val data = op.obj("data")?.fields ?: emptyMap()
                val dc = op.obj("decryptionChange")
                val out = comm.post(
                    op.str("function") ?: "",
                    data,
                    dc?.let {
                        DecryptionChange(
                            iv = it.str("ivHex")?.hexToBytes(),
                            key = it.str("keyHex")?.hexToBytes(),
                        )
                    },
                )
                out
            }
            "commAfterAuth" -> {
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                comm.afterAuth(
                    op.fields["data"] ?: throw IllegalArgumentException("pilote: data absent"),
                    (op.str("authKeyHex") ?: "").hexToBytes(),
                )
                ok("ok" to JVal.Bool(true))
            }
            "commSetOnglets" -> {
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                comm.authorizedOnglets = op.arr("onglets")?.map { (it as JVal.Num).value } ?: emptyList()
                ok("ok" to JVal.Bool(true))
            }
            "commState" -> {
                val comm = comms[(op.num("cid") ?: 0.0).toInt()] ?: throw IllegalArgumentException("pilote: cid inconnu")
                ok(
                    "requestNumber" to JVal.Num(comm.requestNumber.toDouble()),
                    "encryptRequests" to JVal.Bool(comm.encryptRequests),
                    "compressRequests" to JVal.Bool(comm.compressRequests),
                )
            }
            "keepAlive" -> {
                // `staleSec` : ancienneté simulée du dernier ping ; `runMs` :
                // durée d'écoute ; `tickMs` : période du fil de garde (1 000 ms
                // en production). Renvoie le nombre de pings (seuils, pas exact).
                val lastPing = System.currentTimeMillis() / 1000 - ((op.num("staleSec") ?: 0.0).toLong())
                var pings = 0
                val ka = KeepAlive(
                    shouldPing = { System.currentTimeMillis() / 1000 - lastPing >= 110 },
                    pingRequest = { pings++ },
                    tickMs = ((op.num("tickMs") ?: 1000.0).toLong()),
                )
                ka.start()
                Thread.sleep(((op.num("runMs") ?: 0.0).toLong()))
                ka.stop()
                ok("pings" to JVal.Num(pings.toDouble()))
            }
            // Variante sans thread : teste le seuil pur (`pingIfDue`) sans
            // attendre le tick du fil de garde. Le thread reste couvert par
            // `keepAlive` (avec une période courte : `tickMs`).
            "keepAliveTick" -> {
                val lastPing = System.currentTimeMillis() / 1000 - ((op.num("staleSec") ?: 0.0).toLong())
                var pings = 0
                KeepAlive(
                    shouldPing = { System.currentTimeMillis() / 1000 - lastPing >= 110 },
                    pingRequest = { pings++ },
                ).pingIfDue()
                ok("pings" to JVal.Num(pings.toDouble()))
            }
            // Ping MANUEL : INCONDITIONNEL — le seuil ne s'applique pas.
            // `shouldPing` vaut faux : un ping « si dû » ne partirait pas.
            "keepAlivePing" -> {
                var pings = 0
                KeepAlive(
                    shouldPing = { false },
                    pingRequest = { pings++ },
                ).ping()
                ok("pings" to JVal.Num(pings.toDouble()))
            }
            else -> throw IllegalArgumentException("pilote: opération inconnue : ${op.str("op")}")
        }
    }
}

fun main() {
    val stdin = BufferedReader(InputStreamReader(System.`in`, StandardCharsets.UTF_8))
    val stdout = PrintStream(System.out, true, StandardCharsets.UTF_8.name())
    val stderr = PrintStream(System.err, true, StandardCharsets.UTF_8.name())
    val driver = Driver()
    while (true) {
        val line = stdin.readLine() ?: break
        if (line.isBlank()) continue
        try {
            stdout.println(Json.stringify(driver.run(Json.parse(line) as JVal.Obj)))
        } catch (e: Exception) {
            // Erreur du PORT : nom + message comparés à la référence.
            // Erreur du PILOTE : préfixée `pilote: `, refusée par le test.
            val name = e.javaClass.simpleName
            stderr.println("port: $name: ${e.message}")
            stdout.println(Json.stringify(err(name, e.message)))
        }
    }
}

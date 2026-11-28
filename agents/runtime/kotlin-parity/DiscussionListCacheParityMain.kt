// DiscussionListCacheParityMain.kt — pilote JSON du cache mémoire des fils.
//
// OUTIL DE TEST uniquement : compilé par `tests/unit/kotlin-discussion-cache.test.ts` (jamais Gradle, jamais l'APK).
//
// Le cache est INTERNE au paquet data : ce pilote vit dans le même paquet pour
// exécuter le VRAI objet, pas une copie de sa logique.
package fr.veryslopnynotes.data

import fr.veryslopnynotes.pronote.Communication
import fr.veryslopnynotes.pronote.Discussion
import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import fr.veryslopnynotes.pronote.Period
import fr.veryslopnynotes.pronote.PronoteClientLike
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets
import java.time.LocalDateTime

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun JVal.Obj.num(key: String): Double? = (fields[key] as? JVal.Num)?.value

private fun JVal.Obj.strs(key: String): List<String> =
    (fields[key] as? JVal.Arr)?.items?.mapNotNull { (it as? JVal.Str)?.value } ?: emptyList()

private fun obj(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

private fun err(name: String, message: String?): JVal.Obj =
    obj("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu"))

/** Le cache est `internal` : l'overlay d'un pilote est compilé contre
 * `port.jar`, donc il ne peut pas le nommer. La réflexion appelle la VRAIE
 * méthode (même bytecode, même verrou) ; le nom est figé par le test. */
private val cacheClass: Class<*> = Class.forName("fr.veryslopnynotes.data.DiscussionListCache")
private val cacheInstance: Any = cacheClass.getDeclaredField("INSTANCE").apply { isAccessible = true }.get(null)
private val cacheGet = cacheClass
    .getDeclaredMethod("get", Long::class.javaPrimitiveType, Long::class.javaPrimitiveType)
    .apply { isAccessible = true }
private val cachePut = cacheClass
    .getDeclaredMethod("put", List::class.java, Long::class.javaPrimitiveType, Long::class.javaPrimitiveType)
    .apply { isAccessible = true }
private val cacheClear = cacheClass.getDeclaredMethod("clear").apply { isAccessible = true }

/** Le cache ne doit jamais poster : le client factice le prouve en jetant. */
private object FakeClient : PronoteClientLike {
    override fun post(functionName: String, onglet: Double?, data: Map<String, JVal>?): JVal =
        throw IllegalStateException("le cache des fils ne doit pas appeler le client")

    override val communication: Communication = Communication("https://pronote.example.invalid/")
    override val attributes: Map<String, String> = emptyMap()
    override val funcOptions: JVal = JVal.Null
    override val periods: List<Period> = emptyList()
    override val infoId: String? = null
    override fun getWeek(date: LocalDateTime): Int = 0
}

/** Un fil minimal mais RÉEL : le cache garde des objets Discussion, pas des marqueurs. */
private fun discussion(id: String): Discussion {
    val json = """
        {"N":"$id","objet":"Sujet $id","messagePourParticipants":{"V":{"N":"p-$id"}},
         "listePossessionsMessages":{"V":[]},"listeEtiquettes":{"V":[]}}
    """.trimIndent()
    return Discussion(FakeClient, Json.parse(json) as JVal.Obj, emptyMap())
}

private fun driver(op: JVal.Obj): JVal = when (op.str("op")) {
    "epoch" -> obj("epoch" to JVal.Num(SessionEpoch.current().toDouble()))
    "bump" -> {
        SessionEpoch.invalidate { }
        obj("epoch" to JVal.Num(SessionEpoch.current().toDouble()))
    }
    "put" -> {
        val epoch = (op.num("epoch") ?: 0.0).toLong()
        val now = (op.num("now") ?: 0.0).toLong()
        val written = cachePut.invoke(cacheInstance, op.strs("ids").map(::discussion), epoch, now) as Boolean
        obj("written" to JVal.Bool(written))
    }
    "get" -> {
        val epoch = (op.num("epoch") ?: 0.0).toLong()
        val now = (op.num("now") ?: 0.0).toLong()
        val found = (cacheGet.invoke(cacheInstance, epoch, now) as List<*>?)
            ?.mapNotNull { it as? Discussion }
        obj(
            "found" to JVal.Bool(found != null),
            "ids" to JVal.Arr((found ?: emptyList()).map { JVal.Str(it.id) }),
        )
    }
    "clear" -> {
        cacheClear.invoke(cacheInstance)
        obj("ok" to JVal.Bool(true))
    }
    else -> throw IllegalArgumentException("pilote: opération inconnue : ${op.str("op")}")
}

fun main() {
    val stdin = BufferedReader(InputStreamReader(System.`in`, StandardCharsets.UTF_8))
    val stdout = PrintStream(System.out, true, StandardCharsets.UTF_8.name())
    val stderr = PrintStream(System.err, true, StandardCharsets.UTF_8.name())
    while (true) {
        val line = stdin.readLine() ?: break
        if (line.isBlank()) continue
        try {
            stdout.println(Json.stringify(driver(Json.parse(line) as JVal.Obj)))
        } catch (e: Exception) {
            val name = e.javaClass.simpleName
            stderr.println("port: $name: ${e.message}")
            stdout.println(Json.stringify(err(name, e.message)))
        }
    }
}

// CacheStartupParityMain.kt — pilote JSON du coût de lecture du cache au démarrage.
//
// OUTIL DE TEST uniquement : compilé par `tests/unit/kotlin-cache-startup.test.ts`
// (jamais Gradle, jamais l'APK).
//
// Mesure le coût d'un démarrage hors-ligne réel : quatre ressources de l'accueil
// lues dans le cache disque, puis une écriture qui déclenche le balayage des
// budgets. La mesure est le nombre d'OCTETS ALLOUÉS par le fil (stable d'une
// machine à l'autre) ; les durées sont affichées pour la revue, jamais assertées.
package fr.veryslopnynotes.cachestartup

import fr.veryslopnynotes.data.CachePolicy
import fr.veryslopnynotes.data.FileCacheStore
import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun JVal.Obj.num(key: String): Double? = (fields[key] as? JVal.Num)?.value

private fun err(name: String, message: String?): JVal.Obj = JVal.Obj(
    linkedMapOf("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu")),
)

private fun ok(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

/** Octets alloués par le fil courant, `-1` si la JVM ne mesure pas (hors HotSpot). */
private fun allocatedBytes(): Long = try {
    val bean = java.lang.management.ManagementFactory.getThreadMXBean()
    if (bean is com.sun.management.ThreadMXBean) bean.currentThreadAllocatedBytes else -1L
} catch (_: Throwable) {
    -1L
}

private data class Bench(val bytes: Long, val ns: Long, val checksum: Long)

private class Recorder {
    private var alloc0 = 0L
    private var start = 0L
    private var checksum = 0L

    fun begin() {
        alloc0 = allocatedBytes()
        start = System.nanoTime()
    }

    fun end(iterations: Int): Bench = Bench(
        bytes = if (alloc0 < 0) -1L else (allocatedBytes() - alloc0) / iterations,
        ns = (System.nanoTime() - start) / iterations,
        checksum = checksum,
    )

    fun add(value: Long) {
        checksum = checksum * 31 + value
    }
}

/**
 * Payload synthétique de taille proche de [target] OCTETS (accents compris),
 * avec une queue unique : deux lectures ne servent pas la même chaîne.
 */
private fun payload(tag: String, target: Int): String {
    val sb = StringBuilder(target)
    sb.append("{\"tag\":\"").append(tag).append("\",\"items\":[")
    var i = 0
    while (sb.length + 80 < target) {
        sb.append("{\"id\":").append(i)
            .append(",\"title\":\"Mathématiques\",\"body\":\"réviser la leçon n°")
            .append(i).append("\"},")
        i++
    }
    while (sb.length < target - 2) sb.append('x')
    sb.append("]}")
    return sb.toString()
}

private class BenchDriver {
    private var root: File? = null
    private var store: FileCacheStore? = null

    private fun newStore(): FileCacheStore {
        root?.deleteRecursively()
        val dir = Files.createTempDirectory("vsn-cache-startup").toFile()
        root = dir
        return FileCacheStore(dir).also { store = it }
    }

    fun run(op: JVal.Obj): JVal.Obj = when (op.str("op")) {
        // Les quatre ressources lues par l'accueil, avec des tailles de
        // payload réalistes (notes, devoirs, emploi du temps, capacités).
        "seedStartup" -> {
            val s = newStore()
            val now = System.currentTimeMillis()
            val entries = listOf(
                Triple(CachePolicy.GRADES, "trimestre=2", 32 * 1024),
                Triple(CachePolicy.ASSIGNMENTS, "week=2026-11-23", 210 * 1024),
                Triple(CachePolicy.TIMETABLE, "week=2026-11-23", 160 * 1024),
                Triple(CachePolicy.CAPABILITIES, "", 8 * 1024),
            )
            for ((resource, query, size) in entries) {
                s.save(resource, payload(resource, size), now, query)
            }
            ok("entries" to JVal.Num(entries.size.toDouble()))
        }
        "benchStartup" -> {
            val s = store ?: throw IllegalArgumentException("pilote: seedStartup absent")
            val iterations = (op.num("iterations") ?: 10.0).toInt().coerceIn(1, 100)
            val warmup = (op.num("warmup") ?: 2.0).toInt().coerceIn(0, 20)
            val queries = listOf(
                CachePolicy.GRADES to "trimestre=2",
                CachePolicy.ASSIGNMENTS to "week=2026-11-23",
                CachePolicy.TIMETABLE to "week=2026-11-23",
                CachePolicy.CAPABILITIES to "",
            )
            val rec = Recorder()
            val read = {
                for ((resource, query) in queries) {
                    val entry = s.load(resource, query) ?: error("cache absent: $resource")
                    rec.add(entry.payload.length.toLong())
                }
            }
            repeat(warmup) { read() }
            rec.begin()
            repeat(iterations) { read() }
            val bench = rec.end(iterations)
            ok(
                "supported" to JVal.Bool(bench.bytes >= 0),
                "allocBytes" to JVal.Num(bench.bytes.toDouble()),
                "ns" to JVal.Num(bench.ns.toDouble()),
                "checksum" to JVal.Num(bench.checksum.toDouble()),
                "iterations" to JVal.Num(iterations.toDouble()),
            )
        }
        // Cache PLEIN (36 entrées fraîches) : une écriture déclenche le
        // balayage des budgets de TOUTES les entrées. C'est le coût payé par
        // chaque ressource rafraîchie au démarrage en ligne.
        "seedBudget" -> {
            val s = newStore()
            val now = System.currentTimeMillis()
            val counts = listOf(
                CachePolicy.GRADES to 8,
                CachePolicy.ASSIGNMENTS to 12,
                CachePolicy.TIMETABLE to 8,
                CachePolicy.NEWS to 4,
                CachePolicy.MENUS to 4,
            )
            var entries = 0
            for ((resource, count) in counts) {
                repeat(count) { i ->
                    s.save(resource, payload(resource, 40 * 1024), now, "q$i")
                    entries++
                }
            }
            ok("entries" to JVal.Num(entries.toDouble()))
        }
        "benchSave" -> {
            val s = store ?: throw IllegalArgumentException("pilote: seedBudget absent")
            val iterations = (op.num("iterations") ?: 10.0).toInt().coerceIn(1, 100)
            val warmup = (op.num("warmup") ?: 2.0).toInt().coerceIn(0, 20)
            val now = System.currentTimeMillis()
            val body = payload("grades", 8 * 1024)
            val rec = Recorder()
            var next = 0
            val write = {
                s.save(CachePolicy.GRADES, body, now, "new=$next")
                next++
                rec.add(next.toLong())
            }
            repeat(warmup) { write() }
            rec.begin()
            repeat(iterations) { write() }
            val bench = rec.end(iterations)
            ok(
                "supported" to JVal.Bool(bench.bytes >= 0),
                "allocBytes" to JVal.Num(bench.bytes.toDouble()),
                "ns" to JVal.Num(bench.ns.toDouble()),
                "checksum" to JVal.Num(bench.checksum.toDouble()),
                "iterations" to JVal.Num(iterations.toDouble()),
            )
        }
        "cleanup" -> {
            root?.deleteRecursively()
            root = null
            store = null
            ok("ok" to JVal.Bool(true))
        }
        else -> throw IllegalArgumentException("pilote: opération inconnue : ${op.str("op")}")
    }
}

fun main() {
    val stdin = BufferedReader(InputStreamReader(System.`in`, StandardCharsets.UTF_8))
    val stdout = PrintStream(System.out, true, StandardCharsets.UTF_8.name())
    val stderr = PrintStream(System.err, true, StandardCharsets.UTF_8.name())
    val driver = BenchDriver()
    while (true) {
        val line = stdin.readLine() ?: break
        if (line.isBlank()) continue
        try {
            stdout.println(Json.stringify(driver.run(Json.parse(line) as JVal.Obj)))
        } catch (e: Exception) {
            val name = e.javaClass.simpleName
            stderr.println("port: $name: ${e.message}")
            stdout.println(Json.stringify(err(name, e.message)))
        }
    }
}

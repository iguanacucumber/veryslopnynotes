// AveragesParityMain.kt — pilote JSON des moyennes (parité avec le miroir web).
//
// OUTIL DE TEST uniquement : compilé par `tests/unit/android-averages.test.ts` (jamais Gradle, jamais l'APK).
//
// Protocole : une opération JSON par ligne sur stdin, une réponse par ligne sur stdout.
package fr.veryslopnynotes.core

import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun JVal.Obj.num(key: String): Double? = (fields[key] as? JVal.Num)?.value

private fun JVal.Obj.bool(key: String): Boolean? = (fields[key] as? JVal.Bool)?.value

private fun JVal.Obj.obj(key: String): JVal.Obj? = fields[key] as? JVal.Obj

private fun JVal.Obj.arr(key: String): List<JVal.Obj> =
    (fields[key] as? JVal.Arr)?.items?.mapNotNull { it as? JVal.Obj } ?: emptyList()

private fun obj(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

private fun err(name: String, message: String?): JVal.Obj =
    obj("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu"))

/** Note du contrat : les champs optionnels valent null quand le JSON les omet. */
private fun gradeOf(o: JVal.Obj): Grade = Grade(
    id = o.str("id") ?: "",
    accountId = o.str("accountId") ?: "compte-factice",
    subject = o.str("subject") ?: "",
    value = o.num("value") ?: 0.0,
    scale = o.num("scale") ?: 20.0,
    coefficient = o.num("coefficient"),
    date = o.str("date") ?: "2026-10-01T08:00:00",
    classAverage = o.num("classAverage"),
    classMin = o.num("classMin"),
    classMax = o.num("classMax"),
    periodId = o.str("periodId"),
    bonus = o.bool("bonus"),
    optional = o.bool("optional"),
    label = o.str("label"),
    teacher = o.str("teacher"),
)

private fun providedOf(o: JVal.Obj?): ProvidedAverages? {
    if (o == null) return null
    val subjects = o.obj("subjects")?.fields?.mapNotNull { (key, value) ->
        (value as? JVal.Num)?.value?.let { key to it }
    }?.toMap()
    return ProvidedAverages(
        periodId = o.str("periodId"),
        general = o.num("general"),
        subjects = subjects,
    )
}

private fun value(v: Double?): JVal = if (v == null) JVal.Null else JVal.Num(v)

private fun reportJson(report: AveragesReport): JVal.Obj = obj(
    "algorithm" to JVal.Str(report.algorithm),
    "periodId" to (report.periodId?.let { JVal.Str(it) } ?: JVal.Null),
    "general" to obj(
        "value" to value(report.general.value),
        "origin" to JVal.Str(report.general.origin),
        "subjectCount" to JVal.Num(report.general.subjectCount.toDouble()),
    ),
    "subjects" to JVal.Arr(
        report.subjects.map {
            obj(
                "subject" to JVal.Str(it.subject),
                "value" to value(it.value),
                "origin" to JVal.Str(it.origin),
                "gradeCount" to JVal.Num(it.gradeCount.toDouble()),
            )
        },
    ),
    "history" to JVal.Arr(
        report.history.map {
            obj(
                "date" to JVal.Str(it.date),
                "value" to value(it.value),
            )
        },
    ),
    "influences" to JVal.Arr(
        report.influences.map {
            obj(
                "gradeId" to JVal.Str(it.gradeId),
                "subject" to JVal.Str(it.subject),
                "impact" to JVal.Num(it.impact),
            )
        },
    ),
)

private fun driver(op: JVal.Obj): JVal = when (op.str("op")) {
    "compute" -> {
        val grades = op.arr("grades").map { gradeOf(it) }
        val options = op.obj("options")
        val report = computeAverages(
            grades,
            ComputeAveragesOptions(
                algorithm = options?.str("algorithm"),
                periodId = options?.str("periodId"),
                provided = providedOf(options?.obj("provided")),
            ),
        )
        reportJson(report)
    }
    "subjectKey" -> obj("key" to JVal.Str(subjectKey(op.str("subject") ?: "")))
    "algorithms" -> obj("algorithms" to JVal.Arr(AVERAGE_ALGORITHMS.map { JVal.Str(it) }))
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

// BridgeCallStateMain.kt — pilote JSON de l'état des appels du pont.
//
// OUTIL DE TEST uniquement : compilé par tests/unit/kotlin-bridge-call-state.test.ts
// (jamais Gradle, jamais l'APK). Il exécute le VRAI `BridgeCallLifecycle`.
package fr.veryslopnynotes.bridgecallstate

import fr.veryslopnynotes.app.BridgeCallLifecycle
import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun err(name: String, message: String?): JVal.Obj = JVal.Obj(
    linkedMapOf("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu")),
)

private fun obj(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

private class Driver {
    private val calls = BridgeCallLifecycle()

    fun run(op: JVal.Obj): JVal {
        val id = op.str("id") ?: ""
        return when (op.str("op")) {
            "begin" -> result(calls.begin(id))
            "defer" -> result(calls.defer(id))
            "cancel" -> result(calls.cancel(id))
            "finish" -> result(calls.finish(id))
            "isCancelled" -> result(calls.isCancelled(id))
            "isActive" -> result(calls.isActive(id))
            "cancelAll" -> {
                val except = op.str("except")
                obj(
                    "result" to JVal.Arr(calls.cancelAll(except).sorted().map { JVal.Str(it) }),
                    "active" to JVal.Num(calls.activeCount.toDouble()),
                )
            }
            else -> throw IllegalArgumentException("pilote: opération inconnue : ${op.str("op")}")
        }
    }

    private fun result(value: Boolean): JVal.Obj = obj(
        "result" to JVal.Bool(value),
        "active" to JVal.Num(calls.activeCount.toDouble()),
    )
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
            // `Exception` et pas `Throwable` : une `Error` tuerait le pilote.
            val name = e.javaClass.simpleName
            stderr.println("port: $name: ${e.message}")
            stdout.println(Json.stringify(err(name, e.message)))
        }
    }
}

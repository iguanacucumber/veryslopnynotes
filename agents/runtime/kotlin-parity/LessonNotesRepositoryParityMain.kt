// LessonNotesRepositoryParityMain.kt — pilote JSON du dépôt du cahier de cours.
//
// OUTIL DE TEST uniquement : compilé par `tests/unit/kotlin-lesson-notes-repository.test.ts`
// (jamais Gradle, jamais l'APK). Le stockage est un faux EN MÉMOIRE : aucun
// fichier, aucun réseau.
package fr.veryslopnynotes.lessonnotes

import fr.veryslopnynotes.data.LessonNotesLocalStore
import fr.veryslopnynotes.data.LessonNotesRepository
import fr.veryslopnynotes.data.LessonNotesWrite
import fr.veryslopnynotes.data.LocalDataUnreadable
import fr.veryslopnynotes.core.LessonNote
import fr.veryslopnynotes.pronote.JVal
import fr.veryslopnynotes.pronote.Json
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.PrintStream
import java.nio.charset.StandardCharsets

private fun JVal.Obj.str(key: String): String? = (fields[key] as? JVal.Str)?.value

private fun JVal.Obj.arr(key: String): List<JVal.Obj> =
    (fields[key] as? JVal.Arr)?.items?.mapNotNull { it as? JVal.Obj } ?: emptyList()

private fun obj(vararg pairs: Pair<String, JVal>): JVal.Obj = JVal.Obj(linkedMapOf(*pairs))

private fun err(name: String, message: String?): JVal.Obj =
    obj("error" to JVal.Str(name), "message" to JVal.Str(message ?: "inconnu"))

private fun noteOf(o: JVal.Obj): LessonNote = LessonNote(
    id = o.str("id") ?: "",
    subject = o.str("subject") ?: "",
    title = o.str("title") ?: "",
    text = o.str("text") ?: "",
    createdAt = o.str("createdAt") ?: "2026-10-19T08:00:00Z",
)

private fun noteJson(note: LessonNote): JVal.Obj = obj(
    "id" to JVal.Str(note.id),
    "subject" to JVal.Str(note.subject),
    "title" to JVal.Str(note.title),
    "text" to JVal.Str(note.text),
    "createdAt" to JVal.Str(note.createdAt),
)

/** Stockage EN MÉMOIRE : les pannes sont injectées, jamais le disque. */
private class MemoryStore : LessonNotesLocalStore {
    var stored: MutableList<LessonNote> = mutableListOf()
    var failSave: Boolean = false
    var failClear: Boolean = false
    var stale: Boolean = false
    var loadError: String? = null

    override fun load(): List<LessonNote> = when (loadError) {
        "unreadable" -> throw LocalDataUnreadable()
        "io" -> throw IOException("lecture impossible")
        else -> stored.toList()
    }

    override fun save(notes: List<LessonNote>, epoch: Long): Boolean {
        if (failSave) throw IOException("stockage plein")
        if (stale) return false
        stored = notes.toMutableList()
        return true
    }

    override fun clear(): Boolean {
        if (failClear) throw IOException("stockage plein")
        stored.clear()
        return true
    }
}

private class Driver {
    private val store = MemoryStore()
    private val repo = LessonNotesRepository(store)

    fun run(op: JVal.Obj): JVal = when (op.str("op")) {
        "reset" -> {
            store.stored = op.arr("seed").map(::noteOf).toMutableList()
            store.failSave = false
            store.failClear = false
            store.stale = false
            store.loadError = null
            obj("ok" to JVal.Bool(true))
        }
        "mode" -> {
            store.failSave = op.str("mode") == "failSave"
            store.failClear = op.str("mode") == "failClear"
            store.stale = op.str("mode") == "stale"
            store.loadError = if (op.str("mode") == "unreadable" || op.str("mode") == "io") op.str("mode") else null
            obj("ok" to JVal.Bool(true))
        }
        "save" -> obj(
            "result" to JVal.Str(
                repo.save(
                    id = op.str("id") ?: "",
                    subject = op.str("subject") ?: "",
                    title = op.str("title") ?: "",
                    text = op.str("text") ?: "",
                    epoch = 7,
                ).name,
            ),
        )
        "delete" -> obj("result" to JVal.Str(repo.delete(op.str("id") ?: "", 7).name))
        "notes" -> obj("notes" to JVal.Arr(repo.notes().map(::noteJson)))
        "clear" -> obj("cleared" to JVal.Bool(repo.clear()))
        else -> throw IllegalArgumentException("pilote: opération inconnue : ${op.str("op")}")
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
            val name = e.javaClass.simpleName
            stderr.println("port: $name: ${e.message}")
            stdout.println(Json.stringify(err(name, e.message)))
        }
    }
}

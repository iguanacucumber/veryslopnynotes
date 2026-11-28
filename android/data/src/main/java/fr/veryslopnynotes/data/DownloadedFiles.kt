package fr.veryslopnynotes.data

import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption

/**
 * Les pièces jointes téléchargées ne doivent ni se CHEVAUCHER ni s'ACCUMULER.
 *
 * Le nom porte l'IDENTIFIANT de la pièce (pas le seul libellé) : deux pièces
 * distinctes du même devoir ne peuvent pas viser le même chemin.
 *
 * Le cache des téléchargements est BORNÉ en nombre ET en octets (les plus
 * anciens partent), puis PURGÉ avec le cache du compte : un fichier téléchargé
 * est la DONNÉE DU COMPTE.
 *
 * L'écriture passe par la garde d'époque : une pièce téléchargée pendant une
 * déconnexion n'est pas écrite.
 *
 * Un LIEN SYMBOLIQUE n'est jamais suivi : ni pour lire une pièce, ni pour
 * écrire, ni pour purger. Sinon un lien placé dans le cache ferait lire ou
 * effacer un fichier HORS du dossier du compte.
 *
 * Fichier PUR (`java.io`/`java.nio.file` seulement) : le harnais de parité le
 * rejoue (`tests/unit/downloaded-files.test.ts`).
 */
object DownloadedFiles {
    const val ATTACHMENTS = "attachments"

    const val EXPORTS = "exports"

    const val MAX_CACHED_FILES = 24

    /** Borne globale du cache des pièces (octets réels sur disque). */
    const val MAX_CACHE_BYTES = 32L * 1024 * 1024

    /** Borne d'ouverture : une pièce jointe ne dépasse pas quelques Mo. */
    const val MAX_BYTES = 10 * 1024 * 1024

    private const val ID_MAX = 32

    private const val LABEL_MAX = 32

    private const val EXT_MAX = 10

    /** Un nom de dossier du cache est un SEGMENT, jamais un chemin. */
    private const val DIR_MAX = 32

    /**
     * Nom de fichier d'une pièce : l'IDENTIFIANT d'abord, puis le libellé
     * (`42~consigne.pdf`). L'identifiant distingue deux pièces de même libellé.
     * Assaini (jamais de séparateur ni `..`), borné à ≤ 228 octets (sous la
     * borne de 255 du système de fichiers).
     *
     * `~` et non `-` : l'identifiant assaini peut contenir `-` (`42-3`), donc
     * un préfixe `42-` confondrait la pièce `42` avec `42-3-…`. `~` ne peut
     * apparaître ni dans l'identifiant ni dans le libellé (assainis).
     */
    fun fileName(attachmentId: String, label: String): String {
        val id = clean(attachmentId, ID_MAX).ifEmpty { "piece" }
        val raw = label.trim().substringAfterLast('/').substringAfterLast('\\')
        val cut = raw.lastIndexOf('.')
        val ext = if (cut > 0) raw.substring(cut + 1).filter { it.isLetterOrDigit() }.take(EXT_MAX) else ""
        val stem = clean(if (cut > 0) raw.substring(0, cut) else raw, LABEL_MAX)
        return "$id~${stem.ifEmpty { "piece-jointe" }}" + if (ext.isEmpty()) "" else ".$ext"
    }

    /**
     * Dossier d'un devoir, assaini : le chemin reste sous la racine (I1).
     */
    fun dirFor(root: File, homeworkId: String): File =
        File(root, clean(homeworkId, 64).ifEmpty { "devoir" })

    /**
     * Fichier déjà téléchargé d'une pièce, ou `null`. Sert de cache au contexte
     * IA : une pièce déjà ouverte par le viewer n'est pas re-téléchargée.
     *
     * Deux noms possibles pour la même pièce : dérivé du libellé de payload ou
     * du nom serveur écrit par le viewer. Nom exact d'abord, puis l'unique
     * fichier du dossier préfixé par l'identifiant ; deux candidats = ambigu,
     * donc `null` (jamais deviné).
     */
    fun cachedFor(root: File, homeworkId: String, attachmentId: String, label: String): File? {
        if (!isRealDirectory(root)) return null
        val dir = dirFor(root, homeworkId)
        if (!isRealDirectory(dir)) return null
        val exact = File(dir, fileName(attachmentId, label))
        if (!isLink(exact) && exact.isFile && exact.length() in 1..MAX_BYTES.toLong()) return exact
        val id = clean(attachmentId, ID_MAX).ifEmpty { "piece" }
        val prefix = "$id~"
        val matches = dir.listFiles()
            ?.filter { !isLink(it) && it.isFile && it.name.startsWith(prefix) }
            .orEmpty()
        val found = matches.singleOrNull() ?: return null
        return found.takeIf { it.length() in 1..MAX_BYTES.toLong() }
    }

    /**
     * Écrit un fichier téléchargé et renvoie le fichier écrit.
     *
     * `null` = la session a changé depuis [epoch] : rien n'est écrit, donc le
     * cache purgé ne ressuscite pas.
     */
    fun write(
        root: File,
        homeworkId: String,
        attachmentId: String,
        label: String,
        bytes: ByteArray,
        epoch: Long,
    ): File? {
        require(bytes.isNotEmpty() && bytes.size <= MAX_BYTES) { "pièce jointe hors borne" }
        val dir = dirFor(root, homeworkId)
        val file = targetFile(root, dir, attachmentId, label)
        return SessionEpoch.writeIfCurrent(epoch) {
            // Purge DANS la garde : une écriture d'un compte périmé ne doit pas
            // supprimer les fichiers du compte courant en étant ensuite jetée.
            // Avant l'écriture : le fichier qu'on écrit est le plus récent.
            // Deux bornes : le nombre de fichiers ET les octets déjà présents,
            // la nouvelle pièce comprise.
            prune(root, MAX_CACHED_FILES - 1, MAX_CACHE_BYTES - bytes.size)
            dir.mkdirs()
            writeFileAtomically(file, bytes) { target, content -> target.writeBytes(content) }
            file
        }
    }

    /**
     * Adopte un fichier DÉJÀ téléchargé (en flux) sans le relire en mémoire :
     * même nom, mêmes bornes et même garde d'époque que [write]. [source] est
     * déplacé si possible (même volume), sinon copié par blocs.
     */
    fun adopt(
        root: File,
        homeworkId: String,
        attachmentId: String,
        label: String,
        source: File,
        epoch: Long,
    ): File? {
        val size = source.length()
        require(size in 1..MAX_BYTES.toLong()) { "pièce jointe hors borne" }
        val dir = dirFor(root, homeworkId)
        val file = targetFile(root, dir, attachmentId, label)
        return SessionEpoch.writeIfCurrent(epoch) {
            prune(root, MAX_CACHED_FILES - 1, MAX_CACHE_BYTES - size)
            dir.mkdirs()
            if (!source.renameTo(file)) {
                // Repli copie : le contenu va dans un temporaire du même
                // dossier, sa taille est vérifiée, puis un rename atomique le
                // met en place. Un arrêt pendant la copie ne laisse jamais une
                // pièce TRONQUÉE servie ensuite comme valide.
                try {
                    writeFileAtomically(file, ByteArray(0)) { target, _ ->
                        source.inputStream().use { input ->
                            target.outputStream().use { output -> input.copyTo(output) }
                        }
                        check(target.length() == size) { "copie tronquée" }
                    }
                } catch (_: Exception) {
                    return@writeIfCurrent null
                }
            }
            if (file.isFile && file.length() == size) {
                file
            } else {
                file.delete()
                null
            }
        }
    }

    /**
     * Éviction LRU (plus ancien `lastModified` d'abord) : garde au plus [keep]
     * fichiers et [maxBytes] octets. Renvoie le nombre de fichiers partis.
     */
    fun prune(root: File, keep: Int, maxBytes: Long = MAX_CACHE_BYTES): Int {
        // Un lien symbolique compte pour ZÉRO octet (le supprimer ne libère pas
        // la cible) et n'est jamais parcouru : l'éviction reste dans le cache.
        val files = cacheFiles(root)
            .sortedWith(compareBy({ it.first.lastModified() }, { it.first.path }))
        var count = files.size
        var total = files.sumOf { it.second }
        var deleted = 0
        for ((file, size) in files) {
            if (count <= keep && total <= maxBytes) break
            if (file.delete()) {
                deleted++
                count--
                total -= size
            }
        }
        return deleted
    }

    /**
     * Pièces jointes ET exports PDF : donnée du compte, purgée avec lui
     * (déconnexion, changement de compte, session morte).
     *
     * `false` = au moins un fichier a survécu : l'appelant ne publie pas le
     * compte suivant sur une purge incomplète.
     */
    fun purge(cacheRoot: File): Boolean =
        purge(cacheRoot, ATTACHMENTS) && purge(cacheRoot, EXPORTS)

    /**
     * Purge d'UN dossier téléchargé : l'inventaire de compte le suit store par
     * store. [name] doit être un SEGMENT déjà sûr (`attachments`, `exports`) :
     * `../`, un séparateur ou un nom qui serait réécrit sont REFUSÉS, jamais
     * nettoyés en silence. Un lien symbolique est supprimé lui-même, sa cible
     * n'est jamais parcourue.
     */
    fun purge(cacheRoot: File, name: String): Boolean {
        val safe = clean(name, DIR_MAX)
        if (safe.isEmpty() || safe != name) return false
        val dir = File(cacheRoot, safe)
        return try {
            deleteTree(dir) && !Files.exists(dir.toPath(), LinkOption.NOFOLLOW_LINKS)
        } catch (_: Exception) {
            false
        }
    }

    /** Cible d'écriture : sous la racine, jamais par un lien symbolique. */
    private fun targetFile(root: File, dir: File, attachmentId: String, label: String): File {
        require(!isLink(root)) { "racine de pièce jointe refusée" }
        val rootPath = root.canonicalFile
        val dirPath = dir.canonicalFile
        require(
            !isLink(dir) &&
                (dirPath == rootPath || dirPath.path.startsWith(rootPath.path + File.separator)),
        ) { "dossier de pièce jointe refusé" }
        val file = File(dir, fileName(attachmentId, label))
        require(!isLink(file) && file.canonicalPath.startsWith(dirPath.path + File.separator)) {
            "nom de pièce jointe refusé"
        }
        return file
    }

    /**
     * Fichiers du cache et leur coût réel. Les liens symboliques sont comptés
     * (pour être supprimés) mais jamais suivis.
     */
    private fun cacheFiles(root: File): List<Pair<File, Long>> {
        if (!isRealDirectory(root)) return emptyList()
        val out = ArrayList<Pair<File, Long>>()
        fun visit(dir: File) {
            val children = dir.listFiles() ?: return
            for (child in children) {
                when {
                    isLink(child) -> out.add(child to 0L)
                    child.isDirectory -> visit(child)
                    child.isFile -> out.add(child to child.length())
                }
            }
        }
        visit(root)
        return out
    }

    /** Efface un arbre SANS suivre les liens symboliques. */
    private fun deleteTree(file: File): Boolean {
        val path = file.toPath()
        if (isLink(file)) return file.delete() || !Files.exists(path, LinkOption.NOFOLLOW_LINKS)
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) return true
        if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
            val children = file.listFiles() ?: return false
            for (child in children) if (!deleteTree(child)) return false
        }
        return file.delete() || !Files.exists(path, LinkOption.NOFOLLOW_LINKS)
    }

    private fun isLink(file: File): Boolean = Files.isSymbolicLink(file.toPath())

    private fun isRealDirectory(file: File): Boolean = !isLink(file) && file.isDirectory

    /**
     * Assainit un fragment de nom : ni séparateur, ni `..`, ni caractère
     * exotique ; accents conservés.
     */
    private fun clean(value: String, max: Int): String =
        value.trim()
            .map { if (it.isLetterOrDigit() || it == '-' || it == '_') it else '_' }
            .joinToString("")
            .trim('-', '_')
            .take(max)
}

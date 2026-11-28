// #1238 : le coût d'un run n'est pas observable en test. On verrouille donc
// les DÉCLARATIONS qui évitent de repayer un téléchargement — une clé Gradle
// unique, un cache Bun dans chaque job qui installe, l'annulation réservée aux
// PR — pour qu'une édition du YAML ne réintroduise pas un cache froid.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const DIR = join(ROOT, ".github", "workflows");
const FILES = readdirSync(DIR)
  .filter((file) => file.endsWith(".yml"))
  .sort();
const read = (file: string) => readFileSync(join(DIR, file), "utf8");

/** Recette sans les commentaires : on teste la configuration, pas la prose. */
function recipes(block: string): string {
  return block
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

interface Job {
  name: string;
  body: string;
}

/** Blocs de jobs : une clé à l'indentation 2 jusqu'au job suivant. */
function jobs(yaml: string): Job[] {
  const lines = yaml.split("\n");
  const starts = lines.flatMap((line, i) => (/^ {2}[A-Za-z][\w-]*:$/.test(line) ? [i] : []));
  return starts.map((start, k) => ({
    name: lines[start]!.trim().replace(/:$/, ""),
    body: lines.slice(start, starts[k + 1] ?? lines.length).join("\n"),
  }));
}

describe("CI : caches partagés (#1238)", () => {
  test("un seul cache Gradle, partagé par tous les jobs Android", () => {
    const caches = FILES.flatMap((file) =>
      [...read(file).matchAll(/^ {10}key: (gradle-\S.*)$/gm)].map((match) => ({
        file,
        key: match[1]!,
      })),
    );
    // check, emulator-smoke, emulator-instrumentation, release-artifact, codeql.
    expect(caches.length).toBeGreaterThanOrEqual(5);
    expect(new Set(caches.map((cache) => cache.key)).size).toBe(1);
    expect(caches[0]!.key).toContain("hashFiles('android/gradle/libs.versions.toml'");
    for (const file of ["ci.yml", "release-artifact.yml", "codeql.yml"]) {
      expect({ file, present: caches.some((cache) => cache.file === file) }).toEqual({
        file,
        present: true,
      });
    }
    // Aucune clé propre à un job ne doit réapparaître : elle isolerait son cache.
    expect(FILES.map(read).join("\n")).not.toMatch(/key: gradle-(?:release|emulator)-/);
  });

  test("chaque job qui installe Bun restaure le cache d'installation", () => {
    const installeurs = FILES.flatMap((file) =>
      jobs(read(file)).filter((job) => recipes(job.body).includes("bun install")),
    );
    expect(installeurs.length).toBeGreaterThanOrEqual(6);
    for (const job of installeurs) {
      const body = recipes(job.body);
      expect({ job: job.name, cache: body.includes("- name: Cache Bun") }).toEqual({
        job: job.name,
        cache: true,
      });
      expect(body).toContain("path: ~/.bun/install/cache");
      expect(body).toContain("key: bun-${{ runner.os }}-${{ hashFiles('bun.lock') }}");
      // Un cache restauré APRÈS l'installation ne sert à rien.
      expect(body.indexOf("- name: Cache Bun")).toBeLessThan(body.indexOf("bun install"));
    }
  });

  test("l'annulation ne vise que les PR, jamais la vérification de main", () => {
    for (const file of FILES) {
      const workflow = read(file);
      if (file === "release.yml") {
        // Une publication ne s'annule pas : le tag doit produire son artefact.
        expect(workflow).toContain("cancel-in-progress: false");
        continue;
      }
      expect({
        file,
        pr: workflow.includes(
          "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        ),
      }).toEqual({ file, pr: true });
    }
  });
});

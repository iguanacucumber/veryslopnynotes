// Moyennes : la source de vérité Kotlin est EXÉCUTÉE (pas seulement relue) et
// comparée au miroir web. Une divergence = une moyenne fausse affichée.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  computeAverages,
  type Algorithm,
  type AveragesReport,
  type Grade,
} from "../../web/src/features/grades/model";
import { parityToolchain, ROOT, type ParityLink } from "./fixtures/kotlin-harness";

const DRIVER = join(ROOT, "agents", "runtime", "kotlin-parity", "AveragesParityMain.kt");
const skip = parityToolchain.skipReason !== null;

let link: ParityLink | null = null;
if (!skip) link = await parityToolchain.openParityLink(DRIVER);

interface NativeReport {
  algorithm: string;
  periodId: string | null;
  general: { value: number | null; origin: string; subjectCount: number };
  subjects: Array<{ subject: string; value: number | null; origin: string; gradeCount: number }>;
  history: Array<{ date: string; value: number | null }>;
  influences: Array<{ gradeId: string; subject: string; impact: number }>;
}

let seq = 0;

function grade(overrides: Partial<Grade> & Pick<Grade, "subject" | "value">): Grade {
  seq += 1;
  const { subject, value, ...rest } = overrides;
  return {
    id: "g" + seq,
    subject,
    value,
    scale: 20,
    coefficient: null,
    date: "2026-10-01T08:00:00.000Z",
    millis: Date.parse("2026-10-01T08:00:00.000Z"),
    classAverage: null,
    classMin: null,
    classMax: null,
    periodId: null,
    bonus: false,
    optional: false,
    label: null,
    teacher: null,
    ...rest,
  };
}

function wire(g: Grade): Record<string, unknown> {
  return {
    id: g.id,
    subject: g.subject,
    value: g.value,
    scale: g.scale,
    coefficient: g.coefficient,
    date: g.date,
    periodId: g.periodId,
    bonus: g.bonus || null,
    optional: g.optional || null,
  };
}

async function native(
  grades: Grade[],
  options: { algorithm?: Algorithm; periodId?: string; provided?: unknown } = {},
): Promise<NativeReport> {
  return JSON.parse(
    await link!.ask({
      op: "compute",
      grades: grades.map(wire),
      options: {
        ...(options.algorithm ? { algorithm: options.algorithm } : {}),
        ...(options.periodId ? { periodId: options.periodId } : {}),
        ...(options.provided ? { provided: options.provided } : {}),
      },
    }),
  ) as NativeReport;
}

/** Forme comparable : le web nomme generalValue/provided, le natif general.value/origin. */
function webShape(report: AveragesReport, periodId: string | null): NativeReport {
  return {
    algorithm: report.algorithm,
    periodId,
    general: {
      value: report.generalValue,
      origin: report.provided ? "provided" : "estimated",
      subjectCount: report.subjectCount,
    },
    subjects: report.subjects.map((s) => ({
      subject: s.subject,
      value: s.value,
      origin: s.provided ? "provided" : "estimated",
      gradeCount: s.gradeCount,
    })),
    history: report.history,
    influences: report.influences,
  };
}

describe("moyennes — le natif calcule comme le miroir web", () => {
  test.skipIf(skip)("algorithmes subject/weighted/median, même rapport complet", async () => {
    const grades = [
      grade({ subject: "Mathématiques", value: 15, coefficient: 2, date: "2026-10-01T08:00:00.000Z" }),
      grade({ subject: "MATHEMATIQUES", value: 10, coefficient: 1, date: "2026-10-02T08:00:00.000Z" }),
      grade({ subject: "NSI", value: 8, scale: 10, date: "2026-10-03T08:00:00.000Z" }),
      grade({ subject: "Histoire", value: 12, coefficient: 0, date: "2026-10-04T08:00:00.000Z" }),
      grade({ subject: "Anglais", value: 18, bonus: true, date: "2026-10-05T08:00:00.000Z" }),
      grade({ subject: "Arts", value: 20, optional: true, date: "2026-10-06T08:00:00.000Z" }),
    ];
    for (const algorithm of ["subject", "weighted", "median"] as const) {
      const report = await native(grades, { algorithm });
      // Le miroir web est la référence : mêmes matières, mêmes notes retenues,
      // même historique et mêmes influences.
      expect({ algorithm, report }).toEqual({
        algorithm,
        report: webShape(computeAverages(grades, algorithm, null), null),
      });
    }
  });

  test.skipIf(skip)("cas limites : coefficient négatif, barème > 20, note hors /20", async () => {
    const grades = [
      grade({ subject: "Maths", value: 25, scale: 20, date: "2026-10-01T08:00:00.000Z" }),
      grade({ subject: "Maths", value: 4, coefficient: -1, date: "2026-10-02T08:00:00.000Z" }),
      grade({ subject: "SVT", value: 30, scale: 30, date: "2026-10-03T08:00:00.000Z" }),
      grade({ subject: "SVT", value: 1, coefficient: 0, date: "2026-10-04T08:00:00.000Z" }),
      grade({ subject: "SVT", value: -2, date: "2026-10-05T08:00:00.000Z" }),
    ];
    for (const algorithm of ["subject", "weighted", "median"] as const) {
      const report = await native(grades, { algorithm });
      expect({ algorithm, report }).toEqual({
        algorithm,
        report: webShape(computeAverages(grades, algorithm, null), null),
      });
    }
  });

  test.skipIf(skip)("historique par note et influence recalculée à chaque note", async () => {
    const grades = [
      grade({ subject: "Maths", value: 10, date: "2026-10-01T08:00:00.000Z", periodId: "p1" }),
      grade({ subject: "NSI", value: 15, date: "2026-10-02T08:00:00.000Z", periodId: "p1" }),
      grade({ subject: "Maths", value: 20, date: "2026-10-03T08:00:00.000Z", periodId: "p1" }),
    ];
    const report = await native(grades, { algorithm: "weighted", periodId: "p1" });
    expect(report).toEqual(webShape(computeAverages(grades, "weighted", "p1"), "p1"));
    expect(report.history).toHaveLength(3);
    expect(report.influences).toHaveLength(3);
    expect(report.history.map((h) => h.value)).toEqual([
      10,
      ((10 + 15) / 2),
      (10 + 15 + 20) / 3,
    ]);
  });

  test.skipIf(skip)("une période demandée ne mélange pas les trimestres", async () => {
    const grades = [
      grade({ subject: "Maths", value: 10, periodId: "p1", date: "2026-10-01T08:00:00.000Z" }),
      grade({ subject: "NSI", value: 20, periodId: "p2", date: "2026-10-02T08:00:00.000Z" }),
    ];
    const justP1 = await native(grades, { periodId: "p1" });
    expect(justP1.subjects.map((s) => s.subject)).toEqual(["Maths"]);
    expect(justP1.general.value).toBe(10);
    const justP2 = await native(grades, { periodId: "p2" });
    expect(justP2.subjects.map((s) => s.subject)).toEqual(["NSI"]);
    expect(justP2.general.value).toBe(20);
  });

  test.skipIf(skip)("moyennes publiées prioritaires, seulement pour LEUR période", async () => {
    const grades = [
      grade({ subject: "Mathématiques", value: 10, periodId: "p1", date: "2026-10-01T08:00:00.000Z" }),
      grade({ subject: "NSI", value: 12, periodId: "p1", date: "2026-10-02T08:00:00.000Z" }),
    ];
    const provided = {
      periodId: "p1",
      general: 14.5,
      subjects: { mathematiques: 16, nsi: 13 },
    };
    const report = await native(grades, { periodId: "p1", provided });
    expect(report.general).toEqual({ value: 14.5, origin: "provided", subjectCount: 2 });
    expect(report.subjects).toEqual([
      { subject: "Mathématiques", value: 16, origin: "provided", gradeCount: 1 },
      { subject: "NSI", value: 13, origin: "provided", gradeCount: 1 },
    ]);
    // Une moyenne publiée pour une AUTRE période ne s'applique pas.
    const other = await native(grades, {
      periodId: "p1",
      provided: { periodId: "p2", general: 2, subjects: { mathematiques: 2 } },
    });
    expect(other.general.origin).toBe("estimated");
    expect(other.general.value).toBe(11);
  });

  test.skipIf(skip)("aucune note exploitable = null, jamais 0", async () => {
    const report = await native([
      grade({ subject: "Maths", value: 10, coefficient: 0 }),
      grade({ subject: "NSI", value: 10, scale: 0 }),
    ]);
    expect(report.general.value).toBeNull();
    expect(report.subjects.every((s) => s.value === null)).toBe(true);
    expect(report.history.map((h) => h.value)).toEqual([null, null]);
    expect(report.influences).toEqual([]);
  });
});

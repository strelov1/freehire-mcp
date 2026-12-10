import { describe, expect, it } from "vitest";

import { IMPORT_MAX_ACHIEVEMENTS, IMPORT_MAX_PLACES, importBatches, mergeReport, type ImportReport } from "./profileTransfer.js";

describe("importBatches", () => {
  it("sends a small document as it is, unwrapping an API envelope", () => {
    const doc = { format: "freehire.profile", version: 1, profile: { skills: ["go"] } };
    expect(importBatches({ data: doc })).toEqual([doc]);
  });

  it("drops the sections not asked for and refuses a document left empty", () => {
    const doc = { version: 1, profile: { skills: ["go"] }, about: { headline: "x" } };
    expect(importBatches(doc, ["about"])).toEqual([{ version: 1, about: { headline: "x" } }]);
    expect(() => importBatches(doc, ["experience"])).toThrow(/nothing to import/);
  });

  it("splits a bank past the per-call limit, keeping places whole and the header on every call", () => {
    const employments = Array.from({ length: IMPORT_MAX_PLACES + 5 }, (_, i) => ({ company: `C${i}`, achievements: [{ claim: "a" }] }));
    const batches = importBatches({ format: "freehire.profile", version: 1, profile: { skills: ["go"] }, experience: { employments, unplaced: [{ claim: "loose" }] } });
    expect(batches).toHaveLength(2);
    expect(batches[0].profile).toEqual({ skills: ["go"] });
    expect(batches[1]).not.toHaveProperty("profile");
    expect(batches[1].version).toBe(1);
    const sent = batches.flatMap((b) => (b.experience as { employments: unknown[] }).employments);
    expect(sent).toEqual(employments);
    expect((batches[1].experience as { unplaced: unknown[] }).unplaced).toEqual([{ claim: "loose" }]);
  });

  it("sends a place with more achievements than one call takes as copies of it, each with a share", () => {
    const achievements = Array.from({ length: IMPORT_MAX_ACHIEVEMENTS + 1 }, (_, i) => ({ claim: `a${i}` }));
    const batches = importBatches({ version: 1, experience: { employments: [{ company: "Acme", role: "Dev", achievements }] } });
    expect(batches).toHaveLength(2);
    const places = batches.map((b) => (b.experience as { employments: { company: string; achievements: unknown[] }[] }).employments);
    expect(places.map((p) => [p.length, p[0].company, p[0].achievements.length])).toEqual([
      [1, "Acme", IMPORT_MAX_ACHIEVEMENTS],
      [1, "Acme", 1],
    ]);
  });
});

describe("mergeReport", () => {
  it("sums the counters and unions the lists", () => {
    const total: ImportReport = { imported: [], calls: 0 };
    const e = { employments_created: 1, employments_matched: 2, achievements_created: 3, achievements_skipped: 4 };
    mergeReport(total, { imported: ["profile", "experience"], experience: e, not_in_dictionary: ["x"] });
    mergeReport(total, { imported: ["experience"], experience: e, not_in_dictionary: ["x", "y"] });
    expect(total).toEqual({
      imported: ["profile", "experience"],
      calls: 2,
      not_in_dictionary: ["x", "y"],
      experience: { employments_created: 2, employments_matched: 4, achievements_created: 6, achievements_skipped: 8 },
    });
  });
});

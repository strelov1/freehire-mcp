import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readProfileFile, writeProfileFile } from "./profileFiles.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** fileHandleMethods returns the prototype every open file handle shares: Node does not
 * export the FileHandle class, so a probe handle is the way to reach it. */
async function fileHandleMethods(dir: string) {
  const probe = await open(join(dir, "probe"), "w");
  await probe.close();
  return Object.getPrototypeOf(probe);
}

describe("writeProfileFile", () => {
  it("removes the file it created when the write fails, so a retry is not refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fh-"));
    vi.spyOn(await fileHandleMethods(dir), "writeFile").mockRejectedValueOnce(new Error("disk full"));
    const target = join(dir, "profile.json");
    await expect(writeProfileFile(target, "{}\n", false)).rejects.toThrow("disk full");
    expect(existsSync(target)).toBe(false);
    await writeProfileFile(target, "{}\n", false);
    expect(existsSync(target)).toBe(true);
  });
});

describe("readProfileFile", () => {
  it("refuses a file that grows after its size was taken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fh-"));
    const target = join(dir, "profile.json");
    writeFileSync(target, '{"profile": {"skills": ["go"]}}');
    vi.spyOn(await fileHandleMethods(dir), "stat").mockResolvedValueOnce({ size: 2 });
    await expect(readProfileFile(target)).rejects.toThrow(/changed while it was read/);
  });

  it("parses a file that fits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fh-"));
    const target = join(dir, "profile.json");
    writeFileSync(target, '{"profile": {"skills": ["go"]}}');
    await expect(readProfileFile(target)).resolves.toEqual({ profile: { skills: ["go"] } });
  });
});

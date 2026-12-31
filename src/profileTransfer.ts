// The profile document (format freehire.profile) and the calls that load it. The server takes
// at most 300 places and 3000 achievements per import call, so a bigger bank is sent in
// several; the experience import only adds, which makes the split safe to repeat.
// Mirrors the freehire CLI's `profile import`.

export const PROFILE_SECTIONS = ["experience", "profile", "about"] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export const IMPORT_MAX_PLACES = 300;
export const IMPORT_MAX_ACHIEVEMENTS = 3000;

type Doc = Record<string, unknown>;

function isObject(v: unknown): v is Doc {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** importBatches turns a document into the request bodies that load it. The first carries
 * the header and the profile and about sections; the experience is split across as many as
 * the per-call limits need. With sections set, the other sections are dropped first. */
export function importBatches(input: unknown, sections?: ProfileSection[]): Doc[] {
  if (!isObject(input)) throw new Error("the document is not a JSON object");
  // An export copied from an API response may still be wrapped in its envelope.
  let doc: Doc = { ...input };
  if (Object.keys(doc).length === 1 && isObject(doc.data)) doc = { ...doc.data };
  if (sections && sections.length > 0) {
    for (const s of PROFILE_SECTIONS) if (!sections.includes(s)) delete doc[s];
  }
  if (!PROFILE_SECTIONS.some((s) => doc[s] !== undefined && doc[s] !== null)) {
    throw new Error("nothing to import: the document has none of the sections profile, about, experience");
  }
  if (doc.experience === undefined || doc.experience === null) return [doc];

  const chunks = splitExperience(doc.experience);
  const header: Doc = {};
  for (const k of ["format", "version"]) if (k in doc) header[k] = doc[k];
  return chunks.map((experience, i) => (i === 0 ? { ...doc, experience } : { ...header, experience }));
}

function list(v: unknown, name: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`\`experience.${name}\` is not a list`);
  return v;
}

function achievementsOf(place: unknown): number {
  return isObject(place) && Array.isArray(place.achievements) ? place.achievements.length : 0;
}

/** splitExperience cuts an experience section into pieces within the per-call limits.
 * Places stay whole; unplaced achievements are cut wherever the count runs out. */
function splitExperience(exp: unknown): unknown[] {
  if (!isObject(exp)) throw new Error("`experience` is not a JSON object");
  const places = list(exp.employments, "employments");
  const unplaced = list(exp.unplaced, "unplaced");
  const total = places.reduce<number>((n, p) => n + achievementsOf(p), 0) + unplaced.length;
  if (places.length <= IMPORT_MAX_PLACES && total <= IMPORT_MAX_ACHIEVEMENTS) return [exp];

  type Piece = { employments: unknown[]; unplaced: unknown[]; achievements: number };
  const pieces: Piece[] = [{ employments: [], unplaced: [], achievements: 0 }];
  let cur = pieces[0];
  const open = () => {
    cur = { employments: [], unplaced: [], achievements: 0 };
    pieces.push(cur);
  };
  for (const p of places.flatMap(splitBigPlace)) {
    const n = achievementsOf(p);
    if (cur.employments.length === IMPORT_MAX_PLACES || (cur.achievements > 0 && cur.achievements + n > IMPORT_MAX_ACHIEVEMENTS)) open();
    cur.employments.push(p);
    cur.achievements += n;
  }
  for (const a of unplaced) {
    if (cur.achievements >= IMPORT_MAX_ACHIEVEMENTS) open();
    cur.unplaced.push(a);
    cur.achievements++;
  }
  const { employments: _e, unplaced: _u, ...rest } = exp;
  return pieces.map((p, i) => ({ ...(i === 0 ? rest : {}), employments: p.employments, unplaced: p.unplaced }));
}

/** splitBigPlace turns a place with more achievements than one call takes into copies of it,
 * each with a share; the server matches the copies to one place on company and role. */
function splitBigPlace(place: unknown): unknown[] {
  if (!isObject(place) || !Array.isArray(place.achievements) || place.achievements.length <= IMPORT_MAX_ACHIEVEMENTS) {
    return [place];
  }
  const all = place.achievements;
  const copies: unknown[] = [];
  for (let start = 0; start < all.length; start += IMPORT_MAX_ACHIEVEMENTS) {
    copies.push({ ...place, achievements: all.slice(start, start + IMPORT_MAX_ACHIEVEMENTS) });
  }
  return copies;
}

export type ImportReport = {
  imported: string[];
  failed?: Record<string, string>;
  not_in_dictionary?: string[];
  truncated?: string[];
  experience?: {
    employments_created: number;
    employments_matched: number;
    achievements_created: number;
    achievements_skipped: number;
  };
  /** How many requests the import took; 1 unless the bank was split. */
  calls: number;
};

/** mergeReport adds one call's report to the running total. */
export function mergeReport(total: ImportReport, r: Partial<ImportReport>): void {
  total.calls++;
  const union = (a: string[] | undefined, b: string[] | undefined) => [...new Set([...(a ?? []), ...(b ?? [])])];
  total.imported = union(total.imported, r.imported);
  if (r.failed && Object.keys(r.failed).length > 0) total.failed = { ...total.failed, ...r.failed };
  if (r.not_in_dictionary?.length) total.not_in_dictionary = union(total.not_in_dictionary, r.not_in_dictionary);
  if (r.truncated?.length) total.truncated = union(total.truncated, r.truncated);
  if (r.experience) {
    const e = (total.experience ??= { employments_created: 0, employments_matched: 0, achievements_created: 0, achievements_skipped: 0 });
    e.employments_created += r.experience.employments_created ?? 0;
    e.employments_matched += r.experience.employments_matched ?? 0;
    e.achievements_created += r.experience.achievements_created ?? 0;
    e.achievements_skipped += r.experience.achievements_skipped ?? 0;
  }
}

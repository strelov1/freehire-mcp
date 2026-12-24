// Registers the freehire tools on an McpServer. Each tool is a thin wrapper over a
// client method: it returns the raw API `data` as JSON text, and an API failure
// becomes an isError result (so the agent sees the status, not a crash).

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ApiError, type Client, type HostedResult } from "./client.js";
import { buildFacetParams, marketFacetShape, type FacetInput } from "./facets.js";
import { readProfileFile, resolveProfilePath, writeProfileFile } from "./profileFiles.js";
import { PROFILE_SECTIONS } from "./profileTransfer.js";

/** GetClient lazily resolves the API client, throwing when unauthenticated so the
 * error surfaces as a tool result rather than a failed server launch. */
export type GetClient = () => Client;

type Content =
  | { type: "text"; text: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

type ToolResult = {
  content: Content[];
  isError?: boolean;
};

/** ok serializes API data as pretty JSON text — faithful to the API for the agent. */
function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

/** fail turns an error into an isError result, adding an auth hint on a 401. */
function fail(err: unknown): ToolResult {
  let msg = err instanceof Error ? err.message : String(err);
  if (err instanceof ApiError && err.status === 401) {
    msg += " (set FREEHIRE_TOKEN or run `freehire auth login`)";
  }
  return { content: [{ type: "text", text: msg }], isError: true };
}

/** run executes a client call, mapping success/failure to a tool result. */
async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

/** forward runs one tool on a hosted freehire MCP server and hands its result back as
 * served — the hosted server's own wording, error sentences included. */
async function forward(fn: () => Promise<HostedResult>): Promise<ToolResult> {
  try {
    const res = await fn();
    const content: Content[] = res.content
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => ({ type: "text", text: c.text as string }));
    if (content.length === 0 && res.structuredContent !== undefined) {
      content.push({ type: "text", text: JSON.stringify(res.structuredContent, null, 2) });
    }
    return res.isError ? { content, isError: true } : { content };
  } catch (err) {
    return fail(err);
  }
}

/** args drops the inputs a caller left out, so the hosted server applies its own defaults. */
function args(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
}

const slug = z.string().min(1).describe("The job's public slug (from search or facets results).");

/** registerTools wires every freehire tool onto server, resolving the client lazily
 * through getClient on each call. */
export function registerTools(server: McpServer, getClient: GetClient): void {
  server.registerTool(
    "whoami",
    {
      description:
        "Return the authenticated freehire user (verifies the API key). Call this to confirm auth before other tools.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().me()),
  );

  server.registerTool(
    "profile",
    {
      description:
        "Return the caller's saved job-search profile: their specializations, target skills, excluded skills, location preferences, and contact-free CV. Call this before searching or tailoring to ground your work in what the candidate already told freehire.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().profile()),
  );

  // Forwarded to the signed-in hosted server with the API key: PUT /me/profile is cookie-only,
  // so the hosted tool (same dictionary and caps as the profile page) is the only key route.
  const stringList = z.array(z.string());
  server.registerTool(
    "update_profile",
    {
      description:
        "Change the caller's saved job-search profile: skills, specializations, seniorities, job languages, location preferences, headline and summary. It changes their account, so say what you are about to change and get their agreement first; call `profile` first. Send only the fields that change: a list you send REPLACES the stored one, so use add_skills to add skills without touching the rest. Skills are matched against freehire's skill dictionary; unknown ones are not saved and come back in not_in_dictionary. The result lists which fields were saved.",
      inputSchema: {
        add_skills: stringList.optional().describe('Skills to add to the stored list, e.g. ["nx", "cypress"]. Cannot be combined with skills.'),
        skills: stringList.optional().describe("The full list of skills wanted. Replaces the stored list."),
        excluded_skills: stringList.optional().describe("Skills to avoid. Replaces the stored list."),
        specializations: stringList.optional().describe("Job categories wanted, from the specialization vocabulary (see facets)."),
        seniorities: stringList.optional().describe("Levels wanted, e.g. senior, lead."),
        job_languages: stringList.optional().describe("Two-letter codes of the languages vacancies may be written in."),
        location_preferences: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Where and how they will work (work_modes, remote, base, relocation). Replaces the whole block: read it from `profile` first."),
        headline: z.string().optional().describe("The profile headline, one line. An empty string clears it."),
        summary: z.string().optional().describe("The profile summary, a short paragraph. An empty string clears it."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => forward(() => getClient().callHosted("update_profile", args(input))),
  );

  server.registerTool(
    "facets",
    {
      description:
        "List the market's filter vocabulary: every facet's live values with a vacancy count each, plus the skills list and numeric ranges. Call this FIRST to discover real values for `search` and `market_fit` — do not invent facet values. A filter key the API does not recognise is ignored rather than refused, so a result wrapped as {data, ignored} counted a broader market than the one asked for — retry with the suggested name before quoting any number from it. A VALUE it does not recognise comes back in `ignored_values` (e.g. {\"skills\": [\"golangg\"]}): it matched nothing, so fix the spelling from this list rather than reporting an empty market.",
      inputSchema: { ...marketFacetShape },
      annotations: { readOnlyHint: true },
    },
    async (input) => run(() => getClient().facets(buildFacetParams(input as FacetInput))),
  );

  server.registerTool(
    "search",
    {
      description:
        "Search open jobs by keyword with optional facet filters. Each result carries the job's FULL description as markdown alongside title, company, location and public_slug, plus the total match count — so you can screen a whole result set without calling `job` per hit. Use the returned slug with `job`, `apply`, `save`, etc. " +
        "How to search well: a role has several names, so join two or three in one query with an uppercase OR, e.g. title:SRE OR title:\"site reliability\". Location, work mode, seniority and skills go in their filters, never in the query. If suspiciously few results come back, loosen one constraint at a time and say which. Present results as a table of title, company, location, posted date and link, naming the source. " +
        "Two traps worth knowing. Geography (region/country/city) is ONE OR-group: passing region AND country widens rather than narrows, so drop the region to search a single country. And a filter param the API does not recognize is ignored rather than refused — the search still runs, just broader — so when a result carries an `ignored` list, its `total` answers a wider question than the one asked; retry with the suggested name before reporting the number. A value the API does not recognise (a misspelt skill, say) is reported in `ignored_values` and matches nothing — a total of 0 beside it is a typo, not an empty market: take the right value from `list_filter_values` and retry.",
      inputSchema: {
        query: z
          .string()
          .describe(
            "Free text over title, company, location and the OPENING of the description (its first 2,000 characters of text; the rest is not searched). Empty string matches all. To find a tool or technology anywhere in a posting (Zapier, Make, n8n, Python), use `skills` instead. Operators: double quotes require every quoted word; -word excludes; uppercase OR between terms matches any alternative (at most 5), e.g. golang OR rust; title: at the start of an alternative matches the title only, e.g. title:\"product owner\" OR title:produktchef.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe("Max results to return. Each result includes a full job description, so prefer a modest value."),
        offset: z.number().int().min(0).default(0).describe("Pagination offset."),
        skills: z
          .array(z.string())
          .optional()
          .describe(
            "Filter to jobs listing ANY of these skills (OR; canonical slugs from the `facets` tool). Skills are read from the whole description, so this finds a tool a posting names deep in its text, where `query` cannot reach.",
          ),
        ...marketFacetShape,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit, offset, skills, ...facets }) => {
      const params = buildFacetParams(facets as FacetInput);
      if (skills) for (const s of skills) params.append("skills", s);
      return run(() => getClient().search(query, limit, offset, params));
    },
  );

  server.registerTool(
    "market_fit",
    {
      description:
        "Score a skill list against the live open-vacancy market for a filtered role: headline coverage (% of vacancies listing ≥1 skill), must-have skills held, and the missing skills that unlock the most vacancies. Here `skills` is the MEASURED set, not a filter — use facet params to define the role. One skill probes that skill's demand. A result wrapped as {data, ignored, ignored_values} measured something other than what was asked: fix the named param or value and retry before quoting it.",
      inputSchema: {
        skills: z
          .array(z.string())
          .min(1)
          .describe("The candidate's skills to measure (canonical slugs). One value probes a single skill."),
        ...marketFacetShape,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ skills, ...facets }) =>
      run(() => getClient().coverage(skills, buildFacetParams(facets as FacetInput))),
  );

  server.registerTool(
    "job",
    {
      description: "Fetch a single job's full content by slug (title, company, location, posting URL, description).",
      inputSchema: { slug },
      annotations: { readOnlyHint: true },
    },
    async ({ slug }) => run(() => getClient().getJob(slug)),
  );

  server.registerTool(
    "company",
    {
      description: "Fetch a company and its open jobs by company slug.",
      inputSchema: { slug: z.string().min(1).describe("The company slug (from a job's company_slug).") },
      annotations: { readOnlyHint: true },
    },
    async ({ slug }) => run(() => getClient().getCompany(slug)),
  );

  server.registerTool(
    "apply",
    {
      description: "Mark a job as applied for the authenticated user. Idempotent.",
      inputSchema: { slug },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug }) => run(() => getClient().apply(slug)),
  );

  server.registerTool(
    "save",
    {
      description: "Bookmark a job for later. Idempotent.",
      inputSchema: { slug },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug }) => run(() => getClient().save(slug)),
  );

  server.registerTool(
    "unsave",
    {
      description: "Remove a job's bookmark. A no-op if it was not saved.",
      inputSchema: { slug },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug }) => run(() => getClient().unsave(slug)),
  );

  server.registerTool(
    "stage",
    {
      description:
        "Set a job's application stage. The server validates the value; valid stages are applied/screening/responded/interview/offer/accepted/rejected/withdrawn.",
      inputSchema: {
        slug,
        stage: z.string().min(1).describe("Application stage, e.g. interview, offer, rejected."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug, stage }) => run(() => getClient().track(slug, { stage })),
  );

  server.registerTool(
    "note",
    {
      description: "Attach a free-text note to a tracked job (overwrites the existing note).",
      inputSchema: {
        slug,
        note: z.string().describe("Free-text note to store on the job."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug, note }) => run(() => getClient().track(slug, { notes: note })),
  );

  server.registerTool(
    "my",
    {
      description:
        "List the caller's tracked jobs (viewed/saved/applied) with their stage and note. Filter narrows the set.",
      inputSchema: {
        filter: z
          .enum(["all", "viewed", "saved", "applied"])
          .default("all")
          .describe("Which tracked jobs to list."),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ filter, limit, offset }) => run(() => getClient().myJobs(filter, limit, offset)),
  );

  // CV tailoring — read the fit context, read/patch the CV document, render a PDF.
  // Beta-gated on the server; acts as the authenticated user. Addressed by CV id.
  // The id is opaque: the API hands it out and the caller passes it back. The schema
  // deliberately does not describe its format — a client that validates the shape
  // bakes today's format into a released package, which is what an opaque id avoids.
  const cvId = z
    .string()
    .min(1)
    .describe(
      "The CV id, from cv_tailor or cv_list (or the tailoring workspace URL /tailor/<job>?cv=<id>). Opaque — never construct or guess one.",
    );

  // The two entry points. Every other CV tool takes an id, so without these the cycle can
  // be driven but not started.
  server.registerTool(
    "cv_list",
    {
      description:
        "List the caller's tailored CVs, newest edit first, each with the vacancy it was written for. Use this to find the id the other cv_* tools take, or to check whether a vacancy already has a tailored copy.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().listCVs()),
  );

  server.registerTool(
    "cv_tailor",
    {
      description:
        "Start tailoring a CV to a vacancy, returning the tailored CV's id (plus the base it was copied from and the bound session). Idempotent per vacancy — calling it again for the same slug reopens the copy that already exists, so it is safe when you do not know whether one exists. It spends one of the candidate's AI credits the first time it creates the copy (402 when the balance will not cover it) and 409s when they have no résumé on the site to seed a base CV from — tell them to upload one; you cannot. It does not call a model: the reframing is your work, through cv_context and cv_edit.",
      inputSchema: { job_slug: slug },
      annotations: { readOnlyHint: false },
    },
    async ({ job_slug }) => run(() => getClient().tailorCV(job_slug)),
  );

  server.registerTool(
    "cv_context",
    {
      description:
        "Show the cached fit-analysis context a tailored CV should reframe toward: verdict, recommendation, dimension comments, and the requirement split — missing_have (reframe existing evidence) vs missing_gap (ask the candidate before adding). Read this before editing.",
      inputSchema: { id: cvId },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => run(() => getClient().tailorCVContext(id)),
  );

  server.registerTool(
    "cv_get",
    {
      description:
        "Fetch a tailored CV with its full document (header, summary, experience bullets, skill groups).",
      inputSchema: { id: cvId },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => run(() => getClient().getCV(id)),
  );

  // Edits are addressed by a path into the document, the same model the CLI and the web
  // editor use. Send everything that belongs together in ONE call: the batch is atomic
  // and lands as a single, individually undoable entry in the candidate's history.
  const cvOp = z
    .object({
      kind: z
        .enum(["set", "insert", "remove", "move"])
        .describe("set replaces a node, insert adds one, remove deletes one, move reorders within its list."),
      path: z
        .string()
        .min(1)
        .describe(
          "Where to edit, 0-indexed over what cv_get returned: summary, experience[2].bullets[1], experience[0].stack[0], skills[0].items[3], education[1].degree, style.font_size.",
        ),
      value: z.unknown().optional().describe("The new content. Omit for remove and move."),
      to: z.number().int().optional().describe("Destination index. Only for move."),
      evidence_id: z
        .string()
        .optional()
        .describe("Id of the banked achievement backing this claim. Required for anything stating what the candidate did."),
    })
    .describe("One path-addressed operation.");

  server.registerTool(
    "cv_edit",
    {
      description:
        "Apply a batch of path-addressed edits to a tailored CV, atomically. Read cv_context and cv_get first — indices are counted over the document cv_get returned. THE HONEST WALL: editing with an API key edits as the tailoring agent, and the server enforces it — the candidate's own name, email, phone and links are refused, and anything stating what they DID needs evidence_id, the id of something they asserted themselves. One uncited op rejects the whole batch. For a missing_have requirement, reframe an existing bullet; for a missing_gap, ask the candidate before writing anything. A bad path is a 422 and the CV is untouched. Export with cv_render.",
      inputSchema: {
        id: cvId,
        ops: z.array(cvOp).min(1).describe("Every edit that belongs together, in one call."),
        note: z
          .string()
          .optional()
          .describe("Your own one-line reason for the change; shown to the candidate as the agent's words."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ id, ops, note }) => run(() => getClient().patchCV(id, ops, note)),
  );

  server.registerTool(
    "cv_render",
    {
      description:
        "Render a tailored CV to an ATS PDF, returned as a base64 resource (application/pdf). The bytes are large and not human-readable to the model — call it to produce the deliverable, not to inspect content.",
      inputSchema: { id: cvId },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      try {
        const pdf = await getClient().renderCV(id);
        return {
          content: [
            {
              type: "resource",
              resource: {
                uri: `cv://${id}.pdf`,
                mimeType: "application/pdf",
                blob: Buffer.from(pdf).toString("base64"),
              },
            },
          ],
        };
      } catch (err) {
        return fail(err);
      }
    },
  );

  // The experience bank is the durable record of what the candidate has actually done, and
  // it is what cv_edit's evidence_id points into. Without these tools the honest wall has
  // no key: every claim about the candidate needs a citation and there would be no way to
  // obtain one.
  const employmentId = z
    .string()
    .min(1)
    .describe("The employment id, from experience_list. Opaque — read it, never construct one.");
  const achievementId = z
    .string()
    .min(1)
    .describe("The achievement id, from experience_list. This is also cv_edit's evidence_id.");

  server.registerTool(
    "experience_list",
    {
      description:
        "Read the candidate's whole experience bank: every employment and the achievements attached to it, plus the ones attached to no place under `unplaced`. Each achievement carries a PROVENANCE — cv_import, stated_in_chat and manual mean the candidate asserted it and it may be cited on a CV; agent_inferred means a model read it into the record and it may NOT. Take evidence_id for cv_edit from here.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().listExperience()),
  );

  const employmentShape = {
    kind: z.enum(["job", "project"]).optional().describe('"job" or "project"; defaults to job on create.'),
    company: z.string().optional().describe("Company name, or the project's name."),
    role: z.string().optional().describe("The candidate's title or role there."),
    location: z.string().optional().describe("Free-text location."),
    start: z.string().optional().describe('A free-form date as it would be printed, e.g. "Mar 2021".'),
    end: z.string().optional().describe("Same format as start; omit while ongoing."),
    current: z.boolean().optional().describe("True while the candidate is still there."),
    summary: z.string().optional().describe("One line about the place, for context."),
  };

  server.registerTool(
    "experience_add_employment",
    {
      description:
        "Record a place where evidence was produced — a job or a side project. At least company or role is required. Use the returned id to attach achievements with experience_add_achievement.",
      inputSchema: employmentShape,
      annotations: { readOnlyHint: false },
    },
    async (input) => run(() => getClient().addEmployment(input)),
  );

  server.registerTool(
    "experience_add_achievement",
    {
      description:
        "Record one piece of evidence — the sentence a CV bullet would carry. Only record what the CANDIDATE told you; the server stamps anything created here `manual`, which means they asserted it, and that stamp is what lets it be cited on a CV. A claim already in the bank, under any spelling, is refused as 409 rather than duplicated — so correct the existing one with experience_update_achievement instead of re-adding it.",
      inputSchema: {
        claim: z.string().min(1).describe("The achievement as one CV-bullet-grade sentence."),
        context: z.string().optional().describe("How it was done, in a sentence or two."),
        metrics: z.array(z.string()).optional().describe('Numbers as stated, e.g. ["20s->1s"].'),
        skills: z.array(z.string()).optional().describe('Canonical skill slugs, e.g. ["go", "kubernetes"].'),
        employment_id: employmentId.optional().describe("The place this belongs to; omit to leave it unplaced."),
      },
      annotations: { readOnlyHint: false },
    },
    async (input) => run(() => getClient().addAchievement(input)),
  );

  server.registerTool(
    "experience_update_employment",
    {
      description:
        "Correct a place already in the bank. Only the fields you pass change — everything else is carried over from what is banked, because the API replaces the whole row. Use this to fix a name, a role, or dates.",
      inputSchema: { id: employmentId, ...employmentShape },
      annotations: { readOnlyHint: false },
    },
    async ({ id, ...changes }) => run(() => getClient().updateEmployment(id, changes)),
  );

  server.registerTool(
    "experience_update_achievement",
    {
      description:
        "Correct an achievement already in the bank — most often a typo in the claim, which cannot be fixed by re-adding it. Only the fields you pass change; metrics and skills REPLACE the whole list when given. Correcting does NOT change who is held to have said it: an agent_inferred achievement stays agent_inferred and stays uncitable on a CV. Confirming it with the candidate then recording what THEY said is the only way it becomes citable.",
      inputSchema: {
        id: achievementId,
        claim: z.string().optional().describe("The corrected sentence."),
        context: z.string().optional().describe("How it was done."),
        metrics: z.array(z.string()).optional().describe("Replaces the whole metrics list."),
        skills: z.array(z.string()).optional().describe("Replaces the whole skills list."),
        employment_id: employmentId.optional().describe("Move it to this place."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ id, ...changes }) => run(() => getClient().updateAchievement(id, changes)),
  );

  server.registerTool(
    "experience_remove_achievement",
    {
      description:
        "Delete one achievement from the bank. There is no undo, so confirm with the candidate first — read it back to them and remove it only on a clear yes. It takes nothing else with it. This is how a duplicate goes: keep the richer entry, remove the other.",
      inputSchema: { id: achievementId },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => run(() => getClient().removeAchievement(id)),
  );

  server.registerTool(
    "experience_remove_employment",
    {
      description:
        "Delete a place from the bank. It must hold no achievements — removing a place would delete everything recorded under it, and the server refuses that here (409). To retire a duplicate place, move its achievements to the one being kept with experience_update_achievement, then remove the empty shell. There is no undo; confirm with the candidate first.",
      inputSchema: { id: employmentId },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => run(() => getClient().removeEmployment(id)),
  );

  // The whole profile as one JSON document and back. This server runs on the candidate's
  // machine, so both tools can also work through a file: a big bank is far more than an
  // agent wants to carry in a tool result or argument. The file lives in the profile
  // folder (profileFiles.ts), never anywhere else on the machine.
  const sections = z.array(z.enum(PROFILE_SECTIONS)).optional();
  server.registerTool(
    "profile_export",
    {
      description:
        "The candidate's whole profile as one JSON document (format freehire.profile, version 1): `profile` (job-search preferences), `about` (headline, summary, years, languages, certifications, education) and `experience` (every place with its achievements, each with its provenance). No contacts. With `path`, a file name such as profile.json, the document is written to the freehire profile folder on this machine (~/.freehire/profiles unless FREEHIRE_PROFILE_DIR is set) and only a summary comes back. An existing file is replaced only with overwrite.",
      inputSchema: {
        sections: sections.describe("Sections to export; leave out for all three."),
        path: z
          .string()
          .optional()
          .describe("A .json file name in the profile folder, e.g. profile.json. The document goes there instead of into the result."),
        overwrite: z.boolean().optional().describe("Replace the file if it already exists. Without it an existing file is left untouched and the call fails."),
      },
      // Not read-only: with path it writes a file in the profile folder.
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ sections, path, overwrite }) =>
      run(async () => {
        const target = path === undefined ? undefined : resolveProfilePath(path);
        const doc = await getClient().exportProfile(sections);
        if (!target) return doc;
        await writeProfileFile(target, JSON.stringify(doc, null, 2) + "\n", overwrite === true);
        return { written: target, ...documentSummary(doc) };
      }),
  );

  server.registerTool(
    "profile_import",
    {
      description:
        "Load a freehire.profile document, whole or in parts, from `document` or from a .json file in the freehire profile folder named by `path` (~/.freehire/profiles unless FREEHIRE_PROFILE_DIR is set). This changes the candidate's account, so say what you are about to load and get their agreement first. `sections` keeps only the named sections. In `profile` and `about` a field sent REPLACES the stored one and a field left out stays. `experience` only adds: places match existing ones on company and role, achievements already in the bank are skipped, nothing is deleted, so repeating an import is harmless; a bank bigger than one call allows (300 places, 3000 achievements) is sent in several. Achievements imported with an API key land agent_inferred, whatever the file says: they cannot be cited on a CV until the candidate confirms each one. The result lists the sections imported, any that failed and why, skills not in the dictionary, and how many places and achievements were created or skipped.",
      inputSchema: {
        document: z.record(z.string(), z.unknown()).optional().describe("The document, as profile_export returns it. Give this or path."),
        path: z
          .string()
          .optional()
          .describe("A .json file name in the profile folder, e.g. profile.json, holding the document. Give this or document."),
        sections: sections.describe("Import only these sections; leave out for every section the document has."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ document, path, sections }) =>
      run(async () => {
        if ((document === undefined) === (path === undefined)) throw new Error("give exactly one of document or path");
        const doc = document ?? (await readProfileFile(resolveProfilePath(path as string)));
        return getClient().importProfile(doc, sections);
      }),
  );

  server.registerTool(
    "submit",
    {
      description:
        "Submit a vacancy for moderation. The server stores it as pending and returns it. URL (the dedup key), title, and company are required.",
      inputSchema: createJobShape(),
      annotations: { readOnlyHint: false },
    },
    async (input) => run(() => getClient().submit(input)),
  );

  server.registerTool(
    "my_submissions",
    {
      description: "List the caller's own vacancy submissions with their moderation status.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().mySubmissions()),
  );

  server.registerTool(
    "contribute",
    {
      description:
        "Hand freehire a link to a vacancy or an ATS company career board (the same intake the website and CLI use). If the posting already exists you get its slug back; if we can read the page it is imported into the catalogue; if the company's board is one we do not crawl yet, it is queued for onboarding. The answer's status is one of found, tracked, imported, review or queued. Check sent links later with my_contributions.",
      inputSchema: {
        url: z.string().url().describe("The job posting or company career board URL to contribute."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ url }) => run(() => getClient().contribute(url)),
  );

  server.registerTool(
    "my_contributions",
    {
      description:
        "List the vacancy and company career board links the caller has contributed, with their status: pending (queued for onboarding), review (manual triage), onboarded (now crawled) or rejected.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().myContributions()),
  );

  // Catalogue tools whose logic lives only on freehire's hosted MCP server: there is no
  // REST route for them, so they are forwarded to it, with the key like every hosted call,
  // and answer in its own words.
  const list = z.array(z.string()).optional();
  const hostedSearchShape = {
    query: z
      .string()
      .optional()
      .describe("Free text, with the same operators as `search` (quotes, -word, uppercase OR, title:)."),
    countries: list.describe("ISO 3166-1 alpha-2 codes, e.g. DE, BR."),
    cities: list,
    work_mode: list.describe("Any of remote, hybrid, onsite."),
    regions: list.describe("Any of global, north_america, latam, eu, uk, mena, africa, apac, cis."),
    seniority: list.describe("Any of intern, junior, middle, senior, lead, staff, principal, c_level."),
    category: list.describe("Role family, e.g. backend, frontend, devops, data."),
    skills: list.describe("Technologies, e.g. go, kubernetes, react."),
    require_all_skills: z.boolean().optional().describe("true: every listed skill must be present, not just one."),
    exclude_skills: list.describe("Technologies the posting must not ask for, e.g. php."),
    employment_type: list.describe("Any of full_time, part_time, contract, internship."),
    salary_min: z.number().int().optional(),
    salary_currency: z.string().optional().describe("ISO 4217 code, e.g. USD."),
    visa_sponsorship: z.boolean().optional(),
    english_level: list.describe("CEFR levels, e.g. B2, C1."),
    relocation: list.describe("Any of supported, required, not_supported."),
    company_slugs: list.describe("Employer identifiers, as carried by a result's company_slug."),
    exclude_company_slugs: list.describe("Employers to leave out."),
    sources: list.describe("Job boards to restrict to."),
    posted_within_days: z.number().int().optional(),
  };

  server.registerTool(
    "check_jobs_open",
    {
      description:
        "Check whether postings are still open, by the public_slug search results carry — up to 50 per call. Use it before presenting a shortlist or acting on a saved one: each posting answers open, closed or not_found, with when it closed or was last seen live.",
      inputSchema: { slugs: z.array(z.string().min(1)).min(1).describe("Posting slugs; up to 50 are checked per call.") },
      annotations: { readOnlyHint: true },
    },
    async ({ slugs }) => forward(() => getClient().callHosted("check_jobs_open", { slugs })),
  );

  server.registerTool(
    "similar_jobs",
    {
      description:
        "Postings most similar to one posting, by its slug, nearest first — for \"show me more like this\". Empty for the newest postings, whose neighbours are not computed yet.",
      inputSchema: {
        slug,
        limit: z.number().int().min(1).max(20).optional().describe("How many to return, up to 20."),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => forward(() => getClient().callHosted("similar_jobs", args(input))),
  );

  server.registerTool(
    "salary_stats",
    {
      description:
        "Salary percentiles (25th, median, 75th) from open postings that state pay, scoped by role family, seniority and country, with the sample size behind each figure. Currencies and pay periods are reported separately, never converted.",
      inputSchema: {
        category: z.string().optional().describe("Role family, e.g. backend, frontend, devops, data."),
        seniority: z.string().optional().describe("One of intern, junior, middle, senior, lead, staff, principal, c_level."),
        country: z.string().optional().describe("ISO 3166-1 alpha-2 code, e.g. DE."),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => forward(() => getClient().callHosted("salary_stats", args(input))),
  );

  server.registerTool(
    "job_market_stats",
    {
      description:
        "How many open postings match a set of filters, and their most common role families, seniorities, skills, work modes, countries and regions. Values a filter does not recognise are dropped and named in the answer — fix them before quoting a figure.",
      inputSchema: hostedSearchShape,
      annotations: { readOnlyHint: true },
    },
    async (input) => forward(() => getClient().callHosted("job_market_stats", args(input))),
  );

  server.registerTool(
    "list_filter_values",
    {
      description:
        "The values one job-search filter accepts — skills, categories, seniorities, sources, countries and the rest — each with how many open postings carry it, most common first. A value not listed matches no posting. Use it before filtering on a value you are not sure of, and to fix one a search reported in ignored_values.",
      inputSchema: {
        filter: z
          .string()
          .min(1)
          .describe(
            "One of category, seniority, skills, work_mode, regions, countries, cities, sources, employment_type, english_level, relocation.",
          ),
        contains: z
          .string()
          .optional()
          .describe("Keep only values containing this text, e.g. kube; for skills a known alias also finds its value (golang finds go)."),
        limit: z.number().int().min(1).max(200).optional().describe("How many values to return, up to 200."),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => forward(() => getClient().callHosted("list_filter_values", args(input))),
  );

  // Job alerts — forwarded to the signed-in hosted server with the API key, so an alert
  // made here is the website's own: one saved search over any filters, delivered on the
  // channels the account has connected. MCP cannot push, so these only manage delivery.
  const alertExample =
    'e.g. remote senior Go roles in the EU paying at least 80k EUR is {"filters":{"work_mode":["remote"],"seniority":["senior"],"skills":["go"],"regions":["eu"],"salary_currency":["EUR"]},"salary_min":80000}';
  const channel = z.enum(["email", "telegram", "push", "webhook"]);
  const alertSearchShape = {
    query: z.string().optional().describe("Free-text query, with the job search's operators."),
    filters: z
      .record(z.string(), z.array(z.string()))
      .optional()
      .describe(
        "Facet filters by param name (skills, seniority, category, work_mode, regions, countries, cities, metros, company_slug, employment_type, salary_currency, source, …), each a list of values. An unknown filter name is refused.",
      ),
    salary_min: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Only postings whose stated salary floor is at least this, in the posting's currency — pair it with filters.salary_currency. 0 clears it on update."),
    salary_max: z.number().int().min(0).optional().describe("Only postings whose stated salary ceiling is at most this. 0 clears it on update."),
  };
  const alertId = z.number().int().describe("The alert id, from list_subscriptions or subscribe.");

  server.registerTool(
    "subscribe",
    {
      description:
        "Create a job alert: a saved search over ANY of the job search's filters whose new postings are delivered to the person on the channels their account has connected (email, Telegram, the mobile app, a webhook) — this conversation is not notified. " +
        alertExample +
        ". Run the same search with `search` first so the person sees what they will get. The search must narrow the catalogue. Values not in a filter's vocabulary are dropped and named in ignored_params. Leave channels empty for the default (email when alert mail is on, otherwise the first connected channel). The answer's alert.id addresses the alert from then on. Saves the search on the account (or reuses the one already selecting the same postings); nothing existing is changed.",
      inputSchema: {
        ...alertSearchShape,
        name: z.string().optional().describe("A name for the alert (1-100 characters). Omit to name it from its filters."),
        channels: z.array(channel).optional().describe("Where to deliver. Only a channel the account has connected is accepted."),
      },
      annotations: { readOnlyHint: false },
    },
    async (input) => forward(() => getClient().callHosted("subscribe", args(input))),
  );

  server.registerTool(
    "list_subscriptions",
    {
      description:
        "List the person's job alerts with every setting: id, name, a readable filter summary AND the search as the structured object the alert tools take (query, filters, salary_min/max; `other` holds website-only filters an update keeps), whether it is paused, and each delivery channel with its active flag, pending matches and last delivery. delivery_schedule is the account-wide digest timing every alert shares.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => forward(() => getClient().callHosted("list_subscriptions", {})),
  );

  server.registerTool(
    "update_subscription",
    {
      description:
        "Change one of the person's job alerts by its id. Read its current search from list_subscriptions and pass only what changes — every field is optional: name; the search (query, filters, salary_min, salary_max — each replaces that part, an empty filters object clears the facet filters, a salary bound of 0 clears it; website-only filters in `other` are kept); channels (the full set to deliver on — added ones must be connected, missing ones stop); paused (true stops every channel, false resumes them — prefer it to unsubscribe for holding an alert). The new search must still narrow the catalogue, and unknown values are dropped and named in ignored_params. " +
        alertExample +
        ". Digest timing is account-wide and not changed here. A removed channel's record of matches is deleted with it.",
      inputSchema: {
        id: alertId,
        ...alertSearchShape,
        name: z.string().optional().describe("A new name (1-100 characters)."),
        channels: z.array(channel).optional().describe("The complete set of channels to deliver on."),
        paused: z.boolean().optional().describe("true pauses every channel, false resumes them."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => forward(() => getClient().callHosted("update_subscription", args(input))),
  );

  server.registerTool(
    "unsubscribe",
    {
      description:
        "Stop one job alert by its id, on every channel or on the one named. Deletes the alert's delivery on those channels and their record of matches; the saved search itself stays on the account as a bookmarked search. To hold an alert for a while, pause it with update_subscription instead.",
      inputSchema: {
        id: alertId,
        channel: channel.optional().describe("Stop only this channel. Omit for all."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (input) => forward(() => getClient().callHosted("unsubscribe", args(input))),
  );

  server.registerTool(
    "subscription_updates",
    {
      description:
        "List the new postings the person's job alerts have matched — the same matches their alerts are built from, newest first, still-open postings only. Narrow to one alert by id, and to a window by since (RFC 3339) or days (default 7, max 30). An alert only matches postings that appeared after it was created, and matching runs every few minutes, so a new one starts empty. delivered says whether an alert already carried the posting.",
      inputSchema: {
        id: alertId.optional().describe("One alert's id; omit for all."),
        since: z.string().optional().describe("Only matches recorded at or after this RFC 3339 time."),
        days: z.number().int().min(1).max(30).optional().describe("Look back this many days (default 7, max 30). Ignored when since is given."),
        limit: z.number().int().min(1).max(50).optional().describe("How many postings (default 20, max 50)."),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => forward(() => getClient().callHosted("subscription_updates", args(input))),
  );

  // Moderator-only tools. A regular API key gets a 403 (surfaced as isError).
  server.registerTool(
    "jobs_add",
    {
      description:
        "Moderator: create a hand-curated job. URL is the dedup key — re-adding the same URL updates the posting. `description` is stored and rendered as HTML. Requires the moderator role (403 otherwise).",
      inputSchema: createJobShape(),
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => run(() => getClient().createJob(input)),
  );

  server.registerTool(
    "jobs_edit",
    {
      description:
        "Moderator: partially update a manual job by slug. Only the provided fields change; the URL identity is not editable. Requires the moderator role (403 otherwise).",
      inputSchema: {
        slug,
        title: z.string().optional(),
        company: z.string().optional(),
        location: z.string().optional(),
        remote: z.boolean().optional(),
        description: z.string().optional().describe("Stored and rendered as HTML."),
        posted_at: z.string().optional().describe("RFC3339 timestamp."),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ slug, ...params }) => run(() => getClient().editJob(slug, params)),
  );

  server.registerTool(
    "submissions_pending",
    {
      description: "Moderator: list the pending submission review queue. Requires the moderator role (403 otherwise).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => run(() => getClient().pendingSubmissions()),
  );

  server.registerTool(
    "submission_approve",
    {
      description: "Moderator: approve a pending submission, minting a live job. Requires the moderator role (403 otherwise).",
      inputSchema: { id: z.number().int().describe("The submission id.") },
      annotations: { readOnlyHint: false },
    },
    async ({ id }) => run(() => getClient().approveSubmission(id)),
  );

  server.registerTool(
    "submission_reject",
    {
      description: "Moderator: reject a pending submission with an optional reason. Requires the moderator role (403 otherwise).",
      inputSchema: {
        id: z.number().int().describe("The submission id."),
        reason: z.string().default("").describe("Optional rejection reason."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ id, reason }) => run(() => getClient().rejectSubmission(id, reason)),
  );
}

/** createJobShape is the shared input schema for `submit` and `jobs_add`. */
function createJobShape() {
  return {
    url: z.string().url().describe("The posting URL — the dedup key. Required."),
    title: z.string().min(1).describe("Job title. Required."),
    company: z.string().min(1).describe("Company name. Required."),
    source: z.string().optional().describe("The posting's real origin (defaults to 'manual' server-side)."),
    location: z.string().optional(),
    remote: z.boolean().optional(),
    description: z.string().optional().describe("Stored and rendered as HTML."),
    posted_at: z.string().optional().describe("RFC3339 timestamp."),
  };
}

/** documentSummary counts what an exported document holds, for the reply when the document
 * itself went to a file. */
function documentSummary(doc: unknown): { sections: string[]; employments: number; achievements: number } {
  const d = (doc ?? {}) as Record<string, unknown>;
  const exp = (d.experience ?? {}) as { employments?: { achievements?: unknown[] }[]; unplaced?: unknown[] };
  const employments = exp.employments ?? [];
  const achievements = employments.reduce((n, e) => n + (e.achievements?.length ?? 0), 0) + (exp.unplaced?.length ?? 0);
  return { sections: PROFILE_SECTIONS.filter((s) => d[s] != null), employments: employments.length, achievements };
}

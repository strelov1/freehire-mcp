import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { Client } from "./client.js";
import { MAX_IMPORT_BYTES } from "./profileFiles.js";
import { registerTools } from "./tools.js";

// A recording mock of the freehire API, plus a linked MCP client/server pair so
// tests can call tools end-to-end and assert what reached the upstream API.
let api: http.Server;
let last: { method: string; url: string; auth: string | undefined; body: string };
let apiStatus = 200;
let apiBody: unknown = { data: null };

let mcp: McpClient;

beforeEach(async () => {
  apiStatus = 200;
  apiBody = { data: null };
  api = http.createServer((req, res) => {
    last = { method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body: "" };
    // The request body is recorded, not discarded: a tool that reaches the right URL
    // with the wrong body still fails against the real server, and that is exactly
    // how cv_edit shipped broken.
    req.on("data", (chunk) => {
      last.body += chunk;
    });
    req.on("end", () => {
      res.writeHead(apiStatus, { "Content-Type": "application/json" });
      res.end(JSON.stringify(apiBody));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, resolve));
  const baseURL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  const server = new McpServer({ name: "freehire-test", version: "0" });
  registerTools(server, () => new Client(baseURL, "fhk_test"));

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  mcp = new McpClient({ name: "test-client", version: "0" });
  await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);
});

afterEach(async () => {
  delete process.env.FREEHIRE_PROFILE_DIR;
  await mcp.close();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

/** useProfileDir points the profile folder at a fresh temporary directory for one test. */
function useProfileDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "fh-"));
  process.env.FREEHIRE_PROFILE_DIR = dir;
  return dir;
}

function resultText(res: { content: unknown }): string {
  return (res.content as { type: string; text: string }[])[0].text;
}

describe("registerTools", () => {
  it("registers the full CLI-mirrored tool set", async () => {
    const { tools } = await mcp.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "apply",
        "check_jobs_open",
        "company",
        "contribute",
        "cv_context",
        "cv_edit",
        "cv_get",
        "cv_list",
        "cv_render",
        "cv_tailor",
        "experience_add_achievement",
        "experience_add_employment",
        "experience_list",
        "experience_remove_achievement",
        "experience_remove_employment",
        "experience_update_achievement",
        "experience_update_employment",
        "facets",
        "job",
        "jobs_add",
        "jobs_edit",
        "job_market_stats",
        "list_filter_values",
        "list_subscriptions",
        "market_fit",
        "my",
        "my_contributions",
        "my_submissions",
        "note",
        "profile",
        "profile_export",
        "profile_import",
        "salary_stats",
        "save",
        "search",
        "similar_jobs",
        "stage",
        "submission_approve",
        "submission_reject",
        "submissions_pending",
        "submit",
        "subscribe",
        "subscription_updates",
        "unsave",
        "unsubscribe",
        "update_profile",
        "update_subscription",
        "whoami",
      ].sort(),
    );
  });

  it("search dispatches to the right path with the bearer token and facet params", async () => {
    apiBody = { data: [{ public_slug: "s1" }], meta: { total: 1 } };
    const res = await mcp.callTool({
      name: "search",
      arguments: { query: "go", region: ["eu"], skills: ["docker"] },
    });
    expect(res.isError).toBeFalsy();
    expect(last.auth).toBe("Bearer fhk_test");
    const q = new URLSearchParams(last.url.split("?")[1]);
    expect(last.url.startsWith("/api/v1/agent/jobs/search")).toBe(true);
    expect(q.get("q")).toBe("go");
    expect(q.get("regions")).toBe("eu");
    expect(q.get("skills")).toBe("docker");
  });

  it("returns the API data as text content on success", async () => {
    apiBody = { data: { email: "me@example.com" } };
    const res = await mcp.callTool({ name: "whoami", arguments: {} });
    expect(res.isError).toBeFalsy();
    const text = (res.content as { type: string; text: string }[])[0].text;
    expect(JSON.parse(text)).toEqual({ email: "me@example.com" });
  });

  it("cv_edit PATCHes the CV with a path-addressed ops batch", async () => {
    apiBody = { data: { id: "3f2a9c14-7b6e-4a58-9d21-8e4c5f0b1a76" } };
    const ops = [
      { kind: "set", path: "summary", value: "Senior backend engineer", evidence_id: "atom-9" },
      { kind: "remove", path: "skills[2]" },
    ];
    const res = await mcp.callTool({
      name: "cv_edit",
      arguments: { id: "3f2a9c14-7b6e-4a58-9d21-8e4c5f0b1a76", ops, note: "tailored to the role" },
    });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("PATCH");
    expect(last.url).toBe("/api/v1/me/cvs/3f2a9c14-7b6e-4a58-9d21-8e4c5f0b1a76");
    expect(JSON.parse(last.body)).toEqual({ ops, note: "tailored to the role" });
  });

  it("cv_render returns the PDF as a base64 resource", async () => {
    apiBody = { pdf: "x" };
    const res = await mcp.callTool({ name: "cv_render", arguments: { id: "3f2a9c14-7b6e-4a58-9d21-8e4c5f0b1a76" } });
    expect(res.isError).toBeFalsy();
    expect(last.url).toBe("/api/v1/me/cvs/3f2a9c14-7b6e-4a58-9d21-8e4c5f0b1a76/pdf");
    const resource = (res.content as { type: string; resource?: { mimeType: string; blob: string } }[])[0];
    expect(resource.type).toBe("resource");
    expect(resource.resource?.mimeType).toBe("application/pdf");
    expect(Buffer.from(resource.resource!.blob, "base64").toString()).toBe('{"pdf":"x"}');
  });

  it("surfaces an API error as an isError result with an auth hint on 401", async () => {
    apiStatus = 401;
    apiBody = { error: "unauthorized" };
    const res = await mcp.callTool({ name: "whoami", arguments: {} });
    expect(res.isError).toBe(true);
    const text = (res.content as { type: string; text: string }[])[0].text;
    expect(text).toContain("401");
    expect(text).toContain("freehire auth login");
  });

  it("profile returns the candidate profile", async () => {
    apiBody = { data: { skills: ["typescript", "go"] } };
    const res = await mcp.callTool({ name: "profile", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("GET");
    expect(last.url).toBe("/api/v1/me/profile");
    const text = (res.content as { type: string; text: string }[])[0].text;
    expect(JSON.parse(text)).toEqual({ skills: ["typescript", "go"] });
  });

  it("profile_export asks for the named sections and can write the document to a file", async () => {
    apiBody = { data: { format: "freehire.profile", version: 1, experience: { employments: [{ achievements: [{}, {}] }], unplaced: [{}] } } };
    const path = join(useProfileDir(), "profile.json");
    writeFileSync(path, "x".repeat(10_000), { mode: 0o644 });
    const res = await mcp.callTool({ name: "profile_export", arguments: { sections: ["experience"], path: "profile.json", overwrite: true } });
    expect(res.isError).toBeFalsy();
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(last.url).toBe("/api/v1/me/profile/export?sections=experience");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual((apiBody as { data: unknown }).data);
    const text = (res.content as { type: string; text: string }[])[0].text;
    expect(JSON.parse(text)).toEqual({ written: path, sections: ["experience"], employments: 1, achievements: 3 });
  });

  it("profile_import reads a file, keeps only the named sections and returns the report", async () => {
    apiBody = { data: { imported: ["experience"], experience: { employments_created: 1, employments_matched: 0, achievements_created: 1, achievements_skipped: 0 } } };
    const path = join(useProfileDir(), "profile.json");
    writeFileSync(path, JSON.stringify({ format: "freehire.profile", version: 1, profile: { skills: ["go"] }, experience: { employments: [{ company: "Acme", achievements: [{ claim: "a" }] }] } }));
    const res = await mcp.callTool({ name: "profile_import", arguments: { path, sections: ["experience"] } });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("POST");
    expect(last.url).toBe("/api/v1/me/profile/import");
    const sent = JSON.parse(last.body);
    expect(sent.profile).toBeUndefined();
    expect(sent.experience.employments[0].company).toBe("Acme");
    const report = JSON.parse((res.content as { type: string; text: string }[])[0].text);
    expect(report).toMatchObject({ imported: ["experience"], calls: 1, experience: { achievements_created: 1 } });
  });

  it("profile_import wants exactly one of document or path", async () => {
    const res = await mcp.callTool({ name: "profile_import", arguments: {} });
    expect(res.isError).toBe(true);
  });

  it("profile_export leaves an existing file alone unless told to overwrite it", async () => {
    apiBody = { data: { format: "freehire.profile", version: 1, profile: { skills: ["go"] } } };
    const path = join(useProfileDir(), "profile.json");
    writeFileSync(path, "keep me");
    const res = await mcp.callTool({ name: "profile_export", arguments: { path: "profile.json" } });
    expect(res.isError).toBe(true);
    expect(resultText(res)).toMatch(/already exists/);
    expect(readFileSync(path, "utf8")).toBe("keep me");
  });

  it("profile_export and profile_import refuse a file outside the profile folder", async () => {
    const dir = useProfileDir();
    const outside = join(tmpdir(), "freehire-outside.json");
    for (const path of [outside, "../escape.json", "sub/profile.json", "notes.txt"]) {
      for (const name of ["profile_export", "profile_import"]) {
        const res = await mcp.callTool({ name, arguments: { path } });
        expect(res.isError).toBe(true);
        expect(resultText(res)).toContain(dir);
      }
    }
  });

  it("profile_import refuses a file over the size limit", async () => {
    const path = join(useProfileDir(), "big.json");
    writeFileSync(path, "");
    truncateSync(path, MAX_IMPORT_BYTES + 1);
    const res = await mcp.callTool({ name: "profile_import", arguments: { path: "big.json" } });
    expect(res.isError).toBe(true);
    expect(resultText(res)).toMatch(/reads files up to/);
  });

  it("profile_import and profile_export refuse a symbolic link in the profile folder", async (ctx) => {
    apiBody = { data: { format: "freehire.profile", version: 1, profile: { skills: ["go"] } } };
    const outside = join(mkdtempSync(join(tmpdir(), "fh-outside-")), "secret.json");
    writeFileSync(outside, '{"keep": true}');
    try {
      symlinkSync(outside, join(useProfileDir(), "link.json"));
    } catch (err) {
      // Windows needs a privilege to create one.
      if ((err as NodeJS.ErrnoException).code === "EPERM") ctx.skip();
      throw err;
    }
    const calls = [
      { name: "profile_import", arguments: { path: "link.json" } },
      { name: "profile_export", arguments: { path: "link.json", overwrite: true } },
    ];
    for (const call of calls) {
      const res = await mcp.callTool(call);
      expect(res.isError).toBe(true);
      expect(resultText(res)).toMatch(/is a symbolic link/);
    }
    expect(readFileSync(outside, "utf8")).toBe('{"keep": true}');
  });

  it("contribute posts url and surface to /jobs/resolve", async () => {
    apiBody = { data: { public_slug: "dev-acme", status: "imported" } };
    const res = await mcp.callTool({
      name: "contribute",
      arguments: { url: "https://acme.recruitee.com/o/dev" },
    });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("POST");
    expect(last.url).toBe("/api/v1/jobs/resolve");
    expect(JSON.parse(last.body)).toEqual({
      url: "https://acme.recruitee.com/o/dev",
      surface: "cli",
    });
  });

  it("my_contributions lists caller contributions", async () => {
    apiBody = { data: [{ url: "https://acme.recruitee.com", status: "pending" }] };
    const res = await mcp.callTool({ name: "my_contributions", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("GET");
    expect(last.url).toBe("/api/v1/me/contributions");
  });

  it("forwards a catalogue tool to the hosted server with the key, which admits no anonymous call", async () => {
    apiBody = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"jobs":[]}' }] } };
    const res = await mcp.callTool({ name: "check_jobs_open", arguments: { slugs: ["a-1", "b-2"] } });
    expect(res.isError).toBeFalsy();
    expect(last.method).toBe("POST");
    expect(last.url).toBe("/api/v1/mcp");
    expect(last.auth).toBe("Bearer fhk_test");
    expect(JSON.parse(last.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "check_jobs_open", arguments: { slugs: ["a-1", "b-2"] } },
    });
    expect((res.content as { text: string }[])[0].text).toBe('{"jobs":[]}');
  });

  it("forwards an alert tool to the unified hosted server with the key, sending only given fields", async () => {
    apiBody = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"alert":{"id":7}}' }] } };
    const res = await mcp.callTool({
      name: "update_subscription",
      arguments: { id: 7, paused: true },
    });
    expect(res.isError).toBeFalsy();
    expect(last.url).toBe("/api/v1/mcp");
    expect(last.auth).toBe("Bearer fhk_test");
    expect(JSON.parse(last.body).params).toEqual({ name: "update_subscription", arguments: { id: 7, paused: true } });
  });

  it("update_profile forwards to the signed-in hosted server with the key", async () => {
    apiBody = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"saved":["add_skills"]}' }] } };
    const res = await mcp.callTool({ name: "update_profile", arguments: { add_skills: ["nx", "design systems"] } });
    expect(res.isError).toBeFalsy();
    expect(last.auth).toBe("Bearer fhk_test");
    expect(JSON.parse(last.body).params).toEqual({
      name: "update_profile",
      arguments: { add_skills: ["nx", "design systems"] },
    });
  });

  it("passes a hosted tool's refusal through as an isError result in its own words", async () => {
    apiBody = {
      jsonrpc: "2.0",
      id: 1,
      result: { isError: true, content: [{ type: "text", text: "add at least one filter or a query" }] },
    };
    const res = await mcp.callTool({ name: "subscribe", arguments: { filters: { skills: ["golangg"] } } });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain("add at least one filter");
    expect(JSON.parse(last.body).params.arguments).toEqual({ filters: { skills: ["golangg"] } });
  });

  it("reports a refused key on the signed-in server with its status", async () => {
    apiStatus = 403;
    apiBody = { error: "api key scope is insufficient for this endpoint" };
    const res = await mcp.callTool({ name: "list_subscriptions", arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain("403");
  });

  it("search carries an unknown value back as ignored_values", async () => {
    apiBody = { data: [], meta: { total: 0, ignored_values: { skills: ["golangg"] } } };
    const res = await mcp.callTool({ name: "search", arguments: { query: "", skills: ["golangg"] } });
    const page = JSON.parse((res.content as { text: string }[])[0].text);
    expect(page.total).toBe(0);
    expect(page.ignored_values).toEqual({ skills: ["golangg"] });
  });

  it("facets wraps an unknown value as {data, ignored_values}", async () => {
    apiBody = { data: { skills: [] }, meta: { ignored_values: { skills: ["golangg"] } } };
    const res = await mcp.callTool({ name: "facets", arguments: { facets: { skills: "golangg" } } });
    const out = JSON.parse((res.content as { text: string }[])[0].text);
    expect(out).toEqual({ data: { skills: [] }, ignored_values: { skills: ["golangg"] } });
  });
});

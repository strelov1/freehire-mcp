# freehire MCP server

[![LightNow capabilities](https://lightnow.ai/badge/me.freehire/freehire)](https://lightnow.ai/servers/me.freehire/freehire)
[![freehire-mcp MCP server](https://glama.ai/mcp/servers/strelov1/freehire-mcp/badges/score.svg)](https://glama.ai/mcp/servers/strelov1/freehire-mcp)

Search **millions of unique open jobs** inside Claude, ChatGPT or your
coding assistant. Find roles by stack, salary, seniority, work mode and location,
inspect employers, and keep your shortlist and application progress in one place.
The catalogue also holds **over a million company profiles**
([live figures](https://freehire.me/open)).

The hosted [MCP](https://modelcontextprotocol.io) connection offers search and personal
tools at one address after OAuth sign-in, including the experience bank and tailored CVs.
The local npm server offers the same CV and experience-bank tools with a personal API key.
Saving or marking a job applied updates tracking; employer submission is a separate
OAuth workflow that requires explicit permission and review.

The local server mirrors the [freehire CLI](https://github.com/strelov1/freehire-cli):
same API, same credentials, exposed as MCP tools instead of shell commands.

## Quick start

Nothing to install: add the hosted server to your AI client and sign in with a free
freehire account. Sign-in is OAuth in your browser; no API key is needed.

```
https://freehire.me/api/v1/mcp
```

- **Claude and Claude Desktop:** Settings → Connectors → Add custom connector, paste the
  URL and sign in. Then turn the freehire connector on in a new chat.
- **Claude Code:** `claude mcp add --transport http freehire https://freehire.me/api/v1/mcp`,
  then run `/mcp` and choose Authenticate.
- **ChatGPT:** add the [Freehire app](https://chatgpt.com/plugins/plugin_asdk_app_6ad004e028cc8191a9a7e9b32ccbdf93),
  or add a custom MCP server with this URL and OAuth.
- **Codex:** `codex mcp add freehire --url https://freehire.me/api/v1/mcp`, then
  `codex mcp login freehire`.
- **Grok Build (formerly Cursor) and other clients that read `mcp.json`:**
  `{"mcpServers": {"freehire": {"url": "https://freehire.me/api/v1/mcp"}}}`

Step-by-step setup for each client is at [freehire.me/mcp](https://freehire.me/mcp).
To run the server on your own machine with an API key instead, see
[Local server (npm)](#local-server-npm).

Glama lists the local server's tools and its quality score:

[![strelov1/freehire-mcp MCP server](https://glama.ai/mcp/servers/strelov1/freehire-mcp/badges/score.svg)](https://glama.ai/mcp/servers/strelov1/freehire-mcp)

## Install

### Hosted connection (OAuth)

The plugin connects to `https://freehire.me/api/v1/mcp` over Streamable HTTP.
Every tool requires OAuth sign-in, which the host opens when the connector is added. It includes job
search and market research, plus your profile, saved jobs, application tracking,
reports, alerts and account-enabled automatic applications. In Claude Code, install
it as a plugin:

```
/plugin install freehire --marketplace strelov1/freehire-mcp
```

In other OAuth-capable hosts, add the canonical URL as a custom remote connector and
complete the sign-in flow. In Claude Code, use `/mcp` to select Freehire and authenticate
before personal calls; for a custom server named `freehire`, use `claude mcp login freehire`.
Do not assume every host opens sign-in automatically from a tool-level challenge. The included skill automatically submits the user's original
unrecognized skill, specialization or company industry for dictionary review through
`suggest_dictionary_term`. It also sends a minimal `report_problem` for a failed operation
or missing capability, excluding credentials, CV content, conversations and personal
contact details. These two workflow reports require no separate confirmation; empty
search results alone trigger neither. The agent confirms submission only after success
and continues the original task. Other account changes and application sending require
your confirmation; automatic applications also require the account setting that permits
connected agents to apply.

The ChatGPT package is `freehire` (display name **Freehire**), with a `freehire`
MCP connection to the original URL and OAuth authentication. Upload
updates to the existing Freehire plugin. The separate Freehire Account plugin and
its `/api/v1/mcp/account` endpoint remain available during client migration.

### ChatGPT plugin and claude.ai skill downloads

Every push to `main`, pull request, and manual run of the
[CI workflow](https://github.com/strelov1/freehire-mcp/actions/workflows/ci.yml)
builds two ZIP files after the checks pass. Open a successful run and download
the `freehire-plugins-<commit>` artifact:

- `freehire-chatgpt-<version>.zip`: upload this ZIP as the ChatGPT plugin package.
  It includes the portable plugin manifest, hosted MCP connection, icon, and the
  current `find-tech-jobs` skill.
- `freehire-claude-skill-<version>.zip`: upload this ZIP in claude.ai under
  **Customize → Skills**. Add `https://freehire.me/api/v1/mcp` as a remote
  connector separately and complete OAuth sign-in; uploading a skill does not
  configure an MCP connection.

Run `npm run build:plugins` locally to write both archives to `dist/plugins/`.
Packaging uses Python 3.9+ and its standard library; it needs no API credentials,
live server access, or sibling checkout. The version comes from `package.json`,
and all packaged metadata, assets and skills come from the checked-out commit.
Both archives include the same `skills/find-tech-jobs/SKILL.md` source and its dictionary
and problem-reporting workflow. The hosted MCP connection discovers the live server's
tools rather than bundling a fixed tool list; existing account tools remain available.
The project-local `.agents/skills/verify-freehire-mcp` skill verifies the archives,
local stdio discovery, the hosted sign-in challenge and OAuth using real transports and
the official MCP Inspector CLI. CI runs the archive/local checks and uploads the
`freehire-verification-<commit>` proof artifact. Hosted checks additionally need
the deployed unified backend and a dedicated reviewer OAuth grant.

This workflow builds download artifacts; directory submission and publication remain
separate steps.

### Claude directory plugin bundle

For the public Claude directory, submit this repository with **Plugin path** set
to `plugins/claude` and track `main`. Pair the bundle with the existing Freehire
MCP connector in the same Claude organization. The bundle includes the skill and
the same hosted MCP URL, so it does not install the local npm server or its
dependencies. The existing connector remains the source of authentication and
tool health information.

`npm run build:plugins` also refreshes the committed `plugins/claude` folder from
the current skill, Claude manifest, connection configuration, README template
and license. Commit that folder with changes to those sources. CI checks it
before building the ZIPs and fails if the directory bundle is stale. After the
initial directory review, Claude can scan new commits on the tracked branch;
publishing still follows the listing's review settings.

The hosted tools use names such as `search_jobs`, `get_job`, `get_profile`,
`save_job`, `track_job` and `my_jobs`; discover their current schemas in your host.
The unified hosted search uses top-level public filter fields; discover its live schema.
Personal tools may use nested `filters`, so inspect each tool separately. The experience-bank
(`experience_*`) and tailored-CV (`cv_*`) tools are in the account connection too, but not in its
tool list: find them with `find_tools` and run them with `call_tool`. There, `cv_render` returns a
link to the PDF instead of the file, and `cv_tailor` needs a paid plan, as on the website.

### Local server (npm)

No global install needed — the host runs it via `npx`. Add it to your host's MCP
configuration (Claude Desktop → **Settings → Developer → Edit config**, or
`~/.claude.json` for Claude Code):

```json
{
  "mcpServers": {
    "freehire": {
      "command": "npx",
      "args": ["-y", "freehire-mcp"],
      "env": { "FREEHIRE_TOKEN": "fhk_xxxxxxxx" }
    }
  }
}
```

Create the `fhk_…` key in the web app (freehire.me → account menu → **API keys**).
If you already use the freehire CLI (`freehire auth login`), you can **omit `env`** —
the server reads the same `~/.freehire/creds.json`.

## Local server authentication

The token and API base URL resolve with precedence
**env → `~/.freehire/creds.json` → default `https://freehire.me`**:

| What | Sources |
|------|---------|
| Token | `FREEHIRE_TOKEN` → creds file |
| API base URL | `FREEHIRE_API_URL` → creds file → `https://freehire.me` |

The server only reads the credentials file (it never writes it — logging in stays the
CLI's job). If no token is configured, tools return a clear "not authenticated" error
rather than the server failing to start.

The API base URL must use https; plain http is accepted only for localhost, so the key
never travels unencrypted to another machine. When the URL points anywhere but
freehire.me, the server says so on stderr, which hosts show in their MCP logs.

## Local server tools

| Tool | Purpose |
|------|---------|
| `whoami` | Authenticated user (verify the key). |
| `profile` | The candidate's saved job-search profile (skills, preferences, contact-free CV). |
| `facets` | The filter/skill vocabulary: every facet's live values with counts. **Call first.** |
| `search` | Keyword + facet job search; returns jobs **with their full description as markdown** and the total match count. |
| `market_fit` | Score a skill list against live market demand (coverage + gaps). |
| `job` | A single job's full content by slug. |
| `check_jobs_open` | Whether postings are still open (up to 50 slugs). Run it on a shortlist before presenting it. |
| `similar_jobs` | Postings most similar to one posting. |
| `salary_stats` | Salary percentiles by role family, seniority and country, with sample sizes. |
| `job_market_stats` | How many open postings match a set of filters, and what they ask for. |
| `list_filter_values` | The values one filter accepts, with counts (`golang` finds `go`). |
| `company` | A company and its open jobs by slug. |
| `apply` | Mark a job applied. |
| `save` / `unsave` | Bookmark / remove a bookmark. |
| `stage` | Set the application stage (server-validated). |
| `note` | Attach a free-text note. |
| `my` | The caller's tracked jobs (all/viewed/saved/applied) with stage + note. |
| `update_profile` | Change the saved profile: add or replace skills, roles, seniority, location, headline. |
| `subscribe` | Create a job alert: a saved search delivered by email, Telegram, the app or a webhook. |
| `list_subscriptions` | The caller's job alerts with every setting. |
| `update_subscription` | Change an alert's name, search, channels, or pause it. |
| `unsubscribe` | Stop an alert on every channel or one. |
| `subscription_updates` | The new postings the caller's alerts have matched. |
| `cv_tailor` | Start (or reopen) tailoring for a vacancy; returns the CV id the other `cv_*` tools take. |
| `cv_list` | The caller's tailored CVs with the vacancy each was written for. |
| `cv_context` | The fit analysis a tailored CV should reframe toward (missing_have vs missing_gap). |
| `cv_get` | A tailored CV's full document. |
| `cv_edit` | Apply a batch of path-addressed edits to a tailored CV, atomically (server-validated; uncited claims are refused). |
| `cv_render` | Render a tailored CV to a PDF, returned as a base64 `application/pdf` resource. |
| `experience_list` | The candidate's experience bank, with each achievement's **provenance**. `cv_edit`'s `evidence_id` comes from here. |
| `experience_add_employment` / `experience_add_achievement` | Record a place, or one piece of evidence. |
| `experience_update_employment` / `experience_update_achievement` | Correct one. Field-level: what you do not name is kept. |
| `experience_remove_employment` / `experience_remove_achievement` | Delete one. No undo; a place must be empty first. |
| `profile_export` | The whole profile and experience bank as one JSON document, or written with `path` to a `.json` file in the profile folder (`~/.freehire/profiles`, or `FREEHIRE_PROFILE_DIR`). An existing file is replaced only with `overwrite`. |
| `profile_import` | Load such a document, whole or some `sections`, from `document` or a `.json` file in the profile folder (up to 16 MB). The bank is only added to; a big one goes in several calls. Imported achievements land `agent_inferred`. |
| `submit` | Submit a vacancy for moderation. |
| `my_submissions` | The caller's submissions with status. |
| `contribute` | Hand over a vacancy or company career board link to the catalogue intake. |
| `my_contributions` | The caller's contributed links and boards with ingestion status. |
| `jobs_add` / `jobs_edit` | Moderator: author / edit a job (403 without the role). |
| `submissions_pending` | Moderator: the review queue. |
| `submission_approve` / `submission_reject` | Moderator: decide on a submission. |

**Filters.** `search`, `market_fit`, and `facets` share the same market-filter
parameters: `remote`, `region`, `country`, `city`, `company`, `category`, `role`,
`seniority`, `employment_type`, `english_level`, `exclude_skill`, `salary_min`, `visa`,
plus a generic `facets` map (`{"source": "greenhouse"}`) for any other facet in the
vocabulary. Discover valid values with the `facets` tool — do not invent them. In
`search`, `skills` is a filter; in `market_fit`, `skills` is the measured set.

**Geography widens.** `region`, `country` and `city` are ONE OR-group: `region: ["eu"]`
with `country: ["IT"]` means "in Europe **or** in Italy" and returns everything the
region alone would. To search a single country, pass `country` and omit `region`. The
three name a single concept — *where* — so picking two places reads as "either", which
is what makes `region: ["eu"]` with `country: ["BR"]` ("Europe or Brazil") useful. There
is no AND to switch on: `_mode=and` does not apply to geography.

**Unknown values are named, not guessed.** A filter value the API does not recognise (a
misspelt skill such as `golangg`) is reported in `ignored_values`, e.g.
`{"skills": ["golangg"]}`, beside `total` in `search` and in the `{data, ignored_values}`
wrapper of `facets` and `market_fit`. Unlike an unread param it still narrows — to nothing —
so a 0 beside it is a typo, not an empty market. Skill aliases resolve server-side
(`golang` searches `go`); `list_filter_values` names the real value.

**Unread params are ignored, not refused.** A filter key the API does not recognize
does not fail the request, it widens it. Such keys come back in the result's `ignored`
list, with `did_you_mean` when only the grammatical number was wrong. `search` reports it
alongside `total`; `facets` and `market_fit` answer a single object, so they wrap it as
`{data, ignored}` — and only then, leaving a clean call's shape untouched. Any number from
a result carrying `ignored` answers a broader question than the one asked — retry with the
suggested name before reporting it.

**Forwarded tools.** `check_jobs_open`, `similar_jobs`, `salary_stats`,
`job_market_stats` and `list_filter_values` have no REST route, so they are forwarded to
the unified hosted MCP endpoint (`/api/v1/mcp`) with your full-access API key, which it
requires on every call. The five job-alert tools and `update_profile` use the same
endpoint, so an alert made here is exactly the website's — the same saved search, channel rule and match ledger.
Their answers arrive in the hosted server's own words. Automatic applications
(`auto_apply_*`) require OAuth on that same endpoint and are not offered to an API key.

**Searching well.** Join a role's two or three names with an uppercase `OR`
(`title:SRE OR title:"site reliability"`), put location, work mode, seniority and skills in
filters rather than the query, loosen one constraint at a time when few results come back,
shortlist from the search results and run `check_jobs_open` before presenting.

**Descriptions.** `search` reads the API's agent endpoint, so every hit already carries
the posting's full description rendered as markdown — a host can screen a result set
without a `job` call per hit. Descriptions are long, so keep `limit` modest.

**The evidence rule.** Every achievement in the bank records who asserted it.
`cv_import`, `stated_in_chat` and `manual` mean the candidate did, and may be cited on a
CV; `agent_inferred` means a model read it into the record, and may not. `cv_edit`
refuses any claim about the candidate without an `evidence_id` pointing at a citable one,
which is why `experience_list` is the tool that makes `cv_edit` usable at all.

Correcting an achievement does not move that label: an `agent_inferred` one stays
uncitable however it is reworded. The only way it becomes citable is to ask the
candidate, then record what **they** say with `experience_add_achievement`.

**Removing is final** — the bank has no undo. A place must be emptied before it can go,
because deleting one would take every achievement under it. Folding two achievements into
one, keeping the numbers from both, is on the site.

Each tool returns the raw API `data` as JSON text; an API error becomes an `isError`
result carrying the HTTP status (a 401 adds an auth hint).

## What the local server can reach

- **Network:** only the API base URL, `https://freehire.me` unless you set another.
  It sends the key over https only (plain http just to localhost).
- **Files:** it reads `~/.freehire/creds.json` and never writes it. `profile_export` and
  `profile_import` use only `.json` files directly inside `~/.freehire/profiles` (or the
  folder in `FREEHIRE_PROFILE_DIR`). They do not follow symbolic links, and an export
  replaces an existing file only when asked to.
- **Environment:** `FREEHIRE_TOKEN`, `FREEHIRE_API_URL` and `FREEHIRE_PROFILE_DIR`.

The hosted connection runs nothing on your machine. Connected assistants are listed, and
can be revoked, at [freehire.me/my/integrations/api-keys](https://freehire.me/my/integrations/api-keys).

## Develop

```bash
npm install
npm test        # vitest: config, client (mock server), facets, tool dispatch
npm run build   # tsc → dist/
```

## License

MIT — see [LICENSE](LICENSE). The freehire backend and CLI are MIT too.

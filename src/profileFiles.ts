// The files profile_export writes and profile_import reads. Both tools take a path from the
// agent, and an agent can be steered by text it has read (a job posting, an email), so the
// path is confined to one folder: ~/.freehire/profiles, or FREEHIRE_PROFILE_DIR. Only `.json`
// files directly inside it are used; nothing outside it is read or written.

import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Environment variable that moves the profile folder. */
export const ENV_PROFILE_DIR = "FREEHIRE_PROFILE_DIR";

/** The largest file profile_import reads. */
export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;

// Not defined on Windows, where 0 leaves the flag out.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/** profileDir is the folder profile files live in. */
export function profileDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env[ENV_PROFILE_DIR] || path.join(os.homedir(), ".freehire", "profiles"));
}

/** resolveProfilePath turns the agent's `path` (a file name such as profile.json, or a full
 * path into the profile folder) into the file it names. Anything else, including a
 * subfolder or `..`, is refused with the folder named. */
export function resolveProfilePath(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = profileDir(env);
  const target = path.resolve(dir, name);
  if (path.dirname(target) !== dir || path.extname(target).toLowerCase() !== ".json") {
    throw new Error(`path must name a .json file directly inside ${dir} (set ${ENV_PROFILE_DIR} to use another folder)`);
  }
  return target;
}

/** writeProfileFile writes data readable by the owner only, also when the file already
 * exists with wider permissions: those are narrowed before anything is written. An existing
 * file is replaced only with overwrite, and a symbolic link is never followed. */
export async function writeProfileFile(target: string, data: string, overwrite: boolean): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const flags = constants.O_WRONLY | constants.O_CREAT | NOFOLLOW | (overwrite ? 0 : constants.O_EXCL);
  const f = await open(target, flags, 0o600).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "EEXIST") {
      throw new Error(`${target} already exists: pass overwrite: true to replace it, or choose another name`);
    }
    throw err;
  });
  try {
    // Truncate only once the mode is narrowed, so a file we cannot chmod keeps its contents.
    await f.chmod(0o600);
    await f.truncate(0);
    await f.writeFile(data);
  } finally {
    await f.close();
  }
}

/** readProfileFile parses a profile document, refusing a file larger than MAX_IMPORT_BYTES. */
export async function readProfileFile(target: string): Promise<unknown> {
  const f = await open(target, constants.O_RDONLY | NOFOLLOW);
  try {
    const { size } = await f.stat();
    if (size > MAX_IMPORT_BYTES) {
      throw new Error(`${target} is ${size} bytes; profile_import reads files up to ${MAX_IMPORT_BYTES} bytes`);
    }
    return JSON.parse(await f.readFile("utf8"));
  } finally {
    await f.close();
  }
}

/*
  The game's scripting API as Luau definitions, kept as new as its documentation.

  ext/tools.js pins one commit of the documentation's repository: an image is built
  with those files and a server starts from them. The documentation changes more often
  than this app is built, so a running server follows it:

    defs.current()                        → { commit, tag, files: [{ name, file, text }] },
                                            or null where no definitions are installed
    defs.follow({ bin, base, onChange })  keep them current; onChange(current) at each change

  Every NT_DEFS_EVERY minutes (10 unless said; 0 keeps to the pinned ones) it asks GitHub
  which commit the repository's default branch is at. A new one has its definition files
  fetched as that commit has them, both of one commit, since the second names types of the
  first. They replace the current ones only if they are text of a sane size and luau-lsp
  (`bin`) loads them without a complaint: a commit that would leave every editor without
  the API is left out, said once in the log, and the ones before it stay. A commit that
  changes neither file changes nothing here.

  Nothing is restarted. What was fetched lies in a folder of its own under `base`, named
  as the language server's sessions are (ext/lsp.js sweeps what a dead server left there),
  and is gone when this server exits: the next one starts from the pin again and is
  current a moment later. `tag` names the files' content, the same for the same text.

  GitHub being out of reach, or tired of this address (60 questions an hour are free),
  is said once and tried again at the next turn.
*/
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const tools = require('./tools');

const NAMES = tools.DEFS.files.map(([name]) => name);
const HEAD = `https://api.github.com/repos/${tools.DEFS.repo}/commits/HEAD`;
const MAX_BYTES = 1024 * 1024; // one definition file; they are some tens of kilobytes
const WAIT = 20000;            // for an answer from GitHub
const CHECK_WAIT = 30000;      // for luau-lsp to load them

const wanted = (process.env.NT_DEFS_EVERY || '').trim();
const EVERY = (wanted === '' || !Number.isFinite(Number(wanted)) ? 10 : Number(wanted) <= 0 ? 0 : Math.max(1, Number(wanted))) * 60000;

// A commit whose files will not do, now or later (anything else is tried again).
class Unfit extends Error {}

function tagOf(data) {
  const hash = crypto.createHash('sha256');
  for (const buf of data) hash.update(buf.length + '\n').update(buf);
  return hash.digest('base64url').slice(0, 16);
}

// What ext/tools.js installed.
function installed() {
  const found = tools.defs();
  if (!found) return null;
  try {
    const data = found.map((file) => fs.readFileSync(file));
    let commit = '';
    try { commit = fs.readFileSync(path.join(path.dirname(found[0]), 'commit'), 'utf8').trim(); } catch (e) { /* unknown */ }
    return { commit, tag: tagOf(data), files: found.map((file, i) => ({ name: path.basename(file), file, text: data[i].toString('utf8') })) };
  } catch (e) {
    return null;
  }
}

let now = installed();
let seen = now ? now.commit : ''; // the last commit looked at, taken or not
let head = { etag: '', commit: '' };
let following = false;
const made = new Set(); // folders of fetched definitions

/* ---------- GitHub ---------- */

// The commit the default branch is at. Asked with the last answer's tag, GitHub says
// "as it was" in a few bytes.
async function ask(url, headers) {
  try {
    return await fetch(url, { headers, signal: AbortSignal.timeout(WAIT) });
  } catch (e) {
    throw new Error(`GitHub is out of reach (${(e.cause && e.cause.code) || e.name})`);
  }
}

async function headCommit() {
  const headers = { accept: 'application/vnd.github.sha' };
  if (head.etag) headers['if-none-match'] = head.etag;
  const res = await ask(HEAD, headers);
  if (res.status === 304 && head.commit) return head.commit;
  if (!res.ok) throw new Error(`GitHub answered ${res.status} about the latest commit`);
  const commit = (await res.text()).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('GitHub named no commit');
  head = { etag: res.headers.get('etag') || '', commit };
  return commit;
}

async function fetchFile(commit, name) {
  const res = await ask(tools.defsUrl(commit, name), {});
  if (res.status === 404) throw new Unfit(`it has no ${name}`);
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${name}`);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BYTES) break;
      chunks.push(chunk);
    }
  } catch (e) {
    throw new Error(`GitHub stopped in the middle of ${name}`);
  }
  if (size > MAX_BYTES) throw new Unfit(`${name} is over ${MAX_BYTES} bytes`);
  const data = Buffer.concat(chunks);
  let text = '';
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch (e) { throw new Unfit(`${name} is not text`); }
  if (text.includes('\0')) throw new Unfit(`${name} is not text`);
  if (!text.trim()) throw new Unfit(`${name} is empty`);
  return data;
}

/* ---------- The check ---------- */

// Resolves when luau-lsp loads the files, in this order, with nothing to say against them.
function loads(bin, dir, files) {
  return new Promise((resolve, reject) => {
    const env = { TMPDIR: dir, TMP: dir, TEMP: dir };
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot || 'C:\\Windows';
    const args = ['analyze', '--platform=standard', ...files.map((file) => '--definitions=' + file), path.join(dir, 'probe.luau')];
    execFile(bin, args, { cwd: dir, env, timeout: CHECK_WAIT, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const said = `${stdout}\n${stderr}`;
      if (err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new Unfit('luau-lsp has too much to say against it'));
      // It did not run, or not to its end: that says nothing about the files.
      if (err && typeof err.code !== 'number') return reject(new Error(`luau-lsp could not check the new definitions (${err.code || err.signal || err.message})`));
      // A file it cannot read at all is reported, and passed over with exit code 0.
      if (!err && !/Failed to read definitions file/.test(said)) return resolve();
      const m = /([\w.-]+\.luau): (\w*Error: [^\r\n]*)/.exec(said);
      reject(new Unfit(m ? `${m[1]}: ${m[2]}`.slice(0, 300) : 'luau-lsp does not load its definitions'));
    });
  });
}

// The files of a commit in a folder of their own, checked.
async function admit(o, commit, tag, data) {
  const dir = path.join(o.base, `${process.pid}-${crypto.randomBytes(16).toString('hex')}`);
  const probe = path.join(dir, 'probe.luau');
  made.add(dir);
  try {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const files = NAMES.map((name, i) => ({ name, file: path.join(dir, name), text: data[i].toString('utf8') }));
    for (let i = 0; i < files.length; i++) await fs.promises.writeFile(files[i].file, data[i]);
    await fs.promises.writeFile(probe, 'return nil\n');
    await loads(o.bin, dir, files.map((f) => f.file));
    await fs.promises.rm(probe, { force: true });
    return { commit, tag, files };
  } catch (e) {
    made.delete(dir);
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

async function check(o) {
  const commit = await headCommit();
  if (commit === seen) return;
  try {
    const data = [];
    for (const name of NAMES) data.push(await fetchFile(commit, name));
    const tag = tagOf(data);
    if (tag === now.tag) {
      now.commit = commit; // a commit to something else in the repository
    } else {
      now = await admit(o, commit, tag, data);
      console.log(`Definitions → ${commit.slice(0, 7)}`);
      o.onChange(now);
    }
  } catch (e) {
    if (!(e instanceof Unfit)) throw e;
    console.error(`Definitions: ${commit.slice(0, 7)} is left out: ${e.message}`);
  }
  seen = commit;
}

/* ---------- Following ---------- */

// → whether it follows: not without definitions to start from, and not when told not to.
function follow(o) {
  if (!now || !EVERY || following) return following;
  following = true;
  let busy = false;
  let trouble = '';
  const turn = async () => {
    if (busy) return;
    busy = true;
    try {
      await check(o);
      trouble = '';
    } catch (e) {
      const what = String((e && e.message) || e);
      if (what !== trouble) console.error(`Definitions: ${what}`);
      trouble = what;
    }
    busy = false;
  };
  turn();
  setInterval(turn, EVERY).unref();
  return true;
}

process.on('exit', () => {
  for (const dir of made) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* swept at the next start */ }
  }
});

module.exports = { current: () => now, follow };

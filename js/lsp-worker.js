/*
  The language server, in the page: luau-lsp built for the browser (tools/luau-lsp-web),
  run by this worker. Nothing asked of it leaves the browser, so an answer takes as long
  as working it out and no longer.

  It keeps to the contract ext/lsp.js states for the socket, which lsp.js speaks to
  either: one JSON-RPC message at a time (here an object, posted), initialize (its
  params replaced), initialized, the mirror ($/nt/files, write, delete, rename), the
  libraries ($/nt/libs, lib) and $/nt/settings, refusals answered or told as $/nt/error.
  The workspace is a folder of the module's own, in memory: the project is
  file:///project/<path> and the definitions file:///defs/<name>, there as here, so no
  address needs changing on the way. There are no limits and no sessions: the project
  is the page's own, and so is the memory.

  Before any of that, once:

    → { nt: 'start', loader, wasm, defs: [{ name, url }] }   addresses, from the root
    ← { nt: 'ready' }   or   { nt: 'failed', why }

  and { nt: 'failed' } again, at any time, if the module stops (it is then over: the page
  starts another worker, or goes back to the socket).

  Problems are asked for, not waited for: luau-lsp, told that its client pulls them, does
  nothing on an edit but note it, so what is typed never waits behind a check. A moment
  after the typing stops each open file is asked about in turn, the edited one first,
  and the page is told (textDocument/publishDiagnostics) of those whose problems changed.
  Messages are taken between the files, so a question never waits for the whole round.
*/
'use strict';

const ROOT = '/project';
const ROOT_URI = 'file:///project';
const DEFS_DIR = '/defs';
const DEFS_URI = 'file:///defs';
const LIB_DIR = '.libs'; // in the project folder; no project path starts with a dot
const RC = '.luaurc';
const PULL_AFTER = 250;  // ms of quiet after an edit before problems are worked out
const PULL_SLICE = 12;   // ms of working them out before messages are looked at again

// Global functions the game calls; luau-lsp would call them unused.
const ENTRY_POINTS = new Set(['tick']);

const ERR = { invalid: -32600, method: -32601, params: -32602, uninitialized: -32002 };

/* ---------- luau-lsp configuration (as ext/lsp.js has it) ---------- */

const SETTINGS = {
  platform: { type: 'standard' },
  sourcemap: { enabled: false, autogenerate: false },
  types: { roblox: false, definitionFiles: {}, disabledGlobals: [] },
  diagnostics: { includeDependents: true, workspace: false, strictDatamodelTypes: false },
  // No fragment autocomplete: luau-lsp 1.70 then completes from its last full check of
  // the file, in which a require that has only now come to resolve (its name just typed
  // to the end, its library just arrived) is still unknown, and stays so.
  completion: {
    enabled: true, autocompleteEnd: false, suggestImports: false, imports: { enabled: false },
    addParentheses: true, addTabstopAfterParentheses: true, fillCallArguments: true,
    showKeywords: true, showAnonymousAutofilledFunction: true, showDeprecatedItems: true,
    enableFragmentAutocomplete: false,
  },
  hover: { enabled: true, showTableKinds: false, multilineFunctionDefinitions: false, includeStringLength: true },
  signatureHelp: { enabled: true },
  inlayHints: { parameterNames: 'literals', variableTypes: false, parameterTypes: false, functionReturnTypes: false, hideHintsForErrorTypes: true },
  require: { useOriginalRequireByStringSemantics: false },
  index: { enabled: true, maxFiles: 300 },
  ignoreGlobs: [],
  plugins: { enabled: false, paths: [] },
};
const SETTINGS_FILE = JSON.stringify(Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => ['luau-lsp.' + k, v])));

// What a client may set ($/nt/settings): for each, a type or the values it can take.
const TUNABLE = {
  completion: { addParentheses: 'boolean', fillCallArguments: 'boolean' },
  inlayHints: { parameterNames: ['none', 'literals', 'all'], variableTypes: 'boolean', parameterTypes: 'boolean', functionReturnTypes: 'boolean' },
};
const MODES = ['nonstrict', 'strict', 'nocheck']; // the first is what Luau does unasked
const LINTS = new Set(['UnknownGlobal', 'DeprecatedGlobal', 'GlobalUsedAsLocal', 'LocalShadow', 'SameLineStatement', 'MultiLineStatement', 'LocalUnused', 'FunctionUnused', 'ImportUnused', 'BuiltinGlobalWrite', 'PlaceholderRead', 'UnreachableCode', 'UnknownType', 'ForRange', 'UnbalancedAssignment', 'ImplicitReturn', 'DuplicateLocal', 'FormatString', 'TableLiteral', 'UninitializedLocal', 'DuplicateFunction', 'DeprecatedApi', 'TableOperations', 'DuplicateCondition', 'MisleadingAndOr', 'CommentDirective', 'IntegerParsing', 'ComparisonPrecedence', 'RedundantNativeAttribute']);

// What luau-lsp is told its client can do: the socket's list, and that problems are pulled.
const CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    didChangeWatchedFiles: { dynamicRegistration: true },
    applyEdit: false,
    workspaceEdit: { documentChanges: false },
    symbol: {},
  },
  textDocument: {
    synchronization: { didSave: true },
    completion: {
      completionItem: {
        snippetSupport: true, commitCharactersSupport: false, documentationFormat: ['markdown', 'plaintext'],
        deprecatedSupport: true, labelDetailsSupport: true, tagSupport: { valueSet: [1] },
      },
      contextSupport: true,
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: {
      signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true },
      contextSupport: true,
    },
    definition: { linkSupport: false },
    typeDefinition: { linkSupport: false },
    references: {},
    documentHighlight: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    codeAction: {
      codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] } },
      resolveSupport: { properties: ['edit'] },
    },
    rename: { prepareSupport: true },
    diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] }, versionSupport: true, codeDescriptionSupport: true },
    foldingRange: {},
    documentLink: {},
    colorProvider: {},
    inlayHint: {},
    semanticTokens: {
      requests: { full: true },
      tokenTypes: ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator'],
      tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'],
      formats: ['relative'],
    },
    callHierarchy: {},
  },
  window: { workDoneProgress: false, showMessage: {} },
};

const SYNC = new Set(['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didClose', 'textDocument/didSave']);
const LOCATED = new Set(['textDocument/definition', 'textDocument/typeDefinition']);

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

class Refused extends Error {
  constructor(code, message, data) {
    super(message);
    this.rpc = { code, message, data };
  }
}
const badFiles = (reason, at) => new Refused(ERR.params, 'bad-files', Object.assign({ reason }, at ? { path: String(at).slice(0, 200) } : null));

// A client's choices, checked. → { settings, checks }: luau-lsp's settings with them in,
// and what the .luaurc says of the rest.
function tuned(p) {
  const bad = (what) => new Refused(ERR.params, 'bad-settings', { setting: String(what).slice(0, 100) });
  for (const key of Object.keys(p)) if (key !== 'mode' && key !== 'lint' && !own(TUNABLE, key)) throw bad(key);
  const settings = Object.assign({}, SETTINGS);
  for (const [section, fields] of Object.entries(TUNABLE)) {
    if (p[section] === undefined) continue;
    if (!plain(p[section])) throw bad(section);
    const next = Object.assign({}, SETTINGS[section]);
    for (const [name, value] of Object.entries(p[section])) {
      const kind = own(fields, name) ? fields[name] : null;
      if (!kind || (Array.isArray(kind) ? !kind.includes(value) : typeof value !== kind)) throw bad(`${section}.${name}`);
      next[name] = value;
    }
    settings[section] = next;
  }
  const rc = {};
  if (p.mode !== undefined) {
    if (!MODES.includes(p.mode)) throw bad('mode');
    if (p.mode !== MODES[0]) rc.languageMode = p.mode;
  }
  if (p.lint !== undefined) {
    if (!plain(p.lint)) throw bad('lint');
    const off = {};
    for (const [name, on] of Object.entries(p.lint)) {
      if (!LINTS.has(name) || typeof on !== 'boolean') throw bad(`lint.${name}`);
      if (!on) off[name] = false;
    }
    if (Object.keys(off).length) rc.lint = off;
  }
  return { settings, checks: rc };
}

/* ---------- Paths and text ---------- */

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const LIB_SPEC = /^@([A-Za-z0-9_.-]{1,64})\/([A-Za-z0-9 _.-]{1,64})$/;

// A project path: folders and a name, none of them starting with a dot.
const okPath = (p) => typeof p === 'string' && p.length > 0 && p.split('/').every((part) => SEGMENT.test(part));

// "@user/name" → { user, name }, or null when it is not a library.
function libSpec(spec) {
  const m = typeof spec === 'string' ? LIB_SPEC.exec(spec) : null;
  if (!m || m[1] === '.' || m[1].endsWith('.') || /^self$/i.test(m[1]) || /^[ .]|[ .]$/.test(m[2])) return null;
  return { user: m[1], name: m[2] };
}
const libFile = (spec) => {
  const { user, name } = libSpec(spec);
  return `${LIB_DIR}/${user}/${name}.luau`;
};
// The "@user/name" whose file is `rel` (.libs/<user>/<name>.luau), or null.
function libOf(rel) {
  const m = /^\.libs\/([^/]+)\/([^/]+)\.luau$/.exec(rel);
  return m && libSpec(`@${m[1]}/${m[2]}`) ? `@${m[1]}/${m[2]}` : null;
}

// A path below the root as a URI spells it (library names may have spaces).
const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');
const uriOf = (rel) => ROOT_URI + '/' + encodePath(rel);

// Path from the project's root of a file:///project/… URI (a project file or a
// library's), or null.
function relOf(uri) {
  if (typeof uri !== 'string' || !uri.startsWith(ROOT_URI + '/')) return null;
  let rel;
  try { rel = decodeURIComponent(uri.slice(ROOT_URI.length + 1)); } catch (e) { return null; }
  return okPath(rel) || libOf(rel) ? rel : null;
}

// Line `line` of `text` as [start, end) offsets, or null past the last line.
function lineSpan(text, line) {
  const re = /\r\n|\r|\n/g;
  let start = 0;
  for (let l = 0; l < line; l++) {
    const m = re.exec(text);
    if (!m) return null;
    start = m.index + m[0].length;
  }
  const m = re.exec(text);
  return [start, m ? m.index : text.length];
}
const isPosition = (p) => p && Number.isSafeInteger(p.line) && Number.isSafeInteger(p.character) && p.line >= 0 && p.character >= 0;
// UTF-16 offset of an LSP position; past the end of a line is its end.
function offsetAt(text, pos) {
  const span = lineSpan(text, pos.line);
  return span ? Math.min(span[0] + pos.character, span[1]) : text.length;
}

/* ---------- The module ---------- */

let M = null;              // luau-lsp, once it is loaded
let FS = null;
let phase = 'new';         // → initializing → ready
let over = false;
let nextId = 1;
const inbox = [];          // what luau-lsp said during the message it is handling
let draining = false;
const located = new Map(); // client request id → { method, params }, for those answered here when luau-lsp has nothing
const docs = new Map();    // open documents: path from the root → { text, version }
const mirror = new Map();  // files of the workspace: project path → text
const libs = new Map();    // libraries there: "@user/name" → text
const unannounced = [];    // changes to the workspace made before luau-lsp was initialized
const told = new Map();    // path → the problems the page was last told of, as text
let settings = SETTINGS;   // luau-lsp's, with what the client chose ($/nt/settings)
let checks = {};           // the .luaurc's part of that
let rc = '';               // the .luaurc there ('' for none)
let INDEX = null;          // where the definitions declare each name

const post = (msg) => self.postMessage(msg);

// One message to luau-lsp. It is handled before this returns, and what it said is in the inbox.
function give(msg) {
  const text = JSON.stringify(msg);
  const n = M.lengthBytesUTF8(text) + 1;
  const p = M._malloc(n);
  M.stringToUTF8(text, p, n);
  try { M._nt_message(p); } finally { M._free(p); }
}

function toServer(msg) {
  give(msg);
  drain();
}

function drain() {
  if (draining) return;
  draining = true;
  try {
    while (inbox.length) fromServer(inbox.shift());
  } finally {
    draining = false;
  }
}

// A question of this worker's own → its result, or null (an error, or luau-lsp put it off).
function request(method, params) {
  const id = 'nt:' + nextId++;
  give({ jsonrpc: '2.0', id, method, params });
  const i = inbox.findIndex((m) => m.id === id && m.method === undefined);
  const answer = i < 0 ? null : inbox.splice(i, 1)[0];
  drain();
  return answer && answer.result !== undefined ? answer.result : null;
}

/* ----- luau-lsp → the page ----- */

function fromServer(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.method !== undefined && msg.id !== undefined) return answerServer(msg);
  if (msg.method !== undefined) {
    // Problems are pulled (below); logs, traces and progress are nothing a page needs.
    if (msg.method === 'window/showMessage') post(msg);
    return;
  }
  if (typeof msg.id === 'string' && msg.id.startsWith('nt:')) return; // put off, and no longer waited for
  const asked = located.get(msg.id);
  located.delete(msg.id);
  const empty = msg.result === null || (Array.isArray(msg.result) && !msg.result.length);
  if (asked && empty && msg.error === undefined) {
    let found = null;
    try { found = locate(asked); } catch (e) { /* as luau-lsp answered */ }
    if (found) msg.result = asked.method === 'textDocument/definition' ? found : found[0];
  }
  post(msg);
}

function answerServer(msg) {
  let result = null;
  let error;
  switch (msg.method) {
    case 'workspace/configuration': {
      const items = msg.params && Array.isArray(msg.params.items) ? msg.params.items : [];
      result = items.map((item) => (item && item.section === 'luau-lsp' ? settings : null));
      break;
    }
    case 'workspace/workspaceFolders':
      result = [{ uri: ROOT_URI, name: 'project' }];
      break;
    case 'workspace/applyEdit':
      result = { applied: false };
      break;
    case 'client/registerCapability':
    case 'client/unregisterCapability':
    case 'window/workDoneProgress/create':
    case 'window/showMessageRequest':
      break;
    default:
      if (!/\/refresh$/.test(msg.method)) error = { code: ERR.method, message: 'method-not-found' };
  }
  give(error ? { jsonrpc: '2.0', id: msg.id, error } : { jsonrpc: '2.0', id: msg.id, result });
}

/* ----- The page → luau-lsp ----- */

function fromClient(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return; // a response: nothing here asks the page anything
  const { method } = msg;
  const isRequest = msg.id !== undefined;
  const params = msg.params === undefined || msg.params === null ? {} : msg.params;
  try {
    if (method.startsWith('$/nt/')) {
      custom(method, params);
      if (isRequest) post({ jsonrpc: '2.0', id: msg.id, result: null });
      return;
    }
    if (method === 'initialize') return initialize(msg, isRequest);
    if (phase === 'new') {
      if (isRequest) throw new Refused(ERR.uninitialized, 'not-initialized');
      return;
    }
    if (typeof params !== 'object') throw new Refused(ERR.params, 'bad-params');
    forward(msg, method, params, isRequest);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    if (isRequest) post({ jsonrpc: '2.0', id: msg.id, error: e.rpc });
    else post({ jsonrpc: '2.0', method: '$/nt/error', params: Object.assign({ method: method.slice(0, 100) }, e.rpc) });
  }
}

function initialize(msg, isRequest) {
  if (!isRequest) return;
  if (phase !== 'new') throw new Refused(ERR.invalid, 'already-initialized');
  phase = 'initializing';
  toServer({
    jsonrpc: '2.0', id: msg.id, method: 'initialize',
    params: {
      processId: null,
      clientInfo: { name: 'nt-scripting' },
      rootUri: ROOT_URI,
      rootPath: ROOT,
      workspaceFolders: [{ uri: ROOT_URI, name: 'project' }],
      capabilities: CAPABILITIES,
      trace: 'off',
    },
  });
}

function forward(msg, method, params, isRequest) {
  // Nothing runs while a message is handled, so there is nothing to cancel; the page
  // ends the worker itself.
  if (method === '$/cancelRequest' || method === 'exit') return;
  const uri = params.textDocument && params.textDocument.uri;
  // The definition files are not documents of the project: opening them is a no-op.
  if (SYNC.has(method) && typeof uri === 'string' && uri.startsWith(DEFS_URI + '/')) return;
  if (method === 'textDocument/didOpen' || method === 'textDocument/didChange') track(method, params);
  if (method === 'textDocument/didClose') {
    const rel = relOf(uri);
    if (rel !== null) {
      docs.delete(rel);
      told.delete(rel);
    }
  }
  if (method === 'initialized') {
    if (phase !== 'initializing') return;
    phase = 'ready';
    toServer({ jsonrpc: '2.0', method, params: {} });
    return announce(unannounced.splice(0));
  }
  if (!isRequest) return toServer({ jsonrpc: '2.0', method, params });
  if (LOCATED.has(method)) located.set(msg.id, { method, params });
  toServer({ jsonrpc: '2.0', id: msg.id, method, params });
}

// didOpen / didChange: the text is kept here too (definitions are found in it), and the
// file's problems are due again.
function track(method, params) {
  const uri = params.textDocument && params.textDocument.uri;
  const rel = relOf(uri);
  if (rel === null) throw new Refused(ERR.params, 'bad-uri', { uri: String(uri).slice(0, 200) });
  const version = params.textDocument.version;
  if (!Number.isSafeInteger(version)) throw new Refused(ERR.params, 'bad-version');
  if (method === 'textDocument/didOpen') {
    if (typeof params.textDocument.text !== 'string') throw new Refused(ERR.params, 'bad-text');
    docs.set(rel, { text: params.textDocument.text, version });
    told.delete(rel);
    return pullSoon(rel);
  }
  if (!docs.has(rel)) throw new Refused(ERR.params, 'not-open', { uri: String(uri).slice(0, 200) });
  const changes = params.contentChanges;
  if (!Array.isArray(changes)) throw new Refused(ERR.params, 'bad-params');
  let text = docs.get(rel).text;
  for (const change of changes) {
    if (!change || typeof change.text !== 'string') throw new Refused(ERR.params, 'bad-text');
    if (change.range === undefined) {
      text = change.text;
      continue;
    }
    const r = change.range;
    if (!r || !isPosition(r.start) || !isPosition(r.end)) throw new Refused(ERR.params, 'bad-range');
    const a = offsetAt(text, r.start);
    const b = offsetAt(text, r.end);
    if (b < a) throw new Refused(ERR.params, 'bad-range');
    text = text.slice(0, a) + change.text + text.slice(b);
  }
  docs.set(rel, { text, version });
  pullSoon(rel);
}

/* ----- Problems ----- */

let pullTimer = 0;
let pullFirst = null; // the file whose problems are wanted soonest: the one last edited
let pullQueue = [];

// Every open file is asked about again, `wait` ms from now: an edit to one changes what
// is wrong with those that require it. Another edit before then starts the wait over,
// and one during the round ends it there.
function pullSoon(first, wait = PULL_AFTER) {
  if (first) pullFirst = first;
  clearTimeout(pullTimer);
  pullTimer = setTimeout(() => {
    pullQueue = [...docs.keys()].filter((rel) => rel !== pullFirst);
    if (pullFirst && docs.has(pullFirst)) pullQueue.unshift(pullFirst);
    pullFirst = null;
    pullSome();
  }, wait);
}

function pullSome() {
  if (over || phase !== 'ready') return;
  guard(() => {
    const until = performance.now() + PULL_SLICE;
    while (pullQueue.length && performance.now() < until) pull(pullQueue.shift());
  });
  if (pullQueue.length) pullTimer = setTimeout(pullSome, 0);
}

function pull(rel) {
  const doc = docs.get(rel);
  if (!doc) return;
  const report = request('textDocument/diagnostic', { textDocument: { uri: uriOf(rel) } });
  if (!report || !Array.isArray(report.items)) return;
  const diagnostics = report.items.filter((d) => {
    const m = d && typeof d.message === 'string' && /^FunctionUnused: Function '(\w+)' is never used/.exec(d.message);
    return !(m && ENTRY_POINTS.has(m[1]));
  });
  const text = JSON.stringify(diagnostics);
  if (told.get(rel) === text) return;
  told.set(rel, text);
  post({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: uriOf(rel), version: doc.version, diagnostics } });
}

/* ----- The workspace: the mirror, the libraries, the .luaurc ----- */

function custom(method, p) {
  if (!plain(p)) throw new Refused(ERR.params, 'bad-params');
  switch (method) {
    case '$/nt/settings': return configure(p);
    case '$/nt/files':
    case '$/nt/write':
    case '$/nt/delete':
    case '$/nt/rename': return applyMirror(planMirror(method, p));
    case '$/nt/libs':
    case '$/nt/lib': return applyLibs(planLibs(method, p));
    default: throw new Refused(ERR.method, 'method-not-found');
  }
}

const disk = (rel) => ROOT + '/' + rel;
function put(file, text) {
  FS.mkdirTree(file.slice(0, file.lastIndexOf('/')));
  FS.writeFile(file, text);
}
function remove(file) {
  try { FS.unlink(file); } catch (e) { /* not there */ }
}
// The folders a removed file was in, where they are empty now.
function prune(rels) {
  const folders = new Set();
  for (const rel of rels) {
    const parts = rel.split('/');
    for (let i = parts.length - 1; i > 0; i--) folders.add(parts.slice(0, i).join('/'));
  }
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    try { FS.rmdir(disk(folder)); } catch (e) { /* not empty: still used */ }
  }
}

// The .luaurc for these checks and libraries → the change to announce, or null.
function writeRc(nextChecks, nextLibs) {
  const out = Object.assign({}, nextChecks);
  const users = [...new Set([...nextLibs.keys()].map((spec) => libSpec(spec).user))].sort();
  if (users.length) out.aliases = Object.fromEntries(users.map((user) => [user, `./${LIB_DIR}/${user}`]));
  const text = Object.keys(out).length ? JSON.stringify(out) : '';
  if (text === rc) return null;
  if (text) put(disk(RC), text);
  else remove(disk(RC));
  const change = { uri: `${ROOT_URI}/${RC}`, type: !text ? 3 : rc ? 2 : 1 };
  rc = text;
  return change;
}

// $/nt/settings: how luau-lsp checks and what it offers.
function configure(p) {
  const next = tuned(p);
  const same = JSON.stringify(next.settings) === JSON.stringify(settings);
  settings = next.settings;
  const change = writeRc(next.checks, libs);
  checks = next.checks;
  if (same && !change) return;
  // Before luau-lsp is initialized there is nothing to tell it: it reads both then.
  if (phase !== 'ready') {
    if (change) unannounced.push(change);
    return;
  }
  // Told that its settings changed, luau-lsp asks for them again, and is answered at once.
  if (!same) toServer({ jsonrpc: '2.0', method: 'workspace/didChangeConfiguration', params: { settings: null } });
  if (change) announce([change]);
}

// The mirror as it should be after this change.
function planMirror(method, p) {
  const next = new Map(mirror);
  const under = (folder) => [...next.keys()].filter((k) => k.startsWith(folder + '/'));
  switch (method) {
    case '$/nt/files': {
      if (!plain(p.files)) throw badFiles('shape');
      const files = new Map();
      for (const [rel, text] of Object.entries(p.files)) {
        if (!okPath(rel)) throw badFiles('path', rel);
        if (typeof text !== 'string') throw badFiles('text', rel);
        files.set(rel, text);
      }
      return files;
    }
    case '$/nt/write':
      if (!okPath(p.path)) throw badFiles('path', p.path);
      if (typeof p.text !== 'string') throw badFiles('text', p.path);
      next.set(p.path, p.text);
      break;
    case '$/nt/delete': {
      if (!okPath(p.path)) throw badFiles('path', p.path);
      const hit = next.has(p.path) ? [p.path] : under(p.path);
      if (!hit.length) throw new Refused(ERR.params, 'not-found', { path: p.path.slice(0, 200) });
      for (const k of hit) next.delete(k);
      break;
    }
    case '$/nt/rename': {
      const { from, to } = p;
      if (!okPath(from) || !okPath(to)) throw badFiles('path', okPath(from) ? to : from);
      if (from === to) return next;
      const moves = next.has(from) ? [[from, to]] : under(from).map((k) => [k, to + k.slice(from.length)]);
      if (!moves.length) throw new Refused(ERR.params, 'not-found', { path: from.slice(0, 200) });
      const texts = moves.map(([a]) => next.get(a));
      for (const [a] of moves) next.delete(a);
      moves.forEach(([, b], i) => {
        if (next.has(b)) throw badFiles('exists', b);
        next.set(b, texts[i]);
      });
      break;
    }
  }
  return next;
}

function applyMirror(next) {
  const changes = [];
  const gone = [];
  for (const rel of [...mirror.keys()]) {
    if (next.has(rel)) continue;
    remove(disk(rel));
    mirror.delete(rel);
    gone.push(rel);
    changes.push({ uri: uriOf(rel), type: 3 });
  }
  prune(gone);
  for (const [rel, text] of next) {
    if (mirror.get(rel) === text) continue;
    put(disk(rel), text);
    changes.push({ uri: uriOf(rel), type: mirror.has(rel) ? 2 : 1 });
    mirror.set(rel, text);
  }
  if (phase === 'ready') announce(changes);
  else unannounced.push(...changes);
}

// The libraries as they should be after this change.
function planLibs(method, p) {
  const next = method === '$/nt/libs' ? new Map() : new Map(libs);
  const add = (spec, text) => {
    if (!libSpec(spec)) throw new Refused(ERR.params, 'bad-libs', { reason: 'name', spec: String(spec).slice(0, 200) });
    if (typeof text !== 'string') throw new Refused(ERR.params, 'bad-libs', { reason: 'text', spec });
    next.set(spec, text.replace(/\r\n?/g, '\n'));
  };
  if (method === '$/nt/libs') {
    if (!plain(p.libs)) throw new Refused(ERR.params, 'bad-libs', { reason: 'shape' });
    for (const [spec, text] of Object.entries(p.libs)) add(spec, text);
  } else add(p.spec, p.text);
  return next;
}

// Each library at .libs/<user>/<name>.luau and the .luaurc's aliases to match.
function applyLibs(next) {
  const changes = [];
  const gone = [];
  for (const spec of [...libs.keys()]) {
    if (next.has(spec)) continue;
    remove(disk(libFile(spec)));
    libs.delete(spec);
    gone.push(libFile(spec));
    changes.push({ uri: uriOf(libFile(spec)), type: 3 });
  }
  prune(gone);
  for (const [spec, text] of next) {
    if (libs.get(spec) === text) continue;
    put(disk(libFile(spec)), text);
    changes.push({ uri: uriOf(libFile(spec)), type: libs.has(spec) ? 2 : 1 });
    libs.set(spec, text);
  }
  const change = writeRc(checks, libs);
  if (change) changes.push(change);
  if (phase === 'ready') announce(changes);
  else unannounced.push(...changes);
}

function announce(changes) {
  if (!changes.length) return;
  toServer({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles', params: { changes } });
  // luau-lsp marks the dependants of a changed file dirty, but a require that did not
  // resolve is no dependency at all: an empty change (same version, same text) has each
  // open document looked at afresh when its problems are next asked for, which is now.
  for (const [rel, doc] of docs) {
    toServer({ jsonrpc: '2.0', method: 'textDocument/didChange', params: { textDocument: { uri: uriOf(rel), version: doc.version }, contentChanges: [] } });
  }
  pullSoon(null, 0);
}

/* ----- Definitions of the game's API -----
   luau-lsp 1.70 cannot locate symbols of definition files: where it has nothing, the
   place is worked out here, from the text around the position and luau-lsp's hovers. */

function indexDefinitions(defs) {
  const globals = new Map();
  const types = new Map();
  const members = new Map(); // owner → Map(member → location)
  const parents = new Map(); // extern type → the type it extends
  const member = (owner, name, loc) => {
    if (!members.has(owner)) members.set(owner, new Map());
    if (!members.get(owner).has(name)) members.get(owner).set(name, loc);
  };
  for (const def of defs) {
    let owner = null; // the extern type or table whose members follow
    def.text.split(/\r\n|\r|\n/).forEach((line, n) => {
      const at = (m) => ({ uri: def.uri, range: { start: { line: n, character: m.indices[1][0] }, end: { line: n, character: m.indices[1][1] } } });
      let m;
      if (/^\s*--/.test(line)) return;
      if (owner && /^(end\b|\})/.test(line)) { owner = null; return; }
      if ((m = /^declare\s+extern\s+type\s+(\w+)(?:\s+extends\s+(\w+))?/d.exec(line))) {
        types.set(m[1], at(m));
        if (m[2]) parents.set(m[1], m[2]);
        owner = m[1];
      } else if ((m = /^declare\s+function\s+(\w+)/d.exec(line))) {
        globals.set(m[1], at(m));
      } else if ((m = /^declare\s+(\w+)\s*:/d.exec(line))) {
        globals.set(m[1], at(m));
        if (/\{\s*$/.test(line)) owner = m[1];
      } else if ((m = /^(?:export\s+)?type\s+(\w+)/d.exec(line))) {
        if (!types.has(m[1])) types.set(m[1], at(m));
        if (/\{\s*$/.test(line)) owner = m[1];
      } else if (owner && (m = /^\s+(?:function\s+)?(\w+)\s*[:(]/d.exec(line))) {
        member(owner, m[1], at(m));
      }
    });
  }
  return { globals, types, members, parents };
}

function findMember(type, name) {
  for (let t = type, hops = 0; t && hops < 16; t = INDEX.parents.get(t), hops++) {
    const loc = INDEX.members.has(t) && INDEX.members.get(t).get(name);
    if (loc) return loc;
  }
  return null;
}

// The declared names in a hover's type text that the definitions know.
function typeNames(code) {
  const t = code.replace(/^local\s+\w+\s*:\s*/, '').replace(/^type\s+\w+(?:<[^>]*>)?\s*=\s*/, '');
  return (t.match(/[A-Za-z_]\w*/g) || []).filter((n) => INDEX.types.has(n) || INDEX.members.has(n));
}

// Where a name from the definition files is declared; null when it is not one of those.
function locate(asked) {
  const params = asked.params;
  const uri = params.textDocument && params.textDocument.uri;
  const rel = relOf(uri);
  const pos = params.position;
  const doc = rel !== null && docs.get(rel);
  if (!INDEX || !doc || !isPosition(pos)) return null;
  const span = lineSpan(doc.text, pos.line);
  if (!span) return null;
  const line = doc.text.slice(span[0], span[1]);
  const hover = (character) => {
    const result = request('textDocument/hover', { textDocument: { uri }, position: { line: pos.line, character } });
    const value = result && result.contents && (typeof result.contents === 'string' ? result.contents : result.contents.value);
    const m = typeof value === 'string' && /```[a-z]*\n([\s\S]*?)\n```/.exec(value);
    return m ? m[1] : '';
  };
  let s = Math.min(pos.character, line.length);
  let e = s;
  while (s > 0 && /\w/.test(line[s - 1])) s--;
  while (e < line.length && /\w/.test(line[e])) e++;
  if (s === e || /^\d/.test(line.slice(s, e))) return null;
  const word = line.slice(s, e);

  if (asked.method === 'textDocument/typeDefinition') {
    let code = hover(s);
    if (/^function\s/.test(code)) code = code.slice(code.lastIndexOf('):') + 2);
    const name = typeNames(code).find((n) => INDEX.types.has(n));
    return name ? [INDEX.types.get(name)] : null;
  }

  let p = s - 1;
  while (p >= 0 && /\s/.test(line[p])) p--;
  if ((line[p] === '.' || line[p] === ':') && line[p - 1] !== '.') {
    const owners = [];
    const self = /^function\s+(\w+)(?:<[^>]*>)?[:.]/.exec(hover(s)); // a method's hover names its type
    if (self) owners.push(self[1]);
    let r = p - 1;
    while (r >= 0 && /\s/.test(line[r])) r--;
    if (r >= 0 && /\w/.test(line[r])) owners.push(...typeNames(hover(r)));
    for (const owner of owners) {
      const loc = findMember(owner, word);
      if (loc) return [loc];
    }
    const all = [...INDEX.members.values()].map((m) => m.get(word)).filter(Boolean);
    return all.length ? all.slice(0, 8) : null;
  }
  const loc = INDEX.globals.get(word) || INDEX.types.get(word);
  return loc ? [loc] : null;
}

/* ---------- Start, and the end ---------- */

// The module gone wrong (out of memory, a trap) is over: the page is told, once.
function fail(e) {
  if (over) return;
  over = true;
  clearTimeout(pullTimer);
  post({ nt: 'failed', why: String((e && e.message) || e).slice(0, 300) });
  self.close();
}
function guard(fn) {
  if (over) return;
  try { fn(); } catch (e) { fail(e); }
}

async function start(o) {
  self.importScripts(o.loader);
  const texts = await Promise.all(o.defs.map(async (d) => {
    const res = await fetch(d.url, { credentials: 'include' });
    if (!res.ok) throw new Error('definitions unavailable');
    return res.text();
  }));
  M = await self.NTLuauLsp({
    locateFile: () => o.wasm,
    onServerMessage(text) { inbox.push(JSON.parse(text)); },
    print() {},
    printErr(text) { if (/ASSERTION FAILED/.test(text)) console.warn('luau-lsp:', text); },
  });
  FS = M.FS;
  const defs = o.defs.map((d, i) => ({ name: d.name, text: texts[i], file: `${DEFS_DIR}/${d.name}`, uri: `${DEFS_URI}/${d.name}` }));
  for (const def of defs) put(def.file, def.text);
  FS.mkdirTree(ROOT);
  FS.chdir(ROOT);
  INDEX = indexDefinitions(defs);
  // The definitions load in the order given: the globals need the types of the first.
  if (M.ccall('nt_start', 'number', ['string', 'string'], [defs.map((d) => d.file).join('\n'), SETTINGS_FILE]) !== 0) throw new Error('luau-lsp did not start');
}

let started = null;
const early = []; // what the page sent while the module was loading

self.onmessage = (e) => {
  const msg = e.data;
  if (over) return;
  if (msg && msg.nt === 'start') {
    if (started) return;
    started = start(msg).then(() => {
      post({ nt: 'ready' });
      for (const m of early.splice(0)) guard(() => fromClient(m));
    }, fail);
    return;
  }
  if (!M) return void early.push(msg);
  guard(() => fromClient(msg));
};

#!/usr/bin/env node
/*
  luau-lsp for the browser: the language server as a WebAssembly module that a worker of
  the page runs (js/lsp-worker.js), so that asking it something costs no trip to a server.

    node tools/luau-lsp-web/build.js --emsdk <folder> [--source <luau-lsp checkout>] [--work <folder>]

  It builds the version ext/tools.js pins for the binary, from luau-lsp's own source as
  it is (github.com/JohnnyMorganz/luau-lsp, with its submodules): nothing of it is patched.
  What is here goes around it:

    web.cpp          the way in and out: nt_start(definitions, settings) once, then
                     nt_message(json) for each JSON-RPC message; every message of the
                     server's is handed to Module.onServerMessage(json). No stdio.
    shim/Thread.hpp  luau-lsp's thread wrapper, starting no thread: a message is
                     handled where nt_message was called, to the end.
    CMakeLists.txt   the build: wasm exceptions, and two headers Luau's sources use
                     without including.

  It needs the Emscripten SDK (github.com/emscripten-core/emsdk, `emsdk install latest`
  and `emsdk activate latest`; --emsdk or EMSDK names its folder), CMake, Ninja and git.
  Built with Emscripten 7.0.1. The first build takes some minutes.

  What comes out goes to .tools/luau-lsp-web/ (nt-luau-lsp.js, nt-luau-lsp.wasm), where
  the server finds it (ext/lsp.js), and their hashes are printed: the two files are
  published as a release's assets and pinned in ext/tools.js (WEB), which fetches them
  everywhere else, as it does the other tools.
*/
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const tools = require('../../ext/tools');

const HERE = __dirname;
const FILES = ['nt-luau-lsp.js', 'nt-luau-lsp.wasm'];
const VERSION = tools.version('luau-lsp');

function options(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  return o;
}

function run(cmd, args, opts) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, Object.assign({ stdio: 'inherit' }, opts));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ended with ${r.status}`);
}

function main() {
  const o = options(process.argv.slice(2));
  const emsdk = path.resolve(o.emsdk || process.env.EMSDK || '');
  const toolchain = path.join(emsdk, 'upstream', 'emscripten', 'cmake', 'Modules', 'Platform', 'Emscripten.cmake');
  if (!fs.existsSync(toolchain)) throw new Error('No Emscripten SDK: name its folder with --emsdk (or EMSDK)');
  const work = path.resolve(o.work || path.join(os.tmpdir(), 'nt-luau-lsp-web'));
  fs.mkdirSync(work, { recursive: true });

  let source = o.source ? path.resolve(o.source) : path.join(work, 'luau-lsp-' + VERSION);
  if (!fs.existsSync(path.join(source, 'CMakeLists.txt'))) {
    if (o.source) throw new Error('No luau-lsp checkout at ' + source);
    run('git', ['-c', 'core.longpaths=true', 'clone', '--depth', '1', '--branch', VERSION, '--recurse-submodules', '--shallow-submodules', 'https://github.com/JohnnyMorganz/luau-lsp.git', source]);
  }

  // What emsdk_env would set: the compilers on the path, and where their settings are.
  const first = (dir) => { try { return path.join(dir, fs.readdirSync(dir)[0]); } catch (e) { return null; } };
  const env = Object.assign({}, process.env, { EMSDK: emsdk, EM_CONFIG: path.join(emsdk, '.emscripten') });
  const python = first(path.join(emsdk, 'python'));
  if (python) env.EMSDK_PYTHON = path.join(python, process.platform === 'win32' ? 'python.exe' : path.join('bin', 'python3'));
  const sep = path.delimiter;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  env[key] = [path.join(emsdk, 'upstream', 'emscripten'), path.join(emsdk, 'upstream', 'bin'), env[key]].join(sep);

  const build = path.join(work, 'build-' + VERSION);
  run('cmake', ['-G', 'Ninja', '-S', HERE, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DLLS_DIR=' + source.replace(/\\/g, '/'), '-DCMAKE_TOOLCHAIN_FILE=' + toolchain.replace(/\\/g, '/')], { env });
  run('cmake', ['--build', build, '--target', 'nt-luau-lsp'], { env });

  const out = path.join(tools.TOOLS_DIR, 'luau-lsp-web');
  fs.mkdirSync(out, { recursive: true });
  console.log(`\nluau-lsp ${VERSION} for the browser → ${out}`);
  for (const name of FILES) {
    const data = fs.readFileSync(path.join(build, name));
    fs.writeFileSync(path.join(out, name), data);
    console.log(`  ['${name}', '${crypto.createHash('sha256').update(data).digest('hex')}'],   ${data.length} bytes`);
  }
  fs.writeFileSync(path.join(out, 'version'), VERSION + '\n');
  console.log('Publish the two files and put these hashes in ext/tools.js (WEB).');
}

try { main(); } catch (e) {
  console.error(e.message);
  process.exit(1);
}

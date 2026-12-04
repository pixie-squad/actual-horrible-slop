# Debian rather than Alpine: luau-lsp and darklua ship as glibc binaries.
FROM node:24-bookworm-slim

WORKDIR /app
COPY server.js index.html ./
COPY js ./js
COPY styles ./styles
COPY ext ./ext

# Language server, bundler and API definitions, pinned by hash (see ext/tools.js).
# The definitions are the ones to start from: the running server asks GitHub for newer
# ones every NT_DEFS_EVERY minutes (10; 0 keeps to these) and needs to reach
# api.github.com and raw.githubusercontent.com for that (ext/defs.js).
RUN node ext/tools.js

# Inside a container the server has to listen on all interfaces to be reachable.
# It keeps nothing, so there is no volume to mount.
# Test runs need a runner: NT_RUNNER_URL, NT_RUNNER_TOKEN and NT_RUNNER_CA (its
# certificate, as PEM text or a mounted file) at run time. Without them the app
# leaves testing out.
# Remember Me seals with NT_KEEP_KEY (a secret of 32 characters or more, given at run
# time, never built in). Without it every restart signs the remembered out.
ENV HOST=0.0.0.0 PORT=5173
EXPOSE 5173

USER node
CMD ["node", "server.js"]

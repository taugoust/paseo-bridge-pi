{
  pkgs,
  src,
  package,
  pi-agent-extensions,
}:
pkgs.runCommand "paseo-bridge-pi-memory-check"
  {
    nativeBuildInputs = [ pkgs.nodejs_24 ];
  }
  ''
    export HOME="$TMPDIR/home"
    mkdir -p "$HOME"
    export PASEO_PI_MEMORY_STORE_MODULE=${pi-agent-extensions}/memory/store.ts
    cp -r ${src} source
    chmod -R u+w source
    cd source
    node --experimental-strip-types --test --test-timeout=30000 \
      plugin/test/memory.test.ts
    test -f ${package}/plugin/server/memory.ts
    grep -F '${pi-agent-extensions}/memory/store.ts' \
      ${package}/plugin/server/memory.ts
    env -u PASEO_PI_MEMORY_STORE_MODULE \
      PASEO_PI_MEMORY_DB_PATH="$TMPDIR/packaged/memory.db" \
      node --experimental-strip-types --input-type=module <<'JS'
    import { mkdir, stat } from 'node:fs/promises';
    import { dirname } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const entry = pathToFileURL('${package}/plugin/server/memory.ts').href;
    const { openMemoryStore, createMemoryHandlers } = await import(entry);
    const path = process.env.PASEO_PI_MEMORY_DB_PATH;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const opened = await openMemoryStore();
    opened.store.addSemantic('packaged.path', 'loaded from pinned store source');
    const handler = createMemoryHandlers(async () => opened);
    const context = { paseo: { workspaces: { ref: id => ({ refresh: async () => ({ id }) }) } } };
    const response = await handler({ workspaceId: 'fixture', request: { kind: 'list' } }, context);
    if (response.pending[0]?.body !== 'loaded from pinned store source') {
      throw new Error('Packaged store source did not load');
    }
    if (((await stat(path)).mode & 0o777) !== 0o600) {
      throw new Error('Packaged database is not private');
    }
    opened.store.close();
    JS
    touch "$out"
  ''

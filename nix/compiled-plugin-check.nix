{
  pkgs,
  src,
  paseoPackage,
  paseoSource,
  pi-agent-extensions,
}:
let
  nodejs = pkgs.nodejs_24;
  # The daemon prunes browser-only dependencies. Exercise the real cache core,
  # pinned to exactly the version/integrity used by this Paseo client.
  lock = builtins.fromJSON (builtins.readFile (paseoSource + "/package-lock.json"));
  queryCore = lock.packages."node_modules/@tanstack/query-core";
  queryCoreArchive = pkgs.fetchurl {
    url = queryCore.resolved;
    hash = queryCore.integrity;
  };
in
pkgs.runCommand "paseo-bridge-pi-compiled-plugins"
  {
    nativeBuildInputs = [ nodejs ];
  }
  ''
    mkdir -p "$TMPDIR/query-core"
    tar -xzf ${queryCoreArchive} -C "$TMPDIR/query-core"
    export PASEO_QUERY_CORE="$TMPDIR/query-core/package/build/modern/index.cjs"
    export HOME="$TMPDIR/home"
    mkdir -p "$HOME"
    cp -r ${src} source
    chmod -R u+w source
    ln -s ${paseoPackage}/lib/paseo/node_modules source/node_modules
    cd source
    compilerDir=${paseoPackage}/lib/paseo/packages/server/dist/server/server/plugins
    export PASEO_PLUGIN_COMPILER="$compilerDir/compiler.js"
    export PASEO_PI_MEMORY_STORE_MODULE=${pi-agent-extensions}/memory/store.ts
    node --experimental-strip-types --test --test-concurrency=2 \
      plugin/test/compiled-*.test.mjs plugin/test/native-code-highlight.test.ts
    touch "$out"
  ''

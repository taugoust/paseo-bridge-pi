{
  pkgs,
  src,
  paseoPackage,
  paseoSource,
  pi-agent-extensions,
}:
let
  nodejs = pkgs.nodejs_24;
  piTerminal = pkgs.callPackage (pi-agent-extensions + "/terminal/package.nix") { };
  bridgePackage = pkgs.callPackage ./package.nix { inherit src pi-agent-extensions; };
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
    nativeBuildInputs = [
      nodejs
      piTerminal
      pkgs.lndir
    ];
  }
  ''
    mkdir -p "$TMPDIR/query-core"
    tar -xzf ${queryCoreArchive} -C "$TMPDIR/query-core"
    export PASEO_QUERY_CORE="$TMPDIR/query-core/package/build/modern/index.cjs"
    export HOME="$TMPDIR/home"
    mkdir -p "$HOME"
    cp -r ${bridgePackage} source
    chmod -R u+w source
    mkdir -p source/node_modules
    lndir -silent -ignorelinks ${paseoPackage}/lib/paseo/node_modules "$PWD/source/node_modules"
    cd source
    linkPiTerminal
    compilerDir=${paseoPackage}/lib/paseo/packages/server/dist/server/server/plugins
    export PASEO_PLUGIN_COMPILER="$compilerDir/compiler.js"
    export PASEO_PI_MEMORY_STORE_MODULE=${pi-agent-extensions}/memory/store.ts
    node --experimental-strip-types --test --test-concurrency=2 \
      plugin/test/compiled-*.test.mjs plugin/test/native-code-highlight.test.ts
    touch "$out"
  ''

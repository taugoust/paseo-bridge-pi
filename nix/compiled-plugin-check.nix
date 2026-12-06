{
  pkgs,
  src,
  paseoPackage,
  pi-agent-extensions,
}:
let
  nodejs = pkgs.nodejs_24;
in
pkgs.runCommand "paseo-bridge-pi-compiled-plugins"
  {
    nativeBuildInputs = [ nodejs ];
  }
  ''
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

{
  lib,
  stdenvNoCC,
  callPackage,
  src ? ../.,
  pi-agent-extensions,
}:
let
  piTerminal = callPackage (pi-agent-extensions + "/terminal/package.nix") { };
in
stdenvNoCC.mkDerivation {
  pname = "paseo-bridge-pi";
  version = (builtins.fromJSON (builtins.readFile ../package.json)).version;
  src = lib.cleanSource src;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -r extension paseo-bridge-pi shim plugin scripts docs nix package.json README.md "$out/"
    mkdir -p "$out/node_modules/@taugoust"
    ln -s ${piTerminal} "$out/node_modules/@taugoust/pi-terminal"
    ${lib.optionalString (pi-agent-extensions != null) ''
      substituteInPlace "$out/plugin/server/memory.ts" \
        --replace-fail "__PASEO_PI_MEMORY_STORE_MODULE__" \
          "${pi-agent-extensions}/memory/store.ts"
    ''}
    runHook postInstall
  '';
  passthru = {
    memoryStoreSource = pi-agent-extensions;
    inherit piTerminal;
    # These sources are loaded by Pi and Paseo respectively, not bundled here.
    runtimeDependencies = [
      "nodejs >=22"
      "Pi extension SDK (provided by Pi)"
      "Paseo plugin SDK and client dependencies (provided by Paseo)"
    ];
  };
  meta = {
    description = "Pi extension, provider shim, and native Paseo permission-gate plugin sources";
    homepage = "https://github.com/taugoust/paseo-bridge-pi";
    license = lib.licenses.mit;
    platforms = lib.platforms.unix;
  };
}

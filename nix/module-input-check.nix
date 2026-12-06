{
  pkgs,
  src,
  pi-agent-extensions,
}:
let
  evaluated = pkgs.lib.evalModules {
    modules = [
      src.nixosModules.default
      {
        options.assertions = pkgs.lib.mkOption {
          type = pkgs.lib.types.listOf pkgs.lib.types.anything;
          default = [ ];
        };
        options.environment.systemPackages = pkgs.lib.mkOption {
          type = pkgs.lib.types.listOf pkgs.lib.types.package;
          default = [ ];
        };
        options.environment.sessionVariables = pkgs.lib.mkOption {
          type = pkgs.lib.types.attrsOf pkgs.lib.types.str;
          default = { };
        };
        config.programs.paseo-bridge-pi.enable = false;
      }
    ];
    specialArgs = { inherit pkgs; };
  };
  package = evaluated.config.programs.paseo-bridge-pi.package;
  bridge = src.lib.mkBridge {
    inherit pkgs;
    paseoPackage = pkgs.hello;
    rootTrustMode = "supervised";
    supervisedLauncher = "/fixture/pi";
    unsafeLauncher = "/fixture/pi-unsafe";
    rpcExecutable = "/fixture/pi-rpc";
    permissionGateExtension = "/fixture/permission-gate.ts";
    rpcExtensions = [ ];
  };
in
assert package.memoryStoreSource == pi-agent-extensions;
assert bridge.package.memoryStoreSource == pi-agent-extensions;
pkgs.runCommand "paseo-bridge-pi-module-memory-input" { } ''
  touch "$out"
''

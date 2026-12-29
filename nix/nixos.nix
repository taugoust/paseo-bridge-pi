{
  config,
  lib,
  pkgs,
  pi-agent-extensions ? null,
  ...
}:
let
  cfg = config.programs.paseo-bridge-pi;
  integration = import ./integration.nix { inherit pkgs cfg; };
in
{
  options.programs.paseo-bridge-pi = import ./options.nix {
    inherit lib pkgs pi-agent-extensions;
  };
  config = lib.mkIf cfg.enable {
    programs.paseo-bridge-pi.integration = integration;
    environment.systemPackages = [
      integration.rpcPackage
      integration.shimPackage
    ];
    environment.sessionVariables = integration.environment;
    assertions = [
      {
        assertion = integration.pluginSettings.paseo-permission-gate.enabled;
        message = "paseo-bridge-pi provider shim requires the bridge Paseo plugin enabled";
      }
      {
        assertion = !cfg.topology.enable || pkgs.stdenv.hostPlatform.isLinux;
        message = "paseo-bridge-pi topology is Linux-only";
      }
    ];
  };
}

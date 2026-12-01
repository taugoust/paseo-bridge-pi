{
  description = "Composable Pi/Paseo bridge artifacts and integration modules";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    pi-agent-extensions = {
      url = "github:taugoust/pi-agent-extensions/f04c8b91c5f3c21a31420e07ab274ff626c189a3";
      flake = false;
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      pi-agent-extensions,
    }:
    {
      lib.mkBridge = args: import ./nix/mk-bridge.nix (args // { inherit pi-agent-extensions; });
      nixosModules.default =
        args@{
          config,
          lib,
          pkgs,
          ...
        }:
        import ./nix/nixos.nix (
          args
          // {
            inherit
              config
              lib
              pkgs
              pi-agent-extensions
              ;
          }
        );
      homeManagerModules.default =
        args@{
          config,
          lib,
          pkgs,
          ...
        }:
        import ./nix/home-manager.nix (
          args
          // {
            inherit
              config
              lib
              pkgs
              pi-agent-extensions
              ;
          }
        );
      checks = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ] (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          subagent-routing = import ./nix/subagent-routing-check.nix {
            inherit pkgs;
            src = self;
          };
          pure-helpers = import ./nix/checks.nix {
            inherit pkgs;
            src = self;
            package = self.packages.${system}.default;
          };
          memory = import ./nix/memory-check.nix {
            inherit pkgs pi-agent-extensions;
            src = self;
            package = self.packages.${system}.default;
          };
          module-input = import ./nix/module-input-check.nix {
            inherit pkgs pi-agent-extensions;
            src = self;
          };
        }
      );
      packages =
        nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ]
          (
            system:
            let
              pkgs = import nixpkgs { inherit system; };
            in
            {
              default = pkgs.callPackage ./nix/package.nix {
                src = self;
                inherit pi-agent-extensions;
              };
              paseo-bridge-pi = self.packages.${system}.default;
            }
          );
    };
}

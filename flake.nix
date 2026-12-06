{
  description = "Composable Pi/Paseo bridge artifacts and integration modules";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    pi-agent-extensions = {
      url = "github:taugoust/pi-agent-extensions/46e88ac70ced11596de3ddf03b04a4dffabe2596";
      flake = false;
    };
    paseo.url = "github:taugoust/paseo/97d6e2f76e21321c4901cd700c72216d82d20b21";
  };

  outputs =
    {
      self,
      nixpkgs,
      pi-agent-extensions,
      treefmt-nix,
      paseo,
    }:
    let
      treefmtFor = system: treefmt-nix.lib.evalModule nixpkgs.legacyPackages.${system} ./nix/treefmt.nix;
    in
    {
      formatter = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ] (system: (treefmtFor system).config.build.wrapper);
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
          format = (treefmtFor system).config.build.check self;
          subagent-routing = import ./nix/subagent-routing-check.nix {
            inherit pkgs;
            src = self;
          };
          pure-helpers = import ./nix/checks.nix {
            inherit pkgs;
            src = self;
            package = self.packages.${system}.default;
          };
          compiled-plugins = import ./nix/compiled-plugin-check.nix {
            inherit pkgs pi-agent-extensions;
            src = self;
            paseoPackage = paseo.packages.${system}.default;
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

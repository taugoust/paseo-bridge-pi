{
  description = "Composable Pi/Paseo bridge artifacts and integration modules";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    pi-agent-extensions = {
      url = "github:taugoust/pi-agent-extensions/fb8e80878544eebe03be4a8749c1049bfd1af138";
      flake = false;
    };
    paseo.url = "github:taugoust/paseo/pi-integration";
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
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      treefmtFor = system: treefmt-nix.lib.evalModule nixpkgs.legacyPackages.${system} ./nix/treefmt.nix;
    in
    {
      formatter = nixpkgs.lib.genAttrs systems (system: (treefmtFor system).config.build.wrapper);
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
      checks = nixpkgs.lib.genAttrs systems (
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
          memory = import ./nix/memory-check.nix {
            inherit pkgs pi-agent-extensions;
            src = self;
            package = self.packages.${system}.default;
          };
        }
      );
      devShells = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          piTerminal = pkgs.callPackage (pi-agent-extensions + "/terminal/package.nix") { };
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_24
              piTerminal
            ];
            shellHook = "linkPiTerminal";
          };
        }
      );
      # The production plugin compiler requires a pinned Paseo build.
      releaseChecks = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          compiled-plugins = import ./nix/compiled-plugin-check.nix {
            inherit pkgs pi-agent-extensions;
            src = self;
            paseoPackage = paseo.packages.${system}.default;
            paseoSource = paseo;
          };
        }
      );
      packages = nixpkgs.lib.genAttrs systems (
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

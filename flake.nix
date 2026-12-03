{
  description = "NixOS configurations";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    hermes-agent.url = "github:NousResearch/hermes-agent/v2026.9.24";

    rex = {
      url = "https://pkgs.superlogical.com/rex/nix/snapshot.tar.gz";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    stylix = {
      url = "github:nix-community/stylix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    agenix = {
      url = "github:ryantm/agenix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    terminal-browser = {
      url = "https://github.com/zenbu-labs/terminal-browser/releases/download/v0.19.0/terminal-browser-linux-x64.tar.gz";
      flake = false;
    };

    terminal-browser-darwin = {
      url = "https://github.com/zenbu-labs/terminal-browser/releases/download/v0.16.6/terminal-browser-darwin-arm64.tar.gz";
      flake = false;
    };
  };

  outputs =
    {
      nixpkgs,
      home-manager,
      stylix,
      ...
    }@inputs:
    let
      mkHost =
        hostPath:
        nixpkgs.lib.nixosSystem {
          specialArgs = { inherit inputs; };
          modules = [
            ./nixos/common.nix
            hostPath
          ];
        };
    in
    {
      # Attribute names match networking.hostName so `nixos-rebuild switch --flake .` picks the right one
      nixosConfigurations = {
        missileserv = mkHost ./nixos/hosts/server/configuration.nix;
        nixos = mkHost ./nixos/hosts/desktop/configuration.nix;
      };

      # Macs have no NixOS, just standalone home-manager:
      #   home-manager switch --flake .#misaelaguayo
      #   home-manager switch --flake .#misael
      homeConfigurations =
        let
          mkMac =
            username:
            home-manager.lib.homeManagerConfiguration {
              pkgs = nixpkgs.legacyPackages.aarch64-darwin;
              extraSpecialArgs = { inherit inputs; };
              modules = [
                stylix.homeModules.stylix
                ./theme.nix
                ./home-manager/home.nix
                {
                  home.username = username;
                  home.homeDirectory = "/Users/${username}";
                }
              ];
            };
        in
        {
          misaelaguayo = mkMac "misaelaguayo";
          misael = mkMac "misael";
        };
    };
}

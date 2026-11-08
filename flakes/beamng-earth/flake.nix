{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        # BeamNG.Earth's native module (tools/build_native.py): turbojpeg-sys builds libjpeg-turbo with CMake
        devShells.default = pkgs.mkShell {
          buildInputs = with pkgs; [
            cmake
            gnumake
            nasm
          ];

          # rustup's stable toolchain
          RUSTUP_TOOLCHAIN = "stable";
        };
      }
    );
}

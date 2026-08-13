{
  description = "PromptShield — decentralized access control for AI agents";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    fenix = {
      url = "github:nix-community/fenix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, fenix }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      fenixPkgs = fenix.packages.${system};

      # Rust + wasm32 target, needed only for the optional Stylus port (Day 6).
      rustToolchain = fenixPkgs.combine [
        fenixPkgs.stable.rustc
        fenixPkgs.stable.cargo
        fenixPkgs.stable.rustfmt
        fenixPkgs.stable.clippy
        fenixPkgs.targets.wasm32-unknown-unknown.stable.rust-std
      ];

      cargo-stylus = pkgs.rustPlatform.buildRustPackage {
        pname = "cargo-stylus";
        version = "0.10.7";
        src = pkgs.fetchCrate {
          pname = "cargo-stylus";
          version = "0.10.7";
          sha256 = "1hzbhyhkansr0hl612v7mmgps34cmaf55bp5ra5md1pxzpzyy5lq";
        };
        cargoHash = "sha256-RbrEsEe4OBqQPuy6eGHB4zdN4sab2gvXGG7dx/B5Ms8=";
        doCheck = false;
        nativeBuildInputs = [ pkgs.pkg-config ];
        buildInputs = [ pkgs.openssl ];
      };
    in {
      devShells.${system} = {
        # Day 1-5 + 7-9: Solidity, backend, frontend. No Rust — starts fast.
        default = pkgs.mkShell {
          packages = with pkgs; [
            foundry      # forge, cast, anvil — Member 1
            nodejs_24
            pnpm
            jq
            openssl      # `openssl rand -hex 32` for MASTER_KEY
          ];
          shellHook = ''
            echo "PromptShield devshell — forge $(forge --version 2>/dev/null | head -1)"
            echo "node $(node -v) / pnpm $(pnpm -v)"
            echo "Stylus toolchain: nix develop .#stylus"
          '';
        };

        # Day 6 only, and only if chasing a Stylus prize track.
        stylus = pkgs.mkShell {
          packages = [ rustToolchain cargo-stylus pkgs.foundry pkgs.nodejs_24 pkgs.pnpm ];
        };
      };
    };
}

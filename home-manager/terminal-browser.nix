{ pkgs, src }:

pkgs.buildFHSEnv (
  pkgs.appimageTools.defaultFhsEnvArgs
  // {
    name = "terminal-browser";
    runScript = pkgs.writeShellScript "terminal-browser" ''
      export DO_NOT_TRACK=1 TERMINAL_BROWSER_NO_TELEMETRY=1
      exec ${src}/bin/terminal-browser "$@"
    '';
  }
)

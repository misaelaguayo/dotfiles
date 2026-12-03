{ pkgs, src }:

let
  runScript = root: ''
    export DO_NOT_TRACK=1 TERMINAL_BROWSER_NO_TELEMETRY=1
    exec ${root}/bin/terminal-browser "$@"
  '';
in
if pkgs.stdenv.hostPlatform.isDarwin then
  # The release tarball ships AppleDouble ._* files that break the app bundle's code signature
  pkgs.runCommand "terminal-browser" { } ''
    mkdir -p $out/bin $out/share
    cp -R ${src} $out/share/terminal-browser
    chmod -R u+w $out/share/terminal-browser
    find $out/share/terminal-browser -name '._*' -delete
    cat > $out/bin/terminal-browser <<'WRAPPER'
    #!${pkgs.runtimeShell}
    ${runScript "@root@"}
    WRAPPER
    substituteInPlace $out/bin/terminal-browser --replace-fail @root@ $out/share/terminal-browser
    chmod +x $out/bin/terminal-browser
  ''
else
  pkgs.buildFHSEnv (
    pkgs.appimageTools.defaultFhsEnvArgs
    // {
      name = "terminal-browser";
      runScript = pkgs.writeShellScript "terminal-browser" (runScript src);
    }
  )

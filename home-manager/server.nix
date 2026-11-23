{
  pkgs,
  lib,
  inputs,
  ...
}:

{
  imports = [ ./common.nix ];

  home.username = "missileserv";
  home.homeDirectory = "/home/missileserv";

  home.packages = with pkgs; [
    (import ./terminal-browser.nix {
      inherit pkgs;
      src = inputs.terminal-browser;
    })
    docker-compose
    kubeseal
  ];

  home.sessionVariables.KUBECONFIG = "/home/missileserv/.kube/config";
}

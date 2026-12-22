{ pkgs, ... }:
{
  services.forgejo = {
    enable = true;
    settings = {
      server = {
        DOMAIN = "git.missileserv.lan";
        ROOT_URL = "https://git.missileserv.lan/";
        HTTP_ADDR = "127.0.0.1";
        HTTP_PORT = 3000;
        SSH_DOMAIN = "missileserv.lan";
        SSH_PORT = 22;
      };

      service.DISABLE_REGISTRATION = true;

      repository = {
        ENABLE_PUSH_CREATE_USER = true;
        DEFAULT_PUSH_CREATE_PRIVATE = true;
      };
    };
  };

  services.forgejo-runner.instances.yamadori = {
    enable = true;
    settings = {
      runner = {
        labels = [ "yamadori:host" ];
        capacity = 1;
        # the checkout step clones from Forgejo's public address (https://git.missileserv.lan),
        # which uses Caddy's local certificate: skip verification for CI jobs only
        envs = {
          GIT_SSL_NO_VERIFY = "true";
          NODE_TLS_REJECT_UNAUTHORIZED = "0";
        };
      };
      server.connections.missileserv = {
        url = "http://localhost:3000/"; # the runner talks to Forgejo directly, no TLS
        uuid = "078fffb4-4101-4e8c-822f-17bfac054642";
      };
    };
    secrets.server.connections.missileserv.token_url = "/var/lib/secrets/forgejo-runner-yamadori.token";
    hostPackages = with pkgs; [
      bash
      coreutils
      curl
      gawk
      gnused
      gnugrep
      findutils
      gitMinimal
      nodejs_24
      lean4
      gcc
    ];
  };

  services.caddy.virtualHosts."git.missileserv.lan".extraConfig = ''
    tls internal
    reverse_proxy 127.0.0.1:3000
  '';
}

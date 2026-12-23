{ pkgs, ... }:
let
  port = 8790;
  script = pkgs.writeText "yamadori-telemetry.mjs" (builtins.readFile ./yamadori-telemetry.mjs);
in
{
  # Collector for Yamadori's opt-in, anonymous play statistics and crash reports (docs/TELEMETRY.md in the game).
  # LAN only, not reachable from the internet. The service listens on localhost; Caddy serves the dashboard at
  # https://telemetry.missileserv.lan and takes the game's batches at http://telemetry.missileserv.lan/v1/events
  # (plain http, so builds on machines that don't trust Caddy's internal CA can still send). No new firewall ports.
  # Players' problem reports (#177) come in at /v1/events/feedback and are read at https://telemetry.missileserv.lan/feedback.
  # Data: /var/lib/yamadori-telemetry/events.db (SQLite) and feedback/ beside it (the reports' screenshots).
  # No IP addresses are stored or logged.
  systemd.services.yamadori-telemetry = {
    description = "Yamadori telemetry collector";
    wantedBy = [ "multi-user.target" ];
    after = [ "network.target" ];
    environment = {
      PORT = toString port;
      DB = "/var/lib/yamadori-telemetry/events.db";
    };
    serviceConfig = {
      ExecStart = "${pkgs.nodejs_24}/bin/node ${script}";
      DynamicUser = true;
      StateDirectory = "yamadori-telemetry";
      Restart = "on-failure";
      # sandbox: it only needs its state directory and a localhost socket
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      PrivateDevices = true;
      NoNewPrivileges = true;
      RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
      MemoryMax = "256M";
    };
  };

  # the dashboard (and the endpoint), over https with the internal CA
  services.caddy.virtualHosts."telemetry.missileserv.lan" = {
    logFormat = "output discard"; # no access log: no IP addresses kept
    extraConfig = ''
      tls internal
      reverse_proxy 127.0.0.1:${toString port}
    '';
  };

  # the game's batches and problem reports over plain http (only these paths; everything else redirects to the https site)
  services.caddy.virtualHosts."http://telemetry.missileserv.lan" = {
    logFormat = "output discard";
    extraConfig = ''
      handle /v1/events {
        request_body {
          max_size 512KB
        }
        reverse_proxy 127.0.0.1:${toString port}
      }
      # a problem a player reports from the game (#177): text, a JPEG screenshot and where they are, one at a time
      handle /v1/events/feedback {
        request_body {
          max_size 4MB
        }
        reverse_proxy 127.0.0.1:${toString port}
      }
      handle {
        redir https://{host}{uri}
      }
    '';
  };
}

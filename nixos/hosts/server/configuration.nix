# Edit this configuration file to define what should be installed on
# your system.  Help is available in the configuration.nix(5) man page
# and in the NixOS manual (accessible by running ‘nixos-help’).

{
  lib,
  config,
  pkgs,
  ...
}:
{
  imports = [
    ./hardware-configuration.nix
    ./forgejo.nix
    ./rex.nix
    ./ntfy.nix
    ./habit.nix
    ./yamadori-telemetry.nix
  ];

  hardware.bluetooth.enable = true;
  hardware.bluetooth.powerOnBoot = true;

  # Bootloader.
  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  networking.hostName = "missileserv"; # Define your hostname.
  networking.nameservers = [ "127.0.0.1" ];

  services.resolved.enable = false;

  networking.networkmanager.enable = true;
  networking.networkmanager.wifi.powersave = false;

  networking.networkmanager.connectionConfig = {
    "no-auto-default" = "wlp0s20f3";
  };

  # Set your time zone.
  time.timeZone = "America/Chicago";

  # Select internationalisation properties.
  i18n.defaultLocale = "en_US.UTF-8";

  i18n.extraLocaleSettings = {
    LC_ADDRESS = "en_US.UTF-8";
    LC_IDENTIFICATION = "en_US.UTF-8";
    LC_MEASUREMENT = "en_US.UTF-8";
    LC_MONETARY = "en_US.UTF-8";
    LC_NAME = "en_US.UTF-8";
    LC_NUMERIC = "en_US.UTF-8";
    LC_PAPER = "en_US.UTF-8";
    LC_TELEPHONE = "en_US.UTF-8";
    LC_TIME = "en_US.UTF-8";
  };

  # Configure keymap in X11
  services.xserver.xkb = {
    layout = "us";
    variant = "";
  };

  # Define a user account. Don't forget to set a password with ‘passwd’.
  users.users.missileserv = {
    isNormalUser = true;
    description = "missileserv";
    extraGroups = [
      "networkmanager"
      "wheel"
      "docker"
      "dialout"
      "video"
      "input"
    ];
    packages = with pkgs; [ claude-code ];
    shell = pkgs.fish;
  };

  home-manager.users.missileserv = import ../../../home-manager/server.nix;

  # Enable automatic login for the user.
  services.getty.autologinUser = "missileserv";

  environment.systemPackages = with pkgs; [
    neovim
    iptables
    git
    cmake
    bluez
    wl-clipboard
    mesa
    libGL
    xauth
  ];

  services.openssh = {
    enable = true;
    settings.X11Forwarding = true;
    settings.PasswordAuthentication = false;
    settings.KbdInteractiveAuthentication = false;
    openFirewall = false;
  };

  programs.ssh.setXAuthLocation = true;

  programs.mosh.enable = true;
  programs.mosh.openFirewall = false;

  services.cron.systemCronJobs = [
    "0 0 * * * root ${pkgs.systemd}/bin/systemctl reboot"
  ];

  systemd.settings.Manager.RuntimeWatchdogSec = "30s";

  services.avahi = {
    enable = true;
    nssmdns4 = true;
    openFirewall = false;
    settings.publish = {
      disable-publishing = false;
      publish-addresses = true;
      publish-workstation = true;
    };
  };

  services.dnsmasq = {
    enable = true;

    settings = {
      server = [
        "1.1.1.1"
        "1.0.0.1"
      ];

      address = [
        "/missileserv.lan/192.168.0.194"
        "/desktop.lan/192.168.0.190"
        "/abs.misael.sh/192.168.0.194"
      ];

      listen-address = "127.0.0.1,192.168.0.194";

      cache-size = 10000;
      dns-forward-max = 1000;
    };
  };

  # Cloudflare API token for Caddy's ACME DNS-01 challenge on misael.sh.
  age.secrets.cloudflare-caddy = {
    file = ../../../secrets/cloudflare-caddy.age;
    owner = "caddy";
  };

  # Wireguard private key for connection to vps
  age.secrets.wg-missileserv = {
    file = ../../../secrets/wg-missileserv.age;
  };

  systemd.services.caddy.serviceConfig.EnvironmentFile = config.age.secrets.cloudflare-caddy.path;

  services.caddy = {
    enable = true;
    email = "aguayomisael@gmail.com";

    package = pkgs.caddy.withPlugins {
      plugins = [ "github.com/caddy-dns/cloudflare@v0.2.4" ];
      hash = "sha256-rpvV/CHi6aqTqJbMtoSDuOUIENkhOdXwbOiXtOkJEmw=";
    };

    globalConfig = ''
      servers :8443 {
          listener_wrappers {
              proxy_protocol {
                  allow 10.100.0.1/32
              }
              tls
          }
      }
    '';

    extraConfig = ''
      	    home.missileserv.lan {
      	      tls internal
      	      reverse_proxy localhost:8123
      	    }

      	    hermes.missileserv.lan {
      	      tls internal
      	      reverse_proxy desktop.lan:9119
      	    }

      	    plex.missileserv.lan {
      	      tls internal
      	      reverse_proxy 127.0.0.1:32400
      	    }

      	    atvloadly.missileserv.lan {
      	      tls internal

      	      handle /outpost.goauthentik.io/* {
      	        reverse_proxy 127.0.0.1:30900
      	      }

      	      handle {
      	        forward_auth 127.0.0.1:30900 {
      	          uri /outpost.goauthentik.io/auth/caddy
      	          copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      	        }
      	        reverse_proxy 127.0.0.1:30533
      	      }
      	    }

            aiostreams.missileserv.lan {
              tls internal
              reverse_proxy 127.0.0.1:30330
            }

      	    auth.misael.sh {
      	      tls {
      	        dns cloudflare {env.CLOUDFLARE_API_TOKEN}
      	        resolvers 1.1.1.1
      	      }
      	      reverse_proxy 127.0.0.1:30900
      	    }

      	    abs.misael.sh abs.misael.sh:8443 {
      	      tls {
      	        dns cloudflare {env.CLOUDFLARE_API_TOKEN}
      	        resolvers 1.1.1.1
      	      }
      	      reverse_proxy 127.0.0.1:30378
      	    }

      	    missileserv missileserv.lan {
      	        tls internal

      	        handle /outpost.goauthentik.io/* {
      	          reverse_proxy 127.0.0.1:30900
      	        }

      	        handle /smokeping* {
      	          forward_auth 127.0.0.1:30900 {
      	            uri /outpost.goauthentik.io/auth/caddy
      	            copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      	          }
      	          reverse_proxy 127.0.0.1:30101
      	        }

      	        handle_path /torrent* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30808
      		    }

      		    handle /radarr* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30878
      		    }

      		    handle /sonarr* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30989
      		    }

      		    handle /chaptarr* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30789
      		    }

      		    handle /prowlarr* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30696
      		    }

      		    handle /kapowarr* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30656
      		    }

      		    handle /kavita* {
      		      reverse_proxy 127.0.0.1:30500
      		    }

      		    handle_path /prometheus* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30909
      		    }

      		    handle /grafana* {
      		      reverse_proxy 127.0.0.1:30300
      		    }

      		    handle /argocd* {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30080
      		    }

      		    redir /readeck /readeck/
      		    handle /readeck/* {
      		      reverse_proxy 127.0.0.1:30800
      		    }

      		    handle {
      		      forward_auth 127.0.0.1:30900 {
      		        uri /outpost.goauthentik.io/auth/caddy
      		        copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
      		      }
      		      reverse_proxy 127.0.0.1:30010
      		    }
      	    }
    '';
  };

  services.mosquitto = {
    enable = true;
    listeners = [
      {
        port = 1883;
        users = {
          zigbee = {
            password = "zigbee";
            acl = [ "readwrite #" ];
          };
        };
      }
    ];
  };

  services.zigbee2mqtt = {
    enable = true;

    settings = {
      serial = {
        port = "/dev/serial/by-id/usb-SONOFF_SONOFF_Dongle_Plus_MG24_92e8b33651a3ef118dc94cbd61ce3355-if00-port0";
        adapter = "ember";
      };

      mqtt = {
        server = "mqtt://localhost:1883";
        user = "zigbee";
        password = "zigbee";
      };

      frontend = {
        enabled = true;
        port = 8099;
      };

      homeassistant = {
        enabled = true;
      };

      permit_join = false;
    };
  };

  virtualisation.docker.enable = true;

  services.k3s = {
    enable = true;
    role = "server";
    extraFlags = "--disable=traefik --kube-proxy-arg=nodeport-addresses=127.0.0.1/32";
  };

  systemd.services.docker = {
    after = [ "mnt-media.mount" ];
    requires = [ "mnt-media.mount" ];
  };

  systemd.services.k3s = {
    after = [ "mnt-media.mount" ];
    requires = [ "mnt-media.mount" ];
  };

  networking.wireguard.interfaces.wg0 = {
    ips = [ "10.100.0.2/32" ];
    privateKeyFile = config.age.secrets.wg-missileserv.path;
    peers = [
      {
        publicKey = "QO9Za75gB/30wOWcEzs/r8d43eBqYp6YPhpYK3oWWjc=";
        endpoint = "135.148.218.188:51820";
        allowedIPs = [ "10.100.0.1/32" ];
        persistentKeepalive = 25;
      }
    ];
  };

  # Only the LAN (eno1) gets in; remote access is the router's WireGuard, whose
  # clients arrive on the LAN, or through server wireguard whose only port allowed is 8443.
  # Docker-published ports bypass this firewall, so
  # bind those to 127.0.0.1 in their compose files.
  networking.firewall = {
    enable = true;

    # containers and k3s pods reach host services (dns, mqtt, ssh) over these
    trustedInterfaces = [
      "docker0"
      "br-+"
      "cni0"
      "flannel.1"
    ];

    interfaces.wg0.allowedTCPPorts = [ 8443 ];
    interfaces.eno1 = {
      allowedTCPPorts = [
        22 # ssh, forgejo ssh
        53 # dnsmasq
        80 # caddy
        443 # caddy
        7297 # rex (anonymous, so anyone on the LAN gets a shell)
        8099 # zigbee2mqtt frontend
        8123 # home assistant (also behind caddy)
        18555 # home assistant go2rtc webrtc
        32400 # plex
      ];
      allowedUDPPorts = [
        53 # dnsmasq
        443 # caddy http/3
        5353 # avahi mdns
        1900 # ssdp, home assistant discovery
        18555 # home assistant go2rtc webrtc
        32410 # plex gdm discovery
        32412 # plex gdm discovery
        32413 # plex gdm discovery
        32414 # plex gdm discovery
        32469 # plex dlna
        4002 # govee2mqtt
      ];
      # mosh
      allowedUDPPortRanges = [
        {
          from = 60000;
          to = 61000;
        }
      ];
    };

    extraCommands = ''
      # the first line removes the previous rule, and can go after this switch
      iptables -t raw -D PREROUTING -i wg0 ! -d 10.100.0.2 -j DROP 2>/dev/null || true
      iptables -t raw -D PREROUTING -i wg0 -j DROP 2>/dev/null || true
      iptables -t raw -D PREROUTING -i wg0 -p tcp -d 10.100.0.2 --dport 8443 -j ACCEPT 2>/dev/null || true
      iptables -t raw -I PREROUTING -i wg0 -j DROP
      iptables -t raw -I PREROUTING -i wg0 -p tcp -d 10.100.0.2 --dport 8443 -j ACCEPT
    '';
    extraStopCommands = ''
      iptables -t raw -D PREROUTING -i wg0 -j DROP 2>/dev/null || true
      iptables -t raw -D PREROUTING -i wg0 -p tcp -d 10.100.0.2 --dport 8443 -j ACCEPT 2>/dev/null || true
    '';

  };

  fileSystems."/mnt/media" = {
    device = "192.168.0.43:/volume2/Media";
    fsType = "nfs";
  };

  # This value determines the NixOS release from which the default
  # settings for stateful data, like file locations and database versions
  # on your system were taken. It‘s perfectly fine and recommended to leave
  # this value at the release version of the first install of this system.
  # Before changing this value read the documentation for this option
  # (e.g. man configuration.nix or on https://nixos.org/nixos/options.html).
  system.stateVersion = "25.05"; # Did you read the comment?

}

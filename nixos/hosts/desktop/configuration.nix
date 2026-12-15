{ config, pkgs, ... }:

let
  steamStart = pkgs.writeShellScript "sunshine-steam-start" ''
    pkill -x steam || true
    sleep 3
  '';
  steamStop = pkgs.writeShellScript "sunshine-steam-stop" ''
    pkill -x steam || true
  '';

  setRefresh =
    rate:
    pkgs.writeShellScript "sunshine-refresh-${rate}" ''
      export XDG_RUNTIME_DIR=/run/user/1000
      export PATH=/etc/profiles/per-user/misael/bin:$PATH
      export HYPRLAND_INSTANCE_SIGNATURE=$(ls -t "$XDG_RUNTIME_DIR/hypr" | head -n1)
      hyprctl eval 'hl.monitor({ output = "desc:LG Electronics LG ULTRAGEAR+ 206NTLE9G848", mode = "3840x2160@${rate}", position = "auto", scale = 1 })'
    '';
  refreshPrep = {
    do = "sudo -u misael ${setRefresh "60"}";
    undo = "sudo -u misael ${setRefresh "144"}";
  };

  # The monitor's mode while streaming (the LG has no 16:10 modes; 1440p only at 120/144 Hz)
  setMode =
    mode:
    pkgs.writeShellScript "sunshine-mode" ''
      export XDG_RUNTIME_DIR=/run/user/1000
      export PATH=/etc/profiles/per-user/misael/bin:$PATH
      export HYPRLAND_INSTANCE_SIGNATURE=$(ls -t "$XDG_RUNTIME_DIR/hypr" | head -n1)
      hyprctl eval 'hl.monitor({ output = "desc:LG Electronics LG ULTRAGEAR+ 206NTLE9G848", mode = "${mode}", position = "auto", scale = 1 })'
    '';

  sessionEnv = ''
    export XDG_RUNTIME_DIR=/run/user/1000
    export WAYLAND_DISPLAY=wayland-1
    export DISPLAY=:1
    export PULSE_SERVER=unix:/run/user/1000/pulse/native
    export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
    export PATH=/run/current-system/sw/bin:/etc/profiles/per-user/misael/bin:$PATH
  '';

  # BeamNG.Earth's AppImage starts the game through Steam: start Steam first if it is not running, and wait
  # until it is up (its web helper running), at most 90 s
  steamEnsure = pkgs.writeShellScript "sunshine-steam-ensure" ''
    ${sessionEnv}
    if ! ${pkgs.procps}/bin/pgrep -x steam >/dev/null; then
      setsid steam -silent >/dev/null 2>&1 < /dev/null &
      for _ in $(seq 90); do
        ${pkgs.procps}/bin/pgrep -x steamwebhelper >/dev/null && break
        sleep 1
      done
      sleep 5
    fi
  '';

  # BeamNG.Earth's world server options (read by its server at start):
  #   BNE_GRADE_GUARD=on  no walls or spikes where roads meet, grades capped per road class (PR #890: in
  #                       upstream's dev branch from 2026-11-09, not yet in a release; off by default)
  #   BNE_ROADS_LEAD_S=60 road tiles asked this many seconds of driving ahead (default 30: ~2 km at 145 mph,
  #                       less than a fresh cell's plans take). Not a build switch: the caches stay valid.
  # (BNE_INTERCHANGE=1 dropped 2026-11-11: its carriageway solver failed 652 of 652 times in Dallas and sat in
  #  the >60 s plan stalls. Any BNE_* build switch change invalidates the cached road plans and tiles.)
  bneEnv = {
    BNE_GRADE_GUARD = "on";
    BNE_ROADS_LEAD_S = "60";
    # No effect on the code (the local patch that read it was reverted), but every BNE_* var is in the road cache's
    # key and the saved areas a5-a10 were rebuilt (2026-11-11) with it set: dropping it would throw them out.
    BNE_WORLD_MAX_KM2 = "2500";
  };

  # Launcher-only settings (not session variables: a restart of beamng-earth-dev picks them up, no re-login).
  # BNGE_* (not BNE_*): not in the road cache's key.
  #   BNGE_SERVER_CORES=3  the world server pinned to 3 of the 6 cores instead of 2 (cpupin.py; at most half): the
  #                        ground blocks queued ~5.8 s behind each other on 2 cores, so the edge guard paused the car
  bneLauncherEnv = {
    BNGE_SERVER_CORES = "3";
  };

  # BeamNG.Earth from source: upstream's dev branch (~/Projects/BeamNG.Earth-dev, branch local/dev; its own .venv and
  # Rust kernels, rebuilt with tools/build_native.py after a pull), started through its launcher (mod install, server, the native game)
  beamngEarthDev = pkgs.writeShellScriptBin "beamng-earth-dev" ''
    ${pkgs.lib.concatStrings (
      pkgs.lib.mapAttrsToList (k: v: "export ${k}=${v}\n") (bneEnv // bneLauncherEnv)
    )}
    cd /home/misael/Projects/BeamNG.Earth-dev
    exec .venv/bin/python launcher.py "$@"
  '';

  # In a terminal, so its console shows (started without one, the 1.8.2 AppImage reopened itself in xterm and its
  # server then failed: libffi.so.8 not found; fixed in BeamNG.Earth's launcher.py after 1.8.2)
  beamngEarth = pkgs.writeShellScript "sunshine-beamng-earth" ''
    ${sessionEnv}
    exec setsid ghostty -e ${beamngEarthDev}/bin/beamng-earth-dev
  '';
in
{
  imports = [
    ./hardware-configuration.nix
    ./hermes.nix
    ./rex.nix
    ./nas.nix
    ./audio.nix
  ];

  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  networking.hostName = "nixos";
  networking.networkmanager.enable = true;

  networking.interfaces.eno1 = {
    wakeOnLan.enable = true;
  };

  time.timeZone = "America/Chicago";

  systemd.services.nightly-poweroff = {
    description = "Power off for the night and wake at 8am";
    serviceConfig.Type = "oneshot";
    path = [
      pkgs.util-linux
      pkgs.coreutils
    ];
    script = ''
      wake=$(date -d 'today 08:00' +%s)
      [ "$wake" -gt "$(date +%s)" ] || wake=$(date -d 'tomorrow 08:00' +%s)
      rtcwake -m no -t "$wake"
      systemctl poweroff
    '';
  };
  systemd.timers.nightly-poweroff = {
    wantedBy = [ "timers.target" ];
    timerConfig.OnCalendar = "*-*-* 00:00:00";
  };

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

  services.xserver.videoDrivers = [ "nvidia" ];

  hardware.graphics = {
    enable = true;
    enable32Bit = true;
  };

  hardware.nvidia = {
    modesetting.enable = true;
    nvidiaPersistenced = true;
    open = true;
    nvidiaSettings = true;
    package = config.boot.kernelPackages.nvidiaPackages.stable;
  };

  services.xserver.enable = true;

  programs.hyprland = {
    enable = true;
    xwayland.enable = true;
  };

  services.displayManager.autoLogin = {
    enable = true;
    user = "misael";
  };
  services.displayManager.sddm.enable = true;
  services.displayManager.defaultSession = "hyprland";

  environment.sessionVariables = {
    NIXOS_OZONE_WL = "1";
    LIBVA_DRIVER_NAME = "nvidia";
    GBM_BACKEND = "nvidia-drm";
    __GLX_VENDOR_LIBRARY_NAME = "nvidia";
    NVD_BACKEND = "direct";
    XDG_SESSION_TYPE = "wayland";
  }
  // bneEnv;

  services.avahi = {
    enable = true;
    openFirewall = false;
    settings.publish = {
      disable-publishing = false;
      disable-user-service-publishing = false;
    };
  };

  systemd.user.services.sunshine.environment = {
    WAYLAND_DISPLAY = "wayland-1";
    DISPLAY = ":1";
    XDG_RUNTIME_DIR = "/run/user/1000";
    PIPEWIRE_RUNTIME_DIR = "/run/user/1000";
    PULSE_SERVER = "unix:/run/user/1000/pulse/native";
  };

  services.sunshine = {
    enable = true;
    openFirewall = false;
    capSysAdmin = true;
    package = pkgs.sunshine.override { cudaSupport = true; };
    settings = {
      encoder = "nvenc";
      capture = "kms";
      min_log_level = 2;
      csrf_allowed_origins = "https://desktop.lan:47990,https://192.168.0.190:47990";
    };
    applications = {
      env = {
        PATH = "$(PATH):$(HOME)/.local/bin";
        DISPLAY = ":1";
        WAYLAND_DISPLAY = "wayland-1";
        XDG_RUNTIME_DIR = "/run/user/1000";
        DBUS_SESSION_BUS_ADDRESS = "unix:path=/run/user/1000/bus";
        PULSE_SERVER = "unix:/run/user/1000/pulse/native";
      };
      apps = [
        {
          name = "Desktop";
          prep-cmd = [ refreshPrep ];
          image-path = "desktop.png";
        }
        {
          name = "Steam Big Picture";
          prep-cmd = [
            refreshPrep
            {
              do = "sudo -u misael ${steamStart}";
              undo = "sudo -u misael ${steamStop}";
            }
          ];
          detached = [
            "sudo -u misael env XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-1 DISPLAY=:1 PULSE_SERVER=unix:/run/user/1000/pulse/native DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus setsid steam -gamepadui -fullscreen"
          ];
          image-path = "steam.png";
        }
        {
          name = "BeamNG.Earth";
          prep-cmd = [
            {
              do = "sudo -u misael ${setMode "2560x1440@120"}";
              undo = "sudo -u misael ${setMode "3840x2160@144"}";
            }
            { do = "sudo -u misael ${steamEnsure}"; }
          ];
          detached = [ "sudo -u misael ${beamngEarth}" ];
        }
      ];
    };
  };

  security.polkit.enable = true;

  security.sudo.extraRules = [
    {
      users = [ "misael" ];
      runAs = "misael";
      commands = [
        {
          command = "ALL";
          options = [
            "NOPASSWD"
            "SETENV"
          ];
        }
      ];
    }
    {
      users = [ "misael" ];
      commands = [
        {
          command = "/run/current-system/sw/bin/systemctl reboot";
          options = [ "NOPASSWD" ];
        }
        {
          command = "/run/current-system/sw/bin/systemctl poweroff";
          options = [ "NOPASSWD" ];
        }
      ];
    }
  ];

  services.xserver.xkb = {
    layout = "us";
    variant = "";
  };

  services.printing.enable = true;

  services.pulseaudio.enable = false;
  security.rtkit.enable = true;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
  };

  users.users.misael = {
    isNormalUser = true;
    description = "misael";
    extraGroups = [
      "networkmanager"
      "wheel"
      "video"
      "render"
      "uinput"
      "input"
    ];
    packages = with pkgs; [
      (neovim.override {
        withPython3 = true;
        python3 = python311;
      })
      jujutsu
      zellij
      claude-code
    ];
    shell = pkgs.fish;
  };

  home-manager.users.misael = import ../../../home-manager/desktop.nix;

  hardware.uinput.enable = true;

  services.hardware.openrgb = {
    enable = true;
    motherboard = "intel";
  };

  systemd.services.lights-off = {
    description = "Turn off RGB lighting";
    wantedBy = [ "multi-user.target" ];
    after = [ "openrgb.service" ];
    requires = [ "openrgb.service" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStartPre = "${pkgs.coreutils}/bin/sleep 10";
      ExecStart = "${config.services.hardware.openrgb.package}/bin/openrgb --client 127.0.0.1:${toString config.services.hardware.openrgb.server.port} --color 000000";
    };
  };

  boot.kernel.sysctl."vm.max_map_count" = 2147483642;

  programs.firefox.enable = true;
  programs.steam.enable = true;
  programs.appimage = {
    enable = true;
    binfmt = true;
  };

  # Compressed swap in RAM: a long BeamNG.Earth drive filled the 31 GB and the OOM killer took the game (2026-11-08)
  zramSwap = {
    enable = true;
    memoryPercent = 50;
  };

  services.logind.settings.Login = {
    IdleAction = "ignore";
    HandleSuspendKey = "ignore";
  };

  systemd.targets.sleep.enable = false;
  systemd.targets.suspend.enable = false;
  systemd.targets.hibernate.enable = false;
  systemd.targets.hybrid-sleep.enable = false;

  environment.systemPackages = with pkgs; [
    xrandr
    xhost
    beamngEarthDev
  ];

  services.openssh = {
    enable = true;
    settings.PasswordAuthentication = false;
    settings.KbdInteractiveAuthentication = false;
  };

  networking.firewall = {
    enable = true;

    interfaces.eno1 = {
      allowedTCPPorts = [
        22 # ssh
        7297 # rex (anonymous, so anyone on the LAN gets a shell)
        9119 # hermes backend (proxied by caddy on missileserv)
        47984 # sunshine https
        47989 # sunshine http
        47990 # sunshine web ui
        48010 # sunshine rtsp
        5199 # bonsai
      ];
      allowedUDPPorts = [
        5353 # avahi mdns
        47998 # sunshine video
        47999 # sunshine control
        48000 # sunshine audio
        48002 # sunshine mic
        48010 # sunshine rtsp
      ];
    };
  };

  system.stateVersion = "25.11";
}

{ config, pkgs, ... }:
let
  habit = pkgs.writeShellApplication {
    name = "habit";
    runtimeInputs = with pkgs; [
      coreutils
      curl
      gawk
      gnugrep
      jq
    ];
    text = builtins.readFile ./habit.sh;
  };

  reminder = kind: {
    description = "habit ${kind} reminder";
    after = [ "ntfy-sh.service" ];
    wants = [ "ntfy-sh.service" ];
    environment.HABIT_SECRET = config.age.secrets.ntfy.path;
    serviceConfig = {
      Type = "oneshot";
      User = "missileserv";
      ExecStart = "${habit}/bin/habit notify ${kind}";
    };
  };

  timer = onCalendar: persistent: {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnCalendar = onCalendar;
      Persistent = persistent;
    };
  };
in
{
  # Daily reminders from a schedule in /var/lib/habit/tasks.tsv (not in this repo).
  environment.systemPackages = [ habit ];

  systemd.tmpfiles.rules = [ "d /var/lib/habit 0750 missileserv users -" ];

  systemd.services = {
    habit-morning = reminder "morning";
    habit-evening = reminder "evening";
    habit-weekly = reminder "weekly";
  };

  systemd.timers = {
    habit-morning = timer "*-*-* 07:30" true;
    # not persistent: a catch-up run after midnight would judge the wrong day
    habit-evening = timer "*-*-* 20:00" false;
    habit-weekly = timer "Sun 18:00" false;
  };
}

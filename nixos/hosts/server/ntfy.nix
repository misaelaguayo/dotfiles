{ config, ... }:
{
  # Self-hosted ntfy, reachable from the LAN and the router's WireGuard only.
  # For iOS, upstream-base-url sends a poll request through ntfy.sh with only
  # the message id, not its text, so Apple push can wake the app; the app then
  # fetches the message from this server.
  #
  # Users, permissions and tokens are declared in the secret, which looks like:
  #   NTFY_AUTH_USERS='misael:<bcrypt>:admin,habit:<bcrypt>:user'
  #   NTFY_AUTH_ACCESS='habit:habit*:rw'
  #   NTFY_AUTH_TOKENS='habit:tk_<29 chars a-z0-9>:habit'
  #   NTFY_TOKEN='tk_<same token>'   # read by the habit script
  # Hash a password with `ntfy user hash`.
  age.secrets.ntfy = {
    file = ../../../secrets/ntfy.age;
    owner = "missileserv";
  };

  services.ntfy-sh = {
    enable = true;
    environmentFile = config.age.secrets.ntfy.path;
    settings = {
      base-url = "https://ntfy.missileserv.lan";
      behind-proxy = true;
      upstream-base-url = "https://ntfy.sh";
      auth-default-access = "deny-all";
      # long enough for `habit sync` to catch phone taps across reboots
      cache-duration = "168h";
    };
  };

  services.caddy.virtualHosts."ntfy.missileserv.lan".extraConfig = ''
    tls internal
    reverse_proxy [::1]:2586
  '';
}

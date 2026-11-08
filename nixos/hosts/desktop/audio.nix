# Virtual audio devices for SonoBus (the tower sits in the server room, so the
# office mic/phone talks to it over the network instead of the USB extender).
#
#   Desktop Audio  (source)  - whatever plays on the default output; SonoBus
#                              records this and sends it to peers (e.g. phone)
#   SonoBus Mic    (source)  - what SonoBus receives from peers; pick this as
#                              the microphone in Discord/OBS/etc.
#
# SonoBus uses ALSA "default" for both directions, so WirePlumber rules route
# its streams to the right virtual devices instead of the system defaults.
{ ... }:
{
  services.pipewire.extraConfig.pipewire."90-sonobus-virtual-devices" = {
    "context.modules" = [
      {
        # Default output monitor -> "Desktop Audio" source
        name = "libpipewire-module-loopback";
        args = {
          "node.description" = "Desktop Audio";
          "audio.position" = [ "FL" "FR" ];
          "capture.props" = {
            "node.name" = "desktop_audio_capture";
            "stream.capture.sink" = true;
            "node.passive" = true;
          };
          "playback.props" = {
            "node.name" = "desktop_audio";
            "media.class" = "Audio/Source";
            "priority.session" = 100;
          };
        };
      }
      {
        # "SonoBus Mic Sink" (SonoBus plays here) -> "SonoBus Mic" source
        name = "libpipewire-module-loopback";
        args = {
          "node.description" = "SonoBus Mic";
          "audio.position" = [ "FL" "FR" ];
          "capture.props" = {
            "node.name" = "sonobus_mic_sink";
            "node.description" = "SonoBus Mic Sink";
            "media.class" = "Audio/Sink";
            # Never let this become the default speakers
            "priority.session" = 0;
          };
          "playback.props" = {
            "node.name" = "sonobus_mic";
            "media.class" = "Audio/Source";
            # Default microphone for other apps
            "priority.session" = 2000;
          };
        };
      }
    ];
  };

  services.pipewire.wireplumber.extraConfig."90-sonobus-routing" = {
    "stream.rules" = [
      {
        matches = [
          {
            "application.process.binary" = "~.*sonobus.*";
            "media.class" = "Stream/Input/Audio";
          }
        ];
        actions.update-props = {
          "target.object" = "desktop_audio";
        };
      }
      {
        matches = [
          {
            "application.process.binary" = "~.*sonobus.*";
            "media.class" = "Stream/Output/Audio";
          }
        ];
        actions.update-props = {
          "target.object" = "sonobus_mic_sink";
        };
      }
    ];
  };
}

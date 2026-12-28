#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  ""|--system) ;;
  *) echo "Usage: $0 [--system]" >&2; exit 2 ;;
esac

playback=addaroom_playback
speaker=$(pactl get-default-sink)
if pactl list short sinks | awk -v name="$playback" '$2 == name { found = 1 } END { exit !found }'; then
  echo "AddaRoom Playback already exists. Stop the earlier session first." >&2
  exit 1
fi

sink_module=
loop_module=
cleanup() {
  if [[ $(pactl get-default-sink 2>/dev/null) == "$playback" ]]; then
    pactl set-default-sink "$speaker" || true
  fi
  if [[ -n $loop_module ]]; then pactl unload-module "$loop_module" || true; fi
  if [[ -n $sink_module ]]; then pactl unload-module "$sink_module" || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

sink_module=$(pactl load-module module-null-sink "sink_name=$playback" \
  sink_properties=device.description=AddaRoom_Playback rate=48000 channels=2)
loop_module=$(pactl load-module module-loopback "source=$playback.monitor" "sink=$speaker" \
  latency_msec=35 source_dont_move=true sink_dont_move=true)

if [[ ${1:-} == --system ]]; then
  pactl set-default-sink "$playback"
  echo "AddaRoom Playback is now the system's default output. Restart or reroute apps still using another output."
else
  echo "Route VLC or other apps to AddaRoom Playback. For a fresh VLC instance:"
  echo "  PULSE_SINK=$playback vlc --no-one-instance"
fi

echo "In AddaRoom Devices, select Monitor of AddaRoom_Playback as Screen audio input."
echo "Choose your real microphone and set Speaker to your physical output: $speaker"
echo "Press Enter here after sharing to remove the temporary audio route."
read -r

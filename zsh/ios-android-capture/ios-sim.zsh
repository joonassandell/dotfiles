# Record or screenshot an iOS Simulator and save it on this Mac, like ios-rec and ios-shot do
# for a real iPhone:
#   ios-rec-sim [--raw] [name]    video (.mp4, compressed; --raw keeps the original .mov). Ctrl+C stops.
#   ios-shot-sim [name]   screenshot (.png).
# The folder is set in capture.zsh. Needs Xcode.
# Without a name the file is <model>-simulator_<date>_<time>, for example iphone-17-simulator_2026-11-26_16-02-11.png.
#
# Which simulator: IOS_SIM (its name or UDID, see `xcrun simctl list devices booted`).
# If it is not set, the one booted simulator is used. With several booted, it asks which one.

# Prints "<udid>\t<name>" of the simulator to use.
_ios-sim() {
  local -a sims
  sims=("${(@f)$(xcrun simctl list devices booted --json 2>/dev/null | /usr/bin/python3 -c '
import sys, json
want = sys.argv[1]
for runtime in json.load(sys.stdin)["devices"].values():
    for d in runtime:
        if d.get("state") == "Booted" and (not want or want in (d["name"], d["udid"])):
            print(d["udid"] + "\t" + d["name"])
' "$IOS_SIM")}")
  if [[ -z "${sims[1]}" ]]; then
    echo "No booted simulator${IOS_SIM:+ named $IOS_SIM}. Start one in Xcode or the Simulator app." >&2
    return 1
  elif (( ${#sims} == 1 )); then
    print -r -- "${sims[1]}"
  elif [[ ! -t 0 ]]; then
    echo "Several simulators booted. Set IOS_SIM to one of: ${(j:, :)${sims[@]#*$'\t'}}" >&2
    return 1
  else
    # The menu goes to stderr, so it shows even when the answer is captured with $(…).
    echo "Several simulators booted:" >&2
    local PS3="Which one? " name
    select name in "${sims[@]#*$'\t'}"; do
      [[ -n "$name" ]] && { print -r -- "${sims[$REPLY]}"; return; }
    done
    echo "No simulator picked." >&2
    return 1
  fi
}

ios-shot-sim() {
  local dir sim
  dir=$(_ios-android-capture-dir) || return 1
  sim=$(_ios-sim) || return 1

  local udid="${sim%%$'\t'*}" name="${sim#*$'\t'}"
  local file="$dir/${1:-$(_ios-android-capture-slug "$name")-simulator_$(date +%Y-%m-%d_%H-%M-%S)}.png"
  if xcrun simctl io "$udid" screenshot "$file" >/dev/null 2>&1; then
    echo "Saved $file"
  else
    rm -f "$file"
    echo "Screenshot failed. Is $name still booted?" >&2
    return 1
  fi
}

ios-rec-sim() {
  local dir sim raw
  [[ "$1" == --raw ]] && { raw=1; shift; }
  dir=$(_ios-android-capture-dir) || return 1
  sim=$(_ios-sim) || return 1

  local udid="${sim%%$'\t'*}" name="${sim#*$'\t'}"
  local file="$dir/${1:-$(_ios-android-capture-slug "$name")-simulator_$(date +%Y-%m-%d_%H-%M-%S)}.mov"
  echo "Recording $name. Press Ctrl+C to stop."
  # simctl finishes the file when it gets SIGINT; the shell must not stop waiting first.
  xcrun simctl io "$udid" recordVideo --codec=h264 --force "$file" >/dev/null 2>&1 &
  local pid=$!
  trap "kill -INT $pid 2>/dev/null" INT
  wait $pid; wait $pid 2>/dev/null
  trap - INT
  if [[ -s "$file" ]]; then
    [[ -z "$raw" ]] && file=$(_ios-android-capture-compress "$file" "${file:r}.mp4")
    echo "Saved $file"
  else
    rm -f "$file"
    echo "Recording failed. Is $name still booted?" >&2
    return 1
  fi
}

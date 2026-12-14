# habit: daily task reminders pushed through the local ntfy server.
#
# The schedule is data, kept out of this repo in $HABIT_DIR/tasks.tsv:
#   start<TAB>YYYY-MM-DD           week 1 starts on this date
#   <week|*><TAB><1-7><TAB><task>  day of week, Mon=1; "*" matches any week
#
# Phone taps on a notification's Done button POST to the <topic>-done topic;
# `habit sync` (run by every reminder) copies them into $HABIT_DIR/log.md.

HABIT_DIR=${HABIT_DIR:-/var/lib/habit}
HABIT_SECRET=${HABIT_SECRET:-/run/agenix/ntfy}
NTFY_LOCAL=${NTFY_LOCAL:-http://[::1]:2586}
NTFY_PUBLIC=${NTFY_PUBLIC:-https://ntfy.missileserv.lan}
TOPIC=${HABIT_TOPIC:-habit}
TASKS=$HABIT_DIR/tasks.tsv
LOG=$HABIT_DIR/log.md
SEEN=$HABIT_DIR/synced-ids

die() {
  echo "habit: $*" >&2
  exit 1
}

token() {
  if [[ -n ${NTFY_TOKEN:-} ]]; then
    echo "$NTFY_TOKEN"
    return
  fi
  [[ -r $HABIT_SECRET ]] || die "can't read $HABIT_SECRET (set NTFY_TOKEN)"
  # take just the tk_ token so stray quotes or characters around it don't matter
  local tok
  tok=$(grep -m1 '^NTFY_TOKEN=' "$HABIT_SECRET" | grep -oE 'tk_[a-z0-9]{29}' || true)
  [[ -n $tok ]] || die "no tk_ token on the NTFY_TOKEN line of $HABIT_SECRET"
  echo "$tok"
}

# Week number (1-based) of a date, counted from the start line in tasks.tsv.
week_of() {
  local start s d
  [[ -r $TASKS ]] || die "no schedule at $TASKS"
  start=$(awk -F'\t' '$1 == "start" { print $2; exit }' "$TASKS")
  [[ -n $start ]] || die "$TASKS has no start line"
  s=$(date -d "$start 12:00" +%s)
  d=$(date -d "$(date -d "$1" +%F) 12:00" +%s)
  # +43200 rounds away the hour a DST change adds or removes
  echo $(((d - s + 43200) / 86400 / 7 + 1))
}

task_for() { # week dow
  awk -F'\t' -v w="$1" -v d="$2" '
    $1 == w && $2 == d { print $3; found = 1; exit }
    $1 == "*" && $2 == d && fallback == "" { fallback = $3 }
    END { if (!found && fallback != "") print fallback }' "$TASKS"
}

task_on() { # date
  task_for "$(week_of "$1")" "$(date -d "$1" +%u)"
}

append() { # date note
  printf -- '- %s %s · W%s · %s\n' "$1" "$(date -d "$1" +%a)" "$(week_of "$1")" "$2" >>"$LOG"
}

logged_on() { # date
  [[ -f $LOG ]] && grep -q "^- $1 " "$LOG"
}

streak() {
  local d n=0
  d=$(date +%F)
  logged_on "$d" || d=$(date -d "$d -1 day" +%F)
  while logged_on "$d"; do
    n=$((n + 1))
    d=$(date -d "$d -1 day" +%F)
  done
  echo "$n"
}

days_logged_last_week() {
  [[ -f $LOG ]] || {
    echo 0
    return
  }
  awk -v since="$(date -d '6 days ago' +%F)" '$1 == "-" && $2 >= since { seen[$2] = 1 }
    END { print length(seen) }' "$LOG"
}

publish() { # title message priority tags [done-body]
  local tok json
  tok=$(token)
  json=$(jq -n \
    --arg topic "$TOPIC" --arg title "$1" --arg msg "$2" --argjson prio "$3" \
    --arg tags "$4" --arg donebody "${5:-}" \
    --arg url "$NTFY_PUBLIC/$TOPIC-done" --arg auth "Bearer $tok" '
    { topic: $topic, title: $title, message: $msg, priority: $prio,
      tags: ($tags | split(",")) }
    + if $donebody == "" then {} else
        { actions: [ { action: "http", label: "Done", url: $url, method: "POST",
                       headers: { Authorization: $auth }, body: $donebody, clear: true } ] }
      end')
  curl -fsS -o /dev/null -H "Authorization: Bearer $tok" -d "$json" "$NTFY_LOCAL/"
}

cmd_sync() {
  local tok n=0 id time msg
  tok=$(token)
  touch "$SEEN"
  while IFS=$'\t' read -r id time msg; do
    grep -qxF "$id" "$SEEN" && continue
    append "$(date -d "@$time" +%F)" "${msg:-done} (phone)"
    echo "$id" >>"$SEEN"
    n=$((n + 1))
  done < <(curl -fsS -H "Authorization: Bearer $tok" \
    "$NTFY_LOCAL/$TOPIC-done/json?poll=1&since=all" |
    jq -r 'select(.event == "message") | [.id, (.time | tostring), .message] | @tsv')
  ((n == 0)) || echo "synced $n phone entries"
}

cmd_today() {
  local day=${1:-today} t
  t=$(task_on "$day")
  printf 'Week %s · %s\n%s\n' "$(week_of "$day")" "$(date -d "$day" +%a)" "${t:-Nothing scheduled.}"
  logged_on "$(date -d "$day" +%F)" && echo "(logged)"
  return 0
}

cmd_done() {
  local note="$*"
  [[ -n $note ]] || note=$(task_on today)
  [[ -n $note ]] || note="done"
  append "$(date +%F)" "$note"
  echo "logged · streak $(streak)"
}

cmd_notify() {
  local today t w
  today=$(date +%F)
  w=$(week_of "$today")
  t=$(task_on "$today")
  cmd_sync >/dev/null || true
  case ${1:-} in
  morning)
    [[ -n $t ]] || exit 0
    publish "W$w · $(date +%a)" "$t"$'\n'"Streak: $(streak) days" 3 "calendar" "$t"
    ;;
  evening)
    logged_on "$today" && exit 0
    [[ -n $t ]] || exit 0
    publish "Nothing logged today" \
      "$t"$'\n\n'"Short on time? Do the 10-minute version: 1 easy problem or 1 message to a contact."$'\n'"Streak at stake: $(streak)" \
      4 "warning" "$t"
    ;;
  weekly)
    publish "Week $w review" \
      "Logged $(days_logged_last_week)/7 days · streak $(streak)"$'\n'"Next: $(task_for $((w + 1)) 1)" \
      3 "bar_chart"
    ;;
  *) die "notify: expected morning, evening or weekly" ;;
  esac
}

usage() {
  cat <<EOF
usage: habit <command>
  today [date]    show the task for today (or a date)
  done [note]     log today (defaults to today's task)
  sync            pull Done taps from the phone into the log
  log [n]         show the last n log entries (default 14)
  streak          current streak in days
  notify KIND     push a reminder: morning | evening | weekly
EOF
}

mkdir -p "$HABIT_DIR"
cmd=${1:-today}
shift || true
case $cmd in
today) cmd_today "$@" ;;
done) cmd_done "$@" ;;
sync) cmd_sync ;;
log) [[ -f $LOG ]] && tail -n "${1:-14}" "$LOG" ;;
streak) streak ;;
notify) cmd_notify "$@" ;;
-h | --help | help) usage ;;
*)
  usage >&2
  exit 1
  ;;
esac

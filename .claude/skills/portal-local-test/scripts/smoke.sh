#!/bin/bash
# Regression smoke test for the portal against the LOCAL stack (stack.ps1 -Up). Never the live site.
# Covers what broke or mattered before: auth/CSRF, member isolation, admin assist, timezone
# conversion, preset events + per-bot timing, page rendering. Prints only failures + a total.
B=${B:-http://127.0.0.1:8088}
T="$TEMP/portal-stack"; J="$T/jars"; mkdir -p "$J"
DBX() { "$T/mariadb/bin/mariadb.exe" -h127.0.0.1 -P3399 -uroot -plocaltest rokbot -N -e "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1: expected [$3] got [$2]"; fi; }
login() { rm -f "$1"; local c; c=$(curl -s -c "$1" "$B/login" | grep -o 'name="csrf" content="[^"]*"' | sed 's/.*content="//;s/"//');
          curl -s -b "$1" -c "$1" -o /dev/null -w "%{redirect_url}" --data-urlencode "_csrf=$c" --data-urlencode "username=$2" --data-urlencode "password=$3" "$B/login"; }
tok() { curl -s -b "$1" -c "$1" "$B/account" | grep -o 'name="csrf" content="[^"]*"' | sed 's/.*content="//;s/"//'; }
post() { local jar=$1 url=$2; shift 2; curl -s -b "$jar" -c "$jar" -o /dev/null -w "%{http_code}" --data-urlencode "_csrf=$(tok $jar)" "$@" "$B$url"; }
get() { curl -s -b "$1" -o /dev/null -w "%{http_code}" "$B$2"; }
A=$J/a; M=$J/m; Z=$J/z
U=$RANDOM   # unique names, so the test can be re-run on the same database

check "admin login" "$(login $A admin localadmin1)" "$B/"
check "bad password" "$(login $J/x admin nope)" "$B/login"
check "csrf required" "$(curl -s -b $A -o /dev/null -w '%{http_code}' -d action=start $B/bots/1/run)" "419"
post $A /admin/members/save -d id=0 -d username=m$U -d display_name=M -d role=member -d password=memberpw1 >/dev/null
post $A /admin/members/save -d id=0 -d username=z$U -d display_name=Z -d role=member -d password=memberpw2 >/dev/null
check "member login" "$(login $M m$U memberpw1)" "$B/"
login $Z z$U memberpw2 >/dev/null
post $M /bots/save -d id=0 -d name=MB$U -d service=autorok -d login=x -d password=y >/dev/null
MB=$(DBX "select id from bots where name='MB$U'")
check "password encrypted" "$(DBX "select password_enc='y' from bots where id=$MB")" "0"
check "other member can't view" "$(get $Z /bots/$MB)" "403"
check "other member can't run" "$(post $Z /bots/$MB/run -d action=start)" "403"
check "member can't open admin" "$(get $M /admin/members)" "403"
check "admin can assist" "$(get $A /bots/$MB)" "200"

post $M /schedules/save -d id=0 -d name=S$U >/dev/null; S=$(DBX "select id from schedules where name='S$U'")
post $M /schedules/$S/entries -d action=stop -d kind=weekly -d time=00:30 -d 'days[]=1' -d 'days[]=3' -d tz=Europe/Amsterdam >/dev/null
check "local 00:30 Mon+Wed (CET) -> UTC 23:30 Sun+Tue" "$(DBX "select concat(time_utc,'/',days) from schedule_entries where schedule_id=$S")" "23:30:00/66"
check "other member can't see the schedule" "$(get $Z /schedules/$S)" "403"

P=$(DBX "select id from schedules where is_preset=1 order by id limit 1")
if [ -n "$P" ]; then
  post $M /bots/$MB/attach -d schedule_id=$P >/dev/null
  check "timing block under a followed preset" "$(curl -s -b $M $B/bots/$MB | grep -c 'class="timingform"')" "1"
  t0=$(DBX "select attached_at from bot_schedules where bot_id=$MB and schedule_id=$P")
  sleep 1
  check "save own timing" "$(post $M /bots/$MB/timing -d schedule_id=$P -d stop_before=60 -d start_after=150)" "303"
  check "timing stored + guard moved" "$(DBX "select concat(stop_before,'/',start_after,'/',attached_at>'$t0') from bot_schedules where bot_id=$MB and schedule_id=$P")" "60/150/1"
  check "other member can't set it" "$(post $Z /bots/$MB/timing -d schedule_id=$P -d stop_before=1 -d start_after=1)" "403"
  check "member can't edit the preset" "$(post $M /schedules/$P/entries -d action=stop -d kind=weekly -d time=01:00 -d tz=UTC)" "403"
else
  echo "(no preset in this DB - preset checks skipped)"
fi

check "pages render" "$(for p in / /schedules /admin/bots /admin/members /activity /account /bots/$MB; do get $A $p; done | tr -d '\n')" "200200200200200200200"
check "status api scoped to own bots" "$(curl -s -b $Z "$B/api/status?bots=$MB" | grep -c "\"$MB\"")" "0"
echo "smoke: $pass passed, $fail failed"
[ $fail -eq 0 ]

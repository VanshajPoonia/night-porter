#!/bin/bash
# Pull the plug test: kill a dry night in the middle of job_2, run it again, check it resumed.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/.." && pwd)

night=${1:-$(date +%F)-dry}
np_cmd=${NP_CMD:-$here/np.sh}
np_runs=${NP_RUNS:-$root/runs}
np_state=${NP_STATE:-$HOME/nightshift-work/state}
np_clone=${NP_CLONE:-$HOME/nightshift-work/spool}
plug_wait=${PLUG_WAIT:-900}
tilde='~'

# Prints a line with the home folder shown as ~.
tidy() {
  local text=$1
  printf '%s\n' "${text//"$HOME"/$tilde}"
}

if [[ "$night" != *-dry ]]; then
  echo "refusing: night id '$night' does not end in -dry"
  exit 2
fi
if [[ -e "$np_state/$night" ]]; then
  echo "refusing: night $night already has state, a fresh night is required"
  exit 2
fi
if [[ -e "$(dirname "$np_state")/shift.lock" ]]; then
  echo "refusing: shift.lock exists, a real night may be running"
  exit 4
fi

log="$np_runs/$night/run.log"

set -m
"$np_cmd" round --night "$night" --round 1 >/dev/null 2>&1 &
pid=$!
set +m
echo "plug test: night $night, shift pid $pid"

started=$SECONDS
while true; do
  if grep -q '\[round 1\] job_2 .* started' "$log" 2>/dev/null; then
    break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    if grep -q '\[round 1\] job_2 .* started' "$log" 2>/dev/null; then
      break
    fi
    echo "round ended before job_2 started, nothing to pull"
    exit 3
  fi
  if (( SECONDS - started >= plug_wait )); then
    kill -9 -- "-$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
    echo "gave up waiting for job_2 after ${plug_wait}s, group killed"
    exit 5
  fi
  sleep 2
done

kill -9 -- "-$pid" 2>/dev/null
wait "$pid" 2>/dev/null
sleep 2
echo "plug pulled during job_2"
survivors=$(pgrep -g "$pid" 2>/dev/null | wc -l | tr -d ' ')
echo "survivors in the group: $survivors"

"$np_cmd" round --night "$night" --round 1 >/dev/null 2>&1
second=$?

while IFS= read -r line; do
  tidy "$line"
done < <(grep -E 'stale lock|resuming round|already done|job_[0-9]+ .* (started|committed)' "$log" 2>/dev/null)
git -C "$np_clone" log --grep "Nightshift-Job" --oneline

resumes=$(grep -c 'resuming round 1 from checkpoint' "$log" 2>/dev/null)
dups=$(git -C "$np_clone" log --format=%B 2>/dev/null | sed -n 's/^Nightshift-Job:[[:space:]]*//p' | sort | uniq -d)

if [[ "$second" -ne 0 ]]; then
  echo "plug test FAILED: the second run exited $second"
  exit 1
fi
if [[ "$resumes" != 1 ]]; then
  echo "plug test FAILED: expected one resuming round 1 line, found $resumes"
  exit 1
fi
if ! grep -qE 'resuming round 1 from checkpoint: done \[[^]]*job_1[^]]*\], next \[job_2' "$log" 2>/dev/null; then
  echo "plug test FAILED: the resume line does not show job_1 done and job_2 next"
  exit 1
fi
if [[ $(grep -c 'job_1 .* committed' "$log" 2>/dev/null) != 1 ]]; then
  echo "plug test FAILED: job_1 was committed more than once"
  exit 1
fi
if [[ -n "$dups" ]]; then
  echo "plug test FAILED: a Nightshift-Job trailer appears twice"
  exit 1
fi
echo "plug test ok"
exit 0

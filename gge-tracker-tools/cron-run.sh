#!/usr/bin/env bash
# Usage: cron-run.sh <job-name> <max-age-seconds> <command> [args...]
set -u

if [ "$#" -lt 3 ] || ! [[ "$1" =~ ^[a-z0-9-]+$ ]] || ! [[ "$2" =~ ^[0-9]+$ ]]; then
  echo "usage: $0 <job-name [a-z0-9-]> <max-age-seconds> <command> [args...]" >&2
  exit 64
fi

job_name=$1
max_age_seconds=$2
shift 2
pushgateway_url=${PUSHGATEWAY_URL:-http://127.0.0.1:9091}

started_at=$(date +%s)
"$@"
exit_code=$?
finished_at=$(date +%s)

{
  echo "cron_job_last_run_timestamp_seconds $finished_at"
  echo "cron_job_duration_seconds $((finished_at - started_at))"
  echo "cron_job_exit_code $exit_code"
  echo "cron_job_max_age_seconds $max_age_seconds"
  if [ "$exit_code" -eq 0 ]; then
    echo "cron_job_last_success_timestamp_seconds $finished_at"
  fi
} | curl -s -m 5 --data-binary @- "$pushgateway_url/metrics/job/cron/name/$job_name" >/dev/null 2>&1 || true

exit "$exit_code"

#!/bin/sh
# Run the generator (it also copies the front-end assets from web/files into
# the output folder). With REFRESH_INTERVAL > 0 the generator re-runs on that
# interval to pick up new music; 0 (or empty) means generate once and exit.
set -e

: "${HTML_FOLDER:=/site}"
: "${REFRESH_INTERVAL:=0}"

while true; do
    echo "[entrypoint] generating gallery into $HTML_FOLDER ..."
    python generate.py
    echo "[entrypoint] done."

    if [ -z "$REFRESH_INTERVAL" ] || [ "$REFRESH_INTERVAL" = "0" ]; then
        break
    fi
    echo "[entrypoint] sleeping ${REFRESH_INTERVAL}s before next refresh ..."
    sleep "$REFRESH_INTERVAL"
done

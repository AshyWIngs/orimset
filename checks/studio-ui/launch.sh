#!/usr/bin/env bash
# Sourced by content.sh on an independent cluster with its own seed and edge.
start_workspace() {
    make sdk studio-sdk
    if [[ $mode == ui ]]; then
        make portal
        STUDIO_COVERAGE=1 make studio
    else
        make studio
    fi
    trap 'interrupted=1' INT TERM
    env -i PATH="$PATH" NODE_ENV=production NITRO_UNIX_SOCKET="$STUDIO_SOCKET.ui" \
        node web/studio/.output/server/index.mjs &
    ui_pid=$!
    resume_interrupts
    for _ in {1..100}; do
        kill -0 "$ui_pid"
        if edge_request -f "$STUDIO_URL/" -o "$scratch/index" 2>/dev/null; then
            grep -q '/_studio/' "$scratch/index"
            return
        fi
        sleep 0.1
    done
    echo 'Studio did not become ready' >&2
    return 1
}

check_workspace() {
    mkdir "$scratch/browser"
    local shell_path
    shell_path=$(node --input-type=module -e "
        import { chromiumShell } from './checks/portal/recovery.test.mjs'
        console.log(chromiumShell())
    ")
    # Reuse the portal supervisor cleanup for this mutually exclusive run.
    trap 'interrupted=1' INT TERM
    env -i PATH="$PATH" HOME="$scratch/browser" TMPDIR="$scratch/browser" \
        API_URL="$API_URL" STUDIO_URL="$STUDIO_URL" PUBLIC_URL="$PUBLIC_URL" \
        STUDIO_FIXTURES="$scratch" PSQL="$pg_bin/psql" CHROMIUM="$shell_path" \
        python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
        node checks/studio-ui/editorial.test.mjs &
    portal_pid=$!
    resume_interrupts
    wait "$portal_pid"
    wait_for_portal_exit 5
    portal_pid=
}

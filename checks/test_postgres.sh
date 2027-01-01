#!/usr/bin/env bash
# Simulate invalid installations without starting another PostgreSQL version.
set -euo pipefail

root=$(mktemp -d "${TMPDIR:-/tmp}/orimset-tools.XXXXXXXX")
trap 'rm -rf -- "$root"' EXIT
export ORIMSET_PG_BIN="$root/bin"
mkdir "$ORIMSET_PG_BIN"
cat > "$root/tool" <<'TOOL'
#!/usr/bin/env bash
set -eu
tool=${0##*/}
if [[ $1 == --version ]]; then
    release=19.0
    if [[ $tool == "$mixed" ]]; then release=19.1; fi
    echo "$tool (PostgreSQL) ${old:-$release}"
    exit
fi
case $tool in
    initdb)
        echo "$PGHOST" > "$ORIMSET_PG_BIN/cluster"
        mkdir "$PGDATA" ;;
    pg_ctl)
        if [[ $* == *start ]]; then
            touch "$PGDATA/postmaster.pid"
        else
            touch "$ORIMSET_PG_BIN/stopped"
        fi ;;
    psql)
        case $* in
            *server_version_num) echo "$number" ;;
            *server_version) echo '19.0' ;;
            *) touch "$ORIMSET_PG_BIN/unexpected"; exit 1 ;;
        esac ;;
    *) exit 1 ;;
esac
TOOL
chmod +x "$root/tool"
for name in initdb pg_ctl pg_dump psql; do
    cp "$root/tool" "$ORIMSET_PG_BIN/$name"
done

reject() {
    if bash checks/content.sh "$1" > "$root/log" 2>&1 ||
        ! grep -Fq "$2" "$root/log"; then
        echo "Expected $1 to reject PostgreSQL with '$2'" >&2
        cat "$root/log" >&2
        exit 1
    fi
}

export mixed='' old='' number=''
reject preview 'PostgreSQL 19 executable'
cp "$root/tool" "$ORIMSET_PG_BIN/postgres"
for mode in preview studio verify; do
    old=18.7 reject "$mode" 'found 18.7'
    mixed=pg_dump reject "$mode" 'found 19.1'
    [[ ! -e $ORIMSET_PG_BIN/cluster ]]
    for number in 189999 200000 invalid; do
        reject "$mode" "Expected PostgreSQL 19.0 (19.x), found 19.0 ($number)"
        [[ ! -e $ORIMSET_PG_BIN/unexpected && -f $ORIMSET_PG_BIN/stopped ]]
        [[ ! -e $(cat "$ORIMSET_PG_BIN/cluster") ]]
        rm "$ORIMSET_PG_BIN/cluster" "$ORIMSET_PG_BIN/stopped"
    done
done

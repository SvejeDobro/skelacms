#!/usr/bin/env bash
#
# Sets up a development machine for this repository.
#
# For Ubuntu 24.04, on WSL2 or on its own. Safe to run again: every step
# checks what is already there and changes nothing that is already right.
#
#   ./scripts/setup-dev.sh
#   ./scripts/setup-dev.sh --with-tls
#
# --with-tls also gives the local PostgreSQL a certificate signed by an
# authority made on this machine, so that the TLS tests run here as they do
# in CI (plan repository, ADR 0104). Without it those tests are skipped.
#
# sudo is used only for system packages and PostgreSQL. Node and pnpm are
# installed for the current user.

set -euo pipefail

# The development database. CI uses the same names (.github/workflows/ci.yml),
# so integration tests run the same way in both places. These are not secrets:
# the database holds test data and listens on this machine only.
readonly DB_ROLE='skelacms'
readonly DB_PASSWORD='skelacms'
readonly DB_NAME='skelacms_test'
readonly PG_MAJOR='18'
readonly PGDG_KEY_FINGERPRINT='B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8'
readonly PGDG_KEY_FILE='/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc'
readonly PGDG_LIST_FILE='/etc/apt/sources.list.d/pgdg.list'
readonly ENV_FILE='.env.local'

# --with-tls. The authority and the certificate are kept outside the
# repository. The server's copy and one configuration file of our own go next
# to the cluster's configuration, which is not edited.
readonly TLS_DIR="$HOME/.local/share/skelacms/tls"
readonly TLS_SERVER_DIR="/etc/postgresql/$PG_MAJOR/main/skelacms-dev-tls"
readonly TLS_CONF_FILE="/etc/postgresql/$PG_MAJOR/main/conf.d/skelacms-dev-tls.conf"
readonly TLS_DAYS='825'
readonly TLS_RENEW_BEFORE_SECONDS="$((30 * 24 * 60 * 60))"

# fnm is pinned to one release, and its binary is compared with a checksum
# recorded here. fnm publishes no checksums of its own: these were computed
# from the release files when the version was pinned. Upgrading fnm means
# changing the version and both checksums in one reviewed change.
readonly FNM_VERSION='1.39.0'
readonly FNM_SHA256_X86_64='7807664f39d39fc518da1c35ba0181e4b3267603c4b1dedeb4b5fc6ae440a224'
readonly FNM_SHA256_AARCH64='4eaff58b2c5bf30d0934027572dd0b5bbb60d2a1af309230b53662d4b1d45599'

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly REPO_ROOT
readonly FNM_INSTALL_DIR="$HOME/.local/share/fnm"

step() { printf '\n==> %s\n' "$1"; }
info() { printf '    %s\n' "$1"; }
fail() {
  printf '\nSetup stopped: %s\n' "$1" >&2
  exit 1
}

# --- Checks that must pass before anything is changed -----------------------

check_environment() {
  step 'Checking this machine'

  if [[ "$(id -u)" -eq 0 ]]; then
    fail 'Run this script as your own user, not as root. It asks for sudo where it needs it.'
  fi

  local id='' version=''
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    id="$(. /etc/os-release && printf '%s' "${ID:-}")"
    # shellcheck disable=SC1091
    version="$(. /etc/os-release && printf '%s' "${VERSION_ID:-}")"
  fi
  if [[ "$id" != 'ubuntu' || "$version" != '24.04' ]]; then
    fail "This script supports Ubuntu 24.04 only. This machine reports \"${id:-unknown} ${version:-unknown}\"."
  fi
  info 'Ubuntu 24.04'

  if grep -qi 'microsoft' /proc/version 2>/dev/null; then
    if [[ "$REPO_ROOT" == /mnt/* ]]; then
      fail "The repository is at $REPO_ROOT, on the Windows drive. File access there is several times slower. Clone it inside WSL, for example into ~/code, and run the script from there."
    fi
    info 'WSL, with the repository on the Linux file system'
  fi

  if ! command -v sudo >/dev/null; then
    fail 'sudo is not installed. It is needed for system packages and PostgreSQL.'
  fi
}

# --- System packages ---------------------------------------------------------

is_installed() {
  dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

apt_install_missing() {
  local missing=()
  local package
  for package in "$@"; do
    if ! is_installed "$package"; then
      missing+=("$package")
    fi
  done
  if [[ "${#missing[@]}" -eq 0 ]]; then
    return 0
  fi
  info "Installing: ${missing[*]}"
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}"
}

install_system_packages() {
  step 'System packages'
  apt_install_missing ca-certificates curl git gnupg unzip
  info 'Present'
}

# --- Node, through fnm -------------------------------------------------------

install_fnm() {
  local asset expected
  case "$(uname -m)" in
    x86_64)
      asset='fnm-linux.zip'
      expected="$FNM_SHA256_X86_64"
      ;;
    aarch64)
      asset='fnm-arm64.zip'
      expected="$FNM_SHA256_AARCH64"
      ;;
    *) fail "No fnm binary is pinned for the architecture $(uname -m)." ;;
  esac

  info "Installing fnm $FNM_VERSION into $FNM_INSTALL_DIR"
  local download
  download="$(mktemp --suffix=.zip)"
  curl -fsSL -o "$download" "https://github.com/Schniz/fnm/releases/download/v$FNM_VERSION/$asset"

  local actual
  actual="$(sha256sum "$download" | cut -d' ' -f1)"
  if [[ "$actual" != "$expected" ]]; then
    rm -f "$download"
    fail "The downloaded fnm $FNM_VERSION has checksum $actual, not the expected $expected. Nothing was installed."
  fi

  mkdir -p "$FNM_INSTALL_DIR"
  unzip -q -o "$download" fnm -d "$FNM_INSTALL_DIR"
  chmod +x "$FNM_INSTALL_DIR/fnm"
  rm -f "$download"
}

install_node() {
  step 'Node'

  if [[ "$("$FNM_INSTALL_DIR/fnm" --version 2>/dev/null || true)" != "fnm $FNM_VERSION" ]]; then
    install_fnm
  fi
  export PATH="$FNM_INSTALL_DIR:$PATH"
  eval "$(fnm env --shell bash)"

  # New shells need fnm too. The line is added once.
  local bashrc="$HOME/.bashrc"
  local marker='# fnm (added by skelacms scripts/setup-dev.sh)'
  if ! grep -qF "$marker" "$bashrc" 2>/dev/null; then
    {
      printf '\n%s\n' "$marker"
      # shellcheck disable=SC2016
      printf 'export PATH="%s:$PATH"\n' "$FNM_INSTALL_DIR"
      # shellcheck disable=SC2016
      printf 'eval "$(fnm env --use-on-cd --shell bash)"\n'
    } >>"$bashrc"
    info "Added fnm to $bashrc"
  fi

  # Reads .nvmrc. Installs that version only when no installed one satisfies it.
  (cd "$REPO_ROOT" && fnm use --install-if-missing --silent-if-unchanged)

  (cd "$REPO_ROOT" && node scripts/check-node-version.ts | sed 's/^/    /')
}

# --- pnpm, through Corepack --------------------------------------------------

install_pnpm() {
  step 'pnpm'
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  # Corepack ships with Node 24 but is no longer bundled from Node 25 on.
  # When .nvmrc moves to a newer major, either install Corepack first
  # (npm install -g corepack) or change how pnpm is installed here.
  corepack enable pnpm

  local wanted actual
  wanted="$(cd "$REPO_ROOT" && node -p "require('./package.json').packageManager.replace(/^pnpm@/, '')")"
  actual="$(cd "$REPO_ROOT" && pnpm --version)"
  if [[ "$actual" != "$wanted" ]]; then
    fail "pnpm is $actual, but package.json pins $wanted. Corepack should have selected the pinned version."
  fi
  info "pnpm $actual, as pinned in package.json"
}

# --- PostgreSQL --------------------------------------------------------------

install_postgresql() {
  step "PostgreSQL $PG_MAJOR"

  # A machine that already uses the PostgreSQL apt repository keeps its own
  # configuration. A second entry for the same repository would make apt fail.
  if grep -rqs 'apt\.postgresql\.org' /etc/apt/sources.list /etc/apt/sources.list.d/; then
    info 'The PostgreSQL apt repository is already configured'
  else
    add_pgdg_repository
  fi

  apt_install_missing "postgresql-$PG_MAJOR"
  start_cluster_and_find_port
  warn_about_meta_package
}

# The "postgresql" package has no version in its name. It depends on whatever
# the newest major version is, so "apt upgrade" installs PostgreSQL 19, 20, ...
# next to this one and offers to upgrade the cluster. This script never
# installs it, but an earlier setup of the machine may have.
warn_about_meta_package() {
  META_PACKAGE_WARNING=''
  if is_installed postgresql; then
    META_PACKAGE_WARNING="The package \"postgresql\" is installed. It pulls in every new major version on \"apt upgrade\". Remove it and keep postgresql-$PG_MAJOR: sudo apt remove postgresql"
    info "Warning: $META_PACKAGE_WARNING"
  fi
}

add_pgdg_repository() {
  if [[ ! -f "$PGDG_KEY_FILE" ]]; then
    info 'Adding the signing key of the PostgreSQL apt repository'
    local downloaded
    downloaded="$(mktemp)"
    curl -fsSL -o "$downloaded" https://www.postgresql.org/media/keys/ACCC4CF8.asc
    local fingerprint
    fingerprint="$(gpg --show-keys --with-colons "$downloaded" | awk -F: '$1 == "fpr" { print $10; exit }')"
    if [[ "$fingerprint" != "$PGDG_KEY_FINGERPRINT" ]]; then
      rm -f "$downloaded"
      fail "The downloaded PostgreSQL signing key has fingerprint ${fingerprint:-none}, not the expected $PGDG_KEY_FINGERPRINT."
    fi
    sudo install -d -m 0755 "$(dirname "$PGDG_KEY_FILE")"
    sudo install -m 0644 "$downloaded" "$PGDG_KEY_FILE"
    rm -f "$downloaded"
  fi

  info 'Adding the PostgreSQL apt repository'
  printf 'deb [signed-by=%s] https://apt.postgresql.org/pub/repos/apt noble-pgdg main\n' "$PGDG_KEY_FILE" |
    sudo tee "$PGDG_LIST_FILE" >/dev/null
  sudo apt-get update -qq
}

start_cluster_and_find_port() {
  # Installing the package normally creates the cluster. Some machines are
  # configured not to, so it is created here when it is missing.
  if ! pg_lsclusters --no-header | awk -v major="$PG_MAJOR" '$1 == major && $2 == "main"' | grep -q .; then
    info 'Creating the database cluster'
    sudo pg_createcluster "$PG_MAJOR" main >/dev/null
  fi

  # WSL may run without systemd, so the cluster is started directly.
  if ! pg_lsclusters --no-header | awk -v major="$PG_MAJOR" '$1 == major && $2 == "main" { print $4 }' | grep -q '^online'; then
    info 'Starting the database server'
    sudo pg_ctlcluster "$PG_MAJOR" main start
  fi

  PG_PORT="$(pg_lsclusters --no-header | awk -v major="$PG_MAJOR" '$1 == major && $2 == "main" { print $3 }')"
  if [[ -z "$PG_PORT" ]]; then
    fail "Cannot find the PostgreSQL $PG_MAJOR cluster. Check the output of pg_lsclusters."
  fi
  info "Running on port $PG_PORT"
  if [[ "$PG_PORT" != '5432' ]]; then
    info 'Port 5432 is taken by another PostgreSQL version on this machine.'
  fi
}

run_as_postgres() {
  sudo -u postgres psql --port "$PG_PORT" --no-psqlrc --quiet --tuples-only --no-align "$@"
}

create_database() {
  step 'Development database'

  # The role is a superuser, like the user of the PostgreSQL image in CI.
  # Tests create schemas and roles of their own.
  if [[ "$(run_as_postgres -c "select 1 from pg_roles where rolname = '$DB_ROLE'")" != '1' ]]; then
    run_as_postgres -c "create role $DB_ROLE login superuser password '$DB_PASSWORD'"
    info "Created the role $DB_ROLE"
  else
    info "The role $DB_ROLE exists"
  fi

  if [[ "$(run_as_postgres -c "select 1 from pg_database where datname = '$DB_NAME'")" != '1' ]]; then
    run_as_postgres -c "create database $DB_NAME owner $DB_ROLE"
    info "Created the database $DB_NAME"
  else
    info "The database $DB_NAME exists"
  fi
}

# Writes NAME=value to the env file, once. A value somebody else put there
# is never replaced.
write_env_value() {
  local name="$1" value="$2"
  local file="$REPO_ROOT/$ENV_FILE"
  local line="$name=$value"

  if [[ -f "$file" ]] && grep -qxF "$line" "$file"; then
    info "$name is up to date"
  elif [[ -f "$file" ]] && grep -q "^$name=" "$file"; then
    info "$name in $ENV_FILE has another value. It is left as it is."
    info "The value this script would write: $value"
  else
    printf '%s\n' "$line" >>"$file"
    info "Wrote $name (the file is ignored by git)"
  fi
}

write_env_file() {
  step "Local settings in $ENV_FILE"

  local url="postgres://$DB_ROLE:$DB_PASSWORD@localhost:$PG_PORT/$DB_NAME"
  write_env_value DATABASE_URL "$url"
  DATABASE_URL_FOR_SUMMARY="$url"
}

# --- TLS on the local database, only with --with-tls --------------------------

enable_tls() {
  step 'TLS on the local database (--with-tls)'
  apt_install_missing openssl

  # A new certificate when there is none, or when it has less than 30 days left.
  local made=''
  if [[ ! -f "$TLS_DIR/ca.pem" || ! -f "$TLS_DIR/server.pem" ]] ||
    ! openssl x509 -checkend "$TLS_RENEW_BEFORE_SECONDS" -noout -in "$TLS_DIR/server.pem" >/dev/null; then
    "$REPO_ROOT/scripts/tls/make-test-certificate.sh" "$TLS_DIR" "$TLS_DAYS"
    made='yes'
    info "Made an authority and a certificate for \"localhost\" in $TLS_DIR"
  else
    info 'The certificate exists and is valid for more than 30 days'
  fi

  # The server's copy: the key belongs to postgres and nobody else reads it.
  local changed=''
  if [[ -n "$made" ]] || ! sudo cmp -s "$TLS_DIR/server.pem" "$TLS_SERVER_DIR/server.pem" ||
    ! sudo test -f "$TLS_SERVER_DIR/server.key"; then
    if [[ ! -f "$TLS_DIR/server.key" ]]; then
      fail "The server's copy of the certificate in $TLS_SERVER_DIR is missing or differs, and the key is no longer in $TLS_DIR. Delete $TLS_DIR and run the script again."
    fi
    sudo install -d -o postgres -g postgres -m 0700 "$TLS_SERVER_DIR"
    sudo install -o postgres -g postgres -m 0600 "$TLS_DIR/server.key" "$TLS_SERVER_DIR/server.key"
    sudo install -o postgres -g postgres -m 0644 "$TLS_DIR/server.pem" "$TLS_SERVER_DIR/server.pem"
    changed='yes'
    info "Installed the certificate and the key in $TLS_SERVER_DIR"
  fi
  # The key now has one home.
  rm -f "$TLS_DIR/server.key"

  # One file of our own in conf.d. The configuration of the cluster is not edited.
  local wanted
  wanted="$(printf '%s\n' \
    '# Written by scripts/setup-dev.sh --with-tls of skela cms, for the TLS tests.' \
    '# To undo: delete this file and reload the server.' \
    'ssl = on' \
    "ssl_cert_file = '$TLS_SERVER_DIR/server.pem'" \
    "ssl_key_file = '$TLS_SERVER_DIR/server.key'")"
  if [[ "$(sudo cat "$TLS_CONF_FILE" 2>/dev/null || true)" != "$wanted" ]]; then
    sudo install -d -o postgres -g postgres -m 0755 "$(dirname "$TLS_CONF_FILE")"
    printf '%s\n' "$wanted" | sudo tee "$TLS_CONF_FILE" >/dev/null
    sudo chown postgres:postgres "$TLS_CONF_FILE"
    sudo chmod 0644 "$TLS_CONF_FILE"
    changed='yes'
    info "Wrote $TLS_CONF_FILE"
  fi

  if [[ -n "$changed" ]]; then
    sudo pg_ctlcluster "$PG_MAJOR" main reload
    info 'Reloaded the configuration of the server'
  else
    info 'The server already uses this certificate'
  fi

  if [[ "$(run_as_postgres -c 'show ssl')" != 'on' ||
    "$(run_as_postgres -c 'show ssl_cert_file')" != "$TLS_SERVER_DIR/server.pem" ]]; then
    fail "The server does not use $TLS_SERVER_DIR/server.pem after the reload. Its postgresql.conf may not include the directory conf.d, or the certificate was refused: see the log named by pg_lsclusters."
  fi

  write_env_value DATABASE_TLS_URL "postgres://$DB_ROLE:$DB_PASSWORD@localhost:$PG_PORT/$DB_NAME"
  write_env_value DATABASE_TLS_CA_FILE "$TLS_DIR/ca.pem"

  info 'To undo this:'
  info "  sudo rm $TLS_CONF_FILE"
  info "  sudo pg_ctlcluster $PG_MAJOR main reload"
  info "  sudo rm -r $TLS_SERVER_DIR && rm -r $TLS_DIR"
  info "  and remove DATABASE_TLS_URL and DATABASE_TLS_CA_FILE from $ENV_FILE"
}

# --- Git hooks ---------------------------------------------------------------

enable_git_hooks() {
  step 'Git hooks'
  if [[ "$(git -C "$REPO_ROOT" config --local --get core.hooksPath || true)" == '.githooks' ]]; then
    info 'Already switched on'
  else
    git -C "$REPO_ROOT" config --local core.hooksPath .githooks
    info 'Switched on: "pnpm check" now runs before every push'
  fi
}

# --- The same checks as CI ---------------------------------------------------

install_and_check() {
  cd "$REPO_ROOT"

  step 'Dependencies'
  pnpm install --frozen-lockfile

  step 'Checks and unit tests, as in CI'
  pnpm check

  step 'Integration tests against the local database'
  pnpm test:integration
}

print_summary() {
  step 'Done'
  info "Node        $(node --version)"
  info "pnpm        $(pnpm --version)"
  info "PostgreSQL  $(run_as_postgres -c 'show server_version') on port $PG_PORT"
  info "Database    $DATABASE_URL_FOR_SUMMARY"
  info 'Checks, unit tests and integration tests passed.'
  if [[ -n "$WITH_TLS" ]]; then
    info "TLS         the local server uses a certificate for \"localhost\"; the TLS tests ran"
    info "            To undo: sudo rm $TLS_CONF_FILE && sudo pg_ctlcluster $PG_MAJOR main reload"
  else
    info 'TLS         not set up; the TLS tests were skipped. Run again with --with-tls to run them.'
  fi
  info 'Browser     not set up: the tests of the admin in a browser were skipped. To run them here:'
  info '              pnpm --filter @skelacms/server exec playwright install --only-shell chromium'
  info '              sudo apt-get install -y libnss3 libnspr4 libasound2t64'
  info '              SKELACMS_TEST_BROWSER=playwright pnpm test:browser'
  info '            The first downloads a headless Chromium (about 300 MB) into ~/.cache/ms-playwright;'
  info '            the second installs the system libraries it needs. This script runs neither.'
  printf '\n'
  info "This script installs PostgreSQL once and never upgrades it. Keep the $PG_MAJOR.x"
  info 'minor release current with: sudo apt update && sudo apt upgrade'
  if [[ -n "$META_PACKAGE_WARNING" ]]; then
    info "Warning: $META_PACKAGE_WARNING"
  fi
  info 'Open a new terminal, or run "source ~/.bashrc", so that node and pnpm are on your PATH.'
  if grep -qi 'microsoft' /proc/version 2>/dev/null && ! pidof systemd >/dev/null; then
    info "WSL is running without systemd, so PostgreSQL does not start by itself."
    info "After a restart of WSL: sudo pg_ctlcluster $PG_MAJOR main start"
  fi
}

PG_PORT=''
DATABASE_URL_FOR_SUMMARY=''
META_PACKAGE_WARNING=''
WITH_TLS=''

for argument in "$@"; do
  case "$argument" in
    --with-tls) WITH_TLS='yes' ;;
    *)
      printf 'Unknown option: %s\nUsage: %s [--with-tls]\n' "$argument" "$0" >&2
      exit 2
      ;;
  esac
done

check_environment
install_system_packages
install_node
install_pnpm
install_postgresql
create_database
write_env_file
if [[ -n "$WITH_TLS" ]]; then
  enable_tls
fi
enable_git_hooks
install_and_check
print_summary

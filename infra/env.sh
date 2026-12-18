# From the aws-hack root, run: source infra/env.sh
export PATH="$PWD/.venv/bin:$PATH"
# Use the assigned project region configured by aws login.
unset AWS_REGION AWS_DEFAULT_REGION
export AWS_PROFILE=smogless
export AWS_CONFIG_FILE="$PWD/.venv/account/config"
export AWS_SHARED_CREDENTIALS_FILE="$PWD/.venv/account/credentials"
export AWS_LOGIN_CACHE_DIRECTORY="$PWD/.venv/account/login"
export AWS_PAGER=""
export SAM_CLI_TELEMETRY=0
mkdir -p -m 700 "$PWD/.venv/account" "$AWS_LOGIN_CACHE_DIRECTORY"

############## DECLARATIONS ##############
COMPOSE_BASE    = docker-compose.base.yml
COMPOSE_DEV     = docker-compose.dev.yml
COMPOSE_PROD    = docker-compose.prod.yml
ENV_DEFAULTS    = .env.example
ENV_DEV         = .env.dev
ENV_PROD        = .env.prod
DC_DEV          = docker compose -f $(COMPOSE_BASE) -f $(COMPOSE_DEV) --env-file $(ENV_DEFAULTS) --env-file $(ENV_DEV)
DC_PROD         = BUILDX_GIT_LABELS=0 VMS_REVISION=$$(vms/scripts/revision.sh describe vms) docker compose -f $(COMPOSE_BASE) -f $(COMPOSE_PROD) --env-file $(ENV_PROD)
EXEC_FLAGS      ?=
NGINX_URL       = https://localhost:8443
CURL            = curl --connect-timeout 5 --max-time 30
CURL_TLS        = $(CURL) --cacert infra/certs/cert.pem
READY           = infra/smoke/ready.sh
READY_S         = 120
CERT_SAN        ?= DNS:localhost,IP:127.0.0.1
PROD_URL        = https://localhost$(addprefix :,$(filter-out 443,$(HTTPS_PORT)))
SUPERUSER_PORT  = https://127.0.0.1:9443
SUPERUSER_URL   ?= $(SUPERUSER_PORT)/api/core
SMOKE_RUN       := $(shell date +%s)
HTTP_PORT       = $$(docker port agora-nginx-1 80/tcp 2>/dev/null | sed -n '1s/.*://p')
HTTPS_PORT      = $(shell docker port agora-nginx-1 443/tcp 2>/dev/null | sed -n '1s/.*://p')
############## DECLARATIONS ##############

############## HELPER FUNCTIONS ##############
check_env = \
	@echo "\033[33m\n-- CHECKING ENV FILE --\033[0m"; \
	if [ ! -f "$(1)" ]; then \
		echo "\033[31m >> Missing env file: $(1)\033[0m"; \
		echo "\033[31m >> Copy .env.example to $(1) and fill in the values\033[0m"; \
		exit 1; \
	fi; \
	echo "\033[32m ----- Env file found: $(1) -----\033[0m"

# Parses each key rather than running `-check` on it: macOS ships LibreSSL,
# whose `ec` has no `-check` flag, so that form failed on every valid key and
# no `make dev` could start there. Parsing rejects what this guard is for --
# an absent, empty, truncated or non-EC file.
check_dev_keys = \
	@ENV_FILE=$(ENV_DEV) sh infra/keys/setup-env.sh check

check_vault_key = \
	@[ -f infra/vault/unseal.key ] && [ -s infra/vault/unseal.key ] \
	|| { echo "\033[31m >> Missing or empty unseal key. Run 'make vault-init'\033[0m"; exit 1; }; \
	[ -f infra/vault/setup.done ] \
	|| { echo "\033[31m >> The dev Vault setup did not finish. Run 'make vault-reset', then 'make vault-init'\033[0m"; exit 1; }; \
	[ -s infra/vault/operator.pw ] \
	|| { echo "\033[31m >> infra/vault/operator.pw is missing: this dev Vault was set up before the operator login existed. Run 'make vault-reset', then 'make vault-init'\033[0m"; exit 1; }

wait_vault_status = \
	$(1) exec -T -e VAULT_CLIENT_TIMEOUT=3s vault \
		timeout 30 sh -c 'set -e; \
		until vault status >/dev/null 2>&1; [ $$? -ne 1 ]; do sleep 1; done' 2>/dev/null \
		|| { echo "Vault listener did not become available within 30 s" >&2 && exit 1; }

# Waits until Vault answers unsealed (vault status exits 0)
wait_vault_unsealed = \
	$(1) exec -T -e VAULT_CLIENT_TIMEOUT=3s vault \
		timeout 30 sh -c 'set -e; \
		until vault status >/dev/null 2>&1; do sleep 1; done' 2>/dev/null \
		|| { echo "Vault is not unsealed after 30 s" >&2 && exit 1; }

# Writes the services' secrets into Vault and issues each agent a fresh,
# single-use login (infra/vault/operator.sh). Runs after the images are built:
# a login expires 10 minutes after it is issued. `make evaluate` runs it
# before the build and starts the agents directly after it, so each agent
# uses its login before the build starts.
vault_operator = \
	VAULT_CONTAINER="$$($(1) ps -q vault)" sh infra/vault/operator.sh $(2)

# Recreates the Vault agents whose names match $(2) (an extended regex), and
# the service each one renders for, after vault_operator issued fresh logins.
# A plain `up -d` would keep a running agent, and the file it rendered from an
# older template or an older Vault; a service reads that file only at start.
# Their other dependencies (anvil, mailpit, ...) are started when missing and
# recreated only when their configuration changed, as with a plain `up -d`.
# An optional $(3) (an extended regex, whole name) names services that are
# not started here; their agents are still recreated.
vault_recreate = \
	agents=$$($(1) config --services | grep -E -- '$(2)'); \
	[ -n "$$agents" ] || { echo "No Vault agent matches '$(2)'" >&2; exit 1; }; \
	$(1) up -d --force-recreate $$agents $$(printf '%s\n' $$agents | sed 's/-vault$$//' $(if $(3),| grep -vxE -- '$(3)'))

# Dev: start and unseal Vault, then vault_operator
vault_dev_ready = \
	$(DC_DEV) up -d vault vault-unseal; \
	$(call wait_vault_status,$(DC_DEV)); \
	$(DC_DEV) exec -T -e VAULT_CLIENT_TIMEOUT=3s vault vault status -format=json | jq -e '.initialized' >/dev/null \
		|| { echo "Vault is not initialized. Run make vault-init" >&2; exit 1; }; \
	$(call wait_vault_unsealed,$(DC_DEV)); \
	$(call vault_operator,$(DC_DEV),dev)

check_certs = \
	@sh infra/certs/check-certs.sh

unseal_prompt = \
	until $(1) exec -T vault vault status >/dev/null 2>&1; do \
		$(1) exec vault vault operator unseal || echo "The key did not unseal Vault. Try again." >&2; \
	done

check_jq = \
	@if ! command -v jq >/dev/null 2>&1; then \
		echo "\033[31m >> jq is required to init or reset Vault\033[0m"; \
		exit 1; \
	fi

remove_dev_vault = \
	set -e; \
	command -v jq >/dev/null || { echo "\033[31m >> jq is required to init or reset Vault\033[0m"; exit 1; }; \
	name=$$($(DC_DEV) config --format json | jq -er '.volumes["vault-data"].name'); \
	docker volume rm "$$name" || true; \
	left=$$(docker volume ls -q --filter "name=^$$name$$"); \
	if [ -n "$$left" ]; then \
		echo "\033[31m >> The volume $$name still exists. The key stays.\033[0m" >&2; exit 1; \
	fi; \
	rm -rf infra/vault/unseal.key; \
	rm -f infra/vault/setup.done infra/vault/operator.pw; \
	rm -rf infra/vault/run

prod_data_guard = \
	for key in core-db-prod-data vms-db-prod-data; do \
		name=$$($(DC_PROD) config --format json | jq --arg key "$$key" -er '.volumes[$$key].name'); \
		found=$$(docker volume ls -q --filter "name=^$$name$$"); \
		if [ -n "$$found" ]; then \
			echo "\033[31m >> The volume $$name holds the data of an earlier Vault. A new Vault generates new database passwords, and this volume keeps the old ones. README.md, Vault, 'Prod' names the reset.\033[0m" >&2; exit 1; \
		fi; \
	done;

# prod and evaluate both end with it
define prod_services
	@set -e; services=$$($(DC_PROD) config --services | grep -vxE 'vms|vms-preflight'); \
	[ -n "$$services" ] || { echo "No prod service found besides vms" >&2; exit 1; }; \
	$(DC_PROD) up -d $$services
	@# vms last: vms-preflight fails while the chain RPC does not answer, and
	@# Core and nginx must be up by then (#313)
	@$(DC_PROD) up -d --force-recreate vms || { \
		echo "\033[31m\nvms did not start. Core and nginx are running. vms-preflight fails while BLOCKCHAIN_RPC_URL does not answer or has no contract at ANCHOR_CONTRACT_ADDRESS (.env.prod). When the RPC answers again and .env.prod is unchanged, run 'make prod-vms'. After a change to .env.prod, run 'make evaluate' again, or 'make prod' when that target stopped. 'make prod-vms' does not give a new value to Core.\033[0m" >&2; \
		exit 1; }
	@echo "\033[32m\n ----- Prod environment running! -----\033[0m"
endef

############## HELPER FUNCTIONS ##############

############## SETUP TARGETS ##############
init: init-keys init-certs vault-init
	@echo "\033[32m\n ----- Dev environment initialized! Review $(ENV_DEV), then run 'make dev-detach' -----\033[0m"

init-keys:
	$(call check_env,$(ENV_DEV))
	@echo "\033[33m\n-- DEVELOPMENT SIGNING KEYS --\033[0m"
	@ENV_FILE=$(ENV_DEV) sh infra/keys/setup-env.sh init

# Declared here, not in the list at the end: other branches add to that list.
.PHONY: init-prod superuser-create

# Prod: the superuser's id, so Core lists it from its first start and
# `make superuser-create` can create the account later without a restart
init-prod:
	$(call check_env,$(ENV_PROD))
	@echo "\033[33m\n-- PROD SUPERUSER ID --\033[0m"
	@ENV_FILE=$(ENV_PROD) sh infra/keys/setup-env.sh prod-id

# Prod: the four chain settings of .env.prod. Compose accepts a missing and
# a blank one, and Core then stops at its start without the name of the
# setting. The second check asks Compose for the four values, because a
# later line in the form 'NAME: value' replaces a plain line. `make
# evaluate` runs this first, before it writes a file or starts a container.
.PHONY: check-chain-prod
check-chain-prod:
	$(call check_env,$(ENV_PROD))
	@echo "\033[33m\n-- PROD CHAIN SETTINGS --\033[0m"
	@ENV_FILE=$(ENV_PROD) sh infra/keys/setup-env.sh prod-chain
	@set -e; \
		json=$$(docker compose --env-file $(ENV_PROD) -f infra/keys/chain-probe.yml config --format json 2>/dev/null) \
		|| { echo "\033[31m >> Compose could not read $(ENV_PROD). A line of the file is not valid. Step 2.4 of docs/RUNBOOK.md prints the error of Compose.\033[0m" >&2; exit 1; }; \
		printf "%s\n" "$$json" | ENV_FILE=$(ENV_PROD) sh infra/keys/setup-env.sh prod-chain-env

init-certs:
	@if [ ! -e infra/certs/cert.pem ] && [ ! -e infra/certs/key.pem ]; then \
		$(MAKE) --no-print-directory certs; \
	else \
		echo "\033[34m >> infra/certs/cert.pem and key.pem exist, leaving them alone ('make certs' replaces them)\033[0m"; \
	fi
	@sh infra/certs/check-certs.sh

certs:
	@echo "\033[33m\n-- GENERATING CERTIFICATE --\033[0m"
	@openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
		-keyout infra/certs/key.pem -out infra/certs/cert.pem \
		-days 365 -subj "/CN=localhost" \
		-addext "subjectAltName = $(CERT_SAN)"
	@echo "\033[32m\n ----- Certificate is generated! -----\033[0m"

vault-init:
	$(call check_env,$(ENV_DEV))
	$(check_jq)
	@echo "\033[33m\n-- INITIALIZING DEV VAULT --\033[0m"
	@$(DC_DEV) up -d vault
	@$(call wait_vault_status,$(DC_DEV))
	@set -e; \
		if [ -d infra/vault/unseal.key ]; then \
			echo "\033[31m >> unseal.key is a directory\033[0m"; \
			exit 1; \
		fi; \
		if $(DC_DEV) exec -T vault vault status -format=json | jq -e '.initialized' >/dev/null; then \
			if [ -f infra/vault/unseal.key ] && [ -f infra/vault/setup.done ] && [ -s infra/vault/operator.pw ]; then \
				echo "\033[34m >> Vault is already initialized\033[0m" >&2; exit 0; \
			else \
				echo "\033[31m >> The dev Vault is initialized, but its key, its setup marker or its operator password is missing. Run 'make vault-reset', then 'make vault-init'.\033[0m" >&2; exit 1; \
			fi \
		fi; \
		umask 077; touch infra/vault/unseal.key; \
		rm -f infra/vault/setup.done; \
		init=$$($(DC_DEV) exec -T vault vault operator init -key-shares=1 -key-threshold=1 -format=json); \
		key=$$(echo "$$init" | jq -er '.unseal_keys_b64[0]'); \
		printf '%s\n' "$$key" > infra/vault/unseal.key; \
		$(DC_DEV) exec -T vault vault operator unseal "$$key" >/dev/null; \
		password=$$(openssl rand -hex 24); \
		[ $${#password} -eq 48 ] || { echo "OpenSSL could not generate the operator password" >&2; exit 1; }; \
		printf '%s\n' "$$password" > infra/vault/operator.pw; \
		VAULT_TOKEN="$$(echo "$$init" | jq -er .root_token)" OPERATOR_PASSWORD="$$password" \
			$(DC_DEV) exec -T -e VAULT_TOKEN -e OPERATOR_PASSWORD vault sh < infra/vault/setup.sh; \
		touch infra/vault/setup.done; \
		echo "\033[32m\n ----- Dev Vault is initialized! The unseal key is in infra/vault/unseal.key, the operator password in infra/vault/operator.pw -----\033[0m"

vault-init-prod:
	$(check_jq)
	$(call check_env,$(ENV_PROD))
	@echo "\033[33m\n-- INITIALIZING PROD VAULT --\033[0m"
	@$(DC_PROD) up -d vault
	@$(call wait_vault_status,$(DC_PROD))
	@set -e; if $(DC_PROD) exec -T vault vault status -format=json | jq -e '.initialized' >/dev/null; then \
		echo "Vault is already initialized" >&2; exit 1; fi
	@set -e; $(prod_data_guard)
	@[ -t 0 ] || { echo "vault-init-prod needs a terminal to ask for the unseal key" >&2; exit 1; }
	@set -e; init=$$($(DC_PROD) exec -T vault vault operator init -key-shares=1 -key-threshold=1 -format=json); \
	key=$$(echo "$$init" | jq -er '.unseal_keys_b64[0]'); \
	password=$$(openssl rand -hex 24); \
	[ $${#password} -eq 48 ] || { echo "OpenSSL could not generate the operator password" >&2; exit 1; }; \
	echo "===== Store both outside this machine: 'make prod' asks for them at every start ====="; \
	printf 'Unseal key:        %s\n' "$$key"; \
	printf 'Operator password: %s\n' "$$password"; \
	$(call unseal_prompt,$(DC_PROD)); \
	VAULT_TOKEN="$$(echo "$$init" | jq -er .root_token)" OPERATOR_PASSWORD="$$password" \
		$(DC_PROD) exec -T -e VAULT_TOKEN -e OPERATOR_PASSWORD vault sh < infra/vault/setup.sh; \
	OPERATOR_PASSWORD="$$password" $(call vault_operator,$(DC_PROD),prod)
	@echo "\033[32m\n ----- Prod Vault is initialized, with the service secrets generated inside it! -----\033[0m"

vault-unseal-prod:
	$(call check_env,$(ENV_PROD))
	@echo "\033[33m\n-- UNSEALING PROD VAULT --\033[0m"
	@[ -t 0 ] || { echo "vault-unseal-prod needs a terminal to ask for the unseal key" >&2; exit 1; }
	@$(DC_PROD) up -d vault
	@$(call wait_vault_status,$(DC_PROD))
	@$(DC_PROD) exec -T vault vault status -format=json | jq -e '.initialized' >/dev/null \
		|| { echo "Vault is not initialized. Run make evaluate or make vault-init-prod" >&2; exit 1; }
	@$(call unseal_prompt,$(DC_PROD))
	@echo "\033[32m\n ----- Prod Vault is unsealed! -----\033[0m"

vault-reset:
	$(call check_env,$(ENV_DEV))
	$(check_jq)
	@echo "\033[33m\n-- RESETTING DEV VAULT --\033[0m"
	@$(DC_DEV) rm -sf vault vault-unseal
	@$(remove_dev_vault); \
		echo "\033[32m\n ----- Dev Vault is reset! -----\033[0m"

# The superuser's session (docs/OPERATIONS.md); prod port by default
superuser:
	@sh infra/superuser/superuser.sh $(SUPERUSER_URL)

# Declared here, not in the list at the end: other branches add to that list.
.PHONY: seed seed-reset seed-evaluation test-seed-rerun test-seed-guard

# Demo buildings, units and an account per role (password 12345678); safe to
# run again. seed-reset empties dev's Core database first.
seed:
	$(call check_env,$(ENV_DEV))
	@sh infra/seed/seed.sh dev

seed-reset:
	$(call check_env,$(ENV_DEV))
	@sh infra/seed/seed.sh reset

# Dev only, about 8 minutes: a rerun keeps closed motions only while they are
# real. Deletes Core's dev database and restarts anvil and the dev stack.
test-seed-rerun:
	$(call check_env,$(ENV_DEV))
	@sh infra/seed/rerun-check.sh

# No stack, a few seconds: the dev-only and stop-on-failure guards of
# test-seed-rerun, against stand-in docker and make commands.
test-seed-guard:
	@sh infra/seed/tests/rerun-guard.sh

# Prod, for the evaluation, after `make prod` and `make superuser-create`
seed-evaluation:
	$(call check_env,$(ENV_PROD))
	@ENV_FILE=$(ENV_PROD) sh infra/seed/seed.sh prod

############## SETUP TARGETS ##############

############## DEV TARGETS ##############
dev:
	$(call check_env,$(ENV_DEV))
	$(check_dev_keys)
	$(check_certs)
	$(check_vault_key)
	@echo "\033[33m\n-- BUILDING AND STARTING DEV ENVIRONMENT --\033[0m"
	@$(DC_DEV) build
	@set -e; $(vault_dev_ready)
	@$(DC_DEV) up --force-recreate
	@echo "\033[32m\n ----- Dev environment running! -----\033[0m"

dev-detach:
	$(call check_env,$(ENV_DEV))
	$(check_dev_keys)
	$(check_certs)
	$(check_vault_key)
	@echo "\033[33m\n-- STARTING DEV ENVIRONMENT (detached) --\033[0m"
	@$(DC_DEV) build
	@set -e; $(vault_dev_ready); $(call vault_recreate,$(DC_DEV),-vault$$)
	@$(DC_DEV) up -d
	@echo "\033[32m\n ----- Dev environment running in background -----\033[0m"

dev-vms:
	$(call check_env,$(ENV_DEV))
	$(check_dev_keys)
	@$(MAKE) --no-print-directory vault-init
	@echo "\033[33m\n-- STARTING VMS SUBGRAPH (detached) --\033[0m"
	@$(DC_DEV) build --with-dependencies vms
	@set -e; $(vault_dev_ready); $(call vault_recreate,$(DC_DEV),^(vms|anvil)[a-z-]*-vault$$)
	@$(DC_DEV) up -d --wait --wait-timeout 60 vms
	@echo "\033[32m\n ----- vms, vms-db, anvil and anvil-deployer running in background -----\033[0m"
############## DEV TARGETS ##############

############## PROD TARGETS ##############
prod: init-prod
	$(call check_env,$(ENV_PROD))
	$(check_certs)
	@$(MAKE) --no-print-directory vault-unseal-prod
	@echo "\033[33m\n-- BUILDING AND STARTING PROD ENVIRONMENT --\033[0m"
	@$(DC_PROD) build
	@set -e; $(call vault_operator,$(DC_PROD),prod); $(call vault_recreate,$(DC_PROD),-vault$$,vms)
	$(prod_services)

# Prod, on the server: the superuser account under SUPERUSER_BOOTSTRAP_ID
superuser-create:
	$(call check_env,$(ENV_PROD))
	@ENV_FILE=$(ENV_PROD) sh infra/superuser/create.sh

prod-vms:
	$(call check_env,$(ENV_PROD))
	@$(MAKE) --no-print-directory vault-unseal-prod
	@echo "\033[33m\n-- STARTING PROD VMS SUBGRAPH (detached) --\033[0m"
	@$(DC_PROD) build --with-dependencies vms
	@set -e; $(call vault_operator,$(DC_PROD),prod); $(call vault_recreate,$(DC_PROD),^vms[a-z-]*-vault$$)
	@$(DC_PROD) up -d --wait --wait-timeout 60 vms
	@echo "\033[32m\n ----- vms and vms-db running in background -----\033[0m"

# Prod: replace one secret in Vault and recreate what reads it, e.g.
# `make vault-rotate-prod NAME=JWT_SECRET` (README.md, Vault, "Rotating a value")
.PHONY: vault-rotate-prod
vault-rotate-prod:
	$(call check_env,$(ENV_PROD))
	@[ -n "$(NAME)" ] || { echo "usage: make vault-rotate-prod NAME=<variable>" >&2; exit 1; }
	@set -e; services=$$(sh infra/vault/operator.sh readers "$(NAME)"); \
		$(MAKE) --no-print-directory vault-unseal-prod; \
		ROTATE="$(NAME)" $(call vault_operator,$(DC_PROD),prod); \
		$(DC_PROD) up -d --force-recreate --wait --wait-timeout 120 $$services
	@echo "\033[32m\n ----- $(NAME) replaced; its readers restarted -----\033[0m"

# Checks the chain settings of .env.prod, creates a missing certificate,
# initializes a Vault that is not initialized, and starts the stack with its
# own recipe.
.PHONY: evaluate
evaluate: check-chain-prod init-prod init-certs
	$(check_jq)
	$(call check_env,$(ENV_PROD))
	@$(DC_PROD) up -d vault
	@$(call wait_vault_status,$(DC_PROD))
	@set -e; if $(DC_PROD) exec -T vault vault status -format=json | jq -e '.initialized' >/dev/null; then \
		$(MAKE) --no-print-directory vault-unseal-prod; \
		$(call vault_operator,$(DC_PROD),prod); \
	else \
		$(MAKE) --no-print-directory vault-init-prod; \
	fi
	@set -e; \
		infra/smoke/healthy.sh "$$($(DC_PROD) ps -q vault)" 30; \
		agents=$$($(DC_PROD) config --services | grep -e '-vault$$'); \
		$(DC_PROD) up -d --force-recreate --wait $$agents
	@echo "\033[33m\n-- BUILDING AND STARTING PROD ENVIRONMENT --\033[0m"
	@$(DC_PROD) build
	@set -e; \
		agents=$$($(DC_PROD) config --services | grep -e '-vault$$'); \
		$(DC_PROD) up -d --force-recreate $$(printf '%s\n' $$agents | sed 's/-vault$$//' | grep -vx vms)
	$(prod_services)

############## PROD TARGETS ##############

############## STOP TARGETS ##############
stop:
	@echo "\033[33m\n-- STOPPING CONTAINERS --\033[0m"
	@$(DC_DEV) stop 2>/dev/null || true
	@$(DC_PROD) stop 2>/dev/null || true
	@echo "\033[32m\n ----- Containers stopped! -----\033[0m"

# Dev only: `stop` stops prod as well. The seed's way back after an anvil
# restart uses this one (docs/OPERATIONS.md, Seed).
.PHONY: stop-dev
stop-dev:
	@echo "\033[33m\n-- STOPPING THE DEV CONTAINERS --\033[0m"
	@$(DC_DEV) stop
	@echo "\033[32m\n ----- Dev containers stopped! -----\033[0m"

clean:
	@echo "\033[33m\n-- STOPPING AND REMOVING CONTAINERS --\033[0m"
	@$(DC_DEV) down 2>/dev/null || true
	@$(DC_PROD) down 2>/dev/null || true
	@echo "\033[32m\n ----- Containers removed! -----\033[0m"

clean-volumes:
	@echo "\033[41m\n-- WARNING: REMOVING DEV VOLUMES (dev data will be lost) --\033[0m"
	@if [ -f $(ENV_DEV) ]; then \
		$(DC_DEV) down -v; \
	fi
	@if [ -f infra/vault/unseal.key ] || [ -f infra/vault/setup.done ]; then \
		$(remove_dev_vault); \
	fi
	@echo "\033[32m\n ----- Volumes removed! -----\033[0m"

fclean:
	@$(MAKE) --no-print-directory clean-volumes
	@echo "\033[41m\n-- REMOVING AGORA IMAGES AND CACHE --\033[0m"
	@docker images --filter "reference=agora*" -q | xargs docker rmi -f 2>/dev/null || true
	@docker builder prune -f --filter "label=project=agora"
	@echo "\033[32m\n ----- Full clean complete! -----\033[0m"

prune-all:
	@echo "\033[41m\n-- WARNING: PRUNING ENTIRE DOCKER SYSTEM --\033[0m"
	@echo "\033[41m-- This affects ALL projects, not just Agora --\033[0m"
	@docker system prune -af --volumes
	@echo "\033[32m\n ----- System prune complete! -----\033[0m"

############## STOP TARGETS ##############

############## REBUILD TARGETS ##############
re:
	@$(MAKE) --no-print-directory clean
	@$(MAKE) --no-print-directory dev

re-hard:
	@$(MAKE) --no-print-directory clean-volumes
	@$(MAKE) --no-print-directory vault-init
	@$(MAKE) --no-print-directory dev
############## REBUILD TARGETS ##############

############## MIGRATION TARGETS ##############
migrate-core:
	@echo "\033[33m\n-- RUNNING CORE MIGRATIONS --\033[0m"
	@$(DC_DEV) build core-migrate
	@set -e; $(vault_dev_ready)
	@$(DC_DEV) run --rm core-migrate
	@echo "\033[32m\n ----- Core migrations complete! -----\033[0m"

migrate-vms:
	@echo "\033[33m\n-- RUNNING VMS MIGRATIONS --\033[0m"
	@$(DC_DEV) build vms-migrate
	@set -e; $(vault_dev_ready)
	@$(DC_DEV) run --rm vms-migrate
	@echo "\033[32m\n ----- VMS migrations complete! -----\033[0m"

migrate-check-vms:
	@echo "\033[33m\n-- CHECKING VMS MIGRATION --\033[0m"
	@$(DC_DEV) build vms-migrate
	@set -e; $(vault_dev_ready)
	@$(DC_DEV) run --rm vms-migrate sh -c 'set -e; \
		case "$$CHECK_DATABASE_URL" in \
			"") echo "CHECK_DATABASE_URL is unset: the dev Vault agent vms-migrate-vault renders it (VMS_DEV_DATABASES in docker-compose.dev.yml)" >&2; exit 1 ;; \
			*_check) ;; \
			*) echo "refusing: CHECK_DATABASE_URL must name a database ending in _check" >&2; exit 1 ;; \
		esac; \
		[ "$$CHECK_DATABASE_URL" != "$$DATABASE_URL" ] \
			|| { echo "refusing: CHECK_DATABASE_URL equals DATABASE_URL" >&2; exit 1; }; \
		DSN="$$(echo "$$CHECK_DATABASE_URL" | sed "s/+asyncpg//")"; \
		psql "$${DSN%/*}/postgres" -v ON_ERROR_STOP=1 -f db-init/test-db.sql; \
		export DATABASE_URL="$$CHECK_DATABASE_URL"; \
		alembic downgrade base; \
		alembic upgrade head; \
		alembic check; \
		psql "$$DSN" -v ON_ERROR_STOP=1 -f alembic/check_seed.sql; \
		alembic downgrade base; \
		alembic upgrade head'
	@echo "\033[32m\n ----- VMS migration check complete! -----\033[0m"

migrate: migrate-core migrate-vms
############## MIGRATION TARGETS ##############

############## LOG TARGETS ##############
logs:
	@$(DC_DEV) logs -f

logs-dump:
	@$(DC_DEV) logs --no-color --tail=all

logs-core:
	@$(DC_DEV) logs -f core-backend

logs-frontend:
	@$(DC_DEV) logs -f core-frontend

logs-vms:
	@$(DC_DEV) logs -f vms

logs-core-db:
	@$(DC_DEV) logs -f core-db

logs-vms-db:
	@$(DC_DEV) logs -f vms-db

logs-nginx:
	@$(DC_DEV) logs -f nginx

logs-elk:
	@$(DC_DEV) logs -f elasticsearch logstash kibana

############## LOG TARGETS ##############

############## SHELL TARGETS ##############
shell-core:
	@echo "\033[33m\n-- OPENING SHELL IN CORE BACKEND --\033[0m"
	@$(DC_DEV) exec core-backend sh /usr/local/bin/with-secrets.sh sh

shell-frontend:
	@echo "\033[33m\n-- OPENING SHELL IN CORE FRONTEND --\033[0m"
	@$(DC_DEV) exec core-frontend sh /usr/local/bin/with-secrets.sh sh

shell-vms:
	@echo "\033[33m\n-- OPENING SHELL IN VMS --\033[0m"
	@$(DC_DEV) exec vms sh /usr/local/bin/with-secrets.sh bash

psql-core:
	@echo "\033[33m\n-- OPENING PSQL ON CORE DB --\033[0m"
	@$(DC_DEV) exec core-db sh -c 'psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'

psql-vms:
	@echo "\033[33m\n-- OPENING PSQL ON VMS DB --\033[0m"
	@$(DC_DEV) exec vms-db sh -c 'psql -U "$$POSTGRES_OWNER_DB_USER" -d "$$POSTGRES_DB"'
############## SHELL TARGETS ##############

############## STATUS TARGETS ##############
status:
	@echo "\033[33m\n-- CONTAINERS --\033[0m"
	@$(DC_DEV) ps
	@echo "\033[33m\n-- VOLUMES --\033[0m"
	@docker volume ls | grep agora
	@echo "\033[33m\n-- NETWORKS --\033[0m"
	@docker network ls | grep agora

health:
	@echo "\033[33m\n-- CHECKING SERVICE HEALTH --\033[0m"
	@echo "\n\033[33mCore backend:\033[0m"
	@$(CURL_TLS) -sf $(NGINX_URL)/api/core/ready | python3 -m json.tool 2>/dev/null \
		|| echo "\033[31m  UNREACHABLE\033[0m"
	@echo "\n\033[33mVMS:\033[0m"
	@$(CURL_TLS) -sf $(NGINX_URL)/api/vms/health | python3 -m json.tool 2>/dev/null \
		|| echo "\033[31m  UNREACHABLE\033[0m"
	@echo "\n\033[33mElasticsearch:\033[0m"
	@sh infra/elk/curl-dev.sh -sf http://localhost:9200/_cluster/health | python3 -m json.tool 2>/dev/null \
		|| echo "\033[31m  UNREACHABLE\033[0m"
	@echo ""
############## STATUS TARGETS ##############

############## TEST TARGETS ##############
test-smoke:
	@echo "\033[33m\n-- RUNNING SMOKE TESTS --\033[0m"

	@echo "\n\033[33m[1/17] Core backend readiness...\033[0m"
	@$(READY) "core-backend" $(READY_S) $(CURL_TLS) -sf $(NGINX_URL)/api/core/ready > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — core backend unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[2/17] VMS health...\033[0m"
	@$(READY) "vms" $(READY_S) $(CURL_TLS) -sf $(NGINX_URL)/api/vms/health > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — vms unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[3/17] Core frontend...\033[0m"
	@$(READY) "core-frontend" $(READY_S) $(CURL_TLS) -sf -o /dev/null $(NGINX_URL)/login \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — core frontend unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[4/17] Elasticsearch cluster health...\033[0m"
	@$(READY) "elasticsearch" $(READY_S) sh infra/elk/curl-dev.sh -sf http://localhost:9200/_cluster/health > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — elasticsearch unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[5/17] Kibana status...\033[0m"
	@$(READY) "kibana" $(READY_S) sh infra/elk/curl-dev.sh -sf --cacert infra/certs/cert.pem https://localhost:5601/api/status > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — kibana unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[6/17] Core DB connection...\033[0m"
	@$(READY) "core-db" $(READY_S) docker exec agora-core-db-1 pg_isready -U postgres -d postgres > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — core DB unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[7/17] VMS DB connection...\033[0m"
	@$(READY) "vms-db" $(READY_S) docker exec agora-vms-db-1 pg_isready -U postgres -d postgres > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — vms DB unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[8/17] Shipped logs in Elasticsearch...\033[0m"
	@result=$$(sh infra/elk/tests/shipped.sh) \
		&& echo "\033[32m  PASS — $$result\033[0m" \
		|| (echo "\033[31m  FAIL — not every container reaches Elasticsearch\033[0m" && exit 1)

	@echo "\n\033[33m[9/17] Plaintext redirect...\033[0m"
	@[ "$$($(CURL) -s -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost:$(HTTP_PORT)/)" = "301 $(NGINX_URL)/" ] \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — port $(HTTP_PORT) does not return 301 to $(NGINX_URL)/\033[0m" && exit 1)

	@echo "\n\033[33m[10/17] Vault unsealed...\033[0m"
	@$(READY) "vault" $(READY_S) sh -c 'docker exec -e VAULT_CLIENT_TIMEOUT=3s agora-vault-1 vault status -format=json | jq -e ".sealed == false"' > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — vault sealed or unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[11/17] SQL injection blocked...\033[0m"
	@code=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' "$(NGINX_URL)/?id=1%27%20OR%20%271%27%3D%271"); \
		[ "$$code" = "403" ] \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — return code $$code\033[0m" && exit 1)

	@echo "\n\033[33m[12/17] Paranoia level 2 enforced...\033[0m"
	@infra/nginx/waf-smoke.sh paranoia $(NGINX_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[13/17] Referrer-Policy header...\033[0m"
	@$(CURL_TLS) -s -o /dev/null -D - $(NGINX_URL)/ \
		| tr -d '\r' \
		| grep -qix "referrer-policy: strict-origin" \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — no Referrer-Policy strict-origin header\033[0m" && exit 1)

	@echo "\n\033[33m[14/17] Credentials pass the WAF...\033[0m"
	@infra/nginx/waf-smoke.sh passwords $(NGINX_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[15/17] Credentials do not leak...\033[0m"
	@infra/nginx/waf-smoke.sh leaks $(NGINX_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[16/17] Methods pass the WAF...\033[0m"
	@infra/nginx/waf-smoke.sh methods $(NGINX_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[17/17] Browser flows pass the WAF...\033[0m"
	@infra/nginx/waf-smoke.sh flows $(NGINX_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\033[32m\n ----- All smoke tests passed! -----\033[0m"

test-smoke-prod:
	@echo "\033[33m\n-- RUNNING PROD SMOKE TESTS --\033[0m"

	@echo "\n\033[33m[1/14] Frontend over HTTPS...\033[0m"
	@$(READY) "core-frontend" $(READY_S) sh -c '[ $$($(CURL_TLS) -s -o /dev/null -w "%{http_code}" $(PROD_URL)/) = 200 ]' \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — frontend over HTTPS unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[2/14] Plaintext redirect...\033[0m"
	@[ "$$($(CURL) -s -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost:$(HTTP_PORT)/)" = "301 $(PROD_URL)/" ] \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — port $(HTTP_PORT) does not return 301 to $(PROD_URL)/\033[0m" && exit 1)

	@echo "\n\033[33m[3/14] Closed API routes...\033[0m"
	@core=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' $(PROD_URL)/api/core/health); \
		vms=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' $(PROD_URL)/api/vms/health); \
		[ "$$core" = 404 ] && [ "$$vms" = 404 ] \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — return codes $$core and $$vms\033[0m" && exit 1)

	@echo "\n\033[33m[4/14] HSTS header...\033[0m"
	@$(CURL_TLS) -sI $(PROD_URL)/ | grep -qi '^strict-transport-security:' \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — no HSTS header\033[0m" && exit 1)

	@echo "\n\033[33m[5/14] Unknown host rejected...\033[0m"
	@code=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' -H 'Host: attacker.example' $(PROD_URL)/); \
		case "$$code" in \
			000|421) echo "\033[32m  PASS\033[0m" ;; \
			*) echo "\033[31m  FAIL — return code $$code\033[0m"; exit 1 ;; \
		esac

	@echo "\n\033[33m[6/14] Vault unsealed...\033[0m"
	@docker exec -e VAULT_CLIENT_TIMEOUT=3s agora-vault-1 vault status -format=json | jq -e '.sealed == false' > /dev/null \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — vault sealed or unreachable\033[0m" && exit 1)

	@echo "\n\033[33m[7/14] SQL injection blocked...\033[0m"
	@code=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' "$(PROD_URL)/?id=1%27%20OR%20%271%27%3D%271"); \
		[ "$$code" = "403" ] \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — return code $$code\033[0m" && exit 1)

	@echo "\n\033[33m[8/14] Paranoia level 2 enforced...\033[0m"
	@infra/nginx/waf-smoke.sh paranoia $(PROD_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[9/14] Referrer-Policy header...\033[0m"
	@$(CURL_TLS) -s -o /dev/null -D - $(PROD_URL)/ \
		| tr -d '\r' \
		| grep -qix "referrer-policy: strict-origin" \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — no Referrer-Policy strict-origin header\033[0m" && exit 1)

	@echo "\n\033[33m[10/14] Credentials do not leak...\033[0m"
	@infra/nginx/waf-smoke.sh leaks $(PROD_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\n\033[33m[11/14] Methods pass the WAF...\033[0m"
	@infra/nginx/waf-smoke.sh methods $(PROD_URL) $(SMOKE_RUN) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@# Compared byte for byte, so an error page sent with 200 still fails.
	@echo "\n\033[33m[12/14] Favicon served...\033[0m"
	@code=$$($(CURL_TLS) -s -o /dev/null -w '%{http_code}' $(PROD_URL)/favicon.ico); \
		[ "$$code" = 200 ] \
		&& $(CURL_TLS) -s $(PROD_URL)/favicon.ico | cmp -s - core/frontend/public/favicon.ico \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — return code $$code, or the body is not core/frontend/public/favicon.ico\033[0m" && exit 1)

	@echo "\n\033[33m[13/14] Superuser port on loopback only...\033[0m"
	@infra/nginx/superuser-port-smoke.sh $(SUPERUSER_PORT) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@# Last on purpose: it uses up this client's login and register limit for a minute.
	@echo "\n\033[33m[14/14] Login and register rate limit...\033[0m"
	@infra/nginx/rate-limit-smoke.sh $(PROD_URL) \
		&& echo "\033[32m  PASS\033[0m" \
		|| (echo "\033[31m  FAIL — see the step above\033[0m" && exit 1)

	@echo "\033[32m\n ----- All prod smoke tests passed! -----\033[0m"

# Separate target if you want to see the actual responses
test-smoke-verbose:
	@echo "\033[33m\n-- SMOKE TEST RESPONSES --\033[0m"
	@echo "\n\033[33mCore backend:\033[0m"
	@$(CURL_TLS) -s $(NGINX_URL)/api/core/ready | python3 -m json.tool
	@echo "\n\033[33mVMS:\033[0m"
	@$(CURL_TLS) -s $(NGINX_URL)/api/vms/health | python3 -m json.tool
	@echo "\n\033[33mElasticsearch:\033[0m"
	@sh infra/elk/curl-dev.sh -s http://localhost:9200/_cluster/health | python3 -m json.tool

test-core:
	@echo "\033[33m\n-- RUNNING CORE BACKEND TESTS --\033[0m"
	@$(DC_DEV) exec core-backend sh /usr/local/bin/with-secrets.sh pnpm test
	@$(MAKE) --no-print-directory test-core-db
	@echo "\033[32m\n ----- Core tests complete! -----\033[0m"

test-core-db:
	@echo "\033[33m\n-- RUNNING CORE DATABASE TESTS --\033[0m"
	@$(DC_DEV) --profile test build core-db-test
	@set -e; $(vault_dev_ready)
	@status=0; \
		$(DC_DEV) --profile test run --rm core-db-test || status=$$?; \
		$(DC_DEV) --profile test rm -sf core-test-db core-test-db-vault core-db-test-vault >/dev/null; \
		exit $$status

test-init:
	@echo "\033[33m\n-- RUNNING SETUP AND START-CHECK TESTS --\033[0m"
	@sh infra/keys/tests/run.sh
	@sh infra/vault/tests/wait.sh
	@sh infra/smoke/tests/healthy.sh
	@echo "\033[32m\n ----- Setup tests complete! -----\033[0m"

test-superuser:
	@echo "\033[33m\n-- RUNNING THE SUPERUSER SESSION TESTS --\033[0m"
	@sh infra/superuser/tests/prompt.sh
	@sh infra/superuser/tests/timeouts.sh
	@echo "\033[32m\n ----- Superuser session tests complete! -----\033[0m"

# Not part of test-smoke: CI and `make test` run test-smoke more than once, and
# this check uses up this client's login and register limit for a minute.
test-vault:
	@echo "\033[33m\n-- CHECKING THAT THE SECRETS COME FROM VAULT --\033[0m"
	@sh infra/vault/tests/prompt.sh
	@sh infra/vault/tests/prod.sh
	@sh infra/vault/tests/delivery.sh
	@echo "\033[32m\n ----- Vault delivery test complete! -----\033[0m"

test-rate-limit:
	@echo "\033[33m\n-- RUNNING THE LOGIN AND REGISTER RATE LIMIT TEST --\033[0m"
	@sh infra/nginx/tests/action-id.sh
	@infra/nginx/rate-limit-smoke.sh $(NGINX_URL)
	@echo "\033[32m\n ----- Rate limit test complete! -----\033[0m"

# Declared here, not in the list at the end: other branches add to that list.
.PHONY: test-waf-standalone

test-waf-standalone:
	@echo "\033[33m\n-- RUNNING THE WAF CHECKS IN A STANDALONE CONTAINER --\033[0m"
	@infra/nginx/waf-standalone.sh dev
	@infra/nginx/waf-standalone.sh prod
	@echo "\033[32m\n ----- Standalone WAF checks complete! -----\033[0m"

test-mail:
	@echo "\033[33m\n-- RUNNING THE MAIL SERVICE TEST --\033[0m"
	@sh infra/mail/tests/mail-smoke.sh "$(DC_DEV)" $(NGINX_URL)
	@echo "\033[32m\n ----- Mail test complete! -----\033[0m"

# Not part of test or test-ci: the flow tests run on their own throwaway stack
# (stop the dev stack first) and reset its database before every check.
.PHONY: e2e-up e2e-down test-e2e test-e2e-flow test-e2e-browser

e2e-up:
	@sh tests/e2e/stack.sh up

e2e-down:
	@sh tests/e2e/stack.sh down

test-e2e:
	@echo "\033[33m\n-- RUNNING THE END-TO-END FLOW TESTS (LEVELS A, B, C) --\033[0m"
	@sh tests/e2e/run.sh

test-e2e-flow:
	@echo "\033[33m\n-- RUNNING THE JOURNEY TEST --\033[0m"
	@sh tests/e2e/run.sh flow

test-e2e-browser:
	@echo "\033[33m\n-- RUNNING THE BROWSER TESTS (LEVEL C) --\033[0m"
	@sh tests/e2e/run.sh browser

# Declared here, not in the list at the end: other branches add to that list.
.PHONY: test-elk-access

# On the running dev stack: who can reach the ELK services (infra/elk/README.md, Access)
test-elk-access:
	@echo "\033[33m\n-- CHECKING ACCESS TO THE ELK SERVICES --\033[0m"
	@sh infra/elk/tests/access.sh
	@echo "\033[32m\n ----- ELK access test complete! -----\033[0m"

test-logs:
	@echo "\033[33m\n-- RUNNING LOG PIPELINE TESTS --\033[0m"
	@sh infra/elk/tests/run.sh
	@sh infra/elk/tests/collect.sh
	@echo "\033[32m\n ----- Log pipeline tests complete! -----\033[0m"

test-vms:
	@echo "\033[33m\n-- RUNNING VMS TESTS --\033[0m"
	@$(DC_DEV) exec vms sh /usr/local/bin/with-secrets.sh pytest
	@echo "\033[32m\n ----- VMS tests complete! -----\033[0m"

lint-vms:
	@echo "\033[33m\n-- LINTING VMS --\033[0m"
	@$(DC_DEV) exec $(EXEC_FLAGS) vms ruff check .
	@$(DC_DEV) exec $(EXEC_FLAGS) vms ruff format --check

typecheck-vms:
	@echo "\033[33m\n-- TYPE-CHECKING VMS --\033[0m"
	@$(DC_DEV) exec $(EXEC_FLAGS) vms basedpyright

schemas-vms:
	@echo "\033[33m\n-- WRITING VMS SCHEMAS --\033[0m"
	@set -e; \
		version=$$($(DC_DEV) exec -T vms sh /usr/local/bin/with-secrets.sh python -c "from app.main import app;print(app.version)"); \
		tmp=$$($(DC_DEV) exec -T vms mktemp -d); \
		$(DC_DEV) exec -T vms sh /usr/local/bin/with-secrets.sh python -m tests.contract.models $$tmp; \
		$(DC_DEV) cp vms:$$tmp/. contracts/vms/$$version/; \
		$(DC_DEV) exec -T vms rm -r $$tmp
	@echo "\033[32m\n ----- VMS schemas are written! -----\033[0m"

constraints-vms:
	@echo "\033[33m\n-- CREATING VMS CONSTRAINTS --\033[0m"
	@docker run --rm -v "$(CURDIR)/vms/":/src:ro python:3.14-slim sh -c 'set -e; \
		mkdir /build; \
		cp /src/pyproject.toml /build; \
		cp -r /src/app/ /build; \
		pip install -q "/build[dev]" >&2; \
		pip freeze --exclude vms \
	' > .tmp.constraints.txt \
		&& mv .tmp.constraints.txt vms/constraints.txt \
		|| (rm -f .tmp.constraints.txt; exit 1)
	@echo "\033[32m\n ----- VMS constraints are created! -----\033[0m"

test-ci:
	@echo "\033[33m\n-- RUNNING ALL TESTS (CI MODE) --\033[0m"
	@$(MAKE) --no-print-directory test-waf-standalone
	@$(MAKE) --no-print-directory test-smoke
	@$(MAKE) --no-print-directory test-core
	@$(MAKE) --no-print-directory test-contracts
	@$(MAKE) --no-print-directory abi-check
	@$(MAKE) --no-print-directory receipt-fixture-check
	@$(MAKE) --no-print-directory test-vms
	@$(MAKE) --no-print-directory test-logs
	@$(MAKE) --no-print-directory test-init
	@$(MAKE) --no-print-directory test-superuser
	@$(MAKE) --no-print-directory test-mail
	@$(MAKE) --no-print-directory test-rate-limit
	@$(MAKE) --no-print-directory test-vault
	@echo "\033[32m\n ----- All tests passed! -----\033[0m"

test: test-waf-standalone test-smoke test-core test-contracts abi-check receipt-fixture-check test-vms test-logs test-init test-superuser test-mail test-rate-limit test-vault test-elk-access

############## TEST TARGETS ##############

############## HELP TARGET ##############
help:
	@echo ""
	@echo "\033[1mAgora — Available targets\033[0m"
	@echo ""
	@echo "\033[33mSetup:\033[0m"
	@echo "  \033[32minit\033[0m              First-time setup: dev keys, cert, Vault (skips what already exists)"
	@echo "  \033[32minit-keys\033[0m         Create missing dev signing keys and write them into .env.dev"
	@echo "  \033[32minit-certs\033[0m        Create the certificate only if it is missing, then check it"
	@echo "  \033[32mcerts\033[0m             Generate certificate (CERT_SAN=... adds names)"
	@echo "  \033[32mvault-init\033[0m        Initialize the dev Vault and write its unseal key"
	@echo "  \033[32minit-prod\033[0m         Write the prod superuser id into $(ENV_PROD) if empty (run by prod)"
	@echo "  \033[32mcheck-chain-prod\033[0m  Stop when a chain setting of $(ENV_PROD) is missing or blank (run by evaluate)"
	@echo "  \033[32mvault-init-prod\033[0m   Initialize the prod Vault and print its unseal key once (stops beside old prod data volumes)"
	@echo "  \033[32mvault-unseal-prod\033[0m Ask for the key and unseal the prod Vault"
	@echo "  \033[32mvault-reset\033[0m       Remove the dev Vault, its data and its key"
	@echo "  \033[32msuperuser\033[0m         Review organisation requests as the superuser (SUPERUSER_URL=... for dev)"
	@echo ""
	@echo "\033[33mDev:\033[0m"
	@echo "  \033[32mdev\033[0m               Build and start dev environment (attached)"
	@echo "  \033[32mdev-detach\033[0m        Build and start dev environment (background)"
	@echo "  \033[32mdev-vms\033[0m           Build and start vms, vms-db, anvil and anvil-deployer (background)"
	@echo "  \033[32mseed\033[0m              Add the demo buildings and accounts (password 12345678); safe to rerun"
	@echo "  \033[32mseed-reset\033[0m        Empty dev's Core database, then seed"
	@echo ""
	@echo "\033[33mProd:\033[0m"
	@echo "  \033[32mprod\033[0m              Build and start prod environment (background)"
	@echo "  \033[32mevaluate\033[0m          New clone: create the certificate, initialize Vault, then start the stack"
	@echo "  \033[32msuperuser-create\033[0m  Create the prod superuser account (asks for email and password)"
	@echo "  \033[32mseed-evaluation\033[0m   Add the demo buildings and accounts to prod (asks for yes)"
	@echo "  \033[32mprod-vms\033[0m          Build and start vms and vms-db (background)"
	@echo ""
	@echo "\033[33mRebuild:\033[0m"
	@echo "  \033[32mre\033[0m                Stop, remove containers, restart dev (data preserved)"
	@echo "  \033[32mre-hard\033[0m           Stop, remove dev containers + volumes, restart dev (dev data wiped)"
	@echo ""
	@echo "\033[33mStop / Clean:\033[0m"
	@echo "  \033[32mstop\033[0m              Stop containers without removing them"
	@echo "  \033[32mstop-dev\033[0m          Stop the dev containers only, without removing them"
	@echo "  \033[32mclean\033[0m             Stop and remove containers"
	@echo "  \033[32mclean-volumes\033[0m     Stop and remove dev containers and volumes, then the dev Vault key (dev data lost)"
	@echo "  \033[32mfclean\033[0m            Full dev reset: dev volumes, Agora images, cache"
	@echo "  \033[32mprune-all\033[0m         Prune entire Docker system"
	@echo ""
	@echo "\033[33mMigrations:\033[0m"
	@echo "  \033[32mmigrate\033[0m           Run all migrations (core + vms)"
	@echo "  \033[32mmigrate-core\033[0m      Run Core DB migrations only"
	@echo "  \033[32mmigrate-vms\033[0m       Run VMS DB migrations (alembic)"
	@echo "  \033[32mmigrate-check-vms\033[0m Run VMS DB migrations check"
	@echo ""
	@echo "\033[33mLogs:\033[0m"
	@echo "  \033[32mlogs\033[0m              Stream all service logs"
	@echo "  \033[32mlogs-core\033[0m         Stream core backend logs"
	@echo "  \033[32mlogs-frontend\033[0m     Stream frontend logs"
	@echo "  \033[32mlogs-vms\033[0m          Stream VMS logs"
	@echo "  \033[32mlogs-core-db\033[0m      Stream core DB logs"
	@echo "  \033[32mlogs-vms-db\033[0m       Stream VMS DB logs"
	@echo "  \033[32mlogs-nginx\033[0m        Stream nginx logs"
	@echo "  \033[32mlogs-elk\033[0m          Stream ELK stack logs"
	@echo ""
	@echo "\033[33mShells:\033[0m"
	@echo "  \033[32mshell-core\033[0m        Open shell in core backend"
	@echo "  \033[32mshell-frontend\033[0m    Open shell in frontend"
	@echo "  \033[32mshell-vms\033[0m         Open shell in VMS"
	@echo "  \033[32mpsql-core\033[0m         Open psql on core DB"
	@echo "  \033[32mpsql-vms\033[0m          Open psql on VMS DB"
	@echo ""
	@echo "\033[33mStatus:\033[0m"
	@echo "  \033[32mstatus\033[0m            Show containers, volumes, networks"
	@echo "  \033[32mhealth\033[0m            Ping all service health endpoints"
	@echo ""
	@echo "\033[33mInfo:\033[0m"
	@echo "  \033[32mhelp\033[0m              Show this message"
	@echo ""
	@echo "\033[33mAnchors ABI:\033[0m"
	@echo "  \033[32mabi\033[0m               Generate Anchors ABI into vms/app/"
	@echo "  \033[32mabi-check\033[0m         Compare committed ABI with freshly generated"
	@echo ""
	@echo "\033[33mTests:\033[0m"
	@echo "  \033[32mtest-smoke\033[0m        Run infrastructure smoke tests"
	@echo "  \033[32mtest-smoke-verbose\033[0m  Show full responses from all services"
	@echo "  \033[32mtest-smoke-prod\033[0m   Smoke-test the running prod edge"
	@echo "  \033[32mtest-core-db\033[0m      Run Core migration and schema tests"
	@echo "  \033[32mtest-vms\033[0m          Run VMS tests"
	@echo "  \033[32mtest-logs\033[0m         Run the log pipeline tests (Logstash filter, Error Logs search, Filebeat selection)"
	@echo "  \033[32mtest-elk-access\033[0m   Check who can reach Elasticsearch, Logstash and Kibana (running dev stack)"
	@echo "  \033[32mtest-init\033[0m         Run the tests of make init and the start checks (keys, certificate, Vault wait, health wait)"
	@echo "  \033[32mtest-mail\033[0m         Send one mail of each kind to Mailpit and check links and logs"
	@echo "  \033[32mtest-vault\033[0m        Check the prod operator steps in throwaway Vaults, and on the running dev stack that every secret comes from Vault only"
	@echo "  \033[32mtest-rate-limit\033[0m   Test the login and register rate limit (uses it up for a minute)"
	@echo "  \033[32mtest-waf-standalone\033[0m  Run the WAF checks on nginx alone, without the stack"
	@echo "  \033[32mtest-superuser\033[0m    Test the superuser session: the password prompt never shows it, no request hangs"
	@echo "  \033[32mtest-contracts\033[0m    Run contracts tests"
	@echo "  \033[32mtest-ci\033[0m           Run all tests (CI mode)"
	@echo "  \033[32me2e-up\033[0m            Start the throwaway stack for the flow tests (dev stack stopped)"
	@echo "  \033[32mtest-e2e\033[0m          Run every case check, the journey, then the browser tests (level C)"
	@echo "  \033[32mtest-e2e-flow\033[0m     Run only the journey (steps 1–3 in one run)"
	@echo "  \033[32mtest-e2e-browser\033[0m  Run only the browser tests (level C, needs Playwright's Chromium)"
	@echo "  \033[32me2e-down\033[0m          Remove the throwaway stack, its volumes and its clone"
	@echo "  \033[32mlint-vms\033[0m          Run VMS linting"
	@echo "  \033[32mtypecheck-vms\033[0m     Run VMS type-checking"
	@echo "  \033[32mschemas-vms\033[0m       Write the VMS contract schemas"
	@echo "  \033[32mconstraints-vms\033[0m   Generate VMS constraints"
	@echo ""
	@echo "\033[33mHooks:\033[0m"
	@echo "  \033[32mhooks\033[0m             Install pre-push hooks at .githooks"
	@echo ""
############## HELP TARGET ##############


abi:
	@$(DC_DEV) build anvil-deployer
	@$(DC_DEV) run --rm --no-deps -T --entrypoint forge anvil-deployer \
		inspect src/Anchors.sol:Anchors abi --json \
		| jq -e '{abi: .}' > .tmp.abi.json \
		&& mv .tmp.abi.json vms/app/Anchors.abi.json \
		|| (rm -f .tmp.abi.json; exit 1)

abi-check:
	@echo "\033[33m\n-- RUNNING ABI CHECK --\033[0m"
	@$(DC_DEV) build anvil-deployer
	@$(DC_DEV) run --rm --no-deps -T --entrypoint forge anvil-deployer \
		inspect src/Anchors.sol:Anchors abi --json \
		| jq -e '{abi: .}' | diff vms/app/Anchors.abi.json - > /dev/null \
	&& echo "\033[32mPASS\033[0m" \
  || (echo "\033[31mFAIL\033[0m"; exit 1)

receipt-fixture-check:
	@echo "Checking Core/frontend receipt fixture consistency"
	@cmp core/frontend/tests/unit/fixtures/receipt-3-units.json core/backend/tests/fixtures/receipt-3-units.json \
		|| { echo "Receipt fixtures differ or are missing. Refresh both copies together; see core/frontend/docs/RUNNING.md." >&2; exit 1; }

test-contracts:
	@echo "\033[33m\n-- RUNNING CONTRACT TESTS --\033[0m"
	@$(DC_DEV) --profile test run --build --rm -T anvil-test -vv
	@echo "\033[32m\n ----- Contract tests complete! -----\033[0m"


############## HOOK TARGETS ##############
require-vms:
	@$(DC_DEV) ps --status running -q vms | grep -q .

hooks:
	@echo "\033[33m\n-- INSTALLING PRE-PUSH HOOKS --\033[0m"
	@git config core.hooksPath .githooks
	@echo "\033[32m\n ----- Pre-push hooks are set up at .githooks -----\033[0m"

############## HOOK TARGETS ##############

.PHONY: init init-keys init-certs certs dev dev-detach dev-vms prod prod-vms \
				stop clean clean-volumes fclean prune-all \
				re re-hard \
				migrate migrate-core migrate-vms migrate-check-vms \
				logs logs-core logs-frontend logs-vms logs-core-db \
				logs-vms-db logs-nginx logs-elk \
				shell-core shell-frontend shell-vms psql-core psql-vms \
				status health help \
				test test-ci test-core test-core-db test-vms test-logs test-init test-superuser test-mail test-rate-limit test-vault lint-vms typecheck-vms \
				test-smoke test-smoke-verbose test-smoke-prod schemas-vms constraints-vms \
				abi abi-check receipt-fixture-check test-contracts \
				require-vms hooks vault-init vault-init-prod vault-unseal-prod vault-reset superuser

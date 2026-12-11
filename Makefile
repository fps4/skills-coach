# Skills Coach — developer entrypoints.
#
# `make help` lists every target. CI does not call these (it drives docker directly, because the
# runner talks to a host Docker socket and cannot bind-mount) — but `make check` runs the same
# checks the DoD gate runs, so a green `make check` should mean a green pipeline.

COMPOSE := docker compose -f infra/docker/compose.yml -p skills-coach
PACK    ?= skills/demo-conversation-nl

.DEFAULT_GOAL := help
.PHONY: help install dev up down logs ps seed import import-errorlog import-reading import-book validate test test-unit lint format typecheck check clean

help: ## List available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
	  | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

## --- dependencies -------------------------------------------------------------

install: ## Install api + web + worker dependencies
	cd api && npm install
	cd web && npm install
	cd worker && npm install

## --- running ------------------------------------------------------------------

up: ## Start mongodb + api + web (detached)
	$(COMPOSE) up -d --build --remove-orphans
	@echo "web  http://localhost:$${WEB_PORT:-8011}"
	@echo "api  http://localhost:$${API_PORT:-8010}/health"

down: ## Stop the stack (volumes are kept)
	$(COMPOSE) down --remove-orphans

ps: ## Show stack status
	$(COMPOSE) ps

logs: ## Tail all service logs
	$(COMPOSE) logs -f --tail=100

dev: ## Run api + web with hot reload against the compose MongoDB
	$(COMPOSE) up -d mongo
	@echo "Starting api (:8010) and web (:8011) — Ctrl-C stops both."
	@trap 'kill 0' INT TERM; \
	  (cd api && npm run dev) & \
	  (cd web && npm run dev) & \
	  wait

## --- content ------------------------------------------------------------------

seed: ## Publish the bundled demo skill into the running stack
	cd api && npm run import:pack -- --source ../$(PACK)

import: ## Import a skill from a local directory holding skill.yaml: make import PACK=/path/to/skill
	cd api && npm run import:pack -- --source $(PACK)

import-errorlog: ## Backfill a learner's error log: make import-errorlog SOURCE=... LEARNER=...
	cd api && npm run import:errorlog -- --source $(SOURCE) --learner $(LEARNER)

import-reading: ## Load a reading library: make import-reading SOURCE=... PACKID=... LEARNER=...
	cd api && npm run import:reading -- --source $(SOURCE) --pack $(PACKID) --learner $(LEARNER)

import-book: ## Load a textbook's folder of chapters: make import-book BOOK=... PACKID=... LEARNER=... [BOOKSLUG=...] [DRYRUN=1]
	cd api && npm run import:reading -- --book $(BOOK) --pack $(PACKID) --learner $(LEARNER) $(if $(BOOKSLUG),--book-slug $(BOOKSLUG)) $(if $(DRYRUN),--dry-run)

validate: ## Parse and lint every skills/*/skill.yaml in the tree
	cd api && npm run validate:manifests

## --- checks -------------------------------------------------------------------

typecheck: ## tsc --noEmit for every package
	cd api && npm run typecheck
	cd web && npm run typecheck
	cd worker && npm run typecheck

lint: ## eslint + prettier check for every package
	cd api && npm run lint
	cd web && npm run lint
	cd worker && npm run lint

format: ## Rewrite files with prettier
	cd api && npm run format
	cd web && npm run format
	cd worker && npm run format

test-unit: ## Unit tests only (no MongoDB needed)
	cd api && npm run test:unit

test: ## All tests (integration self-skips when MongoDB is unreachable)
	cd api && npm test
	cd web && npm test
	cd worker && npm test

check: typecheck lint test validate ## Everything CI checks

clean: ## Remove build output and the MongoDB volume
	$(COMPOSE) down -v --remove-orphans
	rm -rf api/dist api/node_modules web/.next web/node_modules worker/dist worker/node_modules

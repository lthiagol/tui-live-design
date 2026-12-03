# tui-live-design — task runner
# `make` or `make help` lists targets. Long-running targets (dev, logs) Ctrl+C to stop.
# Service: macOS → launchd agent com.tui-live-design.canvas; Linux → systemd --user
# unit tui-live-design.service (written by `make install-service`, see deploy/).

UNAME := $(shell uname -s)
SERVICE := tui-live-design.service
UNIT_DIR := $(or $(XDG_CONFIG_HOME),$(HOME)/.config)/systemd/user
SYSD_OK = systemctl --user show-environment >/dev/null 2>&1 || { echo "systemd --user is not available on this host: use make serve"; exit 1; }
UNIT_OK = systemctl --user cat $(SERVICE) >/dev/null 2>&1 || { echo "service not installed: run make install-service"; exit 1; }

TOKEN := $(shell cat .design-token 2>/dev/null)
# override for other hosts: make url URL=http://other:7422
URL ?= http://127.0.0.1:7422
MCP   := $(URL)/mcp
AUTH  := -H "Authorization: Bearer $(TOKEN)" -H "content-type: application/json" -H "accept: application/json, text/event-stream"

.PHONY: help install build test test-watch typecheck check dev serve install-service start stop status restart logs url token measure preview bundle mcp-save mcp-load mcp-list clean

help: ## show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## install dependencies
	npm install --legacy-peer-deps

build: ## bundle the browser client to public/app.js
	npm run build

test: ## run the invariant test suite
	npx vitest run

test-watch: ## run tests in watch mode
	npx vitest

typecheck: ## tsc --noEmit
	npm run typecheck

check: typecheck test ## typecheck + tests (run before committing)

dev: ## dev servers (tsx watch + esbuild watch) — stop the service first
ifeq ($(UNAME),Darwin)
	@launchctl bootout gui/$$(id -u)/com.tui-live-design.canvas 2>/dev/null || true
else
	@systemctl --user stop $(SERVICE) 2>/dev/null || true
endif
	npm run dev

serve: ## run the built server once in the foreground (no watchers)
	npm start

install-service: ## Linux: write the systemd --user unit (once; macOS uses launchd)
ifeq ($(UNAME),Darwin)
	@echo "macOS uses the launchd agent ~/Library/LaunchAgents/com.tui-live-design.canvas.plist; nothing to install"; exit 1
else
	@$(SYSD_OK)
	@npm=$$(command -v npm) || { echo "npm not found in PATH"; exit 1; }; \
	mkdir -p "$(UNIT_DIR)" && \
	sed -e "s|@REPO@|$(CURDIR)|g" -e "s|@NPM@|$$npm|g" -e "s|@NODE_BIN@|$$(dirname "$$npm")|g" \
		deploy/tui-live-design.service.in > "$(UNIT_DIR)/$(SERVICE)" && \
	systemctl --user daemon-reload && \
	echo "installed $(UNIT_DIR)/$(SERVICE)" && \
	echo "next: make start   (start at login: systemctl --user enable $(SERVICE))"
endif

start: ## start the service (no-op if already running)
ifeq ($(UNAME),Darwin)
	@launchctl print gui/$$(id -u)/com.tui-live-design.canvas > /dev/null 2>&1 \
		&& echo "service already running" \
		|| { launchctl bootstrap gui/$$(id -u) $$HOME/Library/LaunchAgents/com.tui-live-design.canvas.plist \
			&& echo "service started"; }
else
	@$(SYSD_OK)
	@$(UNIT_OK)
	@systemctl --user is-active --quiet $(SERVICE) \
		&& echo "service already running" \
		|| { systemctl --user start $(SERVICE) && echo "service started"; }
endif
	@sleep 1
	@$(MAKE) --no-print-directory status

status: ## check whether the canvas server is up and healthy
ifeq ($(UNAME),Darwin)
	@state=$$(launchctl print gui/$$(id -u)/com.tui-live-design.canvas 2>/dev/null | awk '/state =/ {print $$3; exit}'); \
	if [ -z "$$state" ]; then \
		echo "service:   not loaded"; \
	else \
		echo "service:   $$state"; \
	fi; \
	code=$$(curl -s -o /dev/null -w "%{http_code}" -m 3 "$(URL)/api/spec?token=$(TOKEN)"); \
	case "$$code" in \
		200) echo "canvas:    healthy (200)";; \
		401) echo "canvas:    responding but token rejected (401)";; \
		000) echo "canvas:    unreachable";; \
		*)   echo "canvas:    unexpected ($$code)";; \
	esac
else
	@if ! systemctl --user show-environment >/dev/null 2>&1; then \
		echo "service:   systemd --user unavailable (use make serve)"; \
	elif [ "$$(systemctl --user show -p LoadState --value $(SERVICE))" != loaded ]; then \
		echo "service:   not installed (run make install-service)"; \
	else \
		echo "service:   $$(systemctl --user show -p ActiveState --value $(SERVICE))"; \
	fi; \
	code=$$(curl -s -o /dev/null -w "%{http_code}" -m 3 "$(URL)/api/spec?token=$(TOKEN)"); \
	case "$$code" in \
		200) echo "canvas:    healthy (200)";; \
		401) echo "canvas:    responding but token rejected (401)";; \
		000) echo "canvas:    unreachable";; \
		*)   echo "canvas:    unexpected ($$code)";; \
	esac
endif

restart: ## restart the service (after server-code changes)
ifeq ($(UNAME),Darwin)
	npm run build
	launchctl kickstart -k gui/$$(id -u)/com.tui-live-design.canvas
	@sleep 1
	@tail -2 /tmp/tui-live-design.log
else
	@$(SYSD_OK)
	@$(UNIT_OK)
	npm run build
	systemctl --user restart $(SERVICE)
	@sleep 1
	@journalctl --user -u $(SERVICE) -n 2 --no-pager
endif

stop: ## stop the service
ifeq ($(UNAME),Darwin)
	launchctl bootout gui/$$(id -u)/com.tui-live-design.canvas
else
	@$(SYSD_OK)
	systemctl --user stop $(SERVICE)
endif

logs: ## tail server logs
ifeq ($(UNAME),Darwin)
	tail -f /tmp/tui-live-design.log /tmp/tui-live-design.err.log
else
	@$(SYSD_OK)
	journalctl --user -u $(SERVICE) -f
endif

url: ## print the tokened canvas URL(s)
	@echo "token: $(TOKEN)"
ifeq ($(UNAME),Darwin)
	@for ip in 127.0.0.1 $$(ifconfig | awk '/inet /&&!/127/{print $$2}'); do echo "  http://$$ip:7422/?token=$(TOKEN)"; done
else
	@for ip in 127.0.0.1 $$(ip -4 -o addr show scope global 2>/dev/null | awk '{split($$4,a,"/"); print a[1]}'); do echo "  http://$$ip:7422/?token=$(TOKEN)"; done
endif

token: ## print the auth token
	@cat .design-token

measure: ## measure this terminal's size: make measure ARGS="--watch --apply [design]"
	@TUI_URL=$(URL) node_modules/.bin/tsx scripts/measure.ts $(ARGS)

preview: ## show a design live in this terminal: make preview ARGS="[design] [--once]"
	@TUI_URL=$(URL) node_modules/.bin/tsx scripts/preview.ts $(ARGS)

bundle: ## export the deliverable bundle: make bundle NAME=my-design
	@if [ -z "$(NAME)" ]; then echo "usage: make bundle NAME=my-design"; exit 1; fi
	@sid=$$(curl -s -D - -o /dev/null $(AUTH) $(MCP) -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"make","version":"0"}}}' | grep -i mcp-session-id | awk '{print $$2}' | tr -d '\r'); \
		curl -s $(AUTH) -H "mcp-session-id: $$sid" $(MCP) -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' > /dev/null; \
		curl -s $(AUTH) -H "mcp-session-id: $$sid" $(MCP) -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"export_bundle","arguments":{"name":"$(NAME)"}}}' \
		| python3 -c "import json,sys; print(json.load(sys.stdin)['result']['content'][0]['text'])"

mcp-save: ## snapshot the current design: make mcp-save NAME=my-design
	@if [ -z "$(NAME)" ]; then echo "usage: make mcp-save NAME=my-design"; exit 1; fi
	@curl -s $(AUTH) "$(URL)/api/design/save" -d '{"name":"$(NAME)"}' | python3 -c "import json,sys; d=json.load(sys.stdin); print('saved:', d.get('ok'), d.get('file') or d.get('error'))"

mcp-load: ## load a saved design onto the canvas: make mcp-load NAME=my-design
	@if [ -z "$(NAME)" ]; then echo "usage: make mcp-load NAME=my-design"; exit 1; fi
	@curl -s $(AUTH) "$(URL)/api/design/load" -d '{"name":"$(NAME)"}' | python3 -c "import json,sys; d=json.load(sys.stdin); print('loaded:', d.get('ok'), 'rev', d.get('rev') or d.get('error'))"

mcp-list: ## list saved designs
	@curl -s $(AUTH) "$(URL)/api/design/list" | python3 -m json.tool

clean: ## remove build artifacts and temp files
	rm -rf public/app.js public/app.js.map
	find . -name "*.tmp-*" -not -path "./node_modules/*" -delete

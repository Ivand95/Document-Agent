import asyncio
import logging
import os
import sys
from contextlib import asynccontextmanager

# Load .env before the routers import modules that read settings at import time
from dotenv import load_dotenv

load_dotenv()

import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402

from api import attachments as chat_attachments, auth, chat, me  # noqa: E402
from api import conversations as chat_conversations  # noqa: E402
from api import reports as report_files  # noqa: E402
from api.internal import code_tools as internal_code_tools  # noqa: E402
from api.admin import agent_models as admin_agent_models  # noqa: E402
from api.admin import agent_prompts as admin_agent_prompts  # noqa: E402
from api.admin import audit as admin_audit  # noqa: E402
from api.admin import capabilities as admin_capabilities  # noqa: E402
from api.admin import code_tools as admin_code_tools  # noqa: E402
from api.admin import ingestion as admin_ingestion  # noqa: E402
from api.admin import mcp_oauth as admin_mcp_oauth  # noqa: E402
from api.admin import models as admin_models  # noqa: E402
from api.admin import prompt_tools as admin_prompt_tools  # noqa: E402
from api.admin import rbac as admin_rbac  # noqa: E402
from api.admin import skills as admin_skills  # noqa: E402
from api.admin import users as admin_users  # noqa: E402
from capabilities.code_tools import service as code_tools_service  # noqa: E402
from capabilities.registry import sync_native_tools  # noqa: E402
from conversations import manager as conversation_manager, service as conversation_service  # noqa: E402
from agents.reports import render as report_render  # noqa: E402
from reports import generator as report_generator, service as report_service  # noqa: E402
from capabilities.skills.service import sync_builtin as sync_builtin_skills  # noqa: E402
from agents.common import prompts as agent_prompts  # noqa: E402
from core.security import frontend_origins, is_production, validate_settings  # noqa: E402
from db.db_setup import ensure_database  # noqa: E402
from integrations.m365 import validate_tenant  # noqa: E402
from providers import usage as _llm_usage  # noqa: E402, F401  (stores the usage of every LLM call)

log = logging.getLogger("main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Refuses to start in production with an unsafe JWT secret, CORS origin or shared M365 tenant
    validate_settings()
    validate_tenant(is_production())
    # Creates the search tables/functions if SUPABASE_DB_URL is set, and logs anything still missing
    await asyncio.to_thread(ensure_database)
    # Native tools in the code are copied into the registry (new ones disabled)
    await asyncio.to_thread(sync_native_tools_safely)
    # Skills shipped in capabilities/skills/builtin/ too (new ones disabled)
    await asyncio.to_thread(sync_builtin_skills_safely)
    await asyncio.to_thread(sync_agent_prompts_safely)
    # Importing the agents (LangGraph, clients) takes seconds: do it now, not on the first question
    warm_up = asyncio.create_task(chat.warm_up_graphs())
    # Chat conversations: idle ones sleep (leave memory), unused ones are deleted (conversations/)
    if not conversation_service.enabled():
        log.warning("CAPABILITY_SECRET_KEY is not set: chat conversations are not saved (no reconnecting)")
    sweeper = asyncio.create_task(conversation_manager.run_sweeper())
    # Report files (WP11): generated only when they can be kept encrypted; expired ones are deleted
    if report_service.enabled():
        report_render.register(report_generator.generate)
    else:
        log.warning("CAPABILITY_SECRET_KEY is not set: reports are answered in the chat only (no files)")
    report_sweeper = asyncio.create_task(report_service.run_sweeper())
    # Code tool versions left pending because the runner was down are tested again automatically
    code_tool_retries = asyncio.create_task(code_tools_service.run_retry_loop())
    yield
    code_tool_retries.cancel()
    warm_up.cancel()
    sweeper.cancel()
    report_sweeper.cancel()


def sync_native_tools_safely():
    try:
        sync_native_tools()
    except Exception:
        log.exception("Could not sync the native tools into the capability registry")


def sync_builtin_skills_safely():
    try:
        sync_builtin_skills()
    except Exception:
        log.exception("Could not sync the built-in skills into the capability registry")


def sync_agent_prompts_safely():
    """Stores each agent's built-in wording as a prompt version (WP14). If it fails, the agents use the
    wording in the code until the next start."""
    try:
        added = agent_prompts.sync_builtin()
        if added:
            log.info("Built-in prompt versions added for: %s", ", ".join(added))
    except Exception:
        log.exception("Could not sync the agents' built-in prompts")


app = FastAPI(lifespan=lifespan)


@app.get("/health")
def health_check():
    return {"status": "ok"}


# Add CORS middleware (production requires explicit origins, see validate_settings)
app.add_middleware(
    CORSMiddleware,
    allow_origins=frontend_origins() or ["*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    # The frontend downloads report files with fetch (they need the Authorization header): it reads the
    # file name the API gives (GET /reports/{id}/download) from this header
    expose_headers=["Content-Disposition"],
)

app.include_router(auth.router)
app.include_router(chat.router)
app.include_router(chat_attachments.router)
app.include_router(chat_conversations.router)
app.include_router(report_files.router)
app.include_router(admin_ingestion.router)
app.include_router(admin_users.router)
app.include_router(admin_rbac.router)
app.include_router(admin_audit.router)
app.include_router(admin_mcp_oauth.router)  # before admin_capabilities: /oauth/callback isn't an id
app.include_router(admin_capabilities.router)
app.include_router(admin_code_tools.router)
app.include_router(admin_models.router)
app.include_router(admin_agent_models.router)
app.include_router(admin_agent_prompts.router)
app.include_router(admin_prompt_tools.router)
app.include_router(admin_skills.router)
app.include_router(me.router)
app.include_router(internal_code_tools.router)


if __name__ == "__main__":
    print("Starting Uvicorn server on 0.0.0.0:8000")
    try:
        uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("PORT", 8000)), ws_max_size=65536)
    except KeyboardInterrupt:
        print("Keyboard interrupt received")
    except Exception as e:
        print(f"Failed to start server: {str(e)}")
        sys.exit(1)

#!/usr/bin/env python3
"""
Marrow browser-use sidecar.

Runs a persistent local browser-use agent on 127.0.0.1 so the Node brain can
operate real websites without hand-rolling Playwright loops.

Install:
  browser_use_setup from Marrow, or:
  python -m pip install browser-use fastapi uvicorn python-dotenv
"""

import asyncio
import json
import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel


for _candidate in [
    Path.home() / ".marrow" / ".env",
    Path(__file__).parent.parent / "marrow" / ".env",
    Path(__file__).parent / "brain" / ".env",
    Path(__file__).parent / ".env",
    Path(__file__).parent.parent / ".env",
]:
    if _candidate.exists():
        load_dotenv(_candidate, override=True)
        break
load_dotenv(override=False)


def _force_load_env() -> None:
    env_file = Path.home() / ".marrow" / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


_force_load_env()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("browser_sidecar")

app = FastAPI(title="Marrow Browser Sidecar")


def has_browser_use_package() -> bool:
    try:
        import browser_use  # noqa: F401
        return True
    except Exception:
        return False


def get_llm():
    """Create the best available browser-use LLM wrapper."""
    browser_use_key = os.environ.get("BROWSER_USE_API_KEY", "")
    openai_key = os.environ.get("OPENAI_API_KEY", "")
    anthropic_key = os.environ.get("ANTHROPIC_API_KEY", "")
    gemini_key = os.environ.get("GEMINI_API_KEY", "")

    if browser_use_key:
        from browser_use import ChatBrowserUse
        log.info("Using Browser Use cloud model via ChatBrowserUse")
        return ChatBrowserUse()

    if openai_key:
        try:
            from browser_use import ChatOpenAI
            log.info("Using OpenAI via browser_use.ChatOpenAI")
            return ChatOpenAI(
                model=os.environ.get("BROWSER_USE_OPENAI_MODEL", "gpt-4.1-mini"),
                api_key=openai_key,
                temperature=0,
            )
        except Exception:
            from langchain_openai import ChatOpenAI
            log.info("Using OpenAI via langchain_openai.ChatOpenAI")
            return ChatOpenAI(
                model=os.environ.get("BROWSER_USE_OPENAI_MODEL", "gpt-4.1-mini"),
                api_key=openai_key,
                temperature=0,
            )

    if anthropic_key:
        try:
            from browser_use import ChatAnthropic
            log.info("Using Anthropic via browser_use.ChatAnthropic")
            return ChatAnthropic(
                model=os.environ.get("BROWSER_USE_ANTHROPIC_MODEL", "claude-3-5-haiku-latest"),
                api_key=anthropic_key,
                temperature=0,
            )
        except Exception:
            from langchain_anthropic import ChatAnthropic
            log.info("Using Anthropic via langchain_anthropic.ChatAnthropic")
            return ChatAnthropic(
                model=os.environ.get("BROWSER_USE_ANTHROPIC_MODEL", "claude-3-5-haiku-latest"),
                api_key=anthropic_key,
                temperature=0,
            )

    if gemini_key:
        try:
            from browser_use import ChatGoogle
            log.info("Using Gemini via browser_use.ChatGoogle")
            return ChatGoogle(
                model=os.environ.get("BROWSER_USE_GEMINI_MODEL", "gemini-2.0-flash"),
                api_key=gemini_key,
                temperature=0,
            )
        except Exception:
            from browser_use.llm.litellm.chat import ChatLiteLLM
            log.info("Using Gemini via ChatLiteLLM")
            return ChatLiteLLM(
                model=os.environ.get("BROWSER_USE_GEMINI_MODEL", "gemini/gemini-2.0-flash"),
                api_key=gemini_key,
                temperature=0,
                max_tokens=4096,
            )

    try:
        from browser_use.llm.litellm.chat import ChatLiteLLM
        model = os.environ.get("BROWSER_USE_LITELLM_MODEL", "")
        if model:
            log.info("Using fallback ChatLiteLLM model %s", model)
            return ChatLiteLLM(model=model, temperature=0, max_tokens=4096)
    except Exception:
        pass

    raise RuntimeError(
        "No browser LLM configured. Set BROWSER_USE_API_KEY, OPENAI_API_KEY, "
        "ANTHROPIC_API_KEY, or GEMINI_API_KEY in ~/.marrow/.env"
    )


_session = None
_session_headless: bool | None = None
_session_lock = asyncio.Lock()


async def get_session(headless: bool = False):
    global _session, _session_headless
    async with _session_lock:
        if _session is not None:
            # Reset if headless mode changed (e.g. switching from visible auth to silent scrape)
            if _session_headless != headless:
                log.info("Headless mode changed (%s→%s), resetting browser session", _session_headless, headless)
                try:
                    await _session.stop()
                except Exception:
                    pass
                _session = None
                _session_headless = None
            else:
                try:
                    if not _session.is_cdp_connected():
                        log.warning("BrowserSession disconnected, reconnecting...")
                        try:
                            await _session.reconnect()
                            log.info("BrowserSession reconnected")
                        except Exception:
                            log.warning("Reconnect failed, creating fresh session")
                            try:
                                await _session.stop()
                            except Exception:
                                pass
                            _session = None
                            _session_headless = None
                except Exception:
                    _session = None
                    _session_headless = None
        if _session is None:
            _session = await _make_session(headless=headless)
            _session_headless = headless
    return _session


async def _make_session(headless: bool = False):
    from browser_use.browser.profile import BrowserProfile
    from browser_use.browser.session import BrowserSession

    force_headless = os.environ.get("BROWSER_USE_HEADLESS", "").lower() in ("1", "true", "yes")
    is_headless = force_headless or headless

    profile = BrowserProfile(
        headless=is_headless,
        disable_security=False,
        user_data_dir=_marrow_chrome_profile_dir(),
    )
    session = BrowserSession(browser_profile=profile)
    await session.start()
    log.info("BrowserSession started (%s, profile=%s)", "headless" if is_headless else "visible", profile.user_data_dir)
    return session


def _marrow_chrome_profile_dir() -> Path:
    """Persistent Chrome profile owned by Marrow.

    Stored at ~/.marrow/browser-use/chrome-profile so sign-ins, cookies, and
    preferences survive across sessions without conflicting with the user's
    running Chrome window.

    Override with BROWSER_USE_CHROME_PROFILE env var if you want a different path.
    """
    override = os.environ.get("BROWSER_USE_CHROME_PROFILE", "").strip()
    if override:
        p = Path(override)
        p.mkdir(parents=True, exist_ok=True)
        return p

    p = Path.home() / ".marrow" / "browser-use" / "chrome-profile"
    p.mkdir(parents=True, exist_ok=True)
    return p


async def reset_session():
    global _session, _session_headless
    async with _session_lock:
        if _session:
            try:
                await _session.stop()
            except Exception:
                pass
            _session = None
            _session_headless = None
    log.info("BrowserSession reset")


def _extract_result(history) -> str:
    try:
        result = history.final_result()
        if result and str(result).strip() and str(result).strip().lower() != "none":
            return str(result).strip()
    except Exception:
        pass

    try:
        contents = history.extracted_content()
        valid = [c for c in contents if isinstance(c, str) and len(c.strip()) > 10]
        if valid:
            return valid[-1].strip()
    except Exception:
        pass

    try:
        thoughts = history.model_thoughts()
        for thought in reversed(thoughts or []):
            for field in ("memory", "evaluation_previous_goal"):
                text = (getattr(thought, field, None) or "").strip()
                if len(text) > 20:
                    return text[:500]
    except Exception:
        pass

    try:
        results = history.action_results()
        for result in reversed(results or []):
            text = (getattr(result, "extracted_content", None) or getattr(result, "long_term_memory", None) or "")
            if text and len(text.strip()) > 10:
                return text.strip()[:500]
    except Exception:
        pass

    try:
        urls = history.urls()
        if urls:
            return f"Visited: {urls[-1]}"
    except Exception:
        pass

    return "Task completed."


async def run_agent_streaming(task: str, max_steps: int, visible: bool, queue: asyncio.Queue):
    steps_done = [0]

    try:
        llm = get_llm()
        session = await get_session(headless=not visible)

        await queue.put({"type": "step", "text": f"Starting browser task: {task[:100]}..."})

        from browser_use import Agent

        async def on_step_end(agent):
            steps_done[0] += 1
            url_info = ""
            action_info = ""
            try:
                page = await session.get_current_page()
                if page:
                    url = await page.get_url()
                    title = await page.get_title()
                    label = (title or url or "")[:60]
                    url_info = f" - {label}"
            except Exception:
                pass
            try:
                last = agent.history.history[-1] if agent.history.history else None
                if last and hasattr(last, "model_output") and last.model_output:
                    actions = getattr(last.model_output, "action", None)
                    if actions:
                        action = actions[0] if isinstance(actions, list) else actions
                        # Prefer the model field name (navigate/click/type/done) over class name
                        raw = type(action).__name__
                        name = raw.lower().replace("action", "").replace("model", "").strip(" _") or raw
                        # Check if the action model has a single non-None field that names it
                        try:
                            fields = action.model_fields_set or set(action.model_dump(exclude_none=True).keys())
                            if fields:
                                name = next(iter(fields))
                        except Exception:
                            pass
                        action_info = f" [{name}]"
            except Exception:
                pass
            await queue.put({"type": "step", "text": f"Step {steps_done[0]}{action_info}{url_info}"})

        agent = Agent(task=task, llm=llm, browser_session=session)
        history = await agent.run(max_steps=max_steps, on_step_end=on_step_end)

        result = _extract_result(history)
        try:
            steps_count = steps_done[0] or history.number_of_steps()
        except Exception:
            steps_count = steps_done[0]

        log.info("Done in %s steps: %s", steps_count, result[:100])
        await queue.put({"type": "done", "result": result, "steps": steps_count})

    except Exception as exc:
        log.error("Agent error: %s", exc, exc_info=True)
        err_str = str(exc).lower()
        if any(word in err_str for word in ("browser", "page", "session", "playwright", "context")):
            await reset_session()
        await queue.put({"type": "error", "message": str(exc)})
    finally:
        await queue.put(None)


class RunRequest(BaseModel):
    task: str
    max_steps: int = 25
    visible: bool = True


@app.get("/health")
def health():
    return {
        "status": "ok",
        "port": int(os.environ.get("BROWSER_USE_SIDECAR_PORT", "7701")),
        "has_browser_use_package": has_browser_use_package(),
        "has_browser_use_key": bool(os.environ.get("BROWSER_USE_API_KEY")),
        "has_openai": bool(os.environ.get("OPENAI_API_KEY")),
        "has_anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
        "has_gemini": bool(os.environ.get("GEMINI_API_KEY")),
        "chrome_profile": str(_marrow_chrome_profile_dir()),
    }


@app.get("/profile")
def profile_info():
    """Return the path to Marrow's persistent Chrome profile."""
    return {"profile_dir": str(_marrow_chrome_profile_dir())}


@app.get("/debug")
def debug_env():
    return {
        "has_browser_use_package": has_browser_use_package(),
        "has_browser_use_key": bool(os.environ.get("BROWSER_USE_API_KEY")),
        "has_anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")),
        "has_openai": bool(os.environ.get("OPENAI_API_KEY")),
        "has_gemini": bool(os.environ.get("GEMINI_API_KEY")),
    }


@app.post("/run")
async def run_task(req: RunRequest):
    queue: asyncio.Queue = asyncio.Queue()
    asyncio.create_task(run_agent_streaming(req.task, req.max_steps, req.visible, queue))

    async def stream():
        while True:
            item = await queue.get()
            if item is None:
                break
            yield json.dumps(item) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson")


@app.post("/screenshot")
async def screenshot():
    try:
        session = await get_session()
        page = await session.get_current_page()
        if not page:
            return {"success": False, "error": "No active page"}
        b64 = await page.screenshot(format="png")
        return {"success": True, "data": b64}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


@app.get("/url")
async def current_url():
    try:
        session = await get_session()
        page = await session.get_current_page()
        if not page:
            return {"success": False, "error": "No active page"}
        url = await page.get_url()
        title = await page.get_title()
        return {"success": True, "url": url, "title": title}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


@app.post("/close")
async def close_browser():
    await reset_session()
    return {"success": True}


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("BROWSER_USE_SIDECAR_PORT", "7701"))
    log.info("Marrow browser sidecar starting on :%s", port)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")

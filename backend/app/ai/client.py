"""Calls to the model, through OpenRouter."""
import os

from openai import OpenAI, OpenAIError

BASE_URL = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214"

# Only providers that neither keep nor train on what is sent, and that apply every parameter
# in the request instead of ignoring the ones they do not know.
PROVIDER_RULES = {"zdr": True, "data_collection": "deny", "require_parameters": True}


def model_name() -> str:
    return os.environ.get("AI_MODEL") or DEFAULT_MODEL


def complete(messages, *, max_tokens: int, effort: str = "low", timeout: float = 90, **options):
    """One chat completion. Raises openai.OpenAIError, also when no key is set."""
    # Checked here: given no key, the library would fall back to OPENAI_API_KEY and send that.
    key = os.environ.get("OPENROUTER_API_KEY")
    if not key:
        raise OpenAIError("OPENROUTER_API_KEY is not set")
    with OpenAI(api_key=key, base_url=BASE_URL, timeout=timeout, max_retries=2) as openrouter:
        return openrouter.chat.completions.create(
            model=model_name(),
            messages=messages,
            max_tokens=max_tokens,  # includes what the model spends on reasoning
            extra_body={"provider": PROVIDER_RULES, "reasoning": {"effort": effort}},
            **options,
        )

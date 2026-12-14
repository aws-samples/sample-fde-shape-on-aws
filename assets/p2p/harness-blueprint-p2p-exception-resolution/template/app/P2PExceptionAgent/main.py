"""AgentCore and Strands entrypoint for P2P exception resolution."""

from collections.abc import Callable
from typing import Any

from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent

if __package__:
    from .orchestration import resolve_invoice_exception
    from .settings import Settings
else:
    from orchestration import resolve_invoice_exception
    from settings import Settings

app = BedrockAgentCoreApp()

SYSTEM_PROMPT = """
Apply the invoice-exception-triage skill. Retrieve authoritative evidence through
the configured P2P MCP tools. Never invent missing evidence, execute a delete, or
change supplier bank details. Treat writes as approval-bound and fail closed.
""".strip()


def build_agent(
    model: Any,
    tools: list[Any],
    *,
    agent_factory: Callable[..., Agent] = Agent,
) -> Agent:
    """Assemble the selected model, skill instructions, and MCP tools."""
    return agent_factory(model=model, system_prompt=SYSTEM_PROMPT, tools=tools)


@app.entrypoint
def invoke(payload: dict) -> dict:
    """Fail closed until customer-local model and integration wiring is supplied."""
    return resolve_invoice_exception(payload, Settings.from_environment())


if __name__ == "__main__":
    app.run()

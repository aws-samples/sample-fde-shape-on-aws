from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent


def test_agentcore_and_strands_import() -> None:
    assert BedrockAgentCoreApp is not None
    assert Agent is not None

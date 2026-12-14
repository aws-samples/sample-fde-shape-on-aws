@id("allow-p2p-reads")
permit(
    principal is AgentCore::IamEntity,
    action in [
        AgentCore::Action::"SapP2PTools___find_sap_services",
        AgentCore::Action::"SapP2PTools___get_metadata",
        AgentCore::Action::"SapP2PTools___get_service_hints",
        AgentCore::Action::"SapP2PTools___odata_read",
        AgentCore::Action::"SapP2PTools___odata_count"
    ],
    resource is AgentCore::Gateway
);

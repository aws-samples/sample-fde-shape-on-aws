// Human-approved writes use a client-side Harness inline function and a
// separate IAM-authorized operator. No model input can authorize a Gateway write.
@id("deny-gateway-invoice-note")
forbid(
    principal is AgentCore::IamEntity,
    action == AgentCore::Action::"SapP2PTools___odata_execute_approved_action",
    resource is AgentCore::Gateway
);

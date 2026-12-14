// Customer-independent reference policies for SHAPE P2P writeback.
// Applications must populate approval context from a trusted approval verifier.

@id("allow-low-risk-reads")
permit (
    principal is ShapeP2P::Workload,
    action in ShapeP2P::Action::"LowRiskReadActions",
    resource
)
when {
    principal.active &&
    principal.scope == resource.scope
};

@id("allow-add-invoice-note-with-approval")
permit (
    principal is ShapeP2P::Workload,
    action == ShapeP2P::Action::"AddInvoiceNote",
    resource is ShapeP2P::Invoice
)
when {
    principal.active &&
    principal.scope == resource.scope &&
    context has approval &&
    context.approval.approved &&
    context.approval.approvalId != "" &&
    context.approval.actionName == "AddInvoiceNote" &&
    context.approval.resource == resource
};

@id("allow-update-invoice-exception-with-approval")
permit (
    principal is ShapeP2P::Workload,
    action == ShapeP2P::Action::"UpdateInvoiceException",
    resource is ShapeP2P::Invoice
)
when {
    principal.active &&
    principal.scope == resource.scope &&
    context has approval &&
    context.approval.approved &&
    context.approval.approvalId != "" &&
    context.approval.actionName == "UpdateInvoiceException" &&
    context.approval.resource == resource
};

@id("allow-submit-invoice-for-review-with-approval")
permit (
    principal is ShapeP2P::Workload,
    action == ShapeP2P::Action::"SubmitInvoiceForReview",
    resource is ShapeP2P::Invoice
)
when {
    principal.active &&
    principal.scope == resource.scope &&
    context has approval &&
    context.approval.approved &&
    context.approval.approvalId != "" &&
    context.approval.actionName == "SubmitInvoiceForReview" &&
    context.approval.resource == resource
};

@id("allow-acknowledge-goods-receipt-variance-with-approval")
permit (
    principal is ShapeP2P::Workload,
    action == ShapeP2P::Action::"AcknowledgeGoodsReceiptVariance",
    resource is ShapeP2P::GoodsReceipt
)
when {
    principal.active &&
    principal.scope == resource.scope &&
    context has approval &&
    context.approval.approved &&
    context.approval.approvalId != "" &&
    context.approval.actionName == "AcknowledgeGoodsReceiptVariance" &&
    context.approval.resource == resource
};

@id("deny-bank-detail-changes")
forbid (
    principal,
    action in ShapeP2P::Action::"BankDetailChangeActions",
    resource
);

@id("deny-delete-actions")
forbid (
    principal,
    action in ShapeP2P::Action::"DeleteActions",
    resource
);

def handler(payload: dict) -> dict:
    """Existing customer-owned runtime entry point."""
    return {
        "status": "requires-review",
        "document_type": payload.get("document_type", "unknown"),
    }

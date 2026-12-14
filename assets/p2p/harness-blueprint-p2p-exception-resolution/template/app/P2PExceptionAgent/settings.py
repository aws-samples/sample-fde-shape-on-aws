"""Customer-local runtime settings; values are never stored in the blueprint."""

from dataclasses import dataclass
from os import environ


@dataclass(frozen=True)
class Settings:
    model_alias: str | None
    sap_profile_alias: str | None
    sap_credential_reference: str | None
    writeback_enabled: bool

    @classmethod
    def from_environment(cls) -> "Settings":
        return cls(
            model_alias=environ.get("P2P_MODEL_ALIAS"),
            sap_profile_alias=environ.get("P2P_SAP_PROFILE_ALIAS"),
            sap_credential_reference=environ.get("P2P_SAP_CREDENTIAL_REFERENCE"),
            writeback_enabled=environ.get("P2P_WRITEBACK_ENABLED", "").lower()
            == "true",
        )

    @property
    def is_configured(self) -> bool:
        return all(
            (
                self.model_alias,
                self.sap_profile_alias,
                self.sap_credential_reference,
            )
        )

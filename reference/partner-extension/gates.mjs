// Explicitly installed, deterministic reference adapter. No AWS execution is claimed.
import { documentGateRegistry } from "./workflow.mjs";

export const gateRegistry = documentGateRegistry();

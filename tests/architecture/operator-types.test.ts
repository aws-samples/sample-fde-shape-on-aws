import { expectTypeOf, it } from "vitest";
import type { activateP2PEngagement } from "../../scripts/activate-p2p-engagement.mjs";
import type { createExistingCustomerFixture } from "../../scripts/create-customer-fixture.mjs";
import type { prepareP2PEngagement } from "../../scripts/prepare-p2p-engagement.mjs";
import type { prepareP2PEvaluationPromotion } from "../../scripts/prepare-p2p-evaluation-promotion.mjs";
import type { reportP2PCompounding } from "../../scripts/report-p2p-compounding.mjs";

it("declares the actual operator return fields without claiming verified reuse", () => {
  expectTypeOf<
    Awaited<ReturnType<typeof createExistingCustomerFixture>>
  >().toEqualTypeOf<{
    destination: string;
    commitCount: number;
    head: string;
  }>();
  expectTypeOf<
    Awaited<ReturnType<typeof prepareP2PEvaluationPromotion>>
  >().toMatchObjectType<{
    rediscoveryPortfolioPath: string;
    rediscoverySelectionPath: string;
  }>();
  type Demonstration = Awaited<
    ReturnType<typeof reportP2PCompounding>
  >["demonstration"];
  expectTypeOf<
    Demonstration["crossPodRediscoveryObserved"]
  >().toEqualTypeOf<boolean>();
  expectTypeOf<Demonstration>().toMatchObjectType<{
    evidenceClassification: "LEGACY_EVENT_AND_OPERATOR_ATTESTATION";
    validatedReuse: false;
    freshExecutionVerified: false;
    nextEngagementRediscoveryObserved: boolean;
  }>();
});

it("declares the existing coding-agent activation and catalog profile options", () => {
  expectTypeOf<
    Parameters<typeof activateP2PEngagement>[0]["activationSource"]
  >().toEqualTypeOf<"SHAPE_CLI" | "SHAPE_MCP" | undefined>();
  expectTypeOf<
    Awaited<ReturnType<typeof activateP2PEngagement>>["activationSource"]
  >().toEqualTypeOf<"SHAPE_CLI" | "SHAPE_MCP">();
  expectTypeOf<
    Parameters<typeof prepareP2PEngagement>[0]["catalogProfile"]
  >().toEqualTypeOf<string | undefined>();
});

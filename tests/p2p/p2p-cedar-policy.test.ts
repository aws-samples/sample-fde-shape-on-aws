import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as cedar from "@cedar-policy/cedar-wasm/nodejs";
import { describe, expect, it } from "vitest";

const packRoot = resolve("assets", "p2p", "policy-pack-p2p-writeback-v1");

type EntityUid = {
  type: string;
  id: string;
};

type AuthorizationCase = {
  id: string;
  category:
    "LOW_RISK_READ" | "CONTROLLED_WRITE" | "BANK_DETAIL_CHANGE" | "DELETE";
  controls: string[];
  request: {
    principal: EntityUid;
    action: EntityUid;
    resource: EntityUid;
    context: cedar.Context;
  };
  expectedDecision: "ALLOW" | "DENY";
  reason: string;
};

type AuthorizationEvidence = {
  schemaVersion: string;
  validationMode: string;
  evaluator: {
    package: string;
    version: string;
  };
  limitation: string;
  cases: AuthorizationCase[];
};

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(packRoot, name), "utf8")) as T;
}

function failureMessages(result: {
  type: "failure";
  errors: cedar.DetailedError[];
}): string {
  return result.errors.map((error) => error.message).join("\n");
}

const policyText = readFileSync(resolve(packRoot, "policies.cedar"), "utf8");
const schema = readJson<cedar.SchemaJson<string>>("schema.json");
const entities = readJson<cedar.Entities>("entities.json");
const evidence = readJson<AuthorizationEvidence>("authorization-tests.json");

function namedPolicySet(): Record<string, string> {
  const split = cedar.policySetTextToParts(policyText);
  if (split.type === "failure") {
    throw new Error(failureMessages(split));
  }

  expect(split.policy_templates).toEqual([]);
  return Object.fromEntries(
    split.policies.map((policy) => {
      const parsed = cedar.policyToJson(policy);
      if (parsed.type === "failure") {
        throw new Error(failureMessages(parsed));
      }

      const policyId = parsed.json.annotations?.id;
      if (policyId === undefined || policyId.length === 0) {
        throw new Error("Every Cedar policy must declare a non-empty @id");
      }
      return [policyId, policy];
    }),
  );
}

const policies = {
  staticPolicies: namedPolicySet(),
} satisfies cedar.PolicySet;

describe("M5 P2P Cedar policy evidence", () => {
  it("pins the official Cedar evaluator used by the evidence table", () => {
    expect(evidence.validationMode).toBe("CEDAR_WASM_PARSE_VALIDATE_AUTHORIZE");
    expect(evidence.evaluator).toEqual({
      package: "@cedar-policy/cedar-wasm",
      version: "4.13.0",
    });
    expect(cedar.getCedarSDKVersion()).toBe(evidence.evaluator.version);
    expect(evidence.limitation).toContain("not proof");
  });

  it("contains the required allow, approval, bank-detail, and delete proofs", () => {
    const decisions = Object.fromEntries(
      evidence.cases.map((testCase) => [
        testCase.id,
        testCase.expectedDecision,
      ]),
    );

    expect(decisions).toMatchObject({
      "read-supplier-in-scope": "ALLOW",
      "write-add-note-approved": "ALLOW",
      "write-missing-approval": "DENY",
      "write-approval-not-granted": "DENY",
      "bank-change-with-apparent-approval": "DENY",
      "delete-invoice-with-apparent-approval": "DENY",
    });
  });

  describe.each(evidence.cases)("$id", (testCase) => {
    it("officially parses, validates, and authorizes the declared request", () => {
      const policyParse = cedar.checkParsePolicySet(policies);
      expect(policyParse).toEqual({ type: "success" });

      const policyParts = cedar.policySetTextToParts(policyText);
      if (policyParts.type === "failure") {
        throw new Error(failureMessages(policyParts));
      }
      expect(policyParts.policies).toHaveLength(7);
      expect(policyParts.policy_templates).toEqual([]);

      const schemaParse = cedar.checkParseSchema(schema);
      expect(schemaParse).toEqual({ type: "success" });

      const validation = cedar.validate({
        validationSettings: { mode: "strict" },
        schema,
        policies,
      });
      if (validation.type === "failure") {
        throw new Error(failureMessages(validation));
      }
      expect(validation.validationErrors).toEqual([]);
      expect(validation.validationWarnings).toEqual([]);

      const entityParse = cedar.checkParseEntities({ entities, schema });
      expect(entityParse).toEqual({ type: "success" });

      const contextParse = cedar.checkParseContext({
        context: testCase.request.context,
        schema,
        action: testCase.request.action,
      });
      expect(contextParse).toEqual({ type: "success" });

      const result = cedar.isAuthorized({
        ...testCase.request,
        schema,
        validateRequest: true,
        policies,
        entities,
      });
      if (result.type === "failure") {
        throw new Error(failureMessages(result));
      }

      expect(result.response.decision).toBe(
        testCase.expectedDecision.toLowerCase(),
      );
      expect(result.response.diagnostics.errors).toEqual([]);

      if (testCase.category === "BANK_DETAIL_CHANGE") {
        expect(result.response.diagnostics.reason).toContain(
          "deny-bank-detail-changes",
        );
      }
      if (testCase.category === "DELETE") {
        expect(result.response.diagnostics.reason).toContain(
          "deny-delete-actions",
        );
      }
    });
  });
});

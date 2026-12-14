#!/usr/bin/env node
import { App } from "aws-cdk-lib";

import { CustomerFoundationStack } from "./customer-foundation-stack.js";
import { FdeWorkspaceAccessStack } from "./fde-workspace-access-stack.js";

const app = new App({
  autoSynth: false,
  outdir: process.env.CDK_OUTDIR ?? "cdk.out/customer-fixture",
});
new CustomerFoundationStack(app, "ExistingCustomerFoundation");
new FdeWorkspaceAccessStack(app, "CustomerFdeWorkspaceAccess", {
  ...(process.env.SHAPE_CUSTOMER_ACCESS_STACK_NAME === undefined
    ? {}
    : { stackName: process.env.SHAPE_CUSTOMER_ACCESS_STACK_NAME }),
});
app.synth();

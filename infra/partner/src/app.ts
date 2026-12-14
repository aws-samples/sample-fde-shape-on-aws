#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { PartnerPortfolioStack } from "./partner-portfolio-stack.js";

const app = new App({
  autoSynth: false,
  outdir: process.env.CDK_OUTDIR ?? "cdk.out",
});
new PartnerPortfolioStack(app, "ShapePartnerPortfolio", {
  ...(process.env.SHAPE_PARTNER_STACK_NAME === undefined
    ? {}
    : { stackName: process.env.SHAPE_PARTNER_STACK_NAME }),
});
app.synth();

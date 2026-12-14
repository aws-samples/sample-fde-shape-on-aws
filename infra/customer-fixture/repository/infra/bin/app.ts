#!/usr/bin/env node
import { App } from "aws-cdk-lib";

import { CustomerFoundationStack } from "../lib/customer-foundation-stack.js";

const app = new App();
new CustomerFoundationStack(app, "ExistingCustomerFoundation");

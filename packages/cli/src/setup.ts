import { Command } from "commander";

export function registerSetupCommands(program: Command): void {
  const execute = async (operation: string, options: unknown) => {
    try {
      const path = new URL(
        "../../../integrations/setup/cli.mjs",
        import.meta.url,
      ).href;
      const setup = (await import(path)) as {
        runSetupCommand(operation: string, options: unknown): Promise<void>;
      };
      await setup.runSetupCommand(operation, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Setup failed.";
      console.error(`SHAPE SETUP FAILED: ${message}`);
      process.exitCode = 1;
    }
  };
  program
    .command("configure")
    .description(
      "Guided AWS setup and both MCP connections. Create a one-account evaluation or partner/customer environment, or connect existing resources. AWS changes require explicit review.",
    )
    .option(
      "--deployment <type>",
      "single-account or cross-account guided deployment",
    )
    .option(
      "--environment <name>",
      "name for an isolated, resumable SHAPE environment",
    )
    .option(
      "--partner-profile <profile>",
      "authorized partner deployment AWS profile",
    )
    .option(
      "--customer-profile <profile>",
      "authorized customer deployment AWS profile",
    )
    .option(
      "--customer-workspace <directory>",
      "customer project, separate from the partner project",
    )
    .option(
      "--samples",
      "offer the optional starter submission and curator review",
    )
    .option("--no-samples", "skip starter assets")
    .option(
      "--plan",
      "save a private deployment plan and templates without AWS/profile writes",
    )
    .option(
      "--existing",
      "advanced: bind administrator-approved existing resources",
    )
    .option("--mode <mode>", "partner or customer")
    .option(
      "--connection-file <path>",
      "administrator-approved resource settings, without credentials",
    )
    .option(
      "--stack <name>",
      "import an existing partner reference stack (read-only)",
    )
    .option("--region <region>", "AWS Region for guided setup or stack import")
    .option("--profile <profile>", "existing named catalog-reader AWS profile")
    .option(
      "--workspace <directory>",
      "explicit project to bind; defaults to this directory",
    )
    .option(
      "--capabilities <list>",
      "browse, browse,submit or browse,curate; AWS still controls permissions",
    )
    .option(
      "--publisher-profile <profile>",
      "separately authorized submission profile",
    )
    .option(
      "--curator-profile <profile>",
      "separately authorized curator profile",
    )
    .option(
      "--portfolio <path>",
      "partner-owned portfolio inside the configured workspace",
    )
    .option(
      "--starter-portfolio <sample>",
      "explicitly bind a release-owned starter portfolio for separate review/approval",
    )
    .option(
      "--artifact-prefix <prefix>",
      "approved prefix when importing a reference stack",
    )
    .option("--format <client>", "mcp, kiro or claude", "mcp")
    .option(
      "--confirm",
      "explicitly save this local configuration after successful AWS checks",
    )
    .option(
      "--replace",
      "replace this workspace's existing connection after review",
    )
    .option(
      "--show",
      "print an existing connection's MCP block without changing settings",
    )
    .option(
      "--connection <name-or-path>",
      "exact existing connection for --show",
    )
    .action(async (options: unknown) => execute("configure", options));
  program
    .command("doctor")
    .description(
      "Read-only installation, named-identity and official Registry MCP checks. Does not publish, activate, or claim native execution.",
    )
    .option(
      "--connection <name-or-path>",
      "select explicitly when this workspace has multiple connections",
    )
    .option("--json", "emit structured PASS/FAIL/NOT RUN results")
    .action(async (options: unknown) => execute("doctor", options));
  const samples = program
    .command("samples")
    .description(
      "Optional synthetic starter assets; not required for your own catalog.",
    );
  samples
    .command("install")
    .description(
      "Package and submit a supported starter portfolio. Requires partner authority and exact terminal approval; never auto-approves Registry records.",
    )
    .argument(
      "<sample>",
      "starter portfolio identifier supplied by the installed integration",
    )
    .option(
      "--dry-run",
      "show exact versions, package digests and targets without AWS writes",
    )
    .option(
      "--connection <name-or-path>",
      "explicit partner connection for this workspace",
    )
    .action(async (sample: string, options: Record<string, unknown>) => {
      await execute("samples", { ...options, sample });
    });
  samples
    .command("review")
    .description(
      "Verify the exact submitted starter content and request separate curator approval through existing SHAPE workflows. Does not approve arbitrary assets.",
    )
    .argument("<sample>", "installed starter portfolio identifier")
    .option("--connection <name-or-path>", "exact partner curator connection")
    .option(
      "--reason <reason>",
      "concrete content-review rationale; otherwise asks after inspection",
    )
    .action(async (sample: string, options: Record<string, unknown>) => {
      await execute("sample-review", { ...options, sample });
    });
}

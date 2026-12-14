# Starter walkthrough

Use the [installation guide](../docs/INSTALLATION.md) to:

1. Run the installer. It prepares the required local software.
2. Run `shape configure` and choose one-account evaluation or realistic
   partner/customer setup. Review the AWS resources and approve deployment.
3. Copy the generated **SHAPE and official Agent Registry MCP** entries into
   your coding agent and reload it.
4. Optionally install the invoice-exception starter assets. Setup keeps
   submission and curator content review/approval separate.

Use an MCP client supporting stdio and human approval forms for protected
operations. Setup prints separate partner/customer project directories and
ready-to-copy MCP configuration files.

From the configured customer project, ask:

> We need to handle invoice quantity and price exceptions. Show relevant skills
> and decision records from the partner catalog. Explain their fit and limits.

Then, if suitable:

> Bring the reviewed assets into this project. Show exact versions and file
> changes before I approve anything.

Discovery uses AWS Registry; selection, verified retrieval and conflict-safe
activation use SHAPE's existing workflows. Installation is not execution proof.
See [sample usages](../docs/SAMPLE-USAGE.md) for validation, adaptation and
returning permitted improvements through partner review.

For advanced manual configuration, placeholder blocks remain in
[`mcp.customer.example.json`](mcp.customer.example.json) and
[`mcp.partner.example.json`](mcp.partner.example.json). The guided installer
prints actual local paths instead.

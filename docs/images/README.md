# Editable documentation diagrams

| SVG                                                       | Purpose                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [SHAPE AWS architecture](shape-aws-architecture.svg)      | Account/workspace boundaries and the services used. Not a step-by-step flow.      |
| [Publish and curate](shape-publish-curate-flow.svg)       | Builder, curator and next-pod sequence, including the manual content-review step. |
| [Discover and activate](shape-discover-activate-flow.svg) | Problem-led discovery, two human approvals, installation and separate validation. |
| [Reuse loop](shape-reuse-loop.svg)                        | High-level introduction in the repository README.                                 |

The diagrams use native SVG text, paths and grouped shapes. They contain no
flattened screenshot or raster image. Open them in an SVG editor such as
Inkscape or Illustrator to move components and edit labels. AWS icons are
embedded vector symbols, referenced with internal `<use>` elements; unlink
a symbol instance if your editor needs ordinary paths for editing.

The code-repository symbol is a generic native SVG drawing, not an AWS service
icon. It denotes authorized development source outside the AWS-account boundary,
not a SHAPE-implemented GitHub/GitLab artifact download path.

The source files are self-contained. Keep `<title>`, `<desc>`, group IDs and
readable labels when editing. Font families fall back from Arial to Helvetica
and sans-serif; preserve text rather than converting it to outlines if future
text editing matters. Export a PNG separately only when a presentation needs it.

## AWS icon source and attribution

The architecture and two flow diagrams embed selected SVGs from the official
[AWS Architecture Icons](https://aws.amazon.com/architecture/icons/) package
dated **July 31, 2026**, downloaded November 20, 2026:

[Official icon archive](https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip)

Archive SHA-256:

```text
d2d166c453526471749d520e0db022c459abef759d2946cf2dd1d1c992dc6526
```

| Embedded symbol   | Official archive entry                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `aws-ai-category` | `Category-Icons_07312026/Arch-Category_48/Arch-Category_Artificial-Intelligence_48.svg`                        |
| `aws-s3`          | `Architecture-Service-Icons_07312026/Arch_Storage/48/Arch_Amazon-Simple-Storage-Service_48.svg`                |
| `aws-ram`         | `Architecture-Service-Icons_07312026/Arch_Security-Identity/48/Arch_AWS-Resource-Access-Manager_48.svg`        |
| `aws-iam`         | `Architecture-Service-Icons_07312026/Arch_Security-Identity/48/Arch_AWS-Identity-and-Access-Management_48.svg` |
| `aws-agentcore`   | `Architecture-Service-Icons_07312026/Arch_Artificial-Intelligence/48/Arch_Amazon-Bedrock-AgentCore_48.svg`     |

This pack has no dedicated Agent Registry icon. Its official AI-category icon
is used with the explicit **AWS Agent Registry** label. It is not an invented
service logo or an ECR icon. The AgentCore icon appears only for the optional
customer AgentCore execution reference.

AWS icon artwork and trademarks remain AWS's; the repository's MIT-0 license
does not relabel that artwork. Consult the official icon page for AWS usage
guidance. Only the used vector artwork is embedded, not the full icon archive.

## Implementation scope

The diagrams describe the current SHAPE S3 delivery path and configured
coding-agent integration. They do not claim every native Registry artifact
option is implemented by SHAPE. Generic curator review remains metadata-only;
exact artifact inspection is a separate operator step.

The documentation was checked against the source following commit `7752032`:
[architecture](../AWS-ARCHITECTURE.md),
[workflow contracts](../WORKFLOWS.md) and
[known limitations](../KNOWN-LIMITATIONS.md).
Never replace placeholders with private account IDs, credentials or a personal
recording workspace in these published diagrams.

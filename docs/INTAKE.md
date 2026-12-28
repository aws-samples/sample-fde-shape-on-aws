# Bring an existing skill or agent to SHAPE

You have an order reconciliation skill. A supplier changes the order of
receipt lines, and another team gets false mismatches. How can they find
your approach and understand why it works before copying any files?

## First look: no AWS account required

Use a trusted [installation](INSTALLATION.md) and run from the checkout.
For a development checkout with supported Node 22 or 24 and npm, run
`npm ci` and `npm run build:shape`, then use `./node_modules/.bin/shape`
in place of `shape`. Do not run `shape configure` for local review.

```sh
shape portfolio validate skills/shape-intake/assets/example/portfolio.json --json
```

Expect three references, each with its own file list and digest:
`skill.receipt-check@1.0.0`, `agent.receipt-reviewer@1.0.0` and
`harness-blueprint.receipt-review@1.0.0`. The synthetic agent card describes
an interface, not a running endpoint. The blueprint puts the skill and card
under `examples/receipt-review/` for review, not automatic execution.

## Pod A: start with your own work

Make [shape-intake](../skills/shape-intake/SKILL.md) available through your
coding agent's skill loader. Copy the entire `skills/shape-intake/` folder,
including references and examples, to a trusted skill location outside the
source you want to package. Alternatively, in a checkout point your coding
agent directly at that SKILL.md and ask it to follow the workflow. The
agent needs local file access and permission to invoke the trusted CLI.

For a practice run, start with **only** the [receipt skill](../skills/shape-intake/assets/example/skill/SKILL.md)
in an empty, private `receipt-check/` folder. Or start with a permitted
partner-owned skill or A2A card. Try:

> Use shape-intake on my receipt-check directory. Prepare a skill, not an
> agent. Ask what you cannot infer. Show the files before staging. Keep the
> original unchanged and stop after local validation.

For a mixed directory try:

> I have a receipt reviewer, tools and checks. Which parts make sense as
> separate contributions? Explain your suggestions and let me choose.

Confirm the scope, ownership, license and the decision. For example: “Line
order changes between systems. Match by stable ID, never position. Stop on
missing or duplicate IDs.” Check that this reason appears in the description,
not just in a bundled file. If no existing blueprint covers the version,
review the proposed new blueprint and destinations. For a skill-only draft
leave out the example agent, its dependency, component and placement.

For an agent, supply the actual [card](../skills/shape-intake/assets/example/agent/agent-card.json)
and its Registry schema version, not just application code. In this example
the [Registry descriptor](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/registry-supported-record-types.html)
uses `dataSchemaVersion: "0.3"` while the card uses `protocolVersion: "0.3.0"`.
See the
[portfolio](../skills/shape-intake/assets/example/portfolio.json) for how a
card differs from a skill with supplemental instructions.

### Review the exact files

Use a fresh directory containing only approved material. Never point the
packager at a working repository. For the three-asset example, save this
list as a separate private `review.json` outside the portfolio. For your
own draft, agree on its list **before** staging.

```json
[
  "skill/SKILL.md",
  "skill/definition.json",
  "skill/asset-template.json",
  "agent/agent-card.json",
  "agent/asset-template.json",
  "blueprint/extend.json",
  "blueprint/asset-template.json"
]
```

```sh
shape portfolio validate skills/shape-intake/assets/example/portfolio.json --expect-files /path/to/review.json --json
```

This checks bundled paths **after** reading the draft, not access to files.
Review the manifest, descriptors and contents separately. Local checks cover
asset templates, packaging limits, basic descriptor shape and serialization.
They do not certify protocol conformance, validate recipe execution, resolve
external dependencies, scan every file for sensitive data or grant publication
rights. A digest identifies bytes, not permission to share them.

### Hand off or submit

Without AWS access, give the authorized publisher the reviewed portfolio,
review list and digests through an approved channel. Keep the review list
outside the packaged directories. For an update preserve the original and
review new exact versions, references and changes together.

The publisher uses a release template marked PUBLISHED, reruns validation
after any change, and reviews the resulting bytes again. PUBLISHED is not
Registry approval. Follow [existing partner setup](ADVANCED-INSTALLATION.md)
with `--portfolio relative/path/to/portfolio.json` inside the partner workspace.
On the bound submit connection ask:

> Compare the contribution previews to my reviewed references, digests and
> intended destination. Show any mismatch and stop. Otherwise request my
> approval for each component before submitting the blueprint.

A separate curator checks the exact files and record using the
[content review procedure](KNOWN-LIMITATIONS.md) before approving. The
starter-only install and review commands do not handle arbitrary portfolios.

## Pod B: find the approach from the problem

With the approved example in a shared catalog and both reader connections
configured, ask from a separate authorized project:

> Our supplier reorders lines on receipts. What approved assets could help?
> Why not compare by position? When would the approach fail? Do not install.

Look for the line-ID decision and stable-ID prerequisite. If only the
skill appears, ask for its receipt review blueprint too. Registry searches
record content, not arbitrary files in S3. A missing match is not evidence
that the approach is wrong. Check record approval, visibility and the search
terms. Do not invent a rationale if it isn't available.

> Show the exact components of the receipt review blueprint. After I confirm
> the selection, use its extend.json recipe in EXTEND mode to preview the
> files. Stop before applying.

Review both paths and any conflicts. Only after explicit plan approval
should files be applied. Check a reordered pair, a missing line and duplicate
IDs using synthetic inputs. Do not call the illustrative endpoint.
Return permitted refinements as a new version, not customer data.

## What counts as reuse?

The [local evidence test](../tests/core/kernel-adoptability.test.ts)
demonstrates why the counts matter. From a built checkout run:

```sh
./node_modules/.bin/vitest run tests/core/kernel-adoptability.test.ts -t "activates a custom asset"
```

That separate synthetic document-review scenario validates one asset across
two engagements by **one** pod. Its report marks validated reuse, not
independent adoption or time saved. The receipt walkthrough above is not
included in those counts. See [partner adoption](PARTNER-ADOPTION.md)
for proof and disclosure boundaries.

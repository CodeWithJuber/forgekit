# ForgeKit support

For setup, start with the [quickstart](https://jubershaikh.com/forgekit/docs/quickstart/) or the [host integration matrix](docs/INTEGRATIONS.md). For a question about your own workflow, ask in [GitHub Discussions](https://github.com/CodeWithJuber/forgekit/discussions).

| What happened? | Where to report it |
| --- | --- |
| A command failed or returned an unexpected result | [Bug report form](https://github.com/CodeWithJuber/forgekit/issues/new?template=bug_report.yml) |
| A screen or interaction is difficult to use | [Accessibility report](https://github.com/CodeWithJuber/forgekit/issues/new?template=accessibility.yml) |
| You have a feature idea | [Feature request form](https://github.com/CodeWithJuber/forgekit/issues/new?template=feature_request.yml) |
| You found a security vulnerability | [Private reporting instructions](SECURITY.md) |

For a bug, include steps to reproduce, the outcome you expected, the actual result and the affected coding host. These commands identify the local installation and the published CLI version:

```sh
forge --version
node --version
npm view @codewithjuber/forgekit version
```

For setup failures, include the relevant `forge doctor` findings. For a surprising impact or routing result, include the smallest example that reproduces it. You can inspect the decision with `forge substrate` and its `--json` flag.

## Support policy

- **Free / best-effort:** GitHub issues and Discussions. This is a maintainer-led project —
  there is **no paid tier and no SLA**. Please be patient and include a reproduction.
- **Response expectation:** we aim for a first response within about a week; security reports
  are prioritized (~72h acknowledgement — see [SECURITY.md](./SECURITY.md)).
- **Not supported:** debugging your specific third-party tool/MCP setup, or private 1:1 help.
  Keep it in public issues/discussions so the answer helps the next person.

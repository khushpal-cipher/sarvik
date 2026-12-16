# Future

Build order, one item at a time:

1. Docs site
2. Integrations
3. Hosting on Fly
4. Live Sheets and S3 tests
5. Image inputs
6. Frontier models
7. EU and GDPR
8. Billing, last

## Planned, outside the build order

**Prompt compression.** This means shortening the prompt itself before it is sent. It is different from context compression, which drops context the request does not need. Context compression is already built: it only filters, keeping each passage word for word or leaving it out, and it never rewrites anything on purpose, because rewriting could change the meaning or lose exact wording a task has to quote. Prompt compression is a planned item and sits outside the build order above.

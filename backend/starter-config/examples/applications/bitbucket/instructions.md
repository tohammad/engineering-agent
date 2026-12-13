## Payments

- Use the Node version in `.nvmrc`. Install with `npm ci`.
- Amounts are integer minor units. Never use floating point for money.
- Every change to a webhook payload keeps the old fields until consumers have moved.
- `ledger` runs `go build ./...` and `go test ./...` in the changed module.

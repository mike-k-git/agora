ARG FOUNDRY_VERSION="v1.8.1"

FROM ghcr.io/foundry-rs/foundry:${FOUNDRY_VERSION}
WORKDIR /anvil
# --quiet: without it anvil prints the private keys and the mnemonic of its
# test accounts at start, and every RPC call; errors still print (#175).
ENTRYPOINT ["anvil", "--host", "0.0.0.0", "--quiet", "--max-persisted-states", "100000"]

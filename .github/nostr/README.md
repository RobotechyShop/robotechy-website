# RobotechyShop release announcements

Publishing a stable GitHub Release (v1.2.3 or 1.2.3) requests a public Nostr text note from RobotechyShop. Drafts, prereleases, tag pushes, deployment requests and internal builds do not announce. Create a GitHub Release after distribution or deployment succeeds. If a workflow creates the release using the default GitHub token, dispatch **RobotechyShop release note** from main with the exact tag.

Protect release tag creation and updates with a ruleset limited to trusted maintainers. A tag can supply its own workflow. Before granting environment access, verify the workflow revision as well as the release content. Do not configure secrets if these controls are unavailable.

Each repo needs its own protected GitHub environment named `nostr-releases`. Restrict it to release tags and main, and require a trusted reviewer. Configure two environment secrets using a separate Amber connection per repo.

- `NOSTR_RELEASE_CLIENT_KEY` is a new random Nostr client key encoded as 64 hex characters. Keep the backup in the Robotechy vault.
- `NOSTR_RELEASE_BUNKER_URI` is the corresponding Amber bunker URI with a secure relay. Treat the URI as a secret.

Use the pairing secret for the first run only. After accepting the connection, replace the URI with the same signer and relay parameters without the secret. Keep the client key unchanged.

Choose RobotechyShop in Amber and check the public key against the storefront. Allow only public key lookup and signing kind 1. Keep approval per note to review the exact text. Never use the merchant private key, the order processor connection or the Zapstore credentials. Revoke this connection in Amber if the client is compromised.

The job requires two relay acknowledgements and links the post in its run summary. If the signer is offline, rerun with the same tag and unchanged release notes. Unchanged input produces the same event ID. Editing highlights before retrying can create a second public post. No test publishes to live relays.

The website note links the public release and includes up to five short bullet points from its public body. To select specific bullets, enclose them between `<!-- public-nostr -->` and `<!-- end-public-nostr -->`.

The private app workflow pins this publisher to a reviewed commit. Update that pin after changes to the shared code. Its default post contains only the product, version, public shop URL and hashtags. Only an explicitly delimited public summary can add app highlights.

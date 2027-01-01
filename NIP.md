# Custom print requests

A submission sends a [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md)
kind 14 request to RobotechyShop. Its inner tags include `t=robotechy-print-request`
and a title. An optional encrypted STL uses a kind 15 reply with an `e` tag for
the summary. Only associate a file with a request from the same sender and recipient.
Rebuild the mesh before upload and validate it again before download.

For new submissions the private summary binds its reply via `model-x`,
the ciphertext SHA-256 digest from the attachment's `x` tag.
The encrypted kind 15 STL reply can include `t=robotechy-print-model`,
`filament` (full catalogue name), `infill` (integer percentage) and an optional
`preview` (256 × 192 baseline JPEG, at most 16,384 base64 characters).
These are private Robotechy extensions. Keep them off the outer wrap.
Clients can display the thumbnail offline. Treat it as an untrusted illustration.
On request, decrypt and verify the attached STL and build the PrusaSlicer 3MF
locally with those settings. Never infer settings from a newer draft or the
message text. Older files without settings still support STL download.

A guest uses a fresh signing identity and includes a reply email inside the request.
Retry reuses the unconfirmed envelopes. Discard cannot undo an accepted message.
Signed-in customers also receive encrypted copies. File keys and hashes stay inside
the encrypted messages. Blossom receives ciphertext under a temporary upload identity.

## Project sync

A save uses a [NIP-78](https://github.com/nostr-protocol/nips/blob/master/78.md)
kind 30078 application record inside a [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md)
seal and gift wrap. Each account gets its own independently encrypted envelope.
Only the routing tags `p` (recipient) and `k` (30078) are visible. The project
identifier, author, customer relationship and file keys stay inside the seal.
Timing and traffic patterns can still correlate activity. This is not a chat
message. No project database is written on the website or in the browser.

The inner `d` is `robotechy-print/<uuid>`. Its `p` identifies the shop for a
customer draft or the customer for a shop revision. The shop can also save
to itself. The inner tags contain `title`, `description`, `filament`,
`infill`, `ms` (Unix milliseconds) and the encrypted attachment tags from
kind 15 when a file exists. Content is the encrypted blob URL or empty.
Verify both signatures and the inner hash and author before displaying.

The outer 1059 events are regular events. Group verified records by customer
public key and project UUID across both authors. The customer is the other
party in a shop exchange, or the shop itself for its own designs. Keep each
distinct inner event ID once. Order versions by decreasing milliseconds,
then increasing inner event ID. The newest available version heads the list.
The history shows previous versions still available from the relays.

Opening and saving any version or uploading a shop revision keeps the project
UUID. Save as new and Send new project allocate fresh IDs. Encrypted envelopes
and files can remain on third-party services or become unavailable. Publishing
requires at least one relay acknowledgment per recipient.
No public or unencrypted fallback is used. Old experimental local drafts are
not automatically uploaded or deleted.

## Shop chat images

Both participants can attach a JPEG or PNG (up to 10 MB and 24 MP). The browser
re-encodes it as JPEG, removing the original filename and metadata. A temporary
signer uploads ciphertext. NIP-17 kind 15 carries the URL and encryption tags
inside the sealed message. Optional alt text holds the caption. The recipient
chooses whether to fetch the image. The temporary preview is scoped to the chat.

The current shop worker has the merchant key and can also read these messages.
A remote signer with general decryption permissions has the same exposure.

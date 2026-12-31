# Custom print requests

A submission sends a [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md)
kind 14 request to RobotechyShop. Its inner tags include `t=robotechy-print-request`
and a title. An optional encrypted STL uses a kind 15 reply with an `e` tag for
the summary. Only associate a file with a request from the same sender and recipient.
Rebuild the mesh before upload and validate it again before download.

A guest uses a fresh signing identity and includes a reply email inside the request.
Retry reuses the unconfirmed envelopes. Discard cannot undo an accepted message.
Signed-in customers also receive encrypted copies. File keys and hashes stay inside
the encrypted messages. Blossom receives ciphertext under a temporary upload identity.

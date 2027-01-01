import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

export interface DecryptedMessage extends NostrEvent {
  decryptedContent?: string;
  error?: string;
  /** Non-DM gift wrap we silently skip — an ignore, NOT an error (not counted). */
  ignored?: boolean;
  isSending?: boolean;
  clientFirstSeen?: number;
  decryptedEvent?: NostrEvent; // For NIP-17: the inner kind 14/15 event
  originalGiftWrapId?: string; // Store gift wrap ID for NIP-17 deduplication
}

interface NIP17ProcessingResult {
  processedMessage: DecryptedMessage;
  conversationPartner: string;
  sealEvent: NostrEvent; // Return the seal so we can cache it
}

export async function readGiftWrap(
  event: NostrEvent,
  user: { pubkey: string; signer: NostrSigner } | undefined,
  reportError: (error: Error) => void
): Promise<NIP17ProcessingResult> {
  // Application records are queried and verified separately. They must
  // never enter the chat cache or trigger signer prompts on inbox sync.
  if (event.tags.some(([k, v]) => k === 'k' && v === '30078')) {
    return {
      processedMessage: { ...event, content: '', decryptedContent: '', ignored: true },
      conversationPartner: event.pubkey,
      sealEvent: event,
    };
  }
  if (!user?.signer?.nip44) {
    return {
      processedMessage: {
        ...event,
        content: '',
        decryptedContent: '',
        error: 'No NIP-44 decryption available',
      },
      conversationPartner: event.pubkey,
      sealEvent: event, // Return the event itself as fallback
    };
  }

  try {
    // Decrypt using the ephemeral sender's pubkey (event.pubkey)
    const sealContent = await user.signer.nip44.decrypt(event.pubkey, event.content);
    const sealEvent = JSON.parse(sealContent) as NostrEvent;

    if (sealEvent.kind !== 13) {
      return {
        processedMessage: {
          ...event,
          content: '',
          decryptedContent: '',
          error: 'Invalid Seal format - expected kind 13',
        },
        conversationPartner: event.pubkey,
        sealEvent: event, // Return the gift wrap as fallback
      };
    }

    // Sender authentication. NOTE: canonical NIP-59 uses a SIGNED kind-13
    // seal, but this app makes an app-specific choice — its seal is built
    // without `id`/`sig` (only the gift wrap is signed, with an ephemeral
    // key). So we do NOT signature-verify the seal (a previous
    // verifyEvent(sealEvent) here rejected EVERY message). Instead, auth
    // relies on NIP-44 decrypt + pubkey binding: the seal content is
    // encrypted with the real sender's key, so it only decrypts when keyed
    // to the genuine `sealEvent.pubkey` (a forged pubkey fails), and the
    // rumor↔seal pubkey match below rejects any remaining spoof.
    const messageContent = await user.signer.nip44.decrypt(sealEvent.pubkey, sealEvent.content);
    const messageEvent = JSON.parse(messageContent) as NostrEvent;

    // Authenticate the sender: in NIP-59 the seal (kind 13) pubkey is the
    // authenticated sender, so the inner rumor's pubkey MUST match the seal's
    // pubkey. A mismatch means the rumor's `pubkey` was forged (spoofing) -
    // reject the message and don't surface it.
    if (messageEvent.pubkey !== sealEvent.pubkey) {
      return {
        processedMessage: {
          ...event,
          content: '',
          decryptedContent: '',
          error: 'Sender not authenticated - inner rumor pubkey does not match seal pubkey',
        },
        conversationPartner: event.pubkey,
        sealEvent, // Return the seal
      };
    }

    // Accept kind 14 (text), 15 (files/attachments), and the Gamma Markets
    // commerce rumors: kind 16 (order/payment-request/status/shipping) and
    // kind 17 (payment receipt). The full inner event (incl. tags) is exposed
    // via decryptedEvent so callers can read structured commerce data.
    const SUPPORTED_INNER_KINDS = [14, 15, 16, 17];
    if (!SUPPORTED_INNER_KINDS.includes(messageEvent.kind)) {
      // Non-DM inner kinds (e.g. kind 7 reactions) are common relay noise —
      // not an error. Return `ignored` (not `error`) so callers skip silently
      // without logging or incrementing the NIP-17 error counter.
      return {
        processedMessage: {
          ...event,
          content: '',
          decryptedContent: '',
          ignored: true,
        },
        conversationPartner: event.pubkey,
        sealEvent, // Return the seal
      };
    }

    let conversationPartner: string;
    if (sealEvent.pubkey === user.pubkey) {
      const recipient = messageEvent.tags.find(([name]) => name === 'p')?.[1];
      if (!recipient || recipient === user.pubkey) {
        return {
          processedMessage: {
            ...event,
            content: '',
            decryptedContent: '',
            error: 'Invalid recipient - malformed p tag',
          },
          conversationPartner: event.pubkey,
          sealEvent, // Return the seal
        };
      } else {
        conversationPartner = recipient;
      }
    } else {
      conversationPartner = sealEvent.pubkey;
    }

    return {
      processedMessage: {
        ...messageEvent,
        // Legacy messages may omit the inner id. Never use private content as an id.
        id: messageEvent.id || event.id,
        decryptedContent: messageEvent.content, // Plaintext from inner message
      },
      conversationPartner,
      sealEvent, // Return the seal (kind 13) for storage
    };
  } catch {
    reportError(new Error('Failed to process NIP-17 gift wrap'));
    return {
      processedMessage: {
        ...event,
        content: '',
        decryptedContent: '',
        error: 'Failed to decrypt or parse NIP-17 message',
      },
      conversationPartner: event.pubkey,
      sealEvent: event, // Return the gift wrap as fallback
    };
  }
}

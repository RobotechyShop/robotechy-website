import { useUploadFile } from '@/hooks/useUploadFile';
import { uploadChatImage } from '@/lib/chatImage';
import { ChatImage } from './ChatImage';
import { ImagePlus } from 'lucide-react';
import { useMemo, useState, useRef, useEffect, useCallback, memo } from 'react';
import { useConversationMessages } from '@/hooks/useConversationMessages';
import { useDMContext } from '@/hooks/useDMContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { genUserName } from '@/lib/genUserName';
import { MESSAGE_PROTOCOL, PROTOCOL_MODE, type MessageProtocol } from '@/lib/dmConstants';
import { formatConversationTime, formatFullDateTime } from '@/lib/dmUtils';
import { parseCommerceAmount } from '@/lib/gammaOrderUtils';
import { printFolders } from '@/lib/print/inbox';
import { printOwner } from '@/lib/print/owner';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ArrowLeft, Send, Loader2, AlertTriangle, Key, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NoteContent } from '@/components/NoteContent';
import { ModelDownload } from '@/components/print/ModelDownload';
import { InvoicePayButton } from '@/components/dm/InvoicePayButton';
import { useToast } from '@/hooks/useToast';
import type { NostrEvent } from '@nostrify/nostrify';

interface DMChatAreaProps {
  guestEmail?: string;
  hideHeader?: boolean;
  pubkey: string | null;
  onBack?: () => void;
  className?: string;
  /**
   * When set, the order/receipt card whose `order` tag matches this id is
   * visually highlighted (e.g. when arriving from order confirmation).
   */
  highlightOrderId?: string | null;
}

// Gamma Markets commerce rumor kinds that render as cards instead of plain text.
const COMMERCE_KINDS = new Set([16, 17]);

/**
 * Render a NIP-17 gift-wrapped commerce event (inner kind 16/17) as a compact
 * card. Reads the structured Gamma Markets tags from the inner rumor.
 */
const CommerceCard = ({
  event,
  isHighlighted,
  outgoing,
}: {
  event: NostrEvent;
  isHighlighted?: boolean;
  outgoing: boolean;
}) => {
  const getTag = (name: string) => event.tags.find((t) => t[0] === name)?.[1];

  const orderId = getTag('order');
  const orderShort = orderId ? orderId.slice(0, 8) : undefined;
  // `amount` is untrusted tag input: only render it when it parses to a finite,
  // non-negative number, otherwise omit the line entirely (never show "NaN sats").
  const amount = event.pubkey === printOwner() ? parseCommerceAmount(getTag('amount')) : undefined;
  const status = getTag('status');
  const type = getTag('type');
  const paymentTag = event.tags.find((t) => t[0] === 'payment');
  const invoice = paymentTag?.[2];
  const customerOrder =
    !outgoing && event.kind === 16 && type === '1' && getTag('p') === printOwner();
  const items = customerOrder ? event.tags.filter(([name]) => name === 'item') : [];

  let title = '🧾 Receipt';
  if (event.kind === 16) {
    switch (type) {
      case '1':
        title = '🛒 Order Placed';
        break;
      case '2':
        title = '💳 Payment Request';
        break;
      case '3':
        title = '📋 Status Update';
        break;
      case '4':
        title = '🚚 Shipping';
        break;
      default:
        title = '📦 Order Update';
    }
  }

  return (
    <div
      className={cn(
        'text-sm space-y-0.5',
        isHighlighted && 'ring-2 ring-robotechy-green rounded-md -m-1 p-1'
      )}
    >
      <p className="font-semibold">{title}</p>
      {orderShort && <p className="opacity-80">Order #{orderShort}</p>}
      {customerOrder &&
        items.map(([, reference, quantity], index) => (
          <p key={index} className="break-words">
            {quantity} × {reference?.replace('30402:' + printOwner() + ':', '')}
          </p>
        ))}
      {amount !== undefined && <p className="opacity-80">{amount.toLocaleString()} sats</p>}
      {status && event.pubkey === printOwner() && <p className="opacity-80">Status: {status}</p>}
      {customerOrder && (getTag('address') || getTag('email') || getTag('phone')) && (
        <details className="py-1">
          <summary className="cursor-pointer font-medium">Delivery and contact details</summary>
          <p className="whitespace-pre-wrap break-words">{getTag('address')}</p>
          <p className="break-all">{getTag('email')}</p>
          <p className="break-all">{getTag('phone')}</p>
        </details>
      )}
      {invoice &&
        (!outgoing && event.pubkey === printOwner() && event.kind === 16 && type === '2' ? (
          // Payment Request: offer a real Pay affordance (wallet + QR), not just
          // a truncated invoice string.
          <InvoicePayButton invoice={invoice} amountSats={amount} />
        ) : (
          <p className="opacity-80 font-mono text-xs break-all">⚡ {invoice.slice(0, 28)}…</p>
        ))}
      {event.content && (
        <p className="whitespace-pre-wrap break-words opacity-90 pt-1">{event.content}</p>
      )}
    </div>
  );
};

const MessageBubble = memo(
  ({
    message,
    isFromCurrentUser,
    highlightOrderId,
  }: {
    message: {
      id: string;
      pubkey: string;
      kind: number;
      tags: string[][];
      decryptedContent?: string;
      decryptedEvent?: NostrEvent;
      error?: string;
      created_at: number;
      isSending?: boolean;
    };
    isFromCurrentUser: boolean;
    highlightOrderId?: string | null;
  }) => {
    // For NIP-17, use inner message kind (14/15); for NIP-04, use message kind (4)
    const actualKind = message.decryptedEvent?.kind || message.kind;
    const isNIP4Message = message.kind === 4;
    const isFileAttachment = actualKind === 15; // Kind 15 = files/attachments
    const isCommerce = COMMERCE_KINDS.has(actualKind); // Kind 16/17 = order/receipt
    const isHighlightedOrder = Boolean(
      isCommerce &&
      highlightOrderId &&
      (message.decryptedEvent || message).tags.some(
        (t) => t[0] === 'order' && t[1] === highlightOrderId
      )
    );

    // Create a NostrEvent object for NoteContent (only used for kind 15)
    // For NIP-17 file attachments, use the decryptedEvent which has the actual tags
    const messageEvent: NostrEvent = message.decryptedEvent || {
      id: message.id,
      pubkey: message.pubkey,
      created_at: message.created_at,
      kind: message.kind,
      tags: message.tags,
      content: message.decryptedContent || '',
      sig: '', // Not needed for display
    };

    return (
      <div
        data-highlighted-order={isHighlightedOrder || undefined}
        className={cn('flex mb-4', isFromCurrentUser ? 'justify-end' : 'justify-start')}
      >
        <div
          className={cn(
            'rounded-lg px-4 py-2',
            // Commerce cards use a consistent width so the order/payment/receipt
            // cards line up; plain chat bubbles still hug their content.
            isCommerce ? 'w-72 max-w-[85%]' : 'max-w-[70%]',
            isFromCurrentUser ? 'bg-primary text-primary-foreground' : 'bg-muted'
          )}
        >
          {message.error ? (
            <Tooltip delayDuration={200}>
              <TooltipTrigger asChild>
                <p className="text-sm italic opacity-70 cursor-help">🔒 Failed to decrypt</p>
              </TooltipTrigger>
              <TooltipContent>
                <p className="text-xs">{message.error}</p>
              </TooltipContent>
            </Tooltip>
          ) : isCommerce ? (
            // Kind 16/17: Render gift-wrapped commerce events (order, payment
            // request, status, shipping, receipt) as a structured card.
            <CommerceCard
              event={messageEvent}
              isHighlighted={isHighlightedOrder}
              outgoing={isFromCurrentUser}
            />
          ) : isFileAttachment &&
            messageEvent.tags.some(
              ([key, value]) => key === 'file-type' && value === 'image/jpeg'
            ) ? (
            <ChatImage key={messageEvent.id} event={messageEvent} />
          ) : isFileAttachment &&
            messageEvent.tags.some(
              ([key, value]) => key === 'file-type' && value === 'model/stl'
            ) ? (
            <>
              <p className="mb-1 text-sm break-words">
                {messageEvent.tags.find(([tag]) => tag === 'title')?.[1] || 'STL attachment'}
              </p>
              <ModelDownload event={messageEvent} />
            </>
          ) : isFileAttachment ? (
            // Kind 15: Use NoteContent to render files/media with imeta tags
            <div className="text-sm">
              <NoteContent event={messageEvent} className="whitespace-pre-wrap break-words" />
            </div>
          ) : (
            // Kind 4 (NIP-04) and Kind 14 (NIP-17 text): Display plain text
            <p className="text-sm whitespace-pre-wrap break-words">{message.decryptedContent}</p>
          )}
          <div className="flex items-center justify-end gap-2 mt-1">
            <TooltipProvider>
              <Tooltip delayDuration={200}>
                <TooltipTrigger asChild>
                  <span
                    className={cn(
                      'text-xs opacity-70 cursor-default',
                      isFromCurrentUser ? 'text-primary-foreground' : 'text-muted-foreground'
                    )}
                  >
                    {formatConversationTime(message.created_at)}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <p className="text-xs">{formatFullDateTime(message.created_at)}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>

            <TooltipProvider>
              <Tooltip delayDuration={200}>
                <TooltipTrigger asChild>
                  <span
                    className={cn(
                      'flex-shrink-0 opacity-50',
                      isFromCurrentUser ? 'text-primary-foreground' : 'text-muted-foreground'
                    )}
                  >
                    {message.kind === 4 ? (
                      <Key className="h-3 w-3" />
                    ) : (
                      <ShieldCheck className="h-3 w-3" />
                    )}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <p className="text-xs">
                    {actualKind === 4 && 'NIP-04 Kind 4 (Legacy DM)'}
                    {actualKind === 14 && 'NIP-17 Kind 14 (Private Message)'}
                    {actualKind === 15 && 'NIP-17 Kind 15 (Media)'}
                    {actualKind === 16 && 'Gamma Kind 16 (Order / Commerce, via NIP-17)'}
                    {actualKind === 17 && 'Gamma Kind 17 (Payment Receipt, via NIP-17)'}
                    {![4, 14, 15, 16, 17].includes(actualKind) && `Kind ${actualKind}`}
                  </p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            {isNIP4Message && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex-shrink-0">
                      <AlertTriangle className="h-3 w-3 text-yellow-600 dark:text-yellow-500" />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="text-xs">Uses outdated NIP-04 encryption</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
            {message.isSending && <Loader2 className="h-3 w-3 animate-spin opacity-70" />}
          </div>
        </div>
      </div>
    );
  }
);

MessageBubble.displayName = 'MessageBubble';

const ChatHeader = ({ pubkey, onBack }: { pubkey: string; onBack?: () => void }) => {
  const author = useAuthor(pubkey);
  const metadata = author.data?.metadata;

  const displayName = metadata?.name || genUserName(pubkey);
  const avatarUrl = metadata?.picture;
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <div className="p-4 border-b flex items-center gap-3">
      {onBack && (
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="Back to conversations">
          <ArrowLeft className="h-5 w-5" />
        </Button>
      )}

      <Avatar className="h-10 w-10">
        <AvatarImage src={avatarUrl} alt={displayName} />
        <AvatarFallback>{initials}</AvatarFallback>
      </Avatar>

      <div className="flex-1 min-w-0">
        <h2 className="font-semibold truncate">{displayName}</h2>
        {metadata?.nip05 && (
          <p className="text-xs text-muted-foreground truncate">{metadata.nip05}</p>
        )}
      </div>
    </div>
  );
};

const EmptyState = ({ isLoading }: { isLoading: boolean }) => {
  return (
    <div className="h-full flex items-center justify-center p-8">
      <div className="text-center text-muted-foreground max-w-sm">
        {isLoading ? (
          <>
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4" />
            <p className="text-sm">Loading conversations...</p>
            <p className="text-xs mt-2">Fetching encrypted messages from relays</p>
          </>
        ) : (
          <>
            <p className="text-sm">Select a conversation to start messaging</p>
            <p className="text-xs mt-2">Your messages are encrypted and stored locally</p>
          </>
        )}
      </div>
    </div>
  );
};

export const DMChatArea = ({
  pubkey,
  onBack,
  className,
  highlightOrderId,
  guestEmail: suppliedEmail,
  hideHeader,
}: DMChatAreaProps) => {
  const { user } = useCurrentUser();
  const { sendMessage, protocolMode, isLoading, messages: threads } = useDMContext();
  const guestEmail = useMemo(() => {
    if (suppliedEmail || !pubkey || user?.pubkey !== printOwner()) return suppliedEmail;
    const conversation = threads.get(pubkey);
    if (!conversation) return;
    const items = printFolders(new Map([[pubkey, conversation]]), printOwner()).get(pubkey);
    return items?.every((item) => item.guest) ? items[0]?.guest : undefined;
  }, [suppliedEmail, pubkey, user?.pubkey, threads]);
  const { messages, hasMoreMessages, loadEarlierMessages } = useConversationMessages(
    pubkey || '',
    highlightOrderId
  );
  const { toast } = useToast();

  const { mutateAsync: upload } = useUploadFile({ ephemeral: true });
  const [messageText, setMessageText] = useState('');
  // Keep the uploaded ciphertext reference only for retries of this draft.
  const [draft, setDraft] = useState<{
    file: File;
    sender: string;
    recipient: string;
    uploaded?: Awaited<ReturnType<typeof uploadChatImage>>;
  }>();
  const image =
    draft && draft.sender === user?.pubkey && draft.recipient === pubkey ? draft.file : undefined;
  useEffect(() => {
    setDraft(undefined);
    setMessageText('');
  }, [pubkey, user?.pubkey]);
  const imageInput = useRef<HTMLInputElement>(null);
  const [imageURL, setImageURL] = useState('');
  useEffect(() => {
    if (!image) {
      setImageURL('');
      return;
    }
    const url = URL.createObjectURL(image);
    setImageURL(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  const [isSending, setIsSending] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Determine default protocol based on mode
  const getDefaultProtocol = () => {
    if (protocolMode === PROTOCOL_MODE.NIP04_ONLY) return MESSAGE_PROTOCOL.NIP04;
    if (protocolMode === PROTOCOL_MODE.NIP17_ONLY) return MESSAGE_PROTOCOL.NIP17;
    if (protocolMode === PROTOCOL_MODE.NIP04_OR_NIP17) return MESSAGE_PROTOCOL.NIP17;
    // Fallback to NIP-17 for any unexpected mode
    return MESSAGE_PROTOCOL.NIP17;
  };

  const [selectedProtocol, setSelectedProtocol] = useState<MessageProtocol>(getDefaultProtocol());
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  // Determine if selection is allowed
  const allowSelection = protocolMode === PROTOCOL_MODE.NIP04_OR_NIP17;

  const focusedOrder = useRef<string | null>(null);
  // Jump to a selected order once, then resume normal chat scrolling.
  useEffect(() => {
    if (scrollAreaRef.current) {
      const scrollContainer = scrollAreaRef.current.querySelector(
        '[data-radix-scroll-area-viewport]'
      );
      if (scrollContainer) {
        if (highlightOrderId && focusedOrder.current !== highlightOrderId) {
          const cards = scrollContainer.querySelectorAll('[data-highlighted-order]');
          const latest = cards[cards.length - 1];
          if (latest) {
            focusedOrder.current = highlightOrderId;
            latest.scrollIntoView({ block: 'center' });
            return;
          }
        }
        scrollContainer.scrollTop = scrollContainer.scrollHeight;
      }
    }
  }, [highlightOrderId, messages.length]);

  const handleSend = useCallback(async () => {
    if (isSending || (!messageText.trim() && !image) || !pubkey || !user) return;

    setIsSending(true);
    try {
      if (image && draft) {
        if (!user.signer.nip44) throw Error('NIP-44 signer required');
        const attachment = draft.uploaded ?? (await uploadChatImage(image, upload));
        if (!draft.uploaded)
          setDraft((current) => (current === draft ? { ...draft, uploaded: attachment } : current));
        const caption = messageText.trim();
        await sendMessage({
          recipientPubkey: pubkey,
          protocol: MESSAGE_PROTOCOL.NIP17,
          rumorKind: 15,
          content: attachment.content,
          rumorTags: [...attachment.tags, ...(caption ? [['alt', caption]] : [])],
        });
        setDraft(undefined);
      } else
        await sendMessage({
          recipientPubkey: pubkey,
          content: messageText.trim(),
          protocol: selectedProtocol,
        });
      setMessageText('');
    } catch {
      console.error('Failed to send message');
      toast({
        title: 'Failed to send message',
        description: image
          ? 'Check your connection, signer and image (JPEG or PNG up to 10 MB and 24 megapixels).'
          : 'Check your connection and signer, then try again.',
        variant: 'destructive',
      });
    } finally {
      setIsSending(false);
    }
  }, [
    messageText,
    pubkey,
    user,
    sendMessage,
    selectedProtocol,
    toast,
    draft,
    image,
    upload,
    isSending,
  ]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
  );

  const handleLoadMore = useCallback(async () => {
    if (!scrollAreaRef.current || isLoadingMore) return;

    const scrollContainer = scrollAreaRef.current.querySelector(
      '[data-radix-scroll-area-viewport]'
    );
    if (!scrollContainer) return;

    // Store current scroll position and height
    const previousScrollHeight = scrollContainer.scrollHeight;
    const previousScrollTop = scrollContainer.scrollTop;

    setIsLoadingMore(true);

    // Load more messages
    loadEarlierMessages();

    // Wait for DOM to update, then restore relative scroll position
    setTimeout(() => {
      if (scrollContainer) {
        const newScrollHeight = scrollContainer.scrollHeight;
        const heightDifference = newScrollHeight - previousScrollHeight;
        scrollContainer.scrollTop = previousScrollTop + heightDifference;
      }
      setIsLoadingMore(false);
    }, 0);
  }, [loadEarlierMessages, isLoadingMore]);

  if (!pubkey) {
    return (
      <Card className={cn('h-full', className)}>
        <EmptyState isLoading={isLoading} />
      </Card>
    );
  }

  if (!user) {
    return (
      <Card className={cn('h-full flex items-center justify-center', className)}>
        <div className="text-center text-muted-foreground">
          <p className="text-sm">Please log in to view messages</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className={cn('h-full flex flex-col', className)}>
      {!hideHeader && <ChatHeader pubkey={pubkey} onBack={onBack} />}

      <ScrollArea ref={scrollAreaRef} className="flex-1 p-4">
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-muted-foreground">
              <p className="text-sm">No messages yet</p>
              <p className="text-xs mt-1">Send a message to start the conversation</p>
            </div>
          </div>
        ) : (
          <div>
            {hasMoreMessages && (
              <div className="flex justify-center mb-4">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleLoadMore}
                  disabled={isLoadingMore}
                  className="text-xs"
                >
                  {isLoadingMore ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin mr-2" />
                      Loading...
                    </>
                  ) : (
                    'Load Earlier Messages'
                  )}
                </Button>
              </div>
            )}
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                isFromCurrentUser={message.pubkey === user.pubkey}
                highlightOrderId={highlightOrderId}
              />
            ))}
          </div>
        )}
      </ScrollArea>

      {guestEmail ? (
        <p className="p-4 border-t text-sm break-words">
          Guest request · Reply by email to {guestEmail}
        </p>
      ) : (
        <div className="p-4 border-t">
          <input
            type="file"
            hidden
            ref={imageInput}
            aria-label="Image attachment"
            accept="image/png,image/jpeg"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              if (
                !['image/jpeg', 'image/png'].includes(file.type) ||
                file.size > 10 * 1024 * 1024
              ) {
                toast({ title: 'Choose a JPEG or PNG up to 10 MB', variant: 'destructive' });
                return;
              }
              if (!user || !pubkey) return;
              setDraft({ file, sender: user.pubkey, recipient: pubkey });
              setSelectedProtocol(MESSAGE_PROTOCOL.NIP17);
            }}
          />
          {image && (
            <div className="flex gap-2 items-center pb-2 text-xs">
              {imageURL && (
                <img
                  alt="Selected attachment"
                  className="size-14 object-cover rounded"
                  src={imageURL}
                />
              )}
              <span>Encrypted image · NIP-17</span>
              <button
                className="underline ml-auto"
                type="button"
                disabled={isSending}
                onClick={() => setDraft(undefined)}
              >
                Remove image
              </button>
            </div>
          )}
          <div className="flex gap-2">
            <Textarea
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type a message... (Enter to send, Shift+Enter for new line)"
              className="min-h-[80px] resize-none"
              disabled={isSending}
            />
            <div className="flex flex-col gap-2">
              <Button
                onClick={handleSend}
                aria-label="Send message"
                disabled={(!messageText.trim() && !image) || isSending}
                size="icon"
                className="h-[44px] w-[90px]"
              >
                {isSending ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Send className="h-5 w-5" />
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-9 w-[90px]"
                disabled={isSending}
                onClick={() => imageInput.current?.click()}
                aria-label="Attach image"
                title="Attach a JPEG or PNG (up to 10 MB)"
              >
                <ImagePlus className="size-4" />
                Image
              </Button>
              <Select
                value={selectedProtocol}
                onValueChange={(value) => setSelectedProtocol(value as MessageProtocol)}
                disabled={!allowSelection || !!image || isSending}
              >
                <SelectTrigger className="h-[32px] w-[90px] text-xs px-2">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={MESSAGE_PROTOCOL.NIP17} className="text-xs">
                    NIP-17
                  </SelectItem>
                  <SelectItem value={MESSAGE_PROTOCOL.NIP04} className="text-xs">
                    NIP-04
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
};

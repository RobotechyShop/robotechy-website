import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDMContext } from '@/hooks/useDMContext';
import { ORDER_PROCESS_KIND, PAYMENT_RECEIPT_KIND } from '@/lib/gammaOrderUtils';

const MESSAGES_PER_PAGE = 25;

/**
 * Hook to access paginated messages for a specific conversation.
 *
 * Returns the most recent messages (default 25) with the ability to load earlier messages.
 * Automatically resets to default page size when switching conversations.
 *
 * @example
 * ```tsx
 * import { useConversationMessages } from '@/contexts/DMContext';
 *
 * function MessageThread({ recipientPubkey }: { recipientPubkey: string }) {
 *   const {
 *     messages,
 *     hasMoreMessages,
 *     loadEarlierMessages,
 *     totalCount
 *   } = useConversationMessages(recipientPubkey);
 *
 *   return (
 *     <div>
 *       {hasMoreMessages && (
 *         <button onClick={loadEarlierMessages}>
 *           Load Earlier ({totalCount - messages.length} more)
 *         </button>
 *       )}
 *       {messages.map(msg => (
 *         <div key={msg.id}>{msg.decryptedContent}</div>
 *       ))}
 *     </div>
 *   );
 * }
 * ```
 *
 * @param conversationId - The pubkey of the conversation participant
 * @returns Paginated message data with loading function
 */
export function useConversationMessages(conversationId: string, orderId?: string | null) {
  const { messages: allMessages } = useDMContext();
  const [extraCount, setExtraCount] = useState(0);

  const result = useMemo(() => {
    const conversationData = allMessages.get(conversationId);

    if (!conversationData) {
      return {
        messages: [],
        hasMoreMessages: false,
        totalCount: 0,
        lastMessage: null,
        lastActivity: 0,
      };
    }

    const totalMessages = conversationData.messages.length;
    // Include an older order selected from My Orders even when it's outside the latest page.
    let start = Math.max(0, totalMessages - MESSAGES_PER_PAGE);
    if (orderId) {
      for (let i = totalMessages - 1; i >= 0; i--) {
        const event = conversationData.messages[i].decryptedEvent;
        if (
          event &&
          (event.kind === ORDER_PROCESS_KIND || event.kind === PAYMENT_RECEIPT_KIND) &&
          event.tags.some(([name, value]) => name === 'order' && value === orderId)
        ) {
          start = Math.min(start, i);
          break;
        }
      }
    }
    start = Math.max(0, start - extraCount);

    return {
      messages: conversationData.messages.slice(start),
      hasMoreMessages: start > 0,
      totalCount: totalMessages,
      lastMessage: conversationData.lastMessage,
      lastActivity: conversationData.lastActivity,
    };
  }, [allMessages, conversationId, orderId, extraCount]);

  const loadEarlierMessages = useCallback(() => {
    setExtraCount((prev) => prev + MESSAGES_PER_PAGE);
  }, []);

  // Reset visible count when conversation changes
  useEffect(() => {
    setExtraCount(0);
  }, [conversationId, orderId]);

  return {
    ...result,
    loadEarlierMessages,
  };
}

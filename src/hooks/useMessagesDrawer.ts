import { createContext, useCallback, useContext, useMemo, useState } from 'react';

export interface MessagesDrawerContextType {
  /** Whether the Messages drawer is currently open. */
  isOpen: boolean;
  /** Directly control the drawer open state (used by the Sheet). */
  setIsOpen: (open: boolean) => void;
  /**
   * Open the Messages drawer focused on the shop conversation. An optional
   * orderId highlights the matching order/receipt card in the thread.
   */
  openMessages: (orderId?: string, customerPubkey?: string) => void;
  customerPubkey: string | null;
  /** Order id to highlight in the thread, if the drawer was opened for one. */
  focusOrderId: string | null;
}

export const MessagesDrawerContext = createContext<MessagesDrawerContextType | null>(null);

export function useMessagesDrawerInternal(): MessagesDrawerContextType {
  const [isOpen, setIsOpenState] = useState(false);
  const [focusOrderId, setFocusOrderId] = useState<string | null>(null);
  const [customerPubkey, setCustomerPubkey] = useState<string | null>(null);

  const openMessages = useCallback((orderId?: string, customer?: string) => {
    setFocusOrderId(orderId ?? null);
    setCustomerPubkey(customer ?? null);
    setIsOpenState(true);
  }, []);

  const setIsOpen = useCallback((open: boolean) => {
    setIsOpenState(open);
    if (!open) {
      setFocusOrderId(null);
      setCustomerPubkey(null);
    }
  }, []);

  return useMemo(
    () => ({ isOpen, setIsOpen, openMessages, focusOrderId, customerPubkey }),
    [isOpen, setIsOpen, openMessages, focusOrderId, customerPubkey]
  );
}

export function useMessagesDrawer(): MessagesDrawerContextType {
  const context = useContext(MessagesDrawerContext);
  if (!context) {
    throw new Error('useMessagesDrawer must be used within a MessagesDrawerProvider');
  }
  return context;
}

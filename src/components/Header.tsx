import { Home, BookOpen, Printer, Mail, ShoppingCart, Sun, Moon, Monitor } from 'lucide-react';
import { LoginArea } from '@/components/auth/LoginArea';
import { CartDrawer } from '@/components/cart/CartDrawer';
import { useCart } from '@/hooks/useCart';
import { useTheme } from '@/hooks/useTheme';
import { useMessagesDrawer } from '@/hooks/useMessagesDrawer';
import type { Theme } from '@/contexts/AppContext';
import { nip19 } from 'nostr-tools';

// True only when VITE_MERCHANT_NPUB actually decodes as an npub. An invalid value
// falls back to the production merchant (see useProducts), so it must NOT light
// the TEST badge — otherwise the badge would falsely signal a non-live shop.
function isValidNpub(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return nip19.decode(value).type === 'npub';
  } catch {
    return false;
  }
}

// Test-mode flag: explicit VITE_TEST_MODE, or a valid VITE_MERCHANT_NPUB override
// (e.g. via .env.test). Drives the "TEST" badge so it's obvious you're not live.
const TEST_MODE =
  import.meta.env.VITE_TEST_MODE === 'true' || isValidNpub(import.meta.env.VITE_MERCHANT_NPUB);

export function Header() {
  const { theme, setTheme } = useTheme();
  const { openMessages } = useMessagesDrawer();
  const { totalItems, setIsOpen: setCartOpen } = useCart();

  const cycleTheme = () => {
    const themes: Theme[] = ['light', 'dark', 'system'];
    const currentIndex = themes.indexOf(theme);
    const nextIndex = (currentIndex + 1) % themes.length;
    setTheme(themes[nextIndex]);
  };

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'system' ? Monitor : Sun;

  return (
    <header className="border-b bg-white dark:bg-neutral-900 sticky top-0 z-50 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-y-1 py-2 md:h-20 md:flex-nowrap md:py-0">
          <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
            <a href="/" className="min-w-0">
              <img
                src="/images/robotechy-logo-300x300.png"
                alt="Robotechy"
                className="h-7 md:h-8 object-contain"
              />
            </a>
            {TEST_MODE && (
              <span className="rounded bg-fuchsia-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                TEST
              </span>
            )}
          </div>
          <nav className="order-last flex w-full items-center justify-between text-sm font-medium md:order-none md:w-auto md:gap-2 md:mr-2">
            <a
              href="/"
              className="p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title="Home"
            >
              <Home className="h-5 w-5" />
            </a>
            <a
              href="/story"
              className="p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title="Story"
              aria-label="Story"
            >
              <BookOpen className="h-5 w-5" />
            </a>
            <a
              href="/custom-3d-prints"
              className="p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title="Custom 3D prints"
              aria-label="Custom 3D prints"
            >
              <Printer className="h-5 w-5" />
            </a>
            <button
              type="button"
              onClick={() => openMessages()}
              className="p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title="Messages"
              aria-label="Messages"
            >
              <Mail className="h-5 w-5" />
            </button>
            {/* Cart: opens the CartDrawer (mounted below, so the cart is
                reachable from EVERY page with a header — previously the drawer
                only existed on the product page and this button did nothing). */}
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="relative p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title="Cart"
              aria-label={`Shopping cart with ${totalItems} item${totalItems === 1 ? '' : 's'}`}
            >
              <ShoppingCart className="h-5 w-5" />
              {totalItems > 0 && (
                <span className="absolute -top-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-robotechy-orange text-xs font-bold text-white">
                  {totalItems > 99 ? '99+' : totalItems}
                </span>
              )}
            </button>
            <button
              onClick={cycleTheme}
              className="p-2 text-sage-700 hover:text-robotechy-green-dark dark:text-sage-300 dark:hover:text-robotechy-green-dark transition-colors"
              title={`Theme: ${theme}`}
            >
              <ThemeIcon className="h-5 w-5" />
            </button>
          </nav>
          <LoginArea className="max-w-60 max-md:[&>div]:gap-1 max-md:[&_button]:px-2 max-md:[&_button]:gap-1" />
        </div>
      </div>

      {/* The cart drawer lives with its trigger so it exists on every page. */}
      <CartDrawer />
    </header>
  );
}

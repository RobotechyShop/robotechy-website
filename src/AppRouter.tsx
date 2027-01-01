import { lazy } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ScrollToTop } from './components/ScrollToTop';

import Index from './pages/Index';
import { NIP19Page } from './pages/NIP19Page';
import NotFound from './pages/NotFound';
import Story from './pages/Story';
import PrivacyPolicy from './pages/PrivacyPolicy';
import RefundPolicy from './pages/RefundPolicy';
import ShippingPolicy from './pages/ShippingPolicy';
import TermsOfService from './pages/TermsOfService';

const MyCustomers = lazy(() => import('./pages/MyCustomers'));
const Custom3DPrints = lazy(() => import('./pages/Custom3DPrints'));

export function AppRouter() {
  return (
    // react-router 7: the v7_* future flags are the defaults now and the
    // `future` prop is gone.
    <BrowserRouter>
      <ScrollToTop />
      <Routes>
        <Route path="/" element={<Index />} />
        <Route path="/story" element={<Story />} />
        <Route path="/my-customers" element={<MyCustomers />} />
        <Route path="/custom-3d-prints" element={<Custom3DPrints />} />
        <Route path="/privacy-policy" element={<PrivacyPolicy />} />
        <Route path="/refund-policy" element={<RefundPolicy />} />
        <Route path="/shipping-policy" element={<ShippingPolicy />} />
        <Route path="/terms-of-service" element={<TermsOfService />} />
        {/* NIP-19 route for npub1, note1, naddr1, nevent1, nprofile1 */}
        <Route path="/:nip19" element={<NIP19Page />} />
        {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  );
}
export default AppRouter;

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ShippingForm } from './ShippingForm';

it('blocks checkout without rates, sends the selected published reference and clears it on removal', async () => {
  const onSubmit = vi.fn();
  const props = { onSubmit, isSubmitting: false, subtotal: 12 };
  const option = {
    id: 'postal',
    title: 'Parcel',
    pubkey: 'shop',
    price: { amount: '5.00', currency: 'GBP' },
    countries: ['GB', 'US'],
    regions: [],
  };
  const { rerender } = render(<ShippingForm {...props} shippingOptions={[]} />);
  const submit = screen.getByRole('button', { name: 'Place Order' });
  expect(submit).toBeDisabled();
  expect(screen.getByTestId('no-published-shipping')).toBeInTheDocument();
  rerender(<ShippingForm {...props} shippingOptions={[option]} optionsLoading />);
  expect(submit).toBeDisabled();
  rerender(<ShippingForm {...props} shippingOptions={[option]} />);
  await waitFor(() => expect(submit).toBeEnabled());
  expect(screen.getByTestId('order-totals')).toHaveTextContent('£17.00');
  fireEvent.click(submit);
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        shippingRef: '30406:shop:postal',
        shippingCost: 5,
        shippingCurrency: 'GBP',
      })
    )
  );
  rerender(<ShippingForm {...props} shippingOptions={[]} />);
  expect(submit).toBeDisabled();
  expect(screen.getByTestId('order-totals')).not.toHaveTextContent('£17.00');
});

import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { defaultFilament, filaments } from '@/lib/print/estimate';
import { downloadModel } from '@/lib/print/attachment';
import { ModelDownload } from './ModelDownload';

vi.mock('@/lib/print/attachment', () => ({ downloadModel: vi.fn() }));

it('passes only the selected revision and its own settings to the exporter', async () => {
  const latest = { id: 'current' } as NostrEvent;
  const earlier = { id: 'previous' } as NostrEvent;
  const { rerender } = render(
    <ModelDownload event={latest} project={{ filament: defaultFilament, infill: 30 }} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Download 3MF' }));
  await waitFor(() =>
    expect(downloadModel).toHaveBeenCalledWith(latest, {
      filament: 'Prusa PETG Neon Green',
      infill: 30,
    })
  );
  rerender(<ModelDownload event={earlier} project={{ filament: filaments[0], infill: 10 }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Download 3MF' }));
  await waitFor(() =>
    expect(downloadModel).toHaveBeenCalledWith(earlier, {
      filament: 'Overture PLA+ Pink',
      infill: 10,
    })
  );
  rerender(<ModelDownload event={earlier} />);
  expect(screen.queryByRole('button', { name: 'Download 3MF' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Download STL' }));
  await waitFor(() => expect(downloadModel).toHaveBeenCalledWith(earlier, undefined));
});
